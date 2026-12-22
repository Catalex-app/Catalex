//! One serialized stdio session per installed extension. Only an idle, healthy
//! client goes back into the slot. Dropping an in-flight future kills its child.
use crate::{
    custom_extensions::{default_tool_schema, DiscoveredTool},
    extension_manifest::McpServerConfig,
};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

const MAX_LINE: usize = 1024 * 1024;
const MAX_STDERR: usize = 16 * 1024;
const VERSION: &str = "2025-06-18";

pub(crate) struct Launch<'a> {
    // Serialize spawn with snapshot replacement and configuration edits.
    // Always dropped before awaiting any server I/O.
    pub _guard: std::sync::MutexGuard<'a, ()>,
    pub dir: PathBuf,
    pub config: McpServerConfig,
    pub settings: BTreeMap<String, Value>,
    pub secrets: BTreeMap<String, String>,
}

impl Launch<'_> {
    fn command(&self) -> Result<Command, String> {
        let m = &self.config;
        let program = if m.command.contains('/') {
            let path = self.dir.join(&m.command);
            let canonical = path.canonicalize().map_err(|e| e.to_string())?;
            if !canonical.starts_with(&self.dir)
                || canonical != path
                || !path.symlink_metadata().is_ok_and(|meta| meta.is_file())
            {
                return Err("Expected a regular executable inside the extension.".into());
            }
            canonical
        } else {
            PathBuf::from(&m.command)
        };
        let mut cmd = Command::new(&program);
        let dir = self.dir.to_str().ok_or("Invalid extension path.")?;
        cmd.current_dir(&self.dir)
            .args(m.args.iter().map(|arg| arg.replace("${extensionDir}", dir)))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .env_clear();
        for key in [
            "HOME", "PATH", "TMPDIR", "LANG", "USER", "LC_ALL", "LC_CTYPE",
        ] {
            if let Some(value) = std::env::var_os(key) {
                cmd.env(key, value);
            }
        }
        // The freshly validated manifest checks keys and reference types.
        // Substitute once so user input can never introduce another reference.
        for (key, template) in &m.env {
            let mut parts = template.split("${");
            let mut value = parts.next().unwrap_or_default().to_owned();
            for part in parts {
                let (reference, rest) = part.split_once('}').ok_or("Invalid MCP environment.")?;
                if let Some(id) = reference.strip_prefix("secret:") {
                    if let Some(secret) = self.secrets.get(id) {
                        value.push_str(secret);
                    }
                } else if let Some(id) = reference.strip_prefix("setting:") {
                    if let Some(v) = self.settings.get(id) {
                        match v {
                            Value::String(s) => value.push_str(s),
                            _ => value.push_str(&v.to_string()),
                        }
                    }
                }
                value.push_str(rest);
            }
            cmd.env(key, value);
        }
        Ok(cmd)
    }
}

#[derive(Default)]
struct Diagnostics {
    error: Option<String>,
    stderr: VecDeque<u8>,
    secrets: Vec<String>,
}

impl Diagnostics {
    fn snapshot(&self) -> (Option<String>, Option<String>) {
        let bytes = self.stderr.iter().copied().collect::<Vec<_>>();
        let mut log = String::from_utf8_lossy(&bytes).trim().to_string();
        for secret in &self.secrets {
            log = log.replace(secret, "*");
        }
        (self.error.clone(), (!log.is_empty()).then_some(log))
    }
}

#[derive(Default)]
pub(crate) struct Session {
    pub revoked: CancellationToken,
    gate: tokio::sync::Mutex<()>,
    idle: Mutex<Option<Client>>,
    diagnostics: Arc<Mutex<Diagnostics>>,
}

impl Session {
    fn shutdown(&self) {
        self.revoked.cancel();
        self.idle.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    fn prepare(&self, launch: Launch<'_>) -> Result<(Client, bool, Duration), String> {
        if self.revoked.is_cancelled() {
            return Err("Extension access revoked.".into());
        }
        let duration = Duration::from_secs(launch.config.timeout_seconds.clamp(5, 120).into());
        let idle = self.idle.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(mut client) = idle {
            if let Some(child) = &mut client.child {
                if child.try_wait().map_err(|e| e.to_string())?.is_none() {
                    return Ok((client, false, duration));
                }
            }
        }
        Ok((
            Client::start(launch, self.diagnostics.clone())?,
            true,
            duration,
        ))
    }

    pub async fn request<'a, T>(
        &self,
        verify: impl Fn() -> Result<Launch<'a>, String>,
        method: &str,
        params: Value,
        cancelled: CancellationToken,
        parse: impl FnOnce(Value) -> Result<T, String>,
    ) -> Result<T, String> {
        let _gate = tokio::select! {
            biased;
            _ = self.revoked.cancelled() => return Err("Extension access revoked.".into()),
            _ = cancelled.cancelled() => return Err("Tool cancelled.".into()),
            gate = self.gate.lock() => gate,
        };
        let operation = async {
            let (mut client, initialize, duration) = self.prepare(verify()?)?;
            if initialize {
                timeout(Duration::from_secs(15), client.initialize())
                    .await
                    .map_err(|_| "MCP initialization timed out.")??;
                verify()?;
            }
            if self.revoked.is_cancelled() {
                return Err("Extension access revoked.".into());
            }
            let result = timeout(duration, client.rpc(method, params))
                .await
                .map_err(|_| "MCP request timed out.")??;
            let result = parse(result)?;
            let mut idle = self.idle.lock().unwrap_or_else(|e| e.into_inner());
            if self.revoked.is_cancelled() {
                return Err("Extension access revoked.".into());
            }
            *idle = Some(client);
            Ok(result)
        };
        let result = tokio::select! {
            biased;
            _ = self.revoked.cancelled() => Err("Extension access revoked.".into()),
            _ = cancelled.cancelled() => Err("Tool cancelled.".into()),
            result = operation => result,
        };
        self.diagnostics
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .error = result.as_ref().err().cloned();
        result
    }
}

#[derive(Default)]
pub(crate) struct ExtensionMcpSupervisor {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

impl ExtensionMcpSupervisor {
    pub fn session(&self, id: &str) -> Arc<Session> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(id.to_owned())
            .or_default()
            .clone()
    }
    pub fn diagnostics(&self, id: &str) -> (Option<String>, Option<String>) {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .map(|s| {
                s.diagnostics
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .snapshot()
            })
            .unwrap_or_default()
    }
    pub fn shutdown_extension(&self, id: &str) {
        if let Some(session) = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(id)
        {
            session.shutdown();
        }
    }
    pub fn shutdown_all(&self) {
        for (_, session) in self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .drain()
        {
            session.shutdown();
        }
    }
}

struct Client {
    child: Option<Child>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    drain: tokio::task::JoinHandle<()>,
    id: u64,
}

impl Drop for Client {
    fn drop(&mut self) {
        self.drain.abort();
        if let Some(mut child) = self.child.take() {
            let _ = child.start_kill();
            if matches!(child.try_wait(), Ok(None)) {
                // Edits and cancellation can drop a client from synchronous code.
                // Wait off the registry lock. Outside a runtime Tokio's orphan
                // queue handles the outstanding kill_on_drop child.
                if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                    runtime.spawn(async move {
                        let _ = child.wait().await;
                    });
                }
            }
        }
    }
}

impl Client {
    fn start(launch: Launch<'_>, diagnostics: Arc<Mutex<Diagnostics>>) -> Result<Self, String> {
        let mut child = launch
            .command()?
            .spawn()
            .map_err(|e| format!("Cannot start MCP server: {e}"))?;
        let input = child.stdin.take().ok_or("Missing MCP stdin.")?;
        let output = BufReader::new(child.stdout.take().ok_or("Missing MCP stdout.")?);
        let mut stderr = child.stderr.take().ok_or("Missing MCP stderr.")?;
        *diagnostics.lock().unwrap_or_else(|e| e.into_inner()) = Diagnostics {
            secrets: launch
                .secrets
                .into_values()
                .filter(|s| !s.is_empty())
                .collect(),
            ..Default::default()
        };
        let drain = tokio::spawn(async move {
            let mut buf = [0; 4096];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let mut diag = diagnostics.lock().unwrap_or_else(|e| e.into_inner());
                let remove = (diag.stderr.len() + n).saturating_sub(MAX_STDERR);
                diag.stderr.drain(..remove);
                diag.stderr.extend(&buf[..n]);
            }
        });
        Ok(Self {
            child: Some(child),
            input,
            output,
            drain,
            id: 0,
        })
    }

    async fn send(&mut self, msg: Value) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(&msg).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_LINE {
            return Err("MCP request exceeds 1 MiB.".into());
        }
        bytes.push(b'\n');
        self.input
            .write_all(&bytes)
            .await
            .map_err(|e| e.to_string())
    }

    async fn initialize(&mut self) -> Result<(), String> {
        let info = self
            .rpc(
                "initialize",
                json!({
                    "protocolVersion": VERSION,
                    "capabilities": {},
                    "clientInfo": {
                        "name": env!("APP_BRAND_NAME"),
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            )
            .await?;
        if info["protocolVersion"] != VERSION {
            return Err("Unsupported MCP protocol version.".into());
        }
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await
    }

    async fn rpc(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.id += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params}))
            .await?;
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = (&mut self.output)
                .take(MAX_LINE as u64 + 1)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("MCP server closed stdout.".into());
            }
            if !line.ends_with(b"\n") {
                return Err("Incomplete MCP line or response exceeds 1 MiB.".into());
            }
            let mut msg: Value = serde_json::from_slice(&line).map_err(|_| "Invalid MCP JSON.")?;
            if msg["jsonrpc"] != "2.0" {
                return Err("Invalid JSON-RPC version.".into());
            }
            if msg.get("id").is_none() && msg["method"].is_string() {
                continue;
            }
            if msg["id"] != self.id {
                return Err("Unexpected MCP response ID.".into());
            }
            if msg.get("error").is_some() || !msg["result"].is_object() {
                return Err(format!("MCP {method} failed. Check server diagnostics."));
            }
            return Ok(msg["result"].take());
        }
    }
}

pub(crate) fn discover_tools(result: Value) -> Result<Vec<DiscoveredTool>, String> {
    let tools = result["tools"]
        .as_array()
        .ok_or("Expected an MCP tool list.")?;
    let mut names = HashSet::new();
    tools
        .iter()
        .take(32)
        .map(|entry| {
            let name = entry["name"].as_str().ok_or("Missing MCP tool name.")?;
            if !(1..=64).contains(&name.len())
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                || !names.insert(name)
            {
                return Err("Invalid or duplicate MCP tool name.".into());
            }
            let input_schema = entry
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(default_tool_schema);
            if !input_schema.is_object() || input_schema.to_string().len() > 16 * 1024 {
                return Err("Expected an MCP input schema object within 16 KiB.".into());
            }
            Ok(DiscoveredTool {
                name: name.into(),
                description: entry["description"]
                    .as_str()
                    .unwrap_or_default()
                    .trim()
                    .chars()
                    .take(600)
                    .collect(),
                input_schema,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_bounds_and_cached_legacy_schema() -> Result<(), String> {
        let valid = json!({"name":"find_1-a","description":" 文 ".repeat(250)});
        let tools = discover_tools(json!({"tools":[valid]}))?;
        assert_eq!(tools[0].description.chars().count(), 600);
        let legacy: DiscoveredTool =
            serde_json::from_value(valid.clone()).map_err(|e| e.to_string())?;
        assert_eq!(tools[0].input_schema, default_tool_schema());
        assert_eq!(legacy.input_schema, tools[0].input_schema);
        assert!(discover_tools(json!({"tools":[valid,valid]})).is_err());
        for invalid in [
            json!({"name":"bad.name"}),
            json!({"name":"a".repeat(65)}),
            json!({"name":"ok","inputSchema":[]}),
            json!({"name":"ok","inputSchema":{"x":"x".repeat(16384)}}),
        ] {
            assert!(discover_tools(json!({"tools":[invalid]})).is_err());
        }
        let many = (0..33)
            .map(|i| json!({"name":format!("tool{i}")}))
            .collect::<Vec<_>>();
        assert_eq!(discover_tools(json!({"tools":many}))?.len(), 32);
        Ok(())
    }
}
