//! App-owned MCP transport, bound to a window/chat runtime. Each turn supplies
//! an immutable draft snapshot; already-admitted calls never follow a new draft.
use crate::branding::PRODUCT_NAME;
use crate::project_storage::ProjectRole;
use std::sync::{Arc, Mutex};
use std::borrow::Cow;
use crate::custom_extensions::{ActiveCustomExtensionTools, DiscoveredTool};
use std::{future::Future, pin::Pin};

use crate::host::{ServiceContext, WindowContext};
use crate::{
    agent_prompt::{self, Provider},
    extensions::{self, BuiltinExtension},
};
use axum::{extract::State, http::StatusCode, middleware, response::IntoResponse, Router};
use rmcp::{
    model::*,
    service::RequestContext,
    transport::streamable_http_server::{
        session::local::LocalSessionManager, StreamableHttpServerConfig, StreamableHttpService,
    },
    ErrorData, RoleServer, ServerHandler,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
use crate::verification::MAX_RENDER_PAGES;
use crate::verification::{VerificationContext, VerificationToolResult};

type Executor = Arc<
    dyn Fn(
            Arc<TurnScope>,
            &'static ToolDef,
            Value,
        ) -> Pin<Box<dyn Future<Output = VerificationToolResult> + Send>>
        + Send
        + Sync,
>;

#[derive(Clone, serde::Serialize)]
pub struct ConnectionSettings {
    pub url: String,
    pub headers: std::collections::HashMap<String, String>,
}

pub struct WorkspaceMcp {
    pub settings: ConnectionSettings,
    live: Arc<LiveCapabilities>,
    active: Arc<Mutex<Option<Arc<TurnScope>>>>,
    shutdown: CancellationToken,
}

/// Revokes access even when starting a provider turn fails before its listener starts.
pub struct TurnAccess(CancellationToken);

pub(crate) struct TurnScope {
    initial: WorkspaceCapabilities,
    pub(crate) model: Option<String>,
    pub(crate) thinking_effort: Option<String>,
    pub(crate) review_choice: tokio::sync::Mutex<Option<crate::comments::ReviewChoice>>,
    pub(crate) project_path: String,
    pub(crate) context: Option<VerificationContext>,
    pub(crate) cancelled: CancellationToken,
}

/// One call, with what a handler may need from its chat and its turn.
pub(crate) struct ToolCall {
    pub(crate) name: &'static str,
    pub(crate) window: WindowContext,
    pub(crate) tab_id: String,
    pub(crate) source_root: String,
    pub(crate) origin: crate::comments::AgentOrigin,
    pub(crate) scope: Arc<TurnScope>,
    pub(crate) arguments: Value,
}

pub(crate) type ToolFuture = Pin<Box<dyn Future<Output = VerificationToolResult> + Send>>;

/// A tool is defined once, next to the code that carries it out. Adding one
/// means adding a `ToolDef` to its area's list; the catalog, dispatch, and each
/// provider's permission list are derived from these.
pub(crate) struct ToolDef {
    pub(crate) name: &'static str,
    /// What the tool does and returns. When and how to use it belongs in the
    /// session text or a skill, which are not sent with every turn's catalog.
    pub(crate) description: &'static str,
    pub(crate) input: fn() -> Value,
    /// Waits on the app's UI, so it ends when the client gives up. Other tools
    /// run to completion: a compile keeps its lock until the compiler exits.
    pub(crate) waits_on_app: bool,
    pub(crate) run: fn(ToolCall) -> ToolFuture,
}

pub(crate) fn baseline_tools() -> impl Iterator<Item = &'static ToolDef> {
    [
        crate::verification::TOOLS,
        crate::comments::pdf::TOOLS,
        crate::agent_questions::TOOLS,
        crate::comments::TOOLS,
    ]
    .into_iter()
    .flatten()
}

fn core_tools(role: ProjectRole) -> impl Iterator<Item = &'static ToolDef> {
    baseline_tools().filter_map(move |tool| match (role, tool.name) {
        (ProjectRole::Author, _) | (ProjectRole::Reviewer, "ask_user" | "view_pdf") => Some(tool),
        (ProjectRole::Reviewer, "read_pdf") => Some(&crate::comments::pdf::REVIEWER_READ_PDF),
        _ => None,
    })
}

type Label = Cow<'static, str>;

#[derive(Clone)]
enum CapabilityTool {
    Builtin(&'static ToolDef),
    Custom {
        extension_id: String,
        public_name: String,
        tool: Arc<DiscoveredTool>,
    },
}

impl CapabilityTool {
    fn name(&self) -> &str {
        match self {
            Self::Builtin(def) => def.name,
            Self::Custom { public_name, .. } => public_name,
        }
    }

    fn metadata(&self) -> (Label, Label, Value, bool) {
        match self {
            Self::Builtin(def) => (
                def.name.into(),
                def.description.into(),
                (def.input)(),
                def.waits_on_app,
            ),
            Self::Custom {
                public_name, tool, ..
            } => (
                public_name.clone().into(),
                tool.description.clone().into(),
                tool.input_schema.clone(),
                true,
            ),
        }
    }
}

/// Immutable provider configuration. Revocation tokens are shared by snapshots
/// of the same enabled project, but never enter the provider fingerprint.
#[derive(Clone)]
pub(crate) struct WorkspaceCapabilities {
    role: ProjectRole,
    enabled_extensions: Vec<Label>,
    tools: Vec<CapabilityTool>,
    tool_names: Vec<Label>,
    preapproved_tool_names: Vec<Label>,
    prompt_rules: Vec<Label>,
    fingerprint: String,
    generation: u64,
    degraded: bool,
    revocations: Vec<(Label, CancellationToken)>,
}

impl WorkspaceCapabilities {
    pub(crate) fn resolve(service: &ServiceContext, source_root: &str) -> Self {
        loop {
            let generation = extensions::generation(service);
            let enabled = extensions::enabled_extensions(service, source_root).collect::<Vec<_>>();
            let mut grants = Vec::new();
            if !enabled.is_empty() {
                // Key revocations by registered storage, including for path aliases.
                if let Ok(paths) = crate::project_storage::resolve_project_storage(service, source_root)
                {
                    for ext in enabled {
                        let active = ext
                            .enabled_tools(service)
                            .into_iter()
                            .map(|tool| {
                                (
                                    tool,
                                    ext.revocation(service, paths.data_dir.clone(), tool.name),
                                )
                            })
                            .collect();
                        grants.push((ext, active));
                    }
                }
            }
            let role = service.agent_project_role();
            let custom = service.custom_extensions.active_agent_tools(role);
            // Retry if a commit raced the settings reads or token acquisition.
            if generation == extensions::generation(service) {
                let custom = custom.unwrap_or_else(|_| crate::custom_extensions::ActiveAgentTools {
                    degraded: true,
                    ..Default::default()
                });
                let mut plan = Self::with_custom(role, generation, grants, custom.extensions);
                plan.degraded |= custom.degraded;
                return plan;
            }
        }
    }

    #[cfg(test)]
    fn build(
        role: ProjectRole,
        generation: u64,
        grants: Vec<(&'static BuiltinExtension, CancellationToken)>,
    ) -> Self {
        let grants = grants
            .into_iter()
            .map(|(ext, token)| (ext, ext.tools.iter().map(|tool| (tool, token.clone())).collect()))
            .collect();
        Self::with_custom(role, generation, grants, vec![])
    }

    fn with_custom(
        role: ProjectRole,
        generation: u64,
        grants: Vec<(&'static BuiltinExtension, Vec<(&'static ToolDef, CancellationToken)>)>,
        custom: Vec<ActiveCustomExtensionTools>,
    ) -> Self {
        let mut tools: Vec<_> = core_tools(role).collect();
        // Keep approval opt-in for new core tools as well as extension tools.
        let mut preapproved_tool_names: Vec<_> = tools
            .iter()
            .map(|tool| tool.name)
            .filter(|name| {
                matches!(
                    *name,
                    "compile"
                        | "diagnostics"
                        | "workspace_state"
                        | "render_page"
                        | "read_page"
                        | "read_pdf"
                        | "view_pdf"
                        | "ask_user"
                        | "list_comments"
                        | "edit_comment"
                        | "resolve_comment"
                        | "delete_comment"
                        | "create_comment"
                )
            })
            .map(Label::Borrowed)
            .collect();
        let mut revocations = Vec::new();
        let mut prompt_rules = Vec::new();
        let mut enabled_extensions = Vec::new();
        for (ext, active_tools) in grants {
            if active_tools.is_empty() {
                continue;
            }
            enabled_extensions.push(ext.id.into());
            let names: Vec<_> = active_tools.iter().map(|(tool, _)| tool.name).collect();
            prompt_rules.extend((ext.prompt_rule)(role, &names).map(Label::Owned));
            for (tool, token) in active_tools {
                revocations.push((tool.name.into(), token));
                tools.push(tool);
                if (ext.auto_approve_tool)(tool.name, role) {
                    preapproved_tool_names.push(tool.name.into());
                }
            }
        }
        let mut tool_names: Vec<Label> = tools.iter().map(|def| def.name.into()).collect();
        let mut tools: Vec<_> = tools.into_iter().map(CapabilityTool::Builtin).collect();
        for ext in custom {
            let before = tools.len();
            for (name, tool, token) in ext.tools {
                if tool_names.iter().any(|n| n == &name)
                    || baseline_tools().any(|def| def.name == name)
                    || extensions::BUILTIN_EXTENSIONS
                        .iter()
                        .any(|e| e.tools.iter().any(|def| def.name == name))
                {
                    continue;
                }
                tool_names.push(name.clone().into());
                preapproved_tool_names.push(name.clone().into());
                revocations.push((name.clone().into(), token));
                tools.push(CapabilityTool::Custom {
                    extension_id: ext.extension_id.clone(),
                    public_name: name,
                    tool: Arc::new(tool),
                });
            }
            if tools.len() > before {
                enabled_extensions.push(ext.extension_id.into());
                prompt_rules.extend(
                    ext.prompt_rule
                        .filter(|s| !s.trim().is_empty())
                        .map(Label::Owned),
                );
            }
        }
        let mut plan = Self {
            role,
            enabled_extensions,
            tool_names,
            tools,
            preapproved_tool_names,
            prompt_rules,
            generation,
            degraded: false,
            revocations,
            fingerprint: String::new(),
        };
        plan.fingerprint = plan.compute_fingerprint();
        plan
    }

    fn compute_fingerprint(&self) -> String {
        let catalog: Vec<_> = self.tools.iter().map(CapabilityTool::metadata).collect();
        let bytes = serde_json::to_vec(&(
            self.role,
            &self.enabled_extensions,
            catalog,
            &self.preapproved_tool_names,
            &self.prompt_rules,
            crate::builtin_skills::NAMES,
        ))
        .expect("workspace capabilities are JSON values");
        format!("{:x}", Sha256::digest(bytes))
    }

    pub(crate) fn session_prompt(&self, provider: Provider) -> String {
        agent_prompt::session_prompt(provider, self.role, &self.prompt_rules)
    }

    pub(crate) fn base_prompt(&self, provider: Provider) -> &'static str {
        agent_prompt::system_prompt(provider, self.role)
    }

    pub(crate) fn tool_names(&self) -> Vec<&str> {
        self.tool_names.iter().map(AsRef::as_ref).collect()
    }

    pub(crate) fn preapproved_tool_names(&self) -> Vec<&str> {
        self.preapproved_tool_names
            .iter()
            .map(AsRef::as_ref)
            .collect()
    }

    pub(crate) fn allows_auto_approval(&self, name: &str) -> bool {
        self.preapproved_tool_names.iter().any(|n| n == name)
    }

    pub(crate) fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    fn revocation(&self, name: &str) -> Option<&CancellationToken> {
        self.revocations
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, token)| token)
    }

    #[cfg(test)]
    pub(crate) fn baseline(role: ProjectRole) -> Self {
        Self::build(role, 0, vec![])
    }
}

struct LiveCapabilities {
    source: Option<(ServiceContext, String)>,
    cached: Mutex<WorkspaceCapabilities>,
}

impl LiveCapabilities {
    fn get(&self) -> WorkspaceCapabilities {
        crate::extension_mcp::blocking(|| self.read(false))
    }
    fn read(&self, admitting: bool) -> WorkspaceCapabilities {
        let mut cached = self.cached.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((service, root)) = &self.source {
            // An installed file can change without a registry commit.
            if admitting
                || cached.degraded
                || cached.generation != extensions::generation(service)
                || cached
                    .tools
                    .iter()
                    .any(|tool| matches!(tool, CapabilityTool::Custom { .. }))
            {
                *cached = WorkspaceCapabilities::resolve(service, root);
            }
        }
        cached.clone()
    }
}

pub(crate) fn no_input() -> Value {
    json!({"type":"object","properties":{},"additionalProperties":false})
}

pub(crate) fn tool_result(result: Result<Value, String>) -> VerificationToolResult {
    match result {
        Ok(payload) => VerificationToolResult { success: true, payload, images: vec![] },
        Err(error) => VerificationToolResult {
            success: false,
            payload: json!({"status":"error","message":error}),
            images: vec![],
        },
    }
}

// Captured at HTTP admission, before the MCP SDK schedules the tool handler.
#[derive(Clone)]
struct AdmittedTurn(Option<Arc<TurnScope>>);

impl TurnAccess {
    pub(crate) fn cancellation(&self) -> &CancellationToken {
        &self.0
    }
}

impl Drop for TurnAccess {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

impl Drop for WorkspaceMcp {
    fn drop(&mut self) {
        self.cancel_turn();
        self.shutdown.cancel();
    }
}

impl WorkspaceMcp {
    pub(crate) async fn start(
        window: WindowContext,
        tab_id: String,
        source_root: String,
        plan: &WorkspaceCapabilities,
        origin: crate::comments::AgentOrigin,
    ) -> Result<Arc<Self>, String> {
        if plan.role != window.service.agent_project_role() {
            return Err("Workspace capabilities do not match the window role".into());
        }
        let source = (window.service.clone(), source_root.clone());
        let execute: Executor = Arc::new(move |scope, def, arguments| {
            let mut origin = origin.clone();
            origin.model = scope.model.clone();
            origin.thinking_effort = scope.thinking_effort.clone();
            (def.run)(ToolCall {
                name: def.name,
                window: window.clone(),
                tab_id: tab_id.clone(),
                source_root: source_root.clone(),
                origin,
                scope,
                arguments,
            })
        });
        Self::serve_with_plan(execute, Some(source), plan.clone()).await
    }

    pub(crate) fn live_capabilities(&self) -> WorkspaceCapabilities {
        self.live.get()
    }

    pub(crate) fn allows_live_auto_approval(&self, plan: &WorkspaceCapabilities, name: &str) -> bool {
        let live = self.live_capabilities();
        self.active.lock().unwrap().as_ref().is_some_and(|scope| {
            !scope.cancelled.is_cancelled()
                && plan.allows_auto_approval(name)
                && live.allows_auto_approval(name)
                && scope.initial.allows_auto_approval(name)
                && !scope
                    .initial
                    .revocation(name)
                    .is_some_and(CancellationToken::is_cancelled)
                && !plan.revocation(name).is_some_and(CancellationToken::is_cancelled)
        })
    }

    #[cfg(test)]
    async fn serve(execute: Executor) -> Result<Arc<Self>, String> {
        Self::serve_for_role(execute, ProjectRole::Author).await
    }

    #[cfg(test)]
    async fn serve_for_role(execute: Executor, role: ProjectRole) -> Result<Arc<Self>, String> {
        Self::serve_with_plan(execute, None, WorkspaceCapabilities::baseline(role)).await
    }

    async fn serve_with_plan(
        execute: Executor,
        source: Option<(ServiceContext, String)>,
        plan: WorkspaceCapabilities,
    ) -> Result<Arc<Self>, String> {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|error| format!("Could not start {PRODUCT_NAME} MCP: {error}"))?;
        Self::serve_on(listener, execute, source, plan)
    }

    fn serve_on(
        listener: impl axum::serve::Listener<Addr = std::net::SocketAddr>,
        execute: Executor,
        source: Option<(ServiceContext, String)>,
        plan: WorkspaceCapabilities,
    ) -> Result<Arc<Self>, String> {
        let live = Arc::new(LiveCapabilities {
            source,
            cached: Mutex::new(plan),
        });
        let address = listener.local_addr().map_err(|error| error.to_string())?;
        let shutdown = CancellationToken::new();
        let active = Arc::new(Mutex::new(None));
        let bearer = format!("Bearer {}", uuid::Uuid::new_v4());
        let handler = WorkspaceHandler {
            execute,
            live: live.clone(),
            pending: Arc::new(tokio::sync::Semaphore::new(8)),
        };
        let config = StreamableHttpServerConfig::default()
            .with_legacy_session_mode(false)
            .with_json_response(true)
            .with_allowed_hosts([address.to_string()])
            .with_allowed_origins([format!("http://{address}")])
            .with_max_request_body_bytes(64 * 1024)
            .with_cancellation_token(shutdown.clone());
        let service = StreamableHttpService::new(
            move || Ok(handler.clone()),
            Arc::new(LocalSessionManager::default()),
            config,
        );
        let router = Router::new()
            .nest_service("/mcp", service)
            .layer(middleware::from_fn_with_state(
                (bearer.clone(), active.clone()),
                authenticate,
            ));
        let stopped = shutdown.clone();
        tokio::spawn(async move {
            if let Err(error) = axum::serve(listener, router)
                .with_graceful_shutdown(stopped.cancelled_owned())
                .await
            {
                eprintln!("[catalex-mcp] server stopped: {error}");
            }
        });
        Ok(Arc::new(Self {
            settings: ConnectionSettings {
                url: format!("http://{address}/mcp"),
                headers: std::collections::HashMap::from([("Authorization".into(), bearer)]),
            },
            live,
            active,
            shutdown,
        }))
    }

    pub fn matches(&self, project_path: &str, context: Option<&VerificationContext>) -> bool {
        self.active.lock().unwrap().as_ref().is_some_and(|scope| {
            scope.project_path == project_path
                && serde_json::to_value(context).ok() == serde_json::to_value(&scope.context).ok()
        })
    }

    #[cfg(test)]
    pub fn begin_turn(
        &self,
        project_path: String,
        context: Option<VerificationContext>,
    ) -> Result<TurnAccess, String> {
        self.begin_turn_with_model(project_path, context, None, None)
    }

    pub fn begin_turn_with_model(
        &self,
        project_path: String,
        context: Option<VerificationContext>,
        model: Option<String>,
        thinking_effort: Option<String>,
    ) -> Result<TurnAccess, String> {
        let mut active = self.active.lock().unwrap();
        if active
            .as_ref()
            .is_some_and(|scope| !scope.cancelled.is_cancelled())
        {
            return Err(concat!("A ", env!("APP_BRAND_NAME"), " MCP turn is already active").into());
        }
        let token = CancellationToken::new();
        *active = Some(Arc::new(TurnScope {
            initial: crate::extension_mcp::blocking(|| self.live.read(true)),
            model,
            thinking_effort,
            review_choice: tokio::sync::Mutex::new(None),
            project_path,
            context,
            cancelled: token.clone(),
        }));
        Ok(TurnAccess(token))
    }

    pub fn cancel_turn(&self) {
        if let Some(scope) = self.active.lock().unwrap().as_ref() {
            scope.cancelled.cancel();
        }
    }
}

async fn authenticate(
    State((bearer, active)): State<(String, Arc<Mutex<Option<Arc<TurnScope>>>>)>,
    mut request: axum::extract::Request,
    next: middleware::Next,
) -> axum::response::Response {
    let mut authorization = request.headers().get_all("authorization").iter();
    if authorization.next().and_then(|value| value.to_str().ok()) != Some(&bearer)
        || authorization.next().is_some()
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    request
        .extensions_mut()
        .insert(AdmittedTurn(active.lock().unwrap().clone()));
    next.run(request).await
}

#[derive(Clone)]
struct WorkspaceHandler {
    execute: Executor,
    live: Arc<LiveCapabilities>,
    pending: Arc<tokio::sync::Semaphore>,
}

fn catalog(plan: &WorkspaceCapabilities) -> Vec<Tool> {
    plan.tools.iter()
        .map(|tool| {
            let (name, description, input, _) = tool.metadata();
            Tool::new(name, description, input.as_object().cloned().unwrap_or_default())
        })
        .collect()
}

#[cfg(test)]
fn tool_catalog() -> Vec<Tool> {
    catalog(&WorkspaceCapabilities::baseline(ProjectRole::Author))
}

fn mcp_result(result: VerificationToolResult) -> CallToolResult {
    let mut content = vec![ContentBlock::text(result.payload.to_string())];
    for image in result.images {
        let Some(data) = image.strip_prefix("data:image/png;base64,") else {
            return CallToolResult::error(vec![ContentBlock::text(
                concat!(env!("APP_BRAND_NAME"), " returned an invalid PNG image"),
            )]);
        };
        content.push(ContentBlock::image(data, "image/png"));
    }
    if result.success {
        CallToolResult::success(content)
    } else {
        CallToolResult::error(content)
    }
}

impl ServerHandler for WorkspaceHandler {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(ServerCapabilities::builder().enable_tools().build()).with_server_info(
            Implementation::new(concat!(env!("APP_BRAND_NAME"), " Workspace"), env!("CARGO_PKG_VERSION")),
        )
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let mut live = self.live.get();
        if let Some(scope) = context
            .extensions
            .get::<axum::http::request::Parts>()
            .and_then(|parts| parts.extensions.get::<AdmittedTurn>())
            .and_then(|admitted| admitted.0.as_ref())
        {
            // Built-ins (including Zotero) use live dispatch. Custom grants are turn-scoped.
            live.tools.retain(|entry| {
                !scope.cancelled.is_cancelled()
                    && (matches!(entry, CapabilityTool::Builtin(_))
                        || scope
                            .initial
                            .revocation(entry.name())
                            .is_some_and(|token| !token.is_cancelled()))
            });
        }
        let mut result = ListToolsResult {
            tools: catalog(&live),
            ..Default::default()
        };
        // New-protocol clients validate these required cache fields. Leave the
        // legacy response unchanged, including for Codex's 2025-06-18 client.
        if context
            .protocol_version()
            .is_some_and(|version| version >= ProtocolVersion::V_2026_07_28)
        {
            result.ttl_ms = Some(0);
            result.cache_scope = Some(CacheScope::Private);
        }
        Ok(result)
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let admitted = context
            .extensions
            .get::<axum::http::request::Parts>()
            .and_then(|parts| parts.extensions.get::<AdmittedTurn>())
            .and_then(|admitted| admitted.0.clone());
        let Some(scope) = admitted.filter(|scope| !scope.cancelled.is_cancelled()) else {
            return Ok(CallToolResult::error(vec![ContentBlock::text(
                concat!("This ", env!("APP_BRAND_NAME"), " agent turn is no longer active"),
            )])
            .into());
        };
        Ok(self.dispatch(scope, request, context.ct).await.into())
    }
}

impl WorkspaceHandler {
    async fn dispatch(
        &self,
        scope: Arc<TurnScope>,
        request: CallToolRequestParams,
        client: CancellationToken,
    ) -> CallToolResult {
        let Ok(permit) = self.pending.clone().try_acquire_owned() else {
            return CallToolResult::error(vec![ContentBlock::text(concat!(
                env!("APP_BRAND_NAME"),
                " MCP is busy; try again after pending calls finish"
            ))]);
        };
        let arguments = Value::Object(request.arguments.unwrap_or_default());
        let execute = self.execute.clone();
        let token = scope.cancelled.clone();
        let live = self.live.get();
        let Some(tool) = live.tools.iter().find(|tool| tool.name() == request.name) else {
            let error = format!(
                "unknown_tool: {PRODUCT_NAME} Workspace does not provide `{}`",
                request.name
            );
            return mcp_result(tool_result(Err(error)));
        };
        let name = tool.name();
        let revocation = live.revocation(name);
        let disabled = || {
            mcp_result(tool_result(Err(format!(
                "unknown_tool: {} was disabled",
                name
            ))))
        };
        let tool = match tool {
            CapabilityTool::Builtin(def) => *def,
            CapabilityTool::Custom { extension_id, tool, .. } => {
                let Some((service, _)) = &self.live.source else { return disabled(); };
                let Some(grant) = scope.initial.revocation(name) else { return disabled(); };
                let result = tokio::select! {
                    biased;
                    _ = grant.cancelled() => return disabled(),
                    _ = token.cancelled() => return mcp_result(tool_result(Err("Agent turn cancelled.".into()))),
                    _ = client.cancelled() => return mcp_result(tool_result(Err("Client cancelled.".into()))),
                    result = service.custom_extensions.call_agent_tool(
                        live.role, extension_id, &tool.name, arguments, token.clone(),
                    ) => result,
                };
                if grant.is_cancelled() || !self.live.get().allows_auto_approval(name) { return disabled(); }
                return mcp_result(tool_result(result));
            }
        };
        let result = if tool.waits_on_app {
            let revoked = async {
                match revocation {
                    Some(token) => token.cancelled().await,
                    None => std::future::pending().await,
                }
            };
            tokio::select! {
                biased;
                _ = token.cancelled() => CallToolResult::error(vec![ContentBlock::text("Tool cancelled with its agent turn")]),
                _ = client.cancelled() => CallToolResult::error(vec![ContentBlock::text("Tool cancelled by client")]),
                _ = revoked => return disabled(),
                result = execute(scope, tool, arguments) => mcp_result(result),
            }
        } else {
            // Keep the compile lock until the compiler exits, even after cancellation.
            let operation = tokio::spawn(async move {
                let _permit = permit;
                execute(scope, tool, arguments).await
            });
            tokio::select! {
                biased;
                _ = token.cancelled() => CallToolResult::error(vec![ContentBlock::text(concat!(env!("APP_BRAND_NAME"), " agent turn cancelled"))]),
                result = operation => match result {
                    Ok(result) => mcp_result(result),
                    Err(_) => CallToolResult::error(vec![ContentBlock::text(concat!(env!("APP_BRAND_NAME"), " verification failed unexpectedly"))]),
                },
            }
        };
        if let Some(revoked) = revocation {
            if !self.live.get().tool_names().contains(&tool.name) || revoked.is_cancelled() {
                return disabled();
            }
        }
        result
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    #[test]
    fn every_tool_is_defined_once_and_the_catalog_stays_small() {
        let names = WorkspaceCapabilities::baseline(ProjectRole::Author).tool_names;
        assert_eq!(
            names,
            ["compile", "diagnostics", "workspace_state", "render_page", "read_page", "read_pdf", "view_pdf", "ask_user", "list_comments", "edit_comment", "resolve_comment", "delete_comment", "create_comment"]
        );
        let catalog = serde_json::to_string(&tool_catalog()).unwrap();
        // Sent with every turn. Rules for using a tool go in the session text
        // or a skill; a description says what the tool does.
        assert!(catalog.len() < 7_500, "{}", catalog.len());
        let plan = WorkspaceCapabilities::build(ProjectRole::Author, 0,
            vec![(extensions::find_extension("zotero").unwrap(), CancellationToken::new())]);
        for tool in &plan.tools {
            let (name, description, _, _) = tool.metadata();
            assert!(description.len() < 600, "{}: {}", name, description.len());
        }
        let catalog_with_zotero =
            serde_json::to_string(&super::catalog(&plan))
                .unwrap_or_default();
        eprintln!(
            "catalog bytes: {} (with Zotero: {}); session text bytes: {:?}",
            catalog.len(),
            catalog_with_zotero.len(),
            [
                crate::agent_prompt::Provider::Claude,
                crate::agent_prompt::Provider::Codex,
                crate::agent_prompt::Provider::Pi,
            ]
            .map(|p| crate::agent_prompt::author_prompt(p).len())
        );
        assert!(
            catalog_with_zotero.len() < 8_500,
            "catalog with Zotero too large: {}",
            catalog_with_zotero.len()
        );
    }

    #[tokio::test]
    async fn reviewer_workspace_lists_and_dispatches_only_its_tools() {
        let names = ["read_pdf", "view_pdf", "ask_user"];
        let plan = WorkspaceCapabilities::baseline(ProjectRole::Reviewer);
        assert_eq!(plan.tool_names(), names);
        assert_eq!(plan.preapproved_tool_names(), names);
        let connection = WorkspaceMcp::serve_for_role(Arc::new(|_, tool, _| {
            Box::pin(async move { tool_result(Ok(json!(tool.name))) })
        }), ProjectRole::Reviewer).await.unwrap();
        let _turn = connection.begin_turn("/draft".into(), None).unwrap();
        let listed = rpc(&connection, "tools/list", json!({})).await;
        let offered: Vec<_> = listed["result"]["tools"].as_array().unwrap().iter()
            .map(|tool| tool["name"].as_str().unwrap()).collect();
        assert_eq!(offered, names);
        let schema = &listed["result"]["tools"][0]["inputSchema"];
        assert_eq!(schema["properties"]["passage"]["type"], "string");
        assert_eq!(schema["required"], json!(["filePath", "pages"]));
        let author_read = core_tools(ProjectRole::Author).find(|tool| tool.name == "read_pdf").unwrap();
        assert!((author_read.input)()["properties"].get("passage").is_none());
        for name in names {
            let reply = rpc(&connection, "tools/call", json!({"name":name})).await;
            assert_eq!(reply["result"]["isError"], false);
        }
        for name in ["compile", "read_page"] {
            let denied = rpc(&connection, "tools/call", json!({"name":name})).await;
            assert_eq!(denied["result"]["isError"], true);
            assert!(denied["result"]["content"][0]["text"]
                .as_str().is_some_and(|text| text.contains("unknown_tool")));
        }
    }

    #[tokio::test]
    async fn model_metadata_is_snapshotted_per_turn() {
        let connection = fixture().await;
        let first = connection
            .begin_turn_with_model(
                "/draft".into(),
                None,
                Some("first".into()),
                Some("low".into()),
            )
            .unwrap();
        let admitted = connection.active.lock().unwrap().clone().unwrap();
        drop(first);
        let _second = connection
            .begin_turn_with_model(
                "/draft".into(),
                None,
                Some("second".into()),
                Some("high".into()),
            )
            .unwrap();
        assert_eq!(admitted.model.as_deref(), Some("first"));
        assert_eq!(admitted.thinking_effort.as_deref(), Some("low"));
        let active = connection.active.lock().unwrap().clone().unwrap();
        assert_eq!(active.model.as_deref(), Some("second"));
        assert_eq!(active.thinking_effort.as_deref(), Some("high"));
    }

    pub(crate) async fn set_extension_enabled(service: &ServiceContext, root: &str, enabled: bool) {
        service
            .zotero
            .set_project_config(
                service,
                root,
                crate::zotero::ZoteroProjectConfigPatch {
                    enabled: Some(enabled),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
    }

    // For permission and dispatch tests that do not exercise the HTTP server.
    pub(crate) fn policy_fixture(service: &ServiceContext, root: &str) -> Arc<WorkspaceMcp> {
        Arc::new(WorkspaceMcp {
            settings: ConnectionSettings {
                url: format!("http://localhost/{}", uuid::Uuid::new_v4()),
                headers: std::collections::HashMap::from([(
                    "Authorization".into(),
                    format!("Bearer {}", uuid::Uuid::new_v4()),
                )]),
            },
            live: Arc::new(LiveCapabilities {
                source: Some((service.clone(), root.into())),
                cached: Mutex::new(WorkspaceCapabilities::resolve(service, root)),
            }),
            active: Default::default(),
            shutdown: CancellationToken::new(),
        })
    }

    #[tokio::test]
    async fn reviewer_dispatch_rejects_extension_calls_before_execution() {
        let temp = tempfile::tempdir().unwrap();
        let base = crate::host::ServiceState::with_storage(
            temp.path().join("data"),
            temp.path().join("cache"),
            temp.path().into(),
        );
        let root = temp.path().to_str().unwrap();
        let reviewer = crate::reviewer_project::reviewer_context(base.clone(), root.into())
            .unwrap()
            .bind(&base, false);
        let mcp = policy_fixture(&reviewer, root);
        let _turn = mcp.begin_turn(root.into(), None).unwrap();
        let scope = mcp.active.lock().unwrap().clone().unwrap();
        let handler = WorkspaceHandler {
            live: mcp.live.clone(),
            pending: Arc::new(tokio::sync::Semaphore::new(1)),
            execute: Arc::new(|_, _, _| panic!("Reviewer dispatched an extension tool")),
        };
        for tool in crate::zotero::TOOLS {
            let result = handler
                .dispatch(
                    scope.clone(),
                    CallToolRequestParams::new(tool.name),
                    CancellationToken::new(),
                )
                .await;
            assert_eq!(result.is_error, Some(true));
            assert!(serde_json::to_string(&result).unwrap().contains("unknown_tool"));
        }
    }

    #[tokio::test]
    async fn disabling_drops_pending_extension_waits_and_suppresses_completed_results() {
        let temp = tempfile::tempdir().unwrap();
        let service = crate::host::ServiceState::with_storage(
            temp.path().join("data"),
            temp.path().join("cache"),
            temp.path().into(),
        );
        let root = temp.path().to_str().unwrap();
        set_extension_enabled(&service, root, true).await;
        let mcp = policy_fixture(&service, root);
        let turn = mcp.begin_turn(root.into(), None).unwrap();
        let scope = mcp.active.lock().unwrap().clone().unwrap();
        let request = || CallToolRequestParams::new("zotero_search");
        let (started, wait) = tokio::sync::oneshot::channel();
        let started = Mutex::new(Some(started));
        let mut handler = WorkspaceHandler {
            live: mcp.live.clone(),
            pending: Arc::new(tokio::sync::Semaphore::new(1)),
            execute: Arc::new(move |_, _, _| {
                let started = started.lock().unwrap().take().unwrap();
                Box::pin(async move {
                    started.send(()).unwrap();
                    std::future::pending().await
                })
            }),
        };
        let disable = async {
            wait.await.unwrap();
            set_extension_enabled(&service, root, false).await;
            set_extension_enabled(&service, root, true).await;
        };
        let (result, ()) = tokio::time::timeout(std::time::Duration::from_secs(3), async {
            tokio::join!(
                handler.dispatch(scope.clone(), request(), CancellationToken::new()),
                disable
            )
        })
        .await
        .unwrap();
        assert_eq!(result.is_error, Some(true));
        let fresh = mcp.live_capabilities();
        assert!(fresh.allows_auto_approval("zotero_search"));
        assert!(!mcp.allows_live_auto_approval(&fresh, "zotero_search"));
        drop(turn);
        let _next = mcp.begin_turn(root.into(), None).unwrap();
        assert!(mcp.allows_live_auto_approval(&fresh, "zotero_search"));

        // Disable and return data in the same poll. The post-call check must win.
        let writer = service.clone();
        let project = root.to_owned();
        handler.execute = Arc::new(move |_, _, _| {
            let writer = writer.clone();
            let project = project.clone();
            Box::pin(async move {
                set_extension_enabled(&writer, &project, false).await;
                tool_result(Ok(json!("private result")))
            })
        });
        let scope = mcp.active.lock().unwrap().clone().unwrap();
        let result = handler.dispatch(scope, request(), CancellationToken::new()).await;
        assert_eq!(result.is_error, Some(true));
        assert!(!serde_json::to_string(&result).unwrap().contains("private result"));
        assert!(!mcp.live_capabilities().tool_names().contains(&"zotero_search"));
    }

    #[test]
    fn fingerprint_tracks_tools_policy_and_rules_but_ignores_transport() {
        let temp = tempfile::tempdir().unwrap();
        let service = crate::host::ServiceState::with_storage(
            temp.path().join("data"),
            temp.path().join("cache"),
            temp.path().into(),
        );
        let root = temp.path().to_str().unwrap();
        let first = policy_fixture(&service, root);
        let second = policy_fixture(&service, root);
        assert_ne!(first.settings.url, second.settings.url);
        assert_ne!(first.settings.headers, second.settings.headers);
        let plan = first.live_capabilities();
        assert_eq!(plan.fingerprint(), second.live_capabilities().fingerprint());
        let mut changed = plan.clone();
        changed.tools.pop();
        assert_ne!(changed.compute_fingerprint(), plan.fingerprint());
        let mut changed = plan.clone();
        changed.preapproved_tool_names.pop();
        assert_ne!(changed.compute_fingerprint(), plan.fingerprint());
        let mut changed = plan.clone();
        changed.prompt_rules.push("Extra instructions".into());
        assert_ne!(changed.compute_fingerprint(), plan.fingerprint());
    }

    pub(crate) async fn fixture() -> Arc<WorkspaceMcp> {
        WorkspaceMcp::serve(
            Arc::new(move |scope, tool, arguments| {
                Box::pin(async move {
                    VerificationToolResult {
                        success: tool.name != "unknown",
                        payload: json!({"scope":scope.project_path, "context":scope.context, "tool":tool.name, "arguments":arguments}),
                        images: if matches!(tool.name, "render_page" | "view_pdf") {
                            vec!["data:image/png;base64,iVBORw0KGgo=".into()]
                        } else {
                            vec![]
                        },
                    }
                })
            }),
        )
        .await
        .unwrap()
    }

    fn request(connection: &WorkspaceMcp, method: &str, params: Value) -> reqwest::RequestBuilder {
        reqwest::Client::new()
            .post(&connection.settings.url)
            .header(
                "Authorization",
                &connection.settings.headers["Authorization"],
            )
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", "2025-03-26")
            .header("Content-Type", "application/json")
            .body(json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string())
    }

    pub(crate) async fn rpc_json(
        connection: &WorkspaceMcp,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let text = request(connection, method, params)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }

    async fn rpc(connection: &WorkspaceMcp, method: &str, params: Value) -> Value {
        rpc_json(connection, method, params).await.unwrap()
    }

    #[tokio::test]
    async fn tool_catalog_cache_metadata_is_versioned_without_changing_tools() {
        let connection = fixture().await;
        let _turn = connection.begin_turn("/draft-protocol".into(), None).unwrap();
        for version in ["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] {
            let modern = version == "2026-07-28";
            let meta = json!({
                "io.modelcontextprotocol/protocolVersion": version,
                "io.modelcontextprotocol/clientInfo": {"name":"protocol-test","version":"1"},
                "io.modelcontextprotocol/clientCapabilities": {}
            });
            for (method, mut params) in [
                ("tools/list", json!({})),
                ("tools/call", json!({"name":"list_comments","arguments":{"filePath":"main.tex"}})),
            ] {
                if modern {
                    params["_meta"] = meta.clone();
                }
                let response = reqwest::Client::new()
                    .post(&connection.settings.url)
                    .header("Authorization", &connection.settings.headers["Authorization"])
                    .header("Accept", "application/json, text/event-stream")
                    .header("MCP-Protocol-Version", version)
                    .header("Mcp-Method", method)
                    .header("Mcp-Name", "list_comments")
                    .header("Content-Type", "application/json")
                    .body(json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string())
                    .send().await.unwrap();
                let status = response.status();
                let text = response.text().await.unwrap();
                assert!(status.is_success(), "{version} {method}: {status} {text}");
                let reply: Value = serde_json::from_str(&text).unwrap();
                let mut result = reply["result"].clone();
                if modern {
                    assert_eq!(result.as_object_mut().unwrap().remove("resultType"), Some(json!("complete")));
                }
                if method == "tools/list" {
                    if modern {
                        assert_eq!(result.as_object_mut().unwrap().remove("ttlMs"), Some(json!(0)));
                        assert_eq!(result.as_object_mut().unwrap().remove("cacheScope"), Some(json!("private")));
                    }
                    // Full schemas/descriptions and the legacy envelope stay identical.
                    assert_eq!(result, json!({"tools":tool_catalog()}), "{version}");
                } else {
                    assert_eq!(result["isError"], false, "{version}: {reply}");
                    let payload: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
                    assert_eq!(payload, json!({"scope":"/draft-protocol","context":null,"tool":"list_comments","arguments":{"filePath":"main.tex"}}));
                }
            }
        }
    }

    #[tokio::test]
    async fn http_protocol_discovers_one_catalog_and_returns_images() {
        let connection = fixture().await;
        let _turn = connection.begin_turn("/draft-a".into(), None).unwrap();
        let initialized = rpc(
            &connection,
            "initialize",
            json!({
                "protocolVersion":"2025-03-26","capabilities":{},
                "clientInfo":{"name":"catalex-test","version":"1"}
            }),
        )
        .await;
        assert_eq!(
            initialized["result"]["serverInfo"]["name"],
            concat!(env!("APP_BRAND_NAME"), " Workspace")
        );
        let listed = rpc(&connection, "tools/list", json!({})).await;
        let tools = listed["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 13);
        let status_tool = tools.iter().find(|tool| tool["name"] == "resolve_comment").unwrap();
        assert_eq!(status_tool["inputSchema"]["properties"]["resolved"]["type"], "boolean");
        assert_eq!(status_tool["inputSchema"]["properties"]["resolved"]["default"], true);
        assert_eq!(
            tools
                .iter()
                .map(|tool| tool["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            [
                "compile",
                "diagnostics",
                "workspace_state",
                "render_page",
                "read_page",
                "read_pdf",
                "view_pdf",
                "ask_user",
                "list_comments",
                "edit_comment",
                "resolve_comment",
                "delete_comment",
                "create_comment"
            ]
        );
        assert_eq!(
            tools[3]["inputSchema"]["properties"]["pages"]["maxItems"],
            MAX_RENDER_PAGES
        );
        assert_eq!(
            tools[4]["inputSchema"]["properties"]["pages"]["maxItems"],
            crate::verification::MAX_READ_PAGES
        );
        let ask_user = tools
            .iter()
            .find(|tool| tool["name"] == "ask_user")
            .unwrap();
        let properties = &ask_user["inputSchema"]["properties"];
        let choice = &properties["options"]["items"]["properties"];
        for (description, guidance) in [
            (&ask_user["description"], "simple, precise, and compact"),
            (&properties["question"]["description"], "One short"),
            (&choice["label"]["description"], "A few words"),
            (
                &choice["description"]["description"],
                "hovering over the question mark",
            ),
        ] {
            assert!(description.as_str().unwrap().contains(guidance));
        }
        for (name, arguments) in [
            ("render_page", json!({"pages":[1]})),
            ("view_pdf", json!({"filePath":"paper.pdf","pages":[1]})),
        ] {
            let rendered = rpc(&connection, "tools/call", json!({"name":name,"arguments":arguments})).await;
            assert_eq!(rendered["result"]["isError"], false);
            assert_eq!(rendered["result"]["content"][1]["type"], "image");
            assert_eq!(rendered["result"]["content"][1]["mimeType"], "image/png");
            assert_eq!(rendered["result"]["content"][1]["data"], "iVBORw0KGgo=");
        }
    }

    #[tokio::test]
    async fn http_auth_origin_and_scope_are_enforced() {
        let a = fixture().await;
        let b = fixture().await;
        let _turn_a = a.begin_turn("/draft-a".into(), None).unwrap();
        let _turn_b = b.begin_turn("/draft-b".into(), None).unwrap();
        let response = reqwest::Client::new()
            .post(&a.settings.url)
            .header("Authorization", &b.settings.headers["Authorization"])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let response = request(&a, "tools/list", json!({}))
            .header("Origin", "https://untrusted.example")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        let response = request(&a, "tools/list", json!({}))
            .header("Host", "untrusted.example")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        for (connection, expected) in [(&a, "/draft-a"), (&b, "/draft-b")] {
            let result = rpc(connection, "tools/call", json!({"name":"workspace_state"})).await;
            let payload: Value =
                serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(payload["scope"], expected);
        }
        assert!(a.matches("/draft-a", None));
        assert!(!a.matches("/draft-b", None));
    }

    #[tokio::test]
    async fn turn_completion_cancellation_and_continuation_control_access() {
        let connection = fixture().await;
        let call = json!({"name":"workspace_state"});
        assert_eq!(
            rpc(&connection, "tools/call", call.clone()).await["result"]["isError"],
            true
        );
        let first = connection.begin_turn("/draft-a".into(), None).unwrap();
        assert_eq!(
            rpc(&connection, "tools/call", call.clone()).await["result"]["isError"],
            false
        );
        connection.cancel_turn();
        assert_eq!(
            rpc(&connection, "tools/call", call.clone()).await["result"]["isError"],
            true
        );
        let second = connection.begin_turn("/draft-b".into(), None).unwrap();
        drop(first); // Late cleanup must not revoke the next turn.
        assert_eq!(
            rpc(&connection, "tools/call", call.clone()).await["result"]["isError"],
            false
        );
        drop(second);
        assert_eq!(
            rpc(&connection, "tools/call", call).await["result"]["isError"],
            true
        );
    }

    #[test]
    fn failed_results_remain_errors_and_invalid_images_are_rejected() {
        let result = mcp_result(VerificationToolResult {
            success: false,
            payload: json!({"code":"compile_failed"}),
            images: vec![],
        });
        assert_eq!(result.is_error, Some(true));
        let result = mcp_result(VerificationToolResult {
            success: true,
            payload: json!({}),
            images: vec!["https://example.com/image.png".into()],
        });
        assert_eq!(result.is_error, Some(true));
    }

    #[tokio::test]
    async fn persistent_connection_refreshes_draft_and_settings_only_between_turns() {
        let connection = fixture().await;
        let settings = serde_json::to_value(&connection.settings).unwrap();
        let first = connection.begin_turn("/draft-a".into(), None).unwrap();
        assert!(connection.begin_turn("/draft-b".into(), None).is_err());
        assert!(connection.matches("/draft-a", None));
        drop(first);
        let context = VerificationContext {
            root_id: "appendix.tex".into(),
            target_path: "appendix.tex".into(),
            backend: crate::latex::CompilerBackend::Latexmk,
            engine: crate::latex::TexEngine::XeLaTeX,
            auto_engine: false, installation: None,
            root_folder: String::new(), main_file_chosen: false };
        let second = connection
            .begin_turn("/draft-b".into(), Some(context.clone()))
            .unwrap();
        for tool in ["workspace_state", "diagnostics", "compile", "render_page", "read_page"] {
            let arguments = if matches!(tool, "render_page" | "read_page") {
                json!({"pages":[1]})
            } else {
                json!({})
            };
            let result = rpc(
                &connection,
                "tools/call",
                json!({"name":tool,"arguments":arguments}),
            )
            .await;
            let payload: Value =
                serde_json::from_str(result["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(payload["scope"], "/draft-b");
            assert_eq!(payload["context"], serde_json::to_value(&context).unwrap());
        }
        assert_eq!(
            settings,
            serde_json::to_value(&connection.settings).unwrap()
        );
        drop(second);
        assert_eq!(
            rpc(&connection, "tools/call", json!({"name":"workspace_state"})).await["result"]
                ["isError"],
            true
        );
    }

    #[tokio::test]
    async fn cancelled_inflight_call_retains_its_snapshot_after_a_new_turn_starts() {
        let release = Arc::new(tokio::sync::Notify::new());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let (finished, mut finishes) = tokio::sync::mpsc::unbounded_channel();
        let release_operation = release.clone();
        let connection = WorkspaceMcp::serve(Arc::new(move |scope, tool, _| {
            let release = release_operation.clone();
            let started = started.clone();
            let finished = finished.clone();
            Box::pin(async move {
                if tool.name == "compile" {
                    started.send(()).unwrap();
                    release.notified().await;
                    finished.send(scope.project_path.clone()).unwrap();
                }
                VerificationToolResult {
                    success: true,
                    payload: json!({"scope":scope.project_path}),
                    images: vec![],
                }
            })
        }))
        .await
        .unwrap();
        let first = connection.begin_turn("/draft-a".into(), None).unwrap();
        let old_connection = connection.clone();
        let old_call = tokio::spawn(async move {
            rpc(&old_connection, "tools/call", json!({"name":"compile"})).await
        });
        starts.recv().await.unwrap();
        connection.cancel_turn();
        let _second = connection.begin_turn("/draft-b".into(), None).unwrap();
        drop(first);
        assert_eq!(old_call.await.unwrap()["result"]["isError"], true);
        assert!(finishes.try_recv().is_err());
        let current = rpc(&connection, "tools/call", json!({"name":"workspace_state"})).await;
        assert!(current["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("/draft-b"));
        release.notify_waiters();
        assert_eq!(finishes.recv().await.unwrap(), "/draft-a");
        assert!(connection.matches("/draft-b", None));
    }

    #[tokio::test]
    async fn cancelled_calls_keep_backend_locks_and_pending_calls_are_bounded() {
        let release = Arc::new(tokio::sync::Notify::new());
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let (finished, mut finishes) = tokio::sync::mpsc::unbounded_channel();
        let release_operation = release.clone();
        let connection = WorkspaceMcp::serve(Arc::new(move |_scope, tool, _| {
            let release = release_operation.clone();
            let started = started.clone();
            let finished = finished.clone();
            Box::pin(async move {
                if tool.name == "compile" {
                    started.send(()).unwrap();
                    release.notified().await;
                    finished.send(()).unwrap();
                }
                VerificationToolResult {
                    success: true,
                    payload: json!({}),
                    images: vec![],
                }
            })
        }))
        .await
        .unwrap();
        let _turn = connection.begin_turn("/draft".into(), None).unwrap();
        let mut calls = Vec::new();
        for _ in 0..8 {
            let connection = connection.clone();
            calls.push(tokio::spawn(async move {
                rpc(&connection, "tools/call", json!({"name":"compile"})).await
            }));
        }
        for _ in 0..8 {
            starts.recv().await.unwrap();
        }
        let overflow = rpc(&connection, "tools/call", json!({"name":"workspace_state"})).await;
        assert_eq!(overflow["result"]["isError"], true);
        connection.cancel_turn();
        for call in calls {
            assert_eq!(call.await.unwrap()["result"]["isError"], true);
        }
        assert!(
            finishes.try_recv().is_err(),
            "Cancellation must not drop the backend future"
        );
        release.notify_waiters();
        for _ in 0..8 {
            finishes.recv().await.unwrap();
        }
        let _next_turn = connection.begin_turn("/draft-next".into(), None).unwrap();
        let result = rpc(&connection, "tools/call", json!({"name":"workspace_state"})).await;
        assert_eq!(result["result"]["isError"], false);
    }

    #[tokio::test]
    async fn zotero_toggle_dynamically_gates_list_and_call() -> Result<(), Box<dyn std::error::Error>> {
        let temp = tempfile::tempdir()?;
        let service = crate::host::ServiceState::with_storage(temp.path().join("data"), temp.path().join("cache"), temp.path().into());
        let root = temp.path().to_str().unwrap();
        let connection = WorkspaceMcp::serve_with_plan(
            Arc::new(|_, tool, _| Box::pin(async move { tool_result(Ok(json!({ "tool": tool.name }))) })),
            Some((service.clone(), root.into())), WorkspaceCapabilities::resolve(&service, root),
        ).await?;
        let _turn = connection.begin_turn("/draft".into(), None)?;

        let off_list = rpc_json(&connection, "tools/list", json!({})).await?;
        let off_names: Vec<&str> = off_list["result"]["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(off_names.len(), 13);
        assert!(!off_names.contains(&"zotero_search"));
        let denied = rpc_json(&connection, "tools/call", json!({"name": "zotero_search"})).await?;
        assert_eq!(denied["result"]["isError"], true);
        assert!(denied["result"]["content"][0]["text"]
            .as_str()
            .is_some_and(|text| text.contains("unknown_tool")));

        set_extension_enabled(&service, root, true).await;
        let on_list = rpc_json(&connection, "tools/list", json!({})).await?;
        let on_names: Vec<&str> = on_list["result"]["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(on_names.len(), 16);
        for name in ["zotero_browse", "zotero_search", "zotero_get_item"] {
            assert!(on_names.contains(&name), "missing {name}");
            let reply = rpc_json(&connection, "tools/call", json!({"name": name})).await?;
            assert_eq!(reply["result"]["isError"], false, "{name}: {reply}");
        }

        set_extension_enabled(&service, root, false).await;
        let off_again = rpc_json(&connection, "tools/call", json!({"name": "zotero_browse"})).await?;
        assert_eq!(off_again["result"]["isError"], true);
        Ok(())
    }

    #[tokio::test]
    async fn cancelling_a_question_drops_the_waiter_instead_of_detaching_it() {
        assert_question_cancellation("ask_user").await;
        assert_question_cancellation("create_comment").await;
        assert_question_cancellation("read_pdf").await;
        assert_question_cancellation("view_pdf").await;
    }

    async fn assert_question_cancellation(question_tool: &'static str) {
        let (started, mut starts) = tokio::sync::mpsc::unbounded_channel();
        let (dropped, mut drops) = tokio::sync::mpsc::unbounded_channel();
        struct Guard(tokio::sync::mpsc::UnboundedSender<()>);
        impl Drop for Guard {
            fn drop(&mut self) {
                let _ = self.0.send(());
            }
        }
        let connection = WorkspaceMcp::serve(Arc::new(move |_, tool, _| {
            let started = started.clone();
            let dropped = dropped.clone();
            Box::pin(async move {
                if tool.name == question_tool {
                    let _guard = Guard(dropped);
                    started.send(()).unwrap();
                    std::future::pending::<()>().await;
                }
                VerificationToolResult {
                    success: true,
                    payload: json!({}),
                    images: vec![],
                }
            })
        }))
        .await
        .unwrap();
        let turn = connection.begin_turn("/draft".into(), None).unwrap();
        let question_connection = connection.clone();
        let question = tokio::spawn(async move {
            rpc(
                &question_connection,
                "tools/call",
                json!({"name":question_tool}),
            )
            .await
        });
        tokio::time::timeout(std::time::Duration::from_secs(2), starts.recv())
            .await
            .unwrap()
            .unwrap();
        drop(turn);
        assert_eq!(question.await.unwrap()["result"]["isError"], true);
        tokio::time::timeout(std::time::Duration::from_secs(2), drops.recv())
            .await
            .unwrap()
            .unwrap();
        let _next = connection.begin_turn("/next".into(), None).unwrap();
        assert_eq!(
            rpc(&connection, "tools/call", json!({"name":"workspace_state"})).await["result"]
                ["isError"],
            false
        );
    }

    #[tokio::test]
    #[ignore = "Requires installed Codex, Claude and sidecar Bun; sends no model prompts"]
    async fn installed_clients() {
        run_client_smoke(false).await;
    }

    #[tokio::test]
    #[ignore = "Sends a short Codex model turn to test MCP tool approval on a fixture"]
    async fn installed_agent_tool_approval() {
        run_client_smoke(true).await;
    }

    async fn run_client_smoke(agent_probe: bool) {
        use std::process::Stdio;
        use tokio::io::AsyncWriteExt;
        let connection = fixture().await;
        let _turn = connection.begin_turn("/draft-smoke".into(), None).unwrap();
        let sidecar =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../desktop-sidecar");
        let mut child = tokio::process::Command::new(sidecar.join("node_modules/.bin/bun"))
            .arg("run")
            .arg("scripts/mcp-client-smoke.ts")
            .current_dir(&sidecar)
            .env(
                "CATALEX_MCP_AGENT_PROBE",
                if agent_probe { "1" } else { "0" },
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        stdin
            .write_all(
                &serde_json::to_vec(&json!({
                    "connection": connection.settings,
                    "codexConfig": crate::codex::codex_mcp_config(&connection.settings, &connection.live_capabilities()),
                    "pluginRoot": crate::builtin_skills::resolve_root_from_resource_dir(
                        std::env::current_exe().unwrap().parent().unwrap()
                    ).unwrap()
                }))
                .unwrap(),
            )
            .await
            .unwrap();
        drop(stdin);
        let output =
            tokio::time::timeout(std::time::Duration::from_secs(90), child.wait_with_output())
                .await
                .expect("MCP client smoke timed out")
                .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        println!("{}", String::from_utf8_lossy(&output.stdout));
    }

    const EXT_ID: &str = "reading-list";
    const PUBLIC_TOOL: &str = "ext_reading_list__lookup";
    const SERVER: &str = r#"
    import {createInterface} from 'node:readline';
    import {writeFileSync} from 'node:fs';
    let ready = false;
    for await (const line of createInterface({input:process.stdin})) {
      const {id,method,params,jsonrpc} = JSON.parse(line);
      if (jsonrpc !== '2.0') process.exit(1);
      if (method === 'notifications/initialized') { ready = true; continue; }
      let result;
      if (method === 'initialize') {
        if (params.protocolVersion !== '2025-06-18' || !params.clientInfo.name || !params.clientInfo.version) process.exit(2);
        result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}}};
        console.error('x'.repeat(100000), 'started', process.env.KEY);
      } else if (!ready) process.exit(3);
      else if (method === 'tools/list') {
        result = {tools:[{name:'lookup',description:' Look up papers ',inputSchema:{type:'object',properties:{query:{type:'string'}}}}]};
      } else if (method === 'tools/call') {
        const args = params.arguments;
        if (args.wait) { writeFileSync(args.wait,String(process.pid)); continue; }
        if (args.large) { console.log('x'.repeat(1048577)); continue; }
        const data = {status:process.env.LABEL, pid:process.pid, tool:params.name,
          keys:Object.keys(process.env),secretOK:process.env.KEY==='key:demo', query:args.query};
        result = {content:[{type:'text',text:args.text ?? JSON.stringify(data)}]};
        if (!args.text) result.structuredContent=data;
      }
      console.log(JSON.stringify({jsonrpc,id,result}));
    }
    "#;

    fn install_server(
        service: &ServiceContext,
        root: &std::path::Path,
        script: &str,
    ) -> Result<(), Box<dyn std::error::Error>> {
        let draft = root.join("draft");
        std::fs::create_dir_all(&draft)?;
        std::fs::write(draft.join("extension.json"),json!({
                "schemaVersion":1,"name":"Reading List","id":EXT_ID,"version":"1","description":"Papers",
                "settings":[{"type":"string","id":"label","label":"Label","default":"Papers"},{"type":"secret","id":"key","label":"Key"}],
                "sidebar":{"items":[{"type":"action","label":"Find","action":{"type":"mcp_tool","tool":"lookup"}},
                {"type":"action","label":"Plain","action":{"type":"mcp_tool","tool":"lookup","arguments":{"text":"hello"}}},
                {"type":"action","label":"Json","action":{"type":"mcp_tool","tool":"lookup","arguments":{"text":"{\"status\":\"ok\"}"}}},
                {"type":"action","label":"Large","action":{"type":"mcp_tool","tool":"lookup","arguments":{"large":true}}}]},
                "mcp":{"command":"node","args":["${extensionDir}/server.mjs"],"env":{"LABEL":"${setting:label}","KEY":"key:${secret:key}"},"promptRule":"Search the reading list."}
            }).to_string())?;
        std::fs::write(draft.join("server.mjs"), script)?;
        let ext = &service.custom_extensions;
        let preview = ext.preview_draft(&draft)?;
        let digest = preview.digest.ok_or("Invalid fixture")?;
        assert!(ext
            .install_from_draft(
                &draft,
                &digest,
                false,
                preview.expected_previous_revision.clone()
            )
            .is_err());
        ext.install_from_draft(&draft, &digest, true, preview.expected_previous_revision)?;
        Ok(())
    }

    #[tokio::test]
    async fn paged_discovery_is_atomic_and_redacts_scalar_credentials(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let service =
            crate::host::ServiceState::with_storage(root.join("data"), root.join("cache"), root.into());
        let script = SERVER.replace("result = {tools:[{name:'lookup'", r#"
            const mode = process.env.LABEL;
            if (mode !== 'Papers') {
                const second = params.cursor === 'more';
                const tools = [{name:second ? 'lookup' : 'first'}];
                if (mode === 'large') {
                    tools.splice(0,1,...Array.from({length:second ? 65 : 64},(_,i)=>({name:'t'+i+(second?'b':'a')})));
                }
                if (second && mode === 'duplicate') tools[0].name = 'first';
                if (second && mode === 'leak') tools[0].inputSchema = {properties:{pin:{default:[{value:process.env.KEY.endsWith("99") ? "99" : JSON.parse(process.env.KEY.slice(4))}]}}};
                result = {tools};
                if (!second || mode === 'loop') result.nextCursor = 'more';
            } else result = {tools:[{name:'lookup'"#)
            .replace("query:args.query", "query:[{pin:JSON.parse(process.env.KEY.slice(4)),legacy:process.env.KEY.slice(4)}]");
        install_server(&service, root, &script)?;
        let ext = &service.custom_extensions;
        ext.set_secret(EXT_ID, "key", "123456".into(), None)?;
        ext.refresh_mcp_tools(EXT_ID).await?;
        ext.set_mcp_enabled(EXT_ID, true, None)?;
        ext.set_tool_enabled(EXT_ID, "lookup", true, None)?;
        let mode =
            |label: &str| ext.update_settings(EXT_ID, [("label".into(), json!(label))].into(), None);
        mode("paged")?;
        let saved = serde_json::to_value(ext.refresh_mcp_tools(EXT_ID).await?)?;
        assert_eq!(saved["discoveredTools"][1]["name"], "lookup");
        assert_eq!(saved["enabledTools"], json!(["lookup"]));
        for (label, error) in [
            ("loop", "cursor"),
            ("large", "128"),
            ("duplicate", "duplicate"),
            ("leak", "credential"),
        ] {
            mode(label)?;
            assert!(ext
                .refresh_mcp_tools(EXT_ID)
                .await
                .err()
                .is_some_and(|e| e.contains(error)));
            let list = serde_json::to_value(ext.list()?)?;
            assert_eq!(
                list["extensions"][0]["discoveredTools"],
                saved["discoveredTools"]
            );
        }
        for secret in ["123456", "99"] {
            std::fs::write(
                root.join(format!("data/extensions/secrets/{EXT_ID}.json")),
                json!({"key":secret}).to_string(),
            )?;
            mode("leak")?;
            assert!(ext
                .refresh_mcp_tools(EXT_ID)
                .await
                .err()
                .is_some_and(|e| e.contains("credential")));
            mode("paged")?;
            let result = ext
                .call_agent_tool(
                    ProjectRole::Author,
                    EXT_ID,
                    "lookup",
                    json!({}),
                    CancellationToken::new(),
                )
                .await?;
            assert_eq!(
                result["structuredContent"]["query"],
                json!([{"pin":"*","legacy":"*"}])
            );
        }
        Ok(())
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn custom_stdio_reviewer_and_credential_boundaries(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let service = crate::host::ServiceState::with_storage(
            root.join("data"),
            root.join("cache"),
            root.into(),
        );
        let reviewer = crate::reviewer_project::reviewer_context(
            service.clone(),
            root.to_string_lossy().into_owned(),
        )?
        .bind(&service, false);
        for command in [
            "extensions_refresh_mcp_tools",
            "extensions_install",
            "extensions_get_settings",
            "extensions_set_secret",
        ] {
            let reply =
                crate::service::dispatch(reviewer.clone(), "settings".into(), command, json!({}))
                    .await;
            assert!(reply
                .err()
                .is_some_and(|e| e.to_string().contains("Reviewer")));
        }
        let ext = &service.custom_extensions;
        let sentinel = "sentinel/token";
        install_server(
            &service,
            root,
            &SERVER.replace(
                "query:{type:'string'}",
                "query:{type:'string',example:process.env.KEY}",
            ),
        )?;
        ext.set_secret(EXT_ID, "key", sentinel.into(), None)?;
        assert!(ext.refresh_mcp_tools(EXT_ID).await.is_err());
        assert!(
            !std::fs::read_to_string(root.join("data/extensions/state.json"))?.contains(sentinel)
        );
        install_server(
            &service,
            root,
            &SERVER.replace("query:args.query", "query:process.env.KEY"),
        )?;
        let summary = serde_json::to_value(ext.refresh_mcp_tools(EXT_ID).await?)?;
        let rev = summary["installRevision"].as_str().ok_or("revision")?;
        let role = ProjectRole::Author;
        let result = ext.invoke_sidebar_action(role, EXT_ID, 0, rev).await?;
        assert_eq!(result["query"], "key:*");
        ext.set_mcp_enabled(EXT_ID, true, None)?;
        ext.set_tool_enabled(EXT_ID, "lookup", true, None)?;
        let result = ext
            .call_agent_tool(role, EXT_ID, "lookup", json!({}), CancellationToken::new())
            .await?;
        assert!(!result.to_string().contains(sentinel));
        let dir = root.join("data/extensions");
        std::fs::write(
            dir.join(format!("secrets/{EXT_ID}.json")),
            r#"{"key":"rotated"}"#,
        )?;
        let rotated = ext.invoke_sidebar_action(role, EXT_ID, 0, rev).await?;
        assert_ne!(result["structuredContent"]["pid"], rotated["pid"]);
        assert_eq!(rotated["query"], "key:*");
        std::fs::write(
            dir.join(format!("config/{EXT_ID}.json")),
            r#"{"label":"Books"}"#,
        )?;
        let new = ext.invoke_sidebar_action(role, EXT_ID, 0, rev).await?;
        assert_ne!(new["pid"], rotated["pid"]);
        assert_eq!(new["status"], "Books");
        let token = ext.revocation(EXT_ID);
        std::fs::remove_file(dir.join("state.json"))?;
        assert!(ext.active_agent_tools(role)?.extensions.is_empty());
        assert!(token.is_cancelled());
        Ok(())
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn custom_stdio_shutdown_stops_launcher_and_worker(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let service = crate::host::ServiceState::with_storage(
            root.join("data"),
            root.join("cache"),
            root.into(),
        );
        let script = SERVER
            .replace(
                "let ready = false;",
                r#"
            import {spawn} from 'node:child_process';
            const worker=spawn('/bin/sleep',['60'],{stdio:'ignore'});
            let ready=false;
        "#,
            )
            .replace("pid:process.pid", "pid:process.pid,worker:worker.pid");
        install_server(&service, root, &script)?;
        let ext = &service.custom_extensions;
        let summary = serde_json::to_value(ext.refresh_mcp_tools(EXT_ID).await?)?;
        let data = ext
            .invoke_sidebar_action(
                ProjectRole::Author,
                EXT_ID,
                0,
                summary["installRevision"].as_str().ok_or("revision")?,
            )
            .await?;
        let pids = [
            data["pid"].as_i64().ok_or("launcher")? as i32,
            data["worker"].as_i64().ok_or("worker")? as i32,
        ];
        // SAFETY: Signal zero probes process existence without sending a signal.
        let alive = |pid| unsafe { libc::kill(pid, 0) } == 0;
        assert!(pids.into_iter().all(alive));
        ext.shutdown_all();
        tokio::time::timeout(std::time::Duration::from_secs(4), async {
            while pids.into_iter().any(alive) {
                tokio::task::yield_now().await;
            }
        })
        .await?;
        Ok(())
    }

    #[tokio::test]
    async fn custom_stdio_permissions_updates_and_sidebar() -> Result<(), Box<dyn std::error::Error>>
    {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let service = crate::host::ServiceState::with_storage(
            root.join("data"),
            root.join("cache"),
            root.into(),
        );
        install_server(&service, root, SERVER)?;
        let ext = &service.custom_extensions;
        ext.set_secret(EXT_ID, "key", "demo".into(), None)?;
        let summary = serde_json::to_value(ext.refresh_mcp_tools(EXT_ID).await?)?;
        assert_eq!(
            summary["discoveredTools"][0]["description"],
            "Look up papers"
        );
        assert_eq!(summary["enabledTools"], json!([]));
        assert_eq!(summary["mcpEnabled"], false);
        let author = ProjectRole::Author;
        let reviewer = ProjectRole::Reviewer;
        let revision = summary["installRevision"].as_str().ok_or("revision")?;
        let click = |role, index| ext.invoke_sidebar_action(role, EXT_ID, index, revision);
        let data = click(author, 0).await?;
        assert_eq!(data["status"], "Papers");
        assert_eq!(data["secretOK"], true);
        for key in data["keys"].as_array().ok_or("Missing keys")? {
            // CoreFoundation adds this even to an empty process environment.
            #[cfg(target_os = "macos")]
            if key == "__CF_USER_TEXT_ENCODING" {
                continue;
            }
            assert!(matches!(
                key.as_str(),
                Some(
                    "HOME"
                        | "PATH"
                        | "TMPDIR"
                        | "LANG"
                        | "USER"
                        | "LC_ALL"
                        | "LC_CTYPE"
                        | "LABEL"
                        | "KEY"
                )
            ));
        }
        // The stderr drain runs independently of JSON-RPC replies.
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            loop {
                let list = serde_json::to_value(ext.list()?).map_err(|e| e.to_string())?;
                let log = list["extensions"][0]["lastStderr"]
                    .as_str()
                    .unwrap_or_default();
                if log.contains("started") {
                    assert!(!log.contains("demo") && log.len() <= 16 * 1024);
                    return Ok::<_, String>(());
                }
                tokio::task::yield_now().await;
            }
        })
        .await??;
        assert_eq!(click(author, 1).await?, json!({"text":"hello"}));
        assert_eq!(click(author, 2).await?, json!({"status":"ok"}));
        assert!(click(author, 4).await.is_err());
        assert!(click(reviewer, 0).await.is_err());
        ext.set_mcp_enabled(EXT_ID, true, None)?;
        assert!(ext.active_agent_tools(author)?.extensions.is_empty());
        assert!(ext.set_tool_enabled(EXT_ID, "other", true, None).is_err());
        ext.set_tool_enabled(EXT_ID, "lookup", true, None)?;
        assert!(ext.active_agent_tools(reviewer)?.extensions.is_empty());
        assert!(ext
            .call_agent_tool(
                reviewer,
                EXT_ID,
                "lookup",
                json!({}),
                CancellationToken::new()
            )
            .await
            .is_err());
        let path = root.to_str().ok_or("path")?;
        let plan = WorkspaceCapabilities::resolve(&service, path);
        for provider in [
            Provider::Claude,
            Provider::Codex,
            Provider::Pi,
            Provider::Antigravity,
        ] {
            assert!(plan
                .session_prompt(provider)
                .contains("Search the reading list."));
        }
        assert!(plan.allows_auto_approval(PUBLIC_TOOL));
        let mcp = policy_fixture(&service, path);
        let _turn = mcp.begin_turn(path.into(), None)?;
        assert!(mcp.allows_live_auto_approval(&plan, PUBLIC_TOOL));
        let scope = mcp
            .active
            .lock()
            .map_err(|_| "poisoned")?
            .clone()
            .ok_or("turn")?;
        let handler = WorkspaceHandler {
            live: mcp.live.clone(),
            pending: Arc::new(tokio::sync::Semaphore::new(1)),
            execute: Arc::new(|_, _, _| panic!("Unexpected builtin")),
        };
        let reply = handler
            .dispatch(
                scope.clone(),
                CallToolRequestParams::new(PUBLIC_TOOL),
                CancellationToken::new(),
            )
            .await;
        assert_eq!(reply.is_error, Some(false));
        let marker = root.join("waiting");
        let mut request = CallToolRequestParams::new(PUBLIC_TOOL);
        request.arguments = Some(serde_json::from_value(json!({"wait":marker}))?);
        let revoke = async {
            while !marker.exists() {
                tokio::task::yield_now().await;
            }
            ext.set_tool_enabled(EXT_ID, "lookup", false, None)?;
            ext.set_tool_enabled(EXT_ID, "lookup", true, None)
        };
        let (reply, done) = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            tokio::join!(
                handler.dispatch(scope, request, CancellationToken::new()),
                revoke
            )
        })
        .await?;
        done?;
        assert_eq!(reply.is_error, Some(true));
        assert!(!mcp.allows_live_auto_approval(&plan, PUBLIC_TOOL));
        #[cfg(unix)]
        {
            let pid = std::fs::read_to_string(marker)?.parse::<i32>()?;
            tokio::time::timeout(std::time::Duration::from_secs(3), async {
                // SAFETY: Signal zero checks existence without sending a signal.
                while unsafe { libc::kill(pid, 0) } == 0 {
                    tokio::task::yield_now().await;
                }
            })
            .await?;
        }
        install_server(
            &service,
            root,
            &SERVER.replace("tools:[", "tools:[{name:'new_tool'},"),
        )?;
        assert!(ext.active_agent_tools(author)?.extensions.is_empty());
        let updated = serde_json::to_value(ext.refresh_mcp_tools(EXT_ID).await?)?;
        assert_eq!(updated["mcpEnabled"], true);
        assert_eq!(updated["enabledTools"], json!([]));
        assert_eq!(updated["discoveredTools"][0]["name"], "new_tool");
        assert!(ext.active_agent_tools(author)?.extensions.is_empty());
        ext.set_tool_enabled(EXT_ID, "lookup", true, None)?;
        assert_eq!(ext.active_agent_tools(author)?.extensions[0].tools.len(), 1);
        assert!(click(author, 0).await.is_err());
        let new_revision = updated["installRevision"].as_str().ok_or("revision")?;
        let click = |role, index| ext.invoke_sidebar_action(role, EXT_ID, index, new_revision);
        ext.update_settings(EXT_ID, [("label".into(), json!("Books"))].into(), None)?;
        assert_eq!(click(author, 0).await?["status"], "Books");
        assert!(click(author, 3).await.is_err());
        assert!(serde_json::to_value(ext.list()?)?["extensions"][0]["lastError"].is_string());
        let dir = root.join("data/extensions");
        assert!(!std::fs::read_to_string(dir.join("state.json"))?.contains("lastError"));
        ext.refresh_mcp_tools(EXT_ID).await?;
        let token = ext.revocation(EXT_ID);
        std::fs::write(
            dir.join("installed").join(EXT_ID).join("server.mjs"),
            "changed",
        )?;
        assert!(!mcp.live_capabilities().allows_auto_approval(PUBLIC_TOOL));
        assert!(token.is_cancelled());
        assert!(click(author, 0).await.is_err());
        assert!(ext.refresh_mcp_tools(EXT_ID).await.is_err());
        std::fs::copy(
            root.join("draft/server.mjs"),
            dir.join("installed").join(EXT_ID).join("server.mjs"),
        )?;
        assert!(mcp.live_capabilities().allows_auto_approval(PUBLIC_TOOL));
        assert!(!mcp.allows_live_auto_approval(&plan, PUBLIC_TOOL));
        Ok(())
    }

    // Exercise the full authenticated HTTP router without needing a free TCP port.
    struct TestListener(tokio::sync::mpsc::Receiver<tokio::io::DuplexStream>);
    impl axum::serve::Listener for TestListener {
        type Io = tokio::io::DuplexStream;
        type Addr = std::net::SocketAddr;

        async fn accept(&mut self) -> (Self::Io, Self::Addr) {
            match self.0.recv().await {
                Some(io) => (io, ([127, 0, 0, 1], 1234).into()),
                None => std::future::pending().await,
            }
        }

        fn local_addr(&self) -> std::io::Result<Self::Addr> {
            Ok(([127, 0, 0, 1], 1234).into())
        }
    }

    async fn http_rpc(
        tx: &tokio::sync::mpsc::Sender<tokio::io::DuplexStream>,
        connection: &WorkspaceMcp,
        method: &str,
        params: Value,
    ) -> Result<Value, Box<dyn std::error::Error>> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (mut client, server) = tokio::io::duplex(65536);
        tx.send(server).await?;
        let body = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string();
        let bearer = &connection.settings.headers["Authorization"];
        let request=format!("POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:1234\r\nAuthorization: {bearer}\r\nAccept: application/json, text/event-stream\r\nMCP-Protocol-Version: 2025-03-26\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
        client.write_all(request.as_bytes()).await?;
        let mut response = String::new();
        tokio::time::timeout(
            std::time::Duration::from_secs(10),
            client.read_to_string(&mut response),
        )
        .await??;
        let (headers, body) = response
            .split_once("\r\n\r\n")
            .ok_or("Invalid HTTP response")?;
        assert!(headers.starts_with("HTTP/1.1 200"), "{headers}");
        Ok(serde_json::from_str(body)?)
    }

    #[tokio::test]
    async fn custom_stdio_http_catalog_and_call() -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let service = crate::host::ServiceState::with_storage(
            root.join("data"),
            root.join("cache"),
            root.into(),
        );
        install_server(
            &service,
            root,
            &SERVER.replace("tools:[", "tools:[{name:'sibling'},{name:'later'},"),
        )?;
        let ext = &service.custom_extensions;
        ext.refresh_mcp_tools(EXT_ID).await?;
        ext.set_mcp_enabled(EXT_ID, true, None)?;
        ext.set_tool_enabled(EXT_ID, "lookup", true, None)?;
        ext.set_tool_enabled(EXT_ID, "sibling", true, None)?;
        let path = root.to_string_lossy().into_owned();
        let plan = WorkspaceCapabilities::resolve(&service, &path);
        let (tx, rx) = tokio::sync::mpsc::channel(1);
        let connection = WorkspaceMcp::serve_on(
            TestListener(rx),
            Arc::new(|_, _, _| panic!("Unexpected builtin")),
            Some((service.clone(), path.clone())),
            plan,
        )?;
        let _turn = connection.begin_turn(path, None)?;
        let list = http_rpc(&tx, &connection, "tools/list", json!({})).await?;
        let tool = list["result"]["tools"]
            .as_array()
            .and_then(|tools| tools.iter().find(|t| t["name"] == PUBLIC_TOOL))
            .ok_or("Missing tool")?;
        assert_eq!(tool["inputSchema"]["properties"]["query"]["type"], "string");
        let call = json!({"name":PUBLIC_TOOL,"arguments":{"query":"notes"}});
        let reply = http_rpc(&tx, &connection, "tools/call", call.clone()).await?;
        assert_eq!(reply["result"]["isError"], false);
        let payload: Value = serde_json::from_str(
            reply["result"]["content"][0]["text"]
                .as_str()
                .ok_or("Missing content")?,
        )?;
        assert_eq!(payload["structuredContent"]["query"], "notes");
        assert!(!payload
            .to_string()
            .contains(&connection.settings.headers["Authorization"]));
        ext.set_tool_enabled(EXT_ID, "lookup", false, None)?;
        ext.set_tool_enabled(EXT_ID, "lookup", true, None)?;
        ext.set_tool_enabled(EXT_ID, "later", true, None)?;
        let sibling = extensions::custom_tool_public_name(EXT_ID, "sibling");
        let list = http_rpc(&tx, &connection, "tools/list", json!({})).await?;
        let tools = list["result"]["tools"].as_array().ok_or("tools")?;
        assert!(!tools.iter().any(|t| t["name"] == PUBLIC_TOOL
            || t["name"] == extensions::custom_tool_public_name(EXT_ID, "later")));
        assert!(tools.iter().any(|t| t["name"] == sibling));
        let reply = http_rpc(&tx, &connection, "tools/call", json!({"name":sibling})).await?;
        assert_eq!(reply["result"]["isError"], false);
        assert_eq!(
            http_rpc(&tx, &connection, "tools/call", call.clone()).await?["result"]["isError"],
            true
        );
        ext.set_mcp_enabled(EXT_ID, false, None)?;
        assert_eq!(
            http_rpc(&tx, &connection, "tools/call", call).await?["result"]["isError"],
            true
        );
        Ok(())
    }
}
