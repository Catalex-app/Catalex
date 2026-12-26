use crate::{
    agent_prompt::Provider,
    agent_questions,
    host::WindowContext,
    verification::VerificationContext,
    workspace_mcp::{WorkspaceCapabilities, WorkspaceMcp},
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct AntigravityProcessState {
    turns: Mutex<HashMap<(String, String), Arc<Turn>>>,
    mode_notices: Mutex<HashSet<String>>,
    model_notices: Mutex<HashSet<(String, String)>>,
}

struct Turn {
    session: std::sync::Mutex<Option<String>>,
    cancel: CancellationToken,
    done: CancellationToken,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRequest {
    binary_path: String,
    project_path: String,
    source_project_path: String,
    runtime_session_key: String,
    session_id: Option<String>,
    tab_id: String,
    model: Option<String>,
    #[serde(default)]
    permission: Option<String>,
    compile_context: Option<VerificationContext>,
}

pub enum Operation {
    Prompt(String),
    Compact,
}

fn binary(custom_path: &str) -> Result<PathBuf, String> {
    if !custom_path.is_empty() {
        let path = PathBuf::from(custom_path);
        if path.is_absolute() && which::which(&path).is_ok() {
            return Ok(path);
        }
    }
    let mut locations = Vec::new();
    if let Some(home) = dirs::home_dir() {
        locations.push(home.join(".local/bin/agy"));
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        locations.push(PathBuf::from(local).join("agy/bin/agy.exe"));
    }
    which::which("agy")
        .ok()
        .or_else(|| locations.into_iter().find(|path| path.is_file()))
        .ok_or_else(|| "Install Antigravity CLI in your terminal, then check again.".into())
}

fn operation_prompt(plan: &WorkspaceCapabilities, operation: &Operation) -> String {
    match operation {
        Operation::Compact => plan.base_prompt(Provider::Antigravity).to_owned(),
        Operation::Prompt(_) => plan.session_prompt(Provider::Antigravity),
    }
}

// Give agy a workspace root for Catalex's instructions and packaged skills.
// The generated resources stay outside the draft and live for this turn.
fn stage_customizations(
    window: &WindowContext,
    prompt: &str,
) -> Result<tempfile::TempDir, String> {
    fn copy_directory(source: &Path, target: &Path) -> io::Result<()> {
        fs::create_dir_all(target)?;
        for entry in fs::read_dir(source)? {
            let entry = entry?;
            let target = target.join(entry.file_name());
            let kind = entry.file_type()?;
            if kind.is_dir() {
                copy_directory(&entry.path(), &target)?;
            } else if kind.is_file() {
                fs::copy(entry.path(), target)?;
            }
        }
        Ok(())
    }

    let source = crate::builtin_skills::resolve_root(window)?.join("skills");
    let root = tempfile::tempdir().map_err(|error| error.to_string())?;
    let agents = root.path().join(".agents");
    let rules = agents.join("rules");
    fs::create_dir_all(&rules)
        .and_then(|_| {
            fs::write(
                rules.join("catalex.md"),
                format!("---\ntrigger: always_on\n---\n{prompt}\n"),
            )
        })
        .map_err(|_| "Could not prepare the Catalex workspace rules for Antigravity.")?;
    let target = agents.join("skills");
    for name in crate::builtin_skills::NAMES {
        copy_directory(&source.join(name), &target.join(name))
            .map_err(|_| format!("Could not prepare the built-in {name} skill for Antigravity."))?;
    }
    Ok(root)
}

struct Acp {
    child: Child,
    stdin: ChildStdin,
    output: Lines<BufReader<ChildStdout>>,
    next_id: u64,
    pending_permission: Option<Value>,
    compact_available: Option<bool>,
}

impl Acp {
    fn spawn(binary: &Path, cwd: &Path, customization_root: Option<&Path>) -> Result<Self, String> {
        let mut cmd = Command::new(binary);
        cmd.args(["acp", "--process-per-session", "--sandbox", "--log-file"])
            .arg(if cfg!(windows) { "NUL" } else { "/dev/null" })
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        if let Some(customization_root) = customization_root {
            cmd.arg("--add-dir").arg(customization_root);
        }
        #[cfg(unix)]
        cmd.process_group(0);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let mut child = cmd
            .spawn()
            .map_err(|_| "Could not launch Antigravity CLI.")?;
        let stdin = child.stdin.take().ok_or("Antigravity has no input pipe.")?;
        let stdout = child
            .stdout
            .take()
            .ok_or("Antigravity has no output pipe.")?;
        Ok(Self {
            child,
            stdin,
            output: BufReader::new(stdout).lines(),
            next_id: 0,
            pending_permission: None,
            compact_available: None,
        })
    }

    async fn send(&mut self, value: Value) -> Result<(), String> {
        let mut line = serde_json::to_vec(&value).map_err(|_| "Invalid Antigravity request.")?;
        line.push(b'\n');
        self.stdin
            .write_all(&line)
            .await
            .map_err(|_| "Antigravity connection closed.".into())
    }

    async fn read(&mut self) -> Result<Value, String> {
        let line = self
            .output
            .next_line()
            .await
            .map_err(|_| "Could not read the Antigravity response.")?
            .ok_or("Antigravity connection closed.")?;
        serde_json::from_str(&line).map_err(|_| "Antigravity returned invalid ACP data.".into())
    }

    async fn start(&mut self, method: &str, params: Value) -> Result<u64, String> {
        self.next_id += 1;
        self.send(json!({"jsonrpc":"2.0", "id":self.next_id, "method":method, "params":params}))
            .await?;
        Ok(self.next_id)
    }

    async fn reject_request(&mut self, row: &Value) -> Result<(), String> {
        self.send(json!({"jsonrpc":"2.0", "id":row["id"],
            "error":{"code":-32601, "message":"Unsupported Catalex ACP client method"}}))
            .await
    }

    async fn read_setup(&mut self, session: Option<&str>) -> Result<Value, String> {
        let row = self.read().await?;
        // Commands can arrive on either side of the resume reply.
        let update = &row["params"]["update"];
        if row["method"] == "session/update"
            && session.is_some_and(|id| row["params"]["sessionId"] == id)
            && update["sessionUpdate"] == "available_commands_update"
        {
            self.compact_available = Some(update["availableCommands"].as_array()
                .is_some_and(|commands| commands.iter().any(|command| command["name"] == "compact")));
        }
        if row.get("method").is_some() && row.get("id").is_some() {
            if row["method"] == "session/request_permission" {
                self.send(reply(&row, None)).await?;
            } else {
                self.reject_request(&row).await?;
            }
        }
        Ok(row)
    }

    async fn require_compact(&mut self, session: &str) -> Result<(), String> {
        const UPDATE: &str = "Update Antigravity CLI to a version that advertises /compact.";
        tokio::time::timeout(Duration::from_secs(5), async {
            while self.compact_available.is_none() {
                self.read_setup(Some(session)).await?;
            }
            if self.compact_available == Some(true) {
                Ok(())
            } else {
                Err(UPDATE.to_owned())
            }
        }).await.map_err(|_| UPDATE)?
    }

    async fn request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        tokio::time::timeout(Duration::from_secs(30), async {
            let session = params["sessionId"].as_str().map(str::to_owned);
            let id = self.start(method, params).await?;
            loop {
                let row = self.read_setup(session.as_deref()).await?;
                if row.get("method").is_none() && row["id"].as_u64() == Some(id) {
                    return response(&row, method);
                }
            }
        })
        .await
        .map_err(|_| format!("Antigravity timed out during {method}."))?
    }

    async fn initialize(&mut self) -> Result<Value, String> {
        let info = self.request("initialize", json!({
            "protocolVersion":1, "clientCapabilities":{},
            "clientInfo":{"name":concat!(env!("APP_BRAND_NAMESPACE"), "-editor"),"version":env!("CARGO_PKG_VERSION")}
        })).await?;
        let capabilities = &info["agentCapabilities"];
        if info["protocolVersion"] != 1
            || capabilities["mcpCapabilities"]["http"] != true
            || capabilities["sessionCapabilities"].get("resume").is_none()
        {
            return Err(
                "Update Antigravity CLI to a version with ACP session resume and HTTP MCP.".into(),
            );
        }
        Ok(info)
    }

    async fn shutdown(mut self) -> Result<(), String> {
        drop(self.stdin);
        if matches!(
            tokio::time::timeout(Duration::from_secs(3), self.child.wait()).await,
            Ok(Ok(_))
        ) {
            return Ok(());
        }
        if let Some(pid) = self.child.id() {
            #[cfg(unix)]
            let _ = Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{pid}")])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
            #[cfg(windows)]
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await;
        }
        self.child
            .kill()
            .await
            .map_err(|_| "Could not stop Antigravity.".into())
    }
}

fn response(row: &Value, method: &str) -> Result<Value, String> {
    if let Some(result) = row.get("result") {
        return Ok(result.clone());
    }
    // ACP errors can contain data from user settings or tools. Keep only the code.
    let code = row["error"]["code"].as_i64();
    let message = row["error"]["message"].as_str().unwrap_or_default();
    if code == Some(-32000) && message.to_ascii_lowercase().contains("authenticat") {
        return Err(
            "Sign in to Antigravity by running agy in your terminal, then try again.".into(),
        );
    }
    Err(format!(
        "Antigravity could not complete {method} (ACP error {}).",
        code.map_or_else(|| "unknown".into(), |code| code.to_string())
    ))
}

// Only quota fields cross IPC. Ignore the free-form response and account metadata.
#[derive(serde::Deserialize, serde::Serialize)]
pub struct Usage {
    groups: Vec<UsageGroup>,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct UsageGroup {
    name: String,
    buckets: Vec<UsageBucket>,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct UsageBucket {
    name: String,
    remaining_fraction: Option<f64>,
    remaining_amount: Option<serde_json::Number>,
    reset_time: Option<String>,
    disabled: Option<bool>,
}

fn parse_usage(stdout: &[u8]) -> Option<Usage> {
    #[derive(serde::Deserialize)]
    struct Response {
        status: String,
        command: UsageCommand,
    }
    #[derive(serde::Deserialize)]
    struct UsageCommand {
        name: String,
        data: Usage,
    }

    let response: Response = serde_json::from_slice(stdout).ok()?;
    (response.status == "SUCCESS" && response.command.name == "usage")
        .then_some(response.command.data)
}

pub async fn read_antigravity_subscription_usage(binary_path: String) -> Result<Usage, &'static str> {
    const UNAVAILABLE: &str = "Usage unavailable";
    let executable = binary(&binary_path).map_err(|_| UNAVAILABLE)?;
    let directory = tempfile::tempdir().map_err(|_| UNAVAILABLE)?;
    let output = tokio::time::timeout(
        crate::subscription_usage::ANTIGRAVITY_TIMEOUT,
        Command::new(executable)
            .args(["usage", "--json"])
            .current_dir(directory.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(|_| UNAVAILABLE)?;
    if !output.status.success() {
        return Err(UNAVAILABLE);
    }
    parse_usage(&output.stdout).filter(|usage| usage.groups.iter().any(|group| !group.buckets.is_empty())).ok_or(UNAVAILABLE)
}

async fn cli_version(binary: &Path, directory: &Path) -> Option<String> {
    let output = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(binary).arg("--version").stdin(Stdio::null()).current_dir(directory).kill_on_drop(true).output(),
    ).await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    let combined = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    combined.lines().rev().map(str::trim).find(|line| !line.is_empty()).map(str::to_owned)
}

pub async fn check_status(binary_path: String) -> Result<Value, String> {
    let Ok(binary) = binary(&binary_path) else { return Ok(json!({"installed":false,"version":null})); };
    let directory = tempfile::tempdir().map_err(|_| "Could not prepare Antigravity setup.")?;
    let mut acp = Acp::spawn(&binary, directory.path(), None)?;
    let result = acp.initialize().await;
    acp.shutdown().await?;
    result?;
    let (version, catalog) = tokio::join!(cli_version(&binary, directory.path()), async {
        tokio::time::timeout(
            Duration::from_secs(15),
            Command::new(&binary).arg("models").stdin(Stdio::null()).current_dir(directory.path()).kill_on_drop(true).output(),
        ).await
    });
    let models: Vec<_> = match catalog {
        Ok(Ok(output)) if output.status.success() => String::from_utf8_lossy(&output.stdout)
            .lines().filter_map(|line| {
                let (id, name) = line.split_once('\t')?;
                let (id, name) = (id.trim(), name.trim());
                (!id.is_empty() && !id.contains(char::is_whitespace) && !id.eq_ignore_ascii_case("id") && !name.is_empty())
                    .then(|| json!({"value":id,"label":name}))
            }).collect(),
        _ => Vec::new(),
    };
    Ok(json!({"installed":true,"version":version,"models":models}))
}

fn output(window: &WindowContext, event: &str, tab: &str, fields: Value) {
    let mut payload = fields;
    payload["tab_id"] = json!(tab);
    let _ = window.emit(event, payload);
}

fn select_values(option: &Value) -> impl Iterator<Item = &Value> {
    option["options"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|entry| {
            entry["options"]
                .as_array()
                .map_or_else(|| std::slice::from_ref(entry), Vec::as_slice)
        })
}

fn options(window: &WindowContext, tab: &str, value: &Value) {
    if let Some(options) = value.get("configOptions").and_then(Value::as_array) {
        let list: Vec<_> = options.iter()
            .filter(|option| option["category"] == "model")
            .map(|option| {
                let options: Vec<_> = select_values(option)
                    .filter(|item| item["value"].is_string() && item["name"].is_string())
                    .map(|item| json!({"value":item["value"],"name":item["name"],"description":item["description"]}))
                    .collect();
                json!({"category":option["category"],"currentValue":option["currentValue"],"options":options})
            }).collect();
        output(window, "antigravity-options", tab, json!({"options":list}));
    }
}

async fn configure_model(
    acp: &mut Acp,
    session: &str,
    value: Option<&str>,
    config: &mut Value,
) -> Result<Option<String>, String> {
    if let Some(value) = value.filter(|value| !value.is_empty()) {
        if let Some(option) = config["configOptions"]
            .as_array()
            .and_then(|options| options.iter().find(|option| option["category"] == "model"))
        {
            let offered = |id: &str| select_values(option).any(|item| item["value"] == id);
            // `agy models` also lists model IDs with an explicit thinking level.
            let offered_variant = value.rsplit_once('-').is_some_and(|(id, level)|
                matches!(level, "low" | "medium" | "high" | "xhigh" | "max") && offered(id));
            if !offered(value) && !offered_variant {
                if !select_values(option).any(|item| item["value"].is_string()) {
                    return Ok(None);
                }
                let fallback = option["currentValue"].as_str()
                    .filter(|current| !current.is_empty())
                    .map(|current| format!(r#""{current}""#))
                    .unwrap_or_else(|| "the CLI default model".into());
                return Ok(Some(format!(
                    r#"Antigravity model "{value}" is unavailable. Using {fallback} for this turn."#
                )));
            }
            if option["currentValue"] != value {
                *config = acp
                    .request(
                        "session/set_config_option",
                        json!({
                            "sessionId":session, "configId":option["id"], "value":value
                        }),
                    )
                    .await?;
            }
        }
    }
    Ok(None)
}

fn reply(row: &Value, selection: Option<&Value>) -> Value {
    let outcome = selection.map_or_else(
        || json!({"outcome":"cancelled"}),
        |id| json!({"outcome":"selected","optionId":id}),
    );
    json!({"jsonrpc":"2.0","id":row["id"],"result":{"outcome":outcome}})
}

fn workspace_mcp_allow_once<'a>(
    params: &'a Value,
    server: Option<&str>,
    plan: &WorkspaceCapabilities,
    connection: Option<&WorkspaceMcp>,
) -> Option<&'a Value> {
    let tool = &params["toolCall"];
    let server = server?;
    if tool["toolCallId"].as_str()?.is_empty() {
        return None;
    }
    let name = match (tool["kind"].as_str()?, tool["name"].as_str()?) {
        // Newer CLIs route lazily loaded MCP tools through a shared dispatcher.
        ("execute", "call_mcp_tool") if tool["rawInput"]["ServerName"] == server => {
            tool["rawInput"]["ToolName"].as_str()?
        }
        ("other", name) => name.strip_prefix(&format!("mcp_{server}_"))?,
        _ => return None,
    };
    if !connection?.allows_live_auto_approval(plan, name) {
        return None;
    }
    let options = params["options"].as_array()?;
    let mut allowed = options.iter().filter(|option| option["kind"] == "allow_once");
    let id = allowed.next()?.get("optionId")?;
    if id.as_str()?.is_empty()
        || allowed.next().is_some()
        || options
            .iter()
            .filter(|option| option.get("optionId") == Some(id))
            .count() != 1
    {
        return None;
    }
    Some(id)
}

async fn permission(
    window: &WindowContext,
    turn: &Turn,
    args: &TurnRequest,
    row: &Value,
    auto_approval_server: Option<&str>,
    plan: &WorkspaceCapabilities,
    connection: Option<&WorkspaceMcp>,
) -> Value {
    let params = &row["params"];
    let eligible_server = auto_approval_server.filter(|_| !turn.cancel.is_cancelled());
    if let Some(id) = workspace_mcp_allow_once(params, eligible_server, plan, connection) {
        return reply(row, Some(id));
    }
    let tool = &params["toolCall"];
    // Names and kinds can repeat. Keep the wire order and select by position.
    let mut choices = Vec::new();
    for option in params["options"].as_array().into_iter().flatten() {
        let Some(name) = option["name"].as_str() else { return reply(row, None) };
        if !option["optionId"].is_string() {
            return reply(row, None);
        }
        choices.push((name, Some(&option["optionId"])));
    }
    if choices.len() == 1 {
        choices.insert(0, ("Cancel", None));
    }
    let title = tool["title"].as_str().unwrap_or("use this tool");
    let details = tool
        .get("rawInput")
        .or_else(|| tool.get("locations"))
        .and_then(|value| serde_json::to_string_pretty(value).ok());
    let question = json!({
        "permission":true, "answerByIndex":true,
        "question":format!("Allow Antigravity to {}?", title.chars().take(400).collect::<String>()),
        "details":details.map(|text| text.chars().take(32_000).collect::<String>()),
        "options":choices.iter().map(|(label, _)| json!({"label":label})).collect::<Vec<_>>(),
    });
    let answer = agent_questions::ask(
        window,
        &args.tab_id,
        &args.runtime_session_key,
        &args.source_project_path,
        question,
        &turn.cancel,
    )
    .await
    .ok();
    let selection = answer
        .as_ref()
        .and_then(|answer| answer["answer"].as_str()?.parse::<usize>().ok())
        .and_then(|index| choices.get(index)?.1);
    reply(row, selection)
}

fn activity(
    window: &WindowContext,
    tab: &str,
    chunk_id: &mut String,
    tools: &mut HashSet<String>,
    update: &Value,
) {
    let payload = match update["sessionUpdate"].as_str() {
        Some("agent_message_chunk" | "agent_thought_chunk") => {
            let kind = if update["sessionUpdate"] == "agent_message_chunk" {
                "text_delta"
            } else {
                "thinking_delta"
            };
            json!({"kind":kind, "item_id":chunk_id, "text":update["content"]["text"]})
        }
        Some("tool_call" | "tool_call_update") => {
            let Some(tool_id) = update["toolCallId"].as_str() else {
                return;
            };
            let kind = match update["status"].as_str() {
                Some("completed" | "failed") => "tool_completed",
                _ if tools.insert(tool_id.into()) => "tool_started",
                _ => return,
            };
            if kind == "tool_completed" {
                *chunk_id = uuid::Uuid::new_v4().to_string();
            }
            json!({"kind":kind, "item_id":tool_id, "name":update["title"], "input":update["rawInput"],
                "content":update["rawOutput"], "is_error":update["status"] == "failed"})
        }
        Some("usage_update") => {
            // Opening rows report zero even when resuming an existing conversation.
            if update["used"].as_u64().is_some_and(|used| used > 0) {
                output(window, "antigravity-usage", tab, json!({
                    "type":"usage", "tokens":update["used"], "capacity":update["size"]
                }));
            }
            return;
        }
        Some("config_option_update") => {
            options(window, tab, update);
            return;
        }
        _ => return,
    };
    output(window, "antigravity-activity", tab, payload);
}

async fn run_turn(
    acp: &mut Acp,
    window: &WindowContext,
    turn: &Turn,
    args: &TurnRequest,
    operation: &Operation,
    plan: &WorkspaceCapabilities,
    connection: Option<&WorkspaceMcp>,
    session: &mut Option<String>,
) -> Result<bool, String> {
    acp.initialize().await?;
    // On a name clash the CLI renames this server, and its tools then ask for approval.
    let workspace_server = crate::branding::NAMESPACE;
    let mut params = json!({"cwd":args.project_path, "mcpServers":[]});
    if let Some(connection) = connection {
        params["mcpServers"] = json!([{
            "type":"http", "name":workspace_server, "url":connection.settings.url,
            "headers":connection.settings.headers.iter().map(|(name, value)| json!({"name":name, "value":value})).collect::<Vec<_>>()
        }]);
    }
    let mut config = if let Some(id) = &args.session_id {
        params["sessionId"] = json!(id);
        let config = acp.request("session/resume", params).await?;
        *session = Some(id.clone());
        config
    } else {
        let config = acp.request("session/new", params).await?;
        *session = Some(
            config["sessionId"]
                .as_str()
                .ok_or("Antigravity did not return a session ID.")?
                .into(),
        );
        config
    };
    let session = session
        .as_deref()
        .ok_or("Antigravity did not open a session.")?;
    *turn.session.lock().unwrap() = Some(session.into());
    options(window, &args.tab_id, &config);
    let model_notice = configure_model(acp, session, args.model.as_deref(), &mut config).await?;
    let (prompt, permission_mode) = match operation {
        Operation::Compact => {
            acp.require_compact(session).await?;
            ("/compact", Some("cli"))
        }
        Operation::Prompt(text) => (text.as_str(), args.permission.as_deref()),
    };
    let mode = match permission_mode {
        Some("cli") => None,
        Some(mode @ ("default" | "accept-edits" | "auto")) => Some(mode),
        _ => Some("auto"),
    };
    let mode_rejected = if let Some(mode) = mode {
        acp.request("session/set_mode", json!({"sessionId":session, "modeId":mode}))
            .await
            .is_err()
    } else {
        false
    };
    let auto_approval_server = (mode == Some("auto") && !mode_rejected)
        .then_some(workspace_server);
    options(window, &args.tab_id, &config);
    let id = acp
        .start(
            "session/prompt",
            json!({
                "sessionId":session,"prompt":[{"type":"text","text":prompt}]
            }),
        )
        .await?;
    output(
        window,
        "antigravity-session",
        &args.tab_id,
        json!({"sessionId":session}),
    );
    if let (Some(text), Some(model)) = (model_notice, &args.model) {
        let key = (session.to_owned(), model.clone());
        if window.service.antigravity.model_notices.lock().await.insert(key) {
            output(window, "antigravity-activity", &args.tab_id, json!({
                "kind":"text_delta", "item_id":uuid::Uuid::new_v4().to_string(), "text":text
            }));
        }
    }
    if mode_rejected && window.service.antigravity.mode_notices.lock().await.insert(session.into()) {
        output(window, "antigravity-activity", &args.tab_id, json!({
            "kind":"text_delta", "item_id":uuid::Uuid::new_v4().to_string(),
            "text":"Antigravity rejected the selected permission. Using the CLI setting for this turn."
        }));
    }
    let mut chunk_id = uuid::Uuid::new_v4().to_string();
    let mut tools = HashSet::new();
    loop {
        let row = acp.read().await?;
        match row["method"].as_str() {
            Some("session/update") if row["params"]["sessionId"] == session => {
                activity(
                    window,
                    &args.tab_id,
                    &mut chunk_id,
                    &mut tools,
                    &row["params"]["update"],
                );
            }
            Some("session/request_permission") if row["params"]["sessionId"] == session => {
                acp.pending_permission = Some(row["id"].clone());
                let answer = permission(window, turn, args, &row, auto_approval_server, plan, connection).await;
                acp.send(answer).await?;
                acp.pending_permission = None;
            }
            Some(_) if row.get("id").is_some() => acp.reject_request(&row).await?,
            None if row["id"].as_u64() == Some(id) => {
                let result = response(&row, "session/prompt")?;
                return match result["stopReason"].as_str() {
                    Some("cancelled") => Ok(false),
                    Some("end_turn") => Ok(true),
                    _ if matches!(operation, Operation::Compact) =>
                        Err("Antigravity did not finish compacting the conversation.".into()),
                    _ => Ok(true),
                };
            }
            _ => {}
        }
    }
}

pub async fn start_turn(
    window: WindowContext,
    args: TurnRequest,
    operation: Operation,
) -> Result<(), String> {
    let compact = matches!(operation, Operation::Compact);
    if compact && args.session_id.as_deref().is_none_or(str::is_empty) {
        return Err("Resume an Antigravity conversation before compacting.".into());
    }
    let executable = binary(&args.binary_path)?;
    let key = (window.label().to_owned(), args.tab_id.clone());
    let mut turns = window.service.antigravity.turns.lock().await;
    if turns.contains_key(&key)
        || args.session_id.as_ref().is_some_and(|id| {
            turns
                .values()
                .any(|turn| turn.session.lock().unwrap().as_ref() == Some(id))
        })
    {
        return Err("This Antigravity conversation already has an active turn.".into());
    }
    let plan = WorkspaceCapabilities::resolve(&window.service, &args.source_project_path);
    let customizations = stage_customizations(&window, &operation_prompt(&plan, &operation))?;
    let mut acp = Acp::spawn(
        &executable,
        Path::new(&args.project_path),
        Some(customizations.path()),
    )?;
    let workspace = if compact {
        None
    } else {
        let connection = WorkspaceMcp::start(
            window.clone(),
            args.tab_id.clone(),
            args.source_project_path.clone(),
            &plan,
            crate::comments::AgentOrigin {
                provider: "antigravity".into(),
                session_id: args.runtime_session_key.clone(),
                model: None,
                thinking_effort: None,
            },
        )
        .await?;
        let access = connection.begin_turn_with_model(
            args.project_path.clone(),
            args.compile_context.clone(),
            args.model.clone(),
            None,
        )?;
        Some((connection, access))
    };
    let turn = Arc::new(Turn {
        session: std::sync::Mutex::new(args.session_id.clone()),
        cancel: CancellationToken::new(),
        done: CancellationToken::new(),
    });
    turns.insert(key.clone(), turn.clone());
    drop(turns);
    tokio::spawn(async move {
        let mut session = None;
        let connection = workspace.as_ref().map(|(mcp, _)| mcp.as_ref());
        let result = tokio::select! {
            biased;
            _ = turn.cancel.cancelled() => Ok(false),
            result = run_turn(&mut acp, &window, &turn, &args, &operation, &plan, connection, &mut session) => result,
        };
        drop(workspace);
        if turn.cancel.is_cancelled() {
            if let Some(session) = session {
                let _ = tokio::time::timeout(Duration::from_secs(1), async {
                    acp.send(json!({
                        "jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}
                    }))
                    .await?;
                    if let Some(id) = acp.pending_permission.take() {
                        acp.send(reply(&json!({"id":id}), None)).await?;
                    }
                    Ok::<_, String>(())
                })
                .await;
            }
        }
        let shutdown = acp.shutdown().await;
        drop(customizations);
        let result = result.and_then(|success| shutdown.map(|_| success));
        let mut turns = window.service.antigravity.turns.lock().await;
        if let Err(error) = &result {
            output(
                &window,
                "antigravity-error",
                &args.tab_id,
                json!({"data":error}),
            );
        }
        output(
            &window,
            "antigravity-complete",
            &args.tab_id,
            json!({"success":result.unwrap_or(false)}),
        );
        turns.remove(&key);
        turn.done.cancel();
    });
    Ok(())
}

pub async fn cancel(window: WindowContext, tab: String) -> Result<(), String> {
    let turn = window
        .service
        .antigravity
        .turns
        .lock()
        .await
        .get(&(window.label().into(), tab))
        .cloned();
    if let Some(turn) = turn {
        turn.cancel.cancel();
        tokio::time::timeout(Duration::from_secs(8), turn.done.cancelled())
            .await
            .map_err(|_| "Antigravity cancellation timed out.")?;
    }
    Ok(())
}

pub async fn close_window(state: &AntigravityProcessState, window: &str) {
    let turns: Vec<_> = state
        .turns
        .lock()
        .await
        .iter()
        .filter(|((owner, _), _)| owner == window)
        .map(|(_, turn)| turn.clone())
        .collect();
    for turn in &turns {
        turn.cancel.cancel();
    }
    for turn in turns {
        let _ = tokio::time::timeout(Duration::from_secs(8), turn.done.cancelled()).await;
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::agent_prompt::author_prompt as system_prompt;
    use std::os::unix::fs::PermissionsExt;

    const USAGE: &str = r#"{"status":"SUCCESS","response":"ignored","command":{"name":"usage",
        "data":{"extra":true,"groups":[
            {"name":"First","buckets":[{"name":"Weekly","remaining_fraction":0.375,
                "reset_time":"","unknown":true}]},
            {"name":"Second","buckets":[{"name":"Credits","remaining_amount":42},
                {"name":"Other","disabled":true}]}
        ]}}}"#;

    #[test]
    fn usage_preserves_reported_buckets_only() {
        let usage = parse_usage(USAGE.as_bytes()).unwrap();
        let first = &usage.groups[0].buckets[0];
        assert_eq!(first.remaining_fraction, Some(0.375));
        assert_eq!(first.reset_time.as_deref(), Some(""));
        let second = &usage.groups[1].buckets;
        assert_eq!(second[0].remaining_amount, Some(42.into()));
        assert_eq!(second[1].disabled, Some(true));
        assert!(!serde_json::to_string(&usage).unwrap().contains("unknown"));
    }

    #[test]
    fn usage_rejects_malformed_or_unsuccessful_responses() {
        assert!(parse_usage(b"invalid").is_none());
        assert!(parse_usage(USAGE.replace("SUCCESS", "ERROR").as_bytes()).is_none());
        assert!(parse_usage(USAGE.replace("usage", "models").as_bytes()).is_none());
    }

    #[tokio::test]
    async fn version_reads_last_nonempty_line_only_on_success() {
        let directory = tempfile::tempdir().unwrap();
        let fake = directory.path().join("agy");
        for (script, expected) in [
            ("echo banner; echo ' agy 1.0 '; echo", Some("agy 1.0")),
            ("echo banner; echo ' agy 2.0 ' >&2; echo >&2", Some("agy 2.0")),
            ("echo failed; exit 1", None),
            ("echo '   '", None),
        ] {
            fs::write(&fake, format!("#!/bin/sh\n{script}\n")).unwrap();
            fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(cli_version(&fake, directory.path()).await.as_deref(), expected);
        }
    }

    #[tokio::test]
    async fn usage_rejects_nonzero_exit_even_with_valid_stdout() {
        let directory = tempfile::tempdir().unwrap();
        let fake = directory.path().join("custom agy");
        fs::write(&fake, format!("#!/bin/sh\necho '{USAGE}'\nexit 1\n")).unwrap();
        fs::set_permissions(&fake, fs::Permissions::from_mode(0o700)).unwrap();
        assert!(read_antigravity_subscription_usage(fake.to_string_lossy().into())
            .await
            .is_err());
    }

    #[tokio::test]
    async fn fake_acp_continues_after_mode_rejection_and_resumes_with_cli_permissions() {
        if std::env::var_os("CATALEX_TEST_AGY_NOTICE_CHILD").is_none() {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", std::thread::current().name().unwrap(), "--nocapture"])
                .env("CATALEX_TEST_AGY_NOTICE_CHILD", "1").output().unwrap();
            assert!(output.status.success(), "ACP fixture subprocess failed");
            let stdout = String::from_utf8_lossy(&output.stdout);
            assert_eq!(stdout.matches("Antigravity rejected the selected permission.").count(), 1);
            let notices: Vec<_> = stdout.lines()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .filter(|row| row["event"] == "antigravity-activity" && row["payload"]["kind"] == "text_delta")
                .filter_map(|row| row["payload"]["text"].as_str().map(str::to_owned))
                .filter(|text| text.starts_with("Antigravity model "))
                .collect();
            assert_eq!(notices, [r#"Antigravity model "no-longer-offered" is unavailable. Using "offered" for this turn."#]);
            let mut usage = stdout.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .filter(|row| row["event"] == "antigravity-usage").peekable();
            assert!(usage.peek().is_some());
            for row in usage {
                assert_eq!(row["payload"], json!({
                    "tab_id":"tab", "type":"usage", "tokens":10334, "capacity":1048576
                }));
            }
            return;
        }
        let temporary = tempfile::tempdir().unwrap();
        let root = temporary.path().canonicalize().unwrap();
        let fake = root.join("test agy");
        std::fs::write(
            &fake,
            r#"#!/bin/sh
case " $* " in *' --dangerously-skip-permissions '*) exit 13;; esac
if [ "$1" = --version ]; then printf 'banner\n'; printf '  agy 2.1  \n\n' >&2; exit 0; fi
if [ "$1" = models ]; then printf 'Model ID\tName\n\nfixture-medium\tFixture Model\n'; exit 0; fi
while IFS= read -r line; do
  case "$line" in
    *'"method":"session/new"'*|*'"method":"session/resume"'*)
      server=$(printf '%s\n' "$line" | sed -n -e 's/.*"name":"\([a-z0-9_-]*\)","type":"http".*/\1/p' -e 's/.*"type":"http","name":"\([a-z0-9_-]*\)".*/\1/p')
      [ -n "$server" ] || exit 22 ;;
  esac
  case "$line" in
    *'"method":"initialize"'*)
      printf '%s\n' '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"version":"test"},"agentCapabilities":{"mcpCapabilities":{"http":true},"sessionCapabilities":{"resume":{}}}}}' ;;
    *'"method":"session/new"'*)
      case "$PWD" in */first) ;; *) exit 14;; esac
      case "$line" in *'"type":"http"'*'"Authorization"'*|*'"Authorization"'*'"type":"http"'*) ;; *) exit 15;; esac
      printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"sessionId":"same-session","configOptions":[{"category":"model","id":"model","currentValue":"offered","options":[{"value":"offered","name":"Offered"}]}]}}' ;;
    *'"method":"session/resume"'*)
      case "$PWD" in */second|*/approved) ;; *) exit 16;; esac
      case "$line" in *'"sessionId":"same-session"'*) ;; *) exit 17;; esac
      case "$PWD" in
        */approved) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"configOptions":[{"category":"model","id":"model","currentValue":"offered","options":[{"value":"offered","name":"Offered"}]}]}}' ;;
        *) printf '%s\n' '{"jsonrpc":"2.0","id":2,"result":{"configOptions":[]}}' ;;
      esac ;;
    *'"method":"session/set_mode"'*)
      case "$line" in
        *'"modeId":"auto"'*)
          mode=auto
          case "$PWD" in
            */approved) printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}' ;;
            *) printf '%s\n' '{"jsonrpc":"2.0","id":3,"error":{"code":-32602,"message":"Unsupported mode"}}' ;;
          esac ;;
        *'"modeId":"default"'*) mode=default; printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}' ;;
        *'"modeId":"accept-edits"'*) mode=accept-edits; printf '%s\n' '{"jsonrpc":"2.0","id":3,"result":{}}' ;;
        *) exit 20 ;;
      esac ;;
    *'"method":"session/prompt"'*)
      case "$line" in *"Fixture prompt ${mode:-cli}"*) ;; *) exit 19 ;; esac
      case "$PWD:$line" in
        */first:*'"id":4'*) prompt_id=4 ;;
        */second:*'"id":3'*) prompt_id=3 ;;
        */second:*'"id":4'*|*/approved:*'"id":4'*) prompt_id=4 ;;
        *) exit 21 ;;
      esac
      for used in 0 10334; do
        printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"same-session","update":{"sessionUpdate":"usage_update","used":'"$used"',"size":1048576}}}'
      done
      tool_kind=other
      case "$line" in
        *' lazy"'*|*' lazy-unknown"'*|*' lazy-ambiguous"'*)
          tool_kind=execute
          tool=compile
          case "$line" in *' lazy-unknown"'*) tool=unknown ;; esac
          tool_name='"name":"call_mcp_tool","rawInput":{"Arguments":{},"ServerName":"'"$server"'","ToolName":"'"$tool"'"},' ;;
        *' third-party"'*)
          tool_kind=execute
          tool_name='"name":"call_mcp_tool","rawInput":{"ServerName":"other","ToolName":"compile"},' ;;
        *' collision"'*) tool_name='"name":"mcp_catalex_45a1f347_compile",' ;;
        *' unknown"'*) tool_name='"name":"mcp_'"${server}"'_unknown",' ;;
        *' missing"'*) tool_name="" ;;
        *) tool_name='"name":"mcp_'"${server}"'_compile",' ;;
      esac
      case "$line" in
        *' single"'*)
          printf '%s\n' '{"jsonrpc":"2.0","id":"single","method":"session/request_permission","params":{"sessionId":"same-session","toolCall":{"title":"fixture"},"options":[{"kind":"allow_once","optionId":"yes","name":"Proceed"}]}}'
          continue ;;
        *' variants"'*)
          printf '%s\n' '{"jsonrpc":"2.0","id":"variants","method":"session/request_permission","params":{"sessionId":"same-session","toolCall":{"title":"fixture"},"options":[{"kind":"allow_once","optionId":"one","name":"Here"},{"kind":"other","optionId":"custom","name":"Inspect"},{"kind":"allow_once","optionId":"two","name":"Here"},{"kind":"reject_once","optionId":"no","name":"Decline"},{"kind":"allow_always","optionId":"always","name":"Always for this project"}]}}'
          continue ;;
      esac
      denial_id=deny
      case "$line" in *' ambiguous"'*|*' lazy-ambiguous"'*) denial_id=allow ;; esac
      printf '%s\n' '{"jsonrpc":"2.0","id":"tool-1","method":"session/request_permission","params":{"sessionId":"same-session","toolCall":{'"$tool_name"'"kind":"'"$tool_kind"'","toolCallId":"call-1","title":"read fixture"},"options":[{"kind":"allow_once","optionId":"allow","name":"Allow"},{"kind":"reject_once","name":"Deny","optionId":"'"$denial_id"'"}]}}' ;;
    *'"id":"single"'*'"outcome":"cancelled"'*|*'"id":"variants"'*'"optionId":"two"'*|*'"id":"tool-1"'*'"optionId":"allow"'*)
      printf '%s\n' '{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"same-session","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Fixture reply"}}}}' "{\"jsonrpc\":\"2.0\",\"id\":$prompt_id,\"result\":{\"stopReason\":\"end_turn\"}}" ;;
    *'"method":"session/cancel"'*) exit 0 ;;
    *) exit 18 ;;
  esac
done
"#,
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o700)).unwrap();
        let service = crate::host::ServiceState::with_storage(
            root.clone(),
            root.clone(),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
        );
        let window = WindowContext {
            service,
            id: "test".into(),
        };
        let status = check_status(fake.to_string_lossy().into()).await.unwrap();
        assert_eq!(status["installed"], true);
        assert_eq!(status["version"], "agy 2.1");
        assert_eq!(binary(root.join("missing-agy").to_str().unwrap()), binary(""));
        assert_eq!(status["models"], json!([{"value":"fixture-medium","label":"Fixture Model"}]));

        let customizations = stage_customizations(&window, system_prompt(Provider::Antigravity)).unwrap();
        let staged = customizations.path().to_path_buf();
        assert_eq!(
            fs::read_to_string(staged.join(".agents/rules/catalex.md")).unwrap(),
            format!(
                "---\ntrigger: always_on\n---\n{}\n",
                system_prompt(Provider::Antigravity)
            )
        );
        assert!(staged
            .join(".agents/skills/catalex-guide/docs/agents.md")
            .is_file());
        for name in crate::builtin_skills::NAMES {
            assert!(staged
                .join(".agents/skills")
                .join(name)
                .join("SKILL.md")
                .is_file());
        }

        for (draft, mode, tool, expects_question) in [
            ("first", "auto", "workspace", true),
            ("second", "auto", "workspace", true),
            ("second", "default", "workspace", true),
            ("second", "accept-edits", "workspace", true),
            ("second", "cli", "workspace", true),
            ("approved", "untouched", "workspace", false),
            ("approved", "untouched", "lazy", false),
            ("second", "untouched", "workspace", true),
            ("second", "untouched", "lazy", true),
            ("approved", "untouched", "third-party", true),
            ("approved", "untouched", "unknown", true),
            ("approved", "untouched", "lazy-unknown", true),
            ("approved", "auto", "workspace", false),
            ("approved", "auto", "lazy", false),
            ("approved", "default", "lazy", true),
            ("second", "auto", "lazy", true),
            ("approved", "auto", "lazy-unknown", true),
            ("approved", "auto", "lazy-ambiguous", true),
            ("approved", "auto", "third-party", true),
            ("approved", "auto", "collision", true),
            ("approved", "auto", "unknown", true),
            ("approved", "auto", "missing", true),
            ("approved", "auto", "ambiguous", true),
            ("approved", "auto", "variants", true),
            ("approved", "auto", "single", true),
        ] {
            let path = root.join(draft);
            std::fs::create_dir_all(&path).unwrap();
            let args = TurnRequest {
                binary_path: fake.to_string_lossy().into(),
                project_path: path.to_string_lossy().into(),
                source_project_path: root.to_string_lossy().into(),
                runtime_session_key: "runtime".into(),
                session_id: (draft != "first").then(|| "same-session".into()),
                tab_id: "tab".into(),
                model: Some("no-longer-offered".into()),
                permission: (mode != "untouched").then(|| mode.into()),
                compile_context: None,
            };
            let expected_mode = args.permission.as_deref().unwrap_or("auto");
            let operation = Operation::Prompt(format!("Fixture prompt {expected_mode} {tool}"));
            let turn = Turn {
                session: std::sync::Mutex::new(args.session_id.clone()),
                cancel: CancellationToken::new(),
                done: CancellationToken::new(),
            };
            let connection = crate::workspace_mcp::tests::fixture().await;
            let plan = connection.live_capabilities();
            let _access = connection
                .begin_turn(args.project_path.clone(), None)
                .unwrap();
            let mut acp = Acp::spawn(&fake, &path, Some(customizations.path())).unwrap();
            let mut session = None;
            let answer = async {
                if !expects_question {
                    return;
                }
                loop {
                    let questions = agent_questions::list_agent_questions(window.clone());
                    if let Some(question) = questions.into_iter().next() {
                        let question = serde_json::to_value(question).unwrap();
                        assert_eq!(question["permission"], true);
                        assert_eq!(question["answerByIndex"], true);
                        let labels: Vec<_> = question["options"].as_array().unwrap().iter()
                            .map(|o| o["label"].as_str().unwrap()).collect();
                        let answer = match tool {
                            "variants" => {
                                assert_eq!(labels, ["Here", "Inspect", "Here", "Decline", "Always for this project"]);
                                "2"
                            }
                            "single" => {
                                assert_eq!(labels, ["Cancel", "Proceed"]);
                                "0"
                            }
                            _ => {
                                assert_eq!(labels, ["Allow", "Deny"]);
                                "0"
                            }
                        };
                        agent_questions::answer_agent_question(
                            window.clone(),
                            question["requestId"].as_str().unwrap().into(),
                            "tab".into(),
                            "runtime".into(),
                            answer.into(),
                        )
                        .unwrap();
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            };
            let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
                tokio::join!(
                    run_turn(&mut acp, &window, &turn, &args, &operation, &plan, Some(&connection), &mut session),
                    answer
                )
            })
            .await
            .unwrap_or_else(|_| panic!("fake ACP did not finish for {draft}/{mode}/{tool}"));
            assert!(result.unwrap());
            assert_eq!(session.as_deref(), Some("same-session"));
            acp.shutdown().await.unwrap();
        }
        drop(customizations);
        assert!(!staged.exists());
    }

    #[test]
    fn errors_exclude_wire_details_and_permission_cancellation_denies() {
        let error = response(&json!({"error":{"code":-32000,"message":"Authentication required","data":{"opaque":"private"}}}), "session/new").unwrap_err();
        assert!(error.contains("Sign in"));
        assert!(!error.contains("private"));
        assert_eq!(
            reply(&json!({"id":7}), None)["result"]["outcome"]["outcome"],
            "cancelled"
        );
    }

    #[tokio::test]
    async fn compact_omits_session_rules_and_approval_requires_uninterrupted_access() -> Result<(), Box<dyn std::error::Error>> {
        use crate::workspace_mcp::tests::set_extension_enabled;
        let temp = tempfile::tempdir()?;
        let root = temp.path().to_str().unwrap();
        let service = crate::host::ServiceState::with_storage(
            temp.path().join("data"), temp.path().join("cache"),
            Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
        );
        let window = WindowContext { service: service.clone(), id: "test".into() };
        let off = WorkspaceCapabilities::resolve(&service, root);
        set_extension_enabled(&service, root, true).await;
        let plan = WorkspaceCapabilities::resolve(&service, root);
        let compact = operation_prompt(&plan, &Operation::Compact);
        let normal = operation_prompt(&plan, &Operation::Prompt("hello".into()));
        assert_eq!(compact, off.session_prompt(Provider::Antigravity));
        assert_ne!(compact, normal);
        for prompt in [compact, normal] {
            let staged = stage_customizations(&window, &prompt)?;
            assert_eq!(fs::read_to_string(staged.path().join(".agents/rules/catalex.md"))?,
                format!("---\ntrigger: always_on\n---\n{prompt}\n"));
        }
        let mcp = crate::workspace_mcp::tests::policy_fixture(&service, root);
        let _turn = mcp.begin_turn(root.into(), None)?;
        let server = crate::branding::NAMESPACE;
        let mut requests = Vec::new();
        for &tool_name in plan.tool_names().iter().filter(|name| !off.tool_names().contains(name)) {
            let legacy = json!({
                "toolCall": {
                    "toolCallId": "call-1",
                    "kind": "other",
                    "name": format!("mcp_{server}_{tool_name}"),
                },
                "options": [
                    { "optionId": "allow-1", "kind": "allow_once", "name": "Allow" },
                    { "optionId": "deny-1", "kind": "reject_once", "name": "Deny" }
                ]
            });
            let lazy = json!({
                "toolCall": {
                    "toolCallId": "call-2",
                    "kind": "execute",
                    "name": "call_mcp_tool",
                    "rawInput": { "ServerName": server, "ToolName": tool_name },
                },
                "options": [
                    { "optionId": "allow-1", "kind": "allow_once", "name": "Allow" },
                    { "optionId": "deny-1", "kind": "reject_once", "name": "Deny" }
                ]
            });
            requests.extend([legacy, lazy]);
        }
        assert!(!requests.is_empty());
        for request in &requests {
            assert_eq!(workspace_mcp_allow_once(request, Some(server), &off, Some(&mcp)), None);
            assert_eq!(workspace_mcp_allow_once(request, Some(server), &plan, Some(&mcp)), Some(&json!("allow-1")));
        }
        set_extension_enabled(&service, root, false).await;
        set_extension_enabled(&service, root, true).await;
        assert_eq!(mcp.live_capabilities().tool_names(), plan.tool_names());
        for request in &requests {
            assert_eq!(workspace_mcp_allow_once(request, Some(server), &plan, Some(&mcp)), None);
        }
        assert!(mcp.allows_live_auto_approval(&plan, "read_pdf"));
        Ok(())
    }
}
