//! App-owned MCP transport, bound to a window/chat runtime. Each turn supplies
//! an immutable draft snapshot; already-admitted calls never follow a new draft.
use crate::branding::PRODUCT_NAME;
use crate::project_storage::ProjectRole;
use std::sync::{Arc, Mutex};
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

/// Immutable provider configuration. Revocation tokens are shared by snapshots
/// of the same enabled project, but never enter the provider fingerprint.
#[derive(Clone)]
pub(crate) struct WorkspaceCapabilities {
    role: ProjectRole,
    enabled_extensions: Vec<&'static str>,
    tools: Vec<&'static ToolDef>,
    tool_names: Vec<&'static str>,
    preapproved_tool_names: Vec<&'static str>,
    prompt_rules: Vec<&'static str>,
    fingerprint: String,
    generation: u64,
    revocations: Vec<(&'static BuiltinExtension, CancellationToken)>,
}

impl WorkspaceCapabilities {
    pub(crate) fn resolve(service: &ServiceContext, source_root: &str) -> Self {
        loop {
            let generation = extensions::generation(service);
            let enabled = extensions::enabled_extensions(service, source_root).collect::<Vec<_>>();
            let mut grants = Vec::new();
            if !enabled.is_empty() {
                // Key revocations by registered storage, including for path aliases.
                if let Ok(paths) = crate::project_storage::resolve_project_storage(service, source_root) {
                    for ext in enabled {
                        grants.push((ext, ext.revocation(service, paths.data_dir.clone())));
                    }
                }
            }
            // Retry if a commit raced the settings reads or token acquisition.
            if generation == extensions::generation(service) {
                return Self::build(service.agent_project_role(), generation, grants);
            }
        }
    }

    fn build(
        role: ProjectRole,
        generation: u64,
        revocations: Vec<(&'static BuiltinExtension, CancellationToken)>,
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
            .collect();
        let mut prompt_rules = Vec::new();
        let mut enabled_extensions = Vec::new();
        for (ext, _) in &revocations {
            enabled_extensions.push(ext.id);
            prompt_rules.extend((ext.prompt_rule)(role));
            for tool in ext.tools {
                tools.push(tool);
                if (ext.auto_approve_tool)(tool.name, role) {
                    preapproved_tool_names.push(tool.name);
                }
            }
        }
        let mut plan = Self {
            role,
            enabled_extensions,
            tool_names: tools.iter().map(|tool| tool.name).collect(),
            tools,
            preapproved_tool_names,
            prompt_rules,
            generation,
            revocations,
            fingerprint: String::new(),
        };
        plan.fingerprint = plan.compute_fingerprint();
        plan
    }

    fn compute_fingerprint(&self) -> String {
        let catalog: Vec<_> = self
            .tools
            .iter()
            .map(|tool| (tool.name, tool.description, (tool.input)(), tool.waits_on_app))
            .collect();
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

    pub(crate) fn tool_names(&self) -> &[&'static str] {
        &self.tool_names
    }

    pub(crate) fn preapproved_tool_names(&self) -> &[&'static str] {
        &self.preapproved_tool_names
    }

    pub(crate) fn allows_auto_approval(&self, name: &str) -> bool {
        self.preapproved_tool_names.contains(&name)
    }

    pub(crate) fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    fn revocation(&self, name: &str) -> Option<&CancellationToken> {
        self.revocations
            .iter()
            .find(|(ext, _)| ext.tools.iter().any(|tool| tool.name == name))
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
        let mut cached = self.cached.lock().unwrap();
        if let Some((service, root)) = &self.source {
            if cached.generation != extensions::generation(service) {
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
        let live = Arc::new(LiveCapabilities {
            source,
            cached: Mutex::new(plan),
        });
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|error| format!("Could not start {PRODUCT_NAME} MCP: {error}"))?;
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
            initial: self.live_capabilities(),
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
            Tool::new(
                tool.name,
                tool.description,
                (tool.input)().as_object().cloned().unwrap_or_default(),
            )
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
        let mut result = ListToolsResult {
            tools: catalog(&self.live.get()),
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
        let Some(&tool) = live.tools.iter().find(|tool| tool.name == request.name) else {
            let error = format!(
                "unknown_tool: {PRODUCT_NAME} Workspace does not provide `{}`",
                request.name
            );
            return mcp_result(tool_result(Err(error)));
        };
        let revocation = live.revocation(tool.name);
        let disabled = || {
            mcp_result(tool_result(Err(format!(
                "unknown_tool: {} was disabled",
                tool.name
            ))))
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
            ["compile", "diagnostics", "workspace_state", "render_page", "read_pdf", "view_pdf", "ask_user", "list_comments", "edit_comment", "resolve_comment", "delete_comment", "create_comment"]
        );
        let catalog = serde_json::to_string(&tool_catalog()).unwrap();
        // Sent with every turn. Rules for using a tool go in the session text
        // or a skill; a description says what the tool does.
        assert!(catalog.len() < 7_500, "{}", catalog.len());
        let plan = WorkspaceCapabilities::build(ProjectRole::Author, 0,
            vec![(extensions::find_extension("zotero").unwrap(), CancellationToken::new())]);
        for tool in &plan.tools {
            assert!(tool.description.len() < 600, "{}: {}", tool.name, tool.description.len());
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
        let denied = rpc(&connection, "tools/call", json!({"name":"compile"})).await;
        assert_eq!(denied["result"]["isError"], true);
        assert!(denied["result"]["content"][0]["text"].as_str().unwrap().contains("unknown_tool"));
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
        changed.prompt_rules.push("Extra instructions");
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
        assert_eq!(tools.len(), 12);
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
        for tool in ["workspace_state", "diagnostics", "compile", "render_page"] {
            let arguments = if tool == "render_page" {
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
        assert_eq!(off_names.len(), 12);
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
        assert_eq!(on_names.len(), 15);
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
}
