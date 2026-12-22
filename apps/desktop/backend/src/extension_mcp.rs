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
    time::{timeout_at, Instant},
};
use tokio_util::sync::CancellationToken;

const MAX_LINE: usize = 1024 * 1024;
const MAX_STDERR: usize = 16 * 1024;
const MAX_DISCOVERED_TOOLS: usize = 128;
const VERSION: &str = "2025-06-18";

fn valid_protocol_version(value: &Value) -> bool {
    value.as_str().is_some_and(|version| {
        version.len() == 10
            && version.bytes().enumerate().all(|(i, byte)| match i {
                4 | 7 => byte == b'-',
                _ => byte.is_ascii_digit(),
            })
    })
}

pub(crate) struct Launch<'a> {
    // Serialize spawn with snapshot replacement and configuration edits.
    // Always dropped before awaiting any server I/O.
    pub _guard: std::sync::MutexGuard<'a, ()>,
    pub dir: PathBuf,
    pub config: McpServerConfig,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub secrets: Vec<String>,
    pub fingerprint: String,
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
        #[cfg(unix)]
        cmd.process_group(0);
        cmd.current_dir(&self.dir)
            .args(&self.args)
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
        cmd.envs(&self.env);
        Ok(cmd)
    }
}

// Tests also use a single-thread runtime, where block_in_place is unavailable.
pub(crate) fn blocking<T>(work: impl FnOnce() -> T) -> T {
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|h| h.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(work)
    } else {
        work()
    }
}

fn patterns(secrets: &[String], minimum: usize) -> Vec<String> {
    let mut values = Vec::new();
    for raw in secrets.iter().filter(|s| s.len() >= minimum) {
        for value in [raw.as_str(), raw.trim()] {
            if value.len() < minimum {
                continue;
            }
            values.push(value.to_owned());
            // Some servers duplicate the structured response as serialized JSON text.
            if let Ok(quoted) = serde_json::to_string(value) {
                values.push(quoted[1..quoted.len() - 1].to_owned());
            }
            if !value.is_ascii() {
                for upper in [true, false] {
                    let mut escaped = String::new();
                    for ch in value.chars() {
                        if ch.is_ascii() {
                            if let Ok(q) = serde_json::to_string(&ch.to_string()) {
                                escaped.push_str(&q[1..q.len() - 1]);
                            }
                        } else {
                            let mut units = [0u16; 2];
                            for unit in ch.encode_utf16(&mut units) {
                                if upper {
                                    escaped.push_str(&format!("\\u{unit:04X}"));
                                } else {
                                    escaped.push_str(&format!("\\u{unit:04x}"));
                                }
                            }
                        }
                    }
                    values.push(escaped);
                }
            }
            for upper in [true, false] {
                let mut encoded = String::new();
                for b in value.bytes() {
                    if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                        encoded.push(char::from(b));
                    } else if upper {
                        encoded.push_str(&format!("%{b:02X}"));
                    } else {
                        encoded.push_str(&format!("%{b:02x}"));
                    }
                }
                values.push(encoded);
            }
        }
    }
    values.sort();
    values.dedup();
    values.sort_by_key(|s| std::cmp::Reverse(s.len()));
    values
}

#[derive(Clone, Default)]
struct Secrets {
    substrings: Vec<String>,
    exact: HashSet<String>,
}

impl Secrets {
    fn new(raw: &[String]) -> Self {
        Self {
            substrings: patterns(raw, 4),
            exact: raw
                .iter()
                .flat_map(|s| [s.as_str(), s.trim()])
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect(),
        }
    }

    fn matches(&self, text: &str) -> bool {
        self.exact.contains(text)
            || self.exact.contains(text.trim())
            || self.substrings.iter().any(|s| text.contains(s))
    }

    fn redact(&self, mut text: String) -> String {
        if self.exact.contains(&text) || self.exact.contains(text.trim()) {
            return "*".into();
        }
        for secret in &self.substrings {
            text = text.replace(secret, "*");
        }
        text
    }
}

fn contains_secret(value: &Value, secrets: &Secrets) -> bool {
    contains_secret_depth(value, secrets, 0)
}

fn contains_secret_depth(value: &Value, secrets: &Secrets, depth: u8) -> bool {
    match value {
        Value::String(s) => {
            if secrets.matches(s) {
                return true;
            }
            if depth < 4 {
                let trimmed = s.trim();
                if matches!(trimmed.as_bytes().first(), Some(b'{' | b'[' | b'"'))
                    || trimmed.bytes().all(|b| b.is_ascii_digit() || b == b'-' || b == b'.')
                {
                    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                        return contains_secret_depth(&parsed, secrets, depth + 1);
                    }
                }
            }
            false
        }
        Value::Number(n) => secrets.exact.contains(&n.to_string()),
        Value::Array(a) => a.iter().any(|v| contains_secret_depth(v, secrets, depth)),
        Value::Object(m) => m
            .iter()
            .any(|(k, v)| secrets.matches(k) || contains_secret_depth(v, secrets, depth)),
        _ => false,
    }
}

fn redact_value(value: Value, secrets: &Secrets) -> Value {
    redact_value_depth(value, secrets, 0)
}

fn redact_value_depth(value: Value, secrets: &Secrets, depth: u8) -> Value {
    match value {
        Value::String(s) => {
            if secrets.exact.contains(&s) || secrets.exact.contains(s.trim()) {
                return Value::String("*".into());
            }
            if depth < 4 {
                let trimmed = s.trim();
                if matches!(trimmed.as_bytes().first(), Some(b'{' | b'[' | b'"')) {
                    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                        if contains_secret_depth(&parsed, secrets, depth + 1) {
                            let clean = redact_value_depth(parsed, secrets, depth + 1);
                            let serialized =
                                serde_json::to_string(&clean).unwrap_or_else(|_| "*".into());
                            return Value::String(secrets.redact(serialized));
                        }
                    }
                }
            }
            Value::String(secrets.redact(s))
        }
        Value::Number(ref n) if secrets.exact.contains(&n.to_string()) => Value::String("*".into()),
        Value::Array(a) => Value::Array(
            a.into_iter()
                .map(|v| redact_value_depth(v, secrets, depth))
                .collect(),
        ),
        Value::Object(m) => Value::Object(
            m.into_iter()
                .map(|(k, v)| (secrets.redact(k), redact_value_depth(v, secrets, depth)))
                .collect(),
        ),
        v => v,
    }
}

#[derive(Default)]
struct Diagnostics {
    error: Option<String>,
    stderr: VecDeque<u8>,
    pending: Vec<u8>,
    secrets: Secrets,
}

impl Diagnostics {
    // Keep a possible partial match out of both the visible log and the bounded tail.
    fn push(&mut self, bytes: &[u8]) {
        self.pending.extend_from_slice(bytes);
        let mut rest = self.pending.as_slice();
        'scan: while !rest.is_empty() {
            for secret in &self.secrets.substrings {
                if rest.starts_with(secret.as_bytes()) {
                    self.stderr.push_back(b'*');
                    rest = &rest[secret.len()..];
                    continue 'scan;
                }
                if secret.as_bytes().starts_with(rest) {
                    break 'scan;
                }
            }
            self.stderr.push_back(rest[0]);
            rest = &rest[1..];
        }
        self.pending.drain(..self.pending.len() - rest.len());
        self.stderr
            .drain(..self.stderr.len().saturating_sub(MAX_STDERR));
    }

    fn snapshot(&self) -> (Option<String>, Option<String>) {
        let bytes = self.stderr.iter().copied().collect::<Vec<_>>();
        let log = String::from_utf8_lossy(&bytes);
        let log = log
            .trim()
            .lines()
            .map(|line| {
                let line = self.secrets.redact(line.into());
                // Legacy short secrets are tokens, not arbitrary character replacements.
                let mut out = String::new();
                let mut start = 0;
                for (i, ch) in line.char_indices() {
                    if !ch.is_alphanumeric() && ch != '_' {
                        let token = &line[start..i];
                        out.push_str(if self.secrets.exact.contains(token) {
                            "*"
                        } else {
                            token
                        });
                        out.push(ch);
                        start = i + ch.len_utf8();
                    }
                }
                let tail = &line[start..];
                out.push_str(if self.secrets.exact.contains(tail) {
                    "*"
                } else {
                    tail
                });
                out
            })
            .collect::<Vec<_>>()
            .join("\n");
        (self.error.clone(), (!log.is_empty()).then_some(log))
    }
}

#[derive(Default)]
pub(crate) struct Session {
    pub revoked: CancellationToken,
    grants: Mutex<HashMap<String, CancellationToken>>,
    gate: tokio::sync::Mutex<()>,
    idle: Mutex<Option<Client>>,
    diagnostics: Arc<Mutex<Diagnostics>>,
}

impl Session {
    pub fn grant(&self, tool: &str) -> CancellationToken {
        self.grants
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(tool.to_owned())
            .or_insert_with(|| self.revoked.child_token())
            .clone()
    }
    pub fn revoke_tool(&self, tool: &str) {
        if let Some(token) = self
            .grants
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(tool)
        {
            token.cancel();
        }
    }

    fn shutdown(&self) {
        self.revoked.cancel();
        self.idle.lock().unwrap_or_else(|e| e.into_inner()).take();
    }

    fn prepare(&self, launch: Launch<'_>) -> Result<(Client, bool), String> {
        if self.revoked.is_cancelled() {
            return Err("Extension access revoked.".into());
        }
        let idle = self.idle.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(mut client) = idle {
            if let Some(child) = &mut client.child {
                if client.launch_fingerprint == launch.fingerprint
                    && child.try_wait().map_err(|e| e.to_string())?.is_none()
                {
                    return Ok((client, false));
                }
            }
        }
        Ok((Client::start(launch, self.diagnostics.clone())?, true))
    }

    pub async fn request<'a, T>(
        &self,
        duration: Duration,
        verify: impl Fn() -> Result<Launch<'a>, String>,
        method: &str,
        params: Value,
        cancelled: CancellationToken,
        parse: impl FnOnce(Value) -> Result<T, String>,
    ) -> Result<T, String> {
        let deadline = Instant::now() + duration;
        let _gate = tokio::select! {
            biased;
            _ = self.revoked.cancelled() => return Err("Extension access revoked.".into()),
            _ = cancelled.cancelled() => return Err("Tool cancelled.".into()),
            gate = timeout_at(deadline,self.gate.lock()) => gate.map_err(|_| "MCP queue timed out.")?,
        };
        let operation = async {
            if Instant::now() >= deadline {
                return Err("MCP queue timed out.".into());
            }
            let (mut client, initialize) = blocking(|| {
                let launch = verify()?;
                if Instant::now() >= deadline {
                    return Err("MCP preparation timed out.".into());
                }
                self.prepare(launch)
            })?;
            if initialize {
                timeout_at(
                    deadline.min(Instant::now() + Duration::from_secs(15)),
                    client.initialize(),
                )
                .await
                .map_err(|_| "MCP initialization timed out.")??;
                if blocking(|| verify().map(|launch| launch.fingerprint))?
                    != client.launch_fingerprint
                {
                    return Err("MCP configuration changed.".into());
                }
            }
            if self.revoked.is_cancelled() {
                return Err("Extension access revoked.".into());
            }
            if Instant::now() >= deadline {
                return Err("MCP request timed out.".into());
            }
            let result = timeout_at(deadline, client.request(method, params))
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
    pub fn retain_enabled(&self, enabled: impl Fn(&str) -> bool) {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|id, session| {
                if enabled(id) {
                    true
                } else {
                    session.shutdown();
                    false
                }
            });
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
    #[cfg(unix)]
    pid: i32,
    launch_fingerprint: String,
    secrets: Secrets,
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
            #[cfg(unix)]
            // SAFETY: the child was launched as leader of its own process group.
            unsafe {
                libc::kill(-self.pid, libc::SIGKILL);
            }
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
        let secrets = Secrets::new(&launch.secrets);
        *diagnostics.lock().unwrap_or_else(|e| e.into_inner()) = Diagnostics {
            secrets: secrets.clone(),
            ..Default::default()
        };
        let drain = tokio::spawn(async move {
            let mut buf = [0; 4096];
            while let Ok(n) = stderr.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let mut diag = diagnostics.lock().unwrap_or_else(|e| e.into_inner());
                diag.push(&buf[..n]);
            }
        });
        Ok(Self {
            #[cfg(unix)]
            pid: child.id().ok_or("Missing MCP process ID.")? as i32,
            launch_fingerprint: launch.fingerprint,
            secrets,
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
        if !valid_protocol_version(&info["protocolVersion"]) {
            return Err("Unsupported MCP protocol version.".into());
        }
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await
    }

    async fn request(&mut self, method: &str, mut params: Value) -> Result<Value, String> {
        if method != "tools/list" {
            let result = self.rpc(method, params).await?;
            return Ok(redact_value(result, &self.secrets));
        }
        let mut tools = Vec::new();
        let mut seen = HashSet::new();
        for _ in 0..16 {
            let mut page = self.rpc(method, params).await?;
            if contains_secret(&page, &self.secrets) {
                return Err("MCP discovery returned a saved credential.".into());
            }
            let entries = page["tools"]
                .as_array_mut()
                .ok_or("Expected an MCP tool list.")?;
            if tools.len() + entries.len() > MAX_DISCOVERED_TOOLS {
                return Err(format!(
                    "MCP server returned more than {MAX_DISCOVERED_TOOLS} tools."
                ));
            }
            tools.append(entries);
            let Some(cursor) = page.get("nextCursor").filter(|v| !v.is_null()) else {
                page["tools"] = Value::Array(tools);
                return Ok(page);
            };
            let cursor = cursor
                .as_str()
                .filter(|s| !s.is_empty())
                .ok_or("Invalid MCP discovery cursor.")?;
            if !seen.insert(cursor.to_owned()) {
                return Err("Repeated MCP discovery cursor.".into());
            }
            params = json!({"cursor": cursor});
        }
        Err("MCP discovery exceeded 16 pages.".into())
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

pub(crate) fn validate_cached(tools: &[DiscoveredTool]) -> Result<(), String> {
    if tools.len() > MAX_DISCOVERED_TOOLS
        || tools.iter().any(|t| t.description.chars().count() > 600)
    {
        return Err("Invalid cached MCP tool metadata.".into());
    }
    let mut names = HashSet::new();
    for tool in tools {
        let name = &tool.name;
        if !(1..=64).contains(&name.len())
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || !names.insert(name)
        {
            return Err("Invalid or duplicate MCP tool name.".into());
        }
        if !tool.input_schema.is_object() || tool.input_schema.to_string().len() > 16 * 1024 {
            return Err("Expected an MCP input schema object within 16 KiB.".into());
        }
    }
    Ok(())
}

pub(crate) fn discover_tools(result: Value) -> Result<Vec<DiscoveredTool>, String> {
    let tools = result["tools"]
        .as_array()
        .ok_or("Expected an MCP tool list.")?;
    if tools.len() > MAX_DISCOVERED_TOOLS {
        return Err(format!(
            "MCP server returned more than {MAX_DISCOVERED_TOOLS} tools."
        ));
    }
    let tools = tools
        .iter()
        .map(|entry| {
            let name = entry["name"].as_str().ok_or("Missing MCP tool name.")?;
            let input_schema = entry
                .get("inputSchema")
                .cloned()
                .unwrap_or_else(default_tool_schema);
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
        .collect::<Result<Vec<_>, String>>()?;
    validate_cached(&tools)?;
    Ok(tools)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_versions_require_ascii_date_format() {
        for version in ["2024-11-05", "2025-06-18", "2025-11-25"] {
            assert!(valid_protocol_version(&json!(version)));
        }
        for invalid in [
            Value::Null,
            json!(20250618),
            json!(""),
            json!("2025-6-18"),
            json!("2025/06/18"),
            json!("2025-0x-18"),
            json!("2025-06-18 "),
            json!("２０２５-06-18"),
        ] {
            assert!(!valid_protocol_version(&invalid));
        }
    }

    #[test]
    fn credentials_never_cross_log_boundaries_or_json_fields() {
        let secrets = Secrets::new(&[
            "  test/key  ".into(),
            "z".into(),
            "99".into(),
            "123456".into(),
        ]);
        let mut d = Diagnostics {
            secrets: secrets.clone(),
            ..Default::default()
        };
        d.push(b"ready  test/");
        assert_eq!(d.snapshot().1.as_deref(), Some("ready"));
        d.push(b"key  test%2Fkey test/key z");
        assert_eq!(d.snapshot().1.as_deref(), Some("ready** * *"));
        d.push(b"\nport=99 pin=123");
        d.push(b"456 size=199");
        assert!(d.snapshot().1.unwrap().ends_with("port=* pin=* size=199"));
        let nested = json!({"99":[{"pin":123456,"legacy":" 99 ","safe":199,"size":"zebra"}]});
        assert!(contains_secret(&nested, &secrets));
        assert_eq!(
            redact_value(nested, &secrets),
            json!({"*":[{"pin":"*","legacy":"*","safe":199,"size":"zebra"}]})
        );
        d.push(&vec![b'x'; MAX_STDERR - 2]);
        assert!(!d.snapshot().1.unwrap_or_default().contains("key"));
        let result =
            json!({"test/key":[{"url":"https://example.com/test%2fkey","text":"test/key"}]});
        assert!(contains_secret(&result, &secrets));
        assert!(!contains_secret(&redact_value(result, &secrets), &secrets));

        // JSON text blocks carrying legacy numeric scalars and ASCII-escaped UTF-8 secrets.
        let utf8_secrets = Secrets::new(&["99".into(), "éé".into()]);
        let dual = json!({
            "structuredContent": { "status": 99, "tok": "éé" },
            "content": [{ "type": "text", "text": "{\"status\":99,\"tok\":\"\\u00e9\\u00e9\",\"safe\":199}" }]
        });
        assert!(contains_secret(&dual, &utf8_secrets));
        let clean = redact_value(dual, &utf8_secrets);
        assert!(!contains_secret(&clean, &utf8_secrets));
        assert_eq!(clean["structuredContent"]["status"], "*");
        assert_eq!(clean["structuredContent"]["tok"], "*");
        let decoded_text: Value =
            serde_json::from_str(clean["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(decoded_text, json!({"status": "*", "tok": "*", "safe": 199}));
        // Plain text with Unicode escape is also redacted.
        let plain = json!({"content": [{"type": "text", "text": "echo \\u00e9\\u00e9 ok"}]});
        assert!(contains_secret(&plain, &utf8_secrets));
        assert_eq!(
            redact_value(plain, &utf8_secrets)["content"][0]["text"],
            "echo * ok"
        );
    }

    #[tokio::test]
    async fn queue_consumes_request_deadline() {
        let session = Session::default();
        let _held = session.gate.lock().await;
        let result = session
            .request(
                Duration::from_millis(5),
                || panic!("expired request admitted"),
                "tools/list",
                json!({}),
                CancellationToken::new(),
                discover_tools,
            )
            .await;
        assert!(result.err().is_some_and(|e| e.contains("queue timed out")));
    }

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
        let max_allowed = (0..128)
            .map(|i| json!({"name":format!("tool{i}")}))
            .collect::<Vec<_>>();
        assert_eq!(discover_tools(json!({"tools":max_allowed}))?.len(), 128);
        let too_many = (0..129)
            .map(|i| json!({"name":format!("tool{i}")}))
            .collect::<Vec<_>>();
        assert!(discover_tools(json!({"tools":too_many})).is_err());
        Ok(())
    }
}
