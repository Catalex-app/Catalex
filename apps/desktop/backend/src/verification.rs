use crate::branding::PRODUCT_NAME;
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Component, Path};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::host::WindowContext;
use serde_json::{json, Value};
use tokio::sync::{oneshot, Mutex};
use tokio_util::sync::CancellationToken;

pub const MAX_RENDER_PAGES: usize = 3;
pub(crate) const MAX_READ_PAGES: usize = 5;
const MAX_PAGE_TEXT_BYTES: usize = 80_000;
pub(crate) const RENDER_TARGET_WIDTH: u32 = 900;
const MAX_RENDER_IMAGE_DATA_URL_BYTES: usize = 8 * 1024 * 1024;
const MAX_RENDER_TOTAL_DATA_URL_BYTES: usize = 20 * 1024 * 1024;
const MAX_TOOL_TEXT_CHARS: usize = 12_000;
const MAX_PENDING_RENDER_REQUESTS: usize = 8;
const MAX_PENDING_COMPILE_PDFS: usize = 8;
const RENDER_TIMEOUT: Duration = Duration::from_secs(45);

#[derive(Clone, Debug, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationContext {
    /// Empty when the selected compilation settings could not resolve a file.
    pub root_id: String,
    pub target_path: String,
    #[serde(default)]
    pub root_folder: String,
    /// The user picked the main file in Compilation options; otherwise the app
    /// found it. A root folder is the user's choice whenever it is not empty.
    #[serde(default)]
    pub main_file_chosen: bool,
    pub backend: crate::latex::CompilerBackend,
    pub engine: crate::latex::TexEngine,
    #[serde(default)]
    pub auto_engine: bool,
    #[serde(default)]
    pub installation: Option<String>,
}

impl VerificationContext {
    fn compile_inputs(&self, project_path: &str) -> crate::latex::CompileInputs {
        crate::latex::CompileInputs {
            project_dir: project_path.to_string(),
            main_file: self.target_path.clone(),
            backend: Some(self.backend),
            engine: (!self.auto_engine).then_some(self.engine),
            installation: self.installation.clone(),
            root_folder: Some(self.root_folder.clone()),
        }
    }

    fn has_unresolved_selection(&self) -> bool {
        self.root_id.is_empty() && (self.main_file_chosen || !self.root_folder.is_empty())
    }
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationToolResult {
    pub success: bool,
    pub payload: Value,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
}

#[derive(Clone)]
pub struct VerificationServiceState {
    render_waiters: Arc<Mutex<HashMap<String, oneshot::Sender<VerificationRenderReply>>>>,
    next_request_id: Arc<AtomicI64>,
    last_compile_results: Arc<Mutex<HashMap<String, Value>>>,
    compile_pdfs: Arc<Mutex<VecDeque<VerificationPdf>>>,
}

impl Default for VerificationServiceState {
    fn default() -> Self {
        Self {
            render_waiters: Arc::new(Mutex::new(HashMap::new())),
            next_request_id: Arc::new(AtomicI64::new(1)),
            last_compile_results: Arc::new(Mutex::new(HashMap::new())),
            compile_pdfs: Arc::new(Mutex::new(VecDeque::new())),
        }
    }
}

struct VerificationPdf {
    window_id: String,
    project_path: String,
    request_id: String,
    pdf: crate::latex::PublishedPdf,
}

impl VerificationServiceState {
    async fn save_pdf(&self, pdf: VerificationPdf) {
        let mut pdfs = self.compile_pdfs.lock().await;
        while pdfs.len() >= MAX_PENDING_COMPILE_PDFS {
            pdfs.pop_front();
        }
        pdfs.push_back(pdf);
    }

    // Consume the exact result once. Never fall back to another build's PDF.
    pub async fn take_pdf(&self, window_id: &str, project_path: &str, request_id: &str) -> Option<crate::latex::PublishedPdf> {
        let mut pdfs = self.compile_pdfs.lock().await;
        let index = pdfs.iter().position(|pdf| pdf.window_id == window_id && pdf.project_path == project_path && pdf.request_id == request_id)?;
        pdfs.remove(index).map(|entry| entry.pdf)
    }
}

#[derive(Clone, serde::Serialize)]
struct VerificationCompileEvent {
    request_id: String,
    tab_id: String,
    project_path: String,
    root_id: String,
    main_file: String,
    backend: String,
    engine: String,
    status: String,
    duration_ms: Option<u64>,
    error: Option<String>,
    diagnostics: Vec<crate::latex::CompileDiagnostic>,
}

#[derive(Clone, serde::Serialize)]
struct VerificationRenderRequestEvent {
    request_id: String,
    tab_id: String,
    project_path: String,
    root_id: String,
    pages: Vec<u32>,
    target_width: Option<u32>,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationRenderedPage {
    pub page: u32,
    pub width: u32,
    pub height: u32,
    pub image_data_url: String,
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationRenderReply {
    pub status: String,
    pub code: Option<String>,
    pub message: Option<String>,
    pub page_count: Option<u32>,
    pub pages: Option<Vec<VerificationRenderedPage>>,
    #[serde(default)]
    pub text_pages: Option<Vec<VerificationTextPage>>,
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
pub struct VerificationTextPage {
    pub page: u32,
    pub text: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct VerificationError {
    pub code: &'static str,
    pub message: String,
}

fn bounded_text(message: &str) -> String {
    message.chars().take(MAX_TOOL_TEXT_CHARS).collect()
}

fn compiler_backend_name(backend: crate::latex::CompilerBackend) -> &'static str {
    match backend {
        crate::latex::CompilerBackend::Latexmk => "latexmk",
        crate::latex::CompilerBackend::Tectonic => "tectonic",
    }
}

fn tex_engine_name(engine: crate::latex::TexEngine) -> &'static str {
    match engine {
        crate::latex::TexEngine::Latex => "pdflatex",
        crate::latex::TexEngine::XeLaTeX => "xelatex",
        crate::latex::TexEngine::LuaLaTeX => "lualatex",
    }
}

// A failed build often comes from these two settings, which only the user
// changes. Say which ones are the user's own choice.
fn chosen_by_user(context: &VerificationContext) -> Value {
    json!({"rootFile": context.main_file_chosen, "rootFolder": !context.root_folder.is_empty()})
}

fn success(payload: Value) -> VerificationToolResult {
    VerificationToolResult {
        success: true,
        payload,
        images: Vec::new(),
    }
}

fn failure(code: &str, message: impl AsRef<str>) -> VerificationToolResult {
    let message = bounded_text(message.as_ref());
    VerificationToolResult {
        success: false,
        payload: json!({
            "status": "error",
            "code": code,
            "diagnostics": [{
                "severity": "error",
                "message": message
            }]
        }),
        images: Vec::new(),
    }
}

fn require_empty_arguments(arguments: &Value, tool: &str) -> Result<(), VerificationError> {
    let Some(object) = arguments.as_object() else {
        return Err(VerificationError {
            code: "invalid_arguments",
            message: format!("{tool} expects an empty object as its arguments"),
        });
    };
    if !object.is_empty() {
        return Err(VerificationError {
            code: "invalid_arguments",
            message: format!("{tool} does not accept any arguments"),
        });
    }
    Ok(())
}

fn parse_page_arguments(
    tool: &str,
    arguments: &Value,
) -> Result<Vec<u32>, VerificationError> {
    let Some(object) = arguments.as_object() else {
        return Err(VerificationError {
            code: "invalid_arguments",
            message: format!("{tool} expects an object with a pages array"),
        });
    };
    if object.keys().any(|key| key != "pages") {
        return Err(VerificationError {
            code: "invalid_arguments",
            message: format!("{tool} only accepts the pages field"),
        });
    }
    let Some(raw_pages) = object.get("pages").and_then(Value::as_array) else {
        return Err(VerificationError {
            code: "invalid_arguments",
            message: format!("{tool} requires a pages array"),
        });
    };
    if raw_pages.is_empty() {
        return Err(VerificationError {
            code: "invalid_arguments",
            message: "Request at least one PDF page".to_string(),
        });
    }
    let limit = if tool == "read_page" { MAX_READ_PAGES } else { MAX_RENDER_PAGES };
    if raw_pages.len() > limit {
        return Err(VerificationError {
            code: "too_many_pages",
            message: format!("{tool} is limited to {limit} pages per request"),
        });
    }

    let mut pages = Vec::with_capacity(raw_pages.len());
    let mut unique_pages = HashSet::new();
    for raw_page in raw_pages {
        let Some(page) = raw_page.as_u64().filter(|page| *page > 0) else {
            return Err(VerificationError {
                code: "invalid_page",
                message: "Page numbers must be positive one-based integers".to_string(),
            });
        };
        let Ok(page) = u32::try_from(page) else {
            return Err(VerificationError {
                code: "invalid_page",
                message: "A requested page number is too large".to_string(),
            });
        };
        if !unique_pages.insert(page) {
            return Err(VerificationError {
                code: "duplicate_page",
                message: format!("Page {page} was requested more than once"),
            });
        }
        pages.push(page);
    }
    Ok(pages)
}

fn validate_project_scope(
    project_path: &str,
    context: Option<&VerificationContext>,
) -> Result<String, VerificationError> {
    let canonical_project =
        std::fs::canonicalize(project_path).map_err(|error| VerificationError {
            code: "invalid_project",
            message: format!("{PRODUCT_NAME} could not resolve the active project: {error}"),
        })?;
    if !canonical_project.is_dir() {
        return Err(VerificationError {
            code: "invalid_project",
            message: concat!("The active ", env!("APP_BRAND_NAME"), " project is not a directory").to_string(),
        });
    }

    let Some(context) = context else {
        return Ok(canonical_project.to_string_lossy().to_string());
    };
    if context.has_unresolved_selection() {
        return Err(VerificationError {
            code: "missing_root",
            message: if context.main_file_chosen {
                "The chosen LaTeX main file could not be resolved with the current compilation settings".into()
            } else {
                "No compilable LaTeX main file was found in the chosen root folder".into()
            },
        });
    }
    if context.root_id.is_empty() || context.root_id.len() > 4_096 {
        return Err(VerificationError {
            code: "invalid_root",
            message: "The active LaTeX root identifier is invalid".to_string(),
        });
    }

    let target = Path::new(&context.target_path);
    let is_safe_relative_target = !context.target_path.is_empty()
        && target.extension().and_then(|extension| extension.to_str()) == Some("tex")
        && target
            .components()
            .all(|component| matches!(component, Component::Normal(_) | Component::CurDir));
    if !is_safe_relative_target {
        return Err(VerificationError {
            code: "invalid_root",
            message: "The active LaTeX root must be a project-relative .tex file".to_string(),
        });
    }

    let (compilation_folder, _) = crate::latex::compilation_directory(
        &canonical_project, Some(&context.root_folder), &context.target_path,
    ).map_err(|message| VerificationError { code: "invalid_root", message })?;
    let canonical_folder = std::fs::canonicalize(compilation_folder).map_err(|error| VerificationError {
        code: "invalid_root", message: format!("Could not resolve compilation folder: {error}"),
    })?;
    if !canonical_folder.starts_with(&canonical_project) {
        return Err(VerificationError { code: "invalid_root", message: "Compilation folder resolves outside the opened project".into() });
    }

    let canonical_target =
        std::fs::canonicalize(canonical_project.join(target)).map_err(|error| {
            VerificationError {
                code: "invalid_root",
                message: format!("{PRODUCT_NAME} could not resolve the active LaTeX root: {error}"),
            }
        })?;
    if !canonical_target.starts_with(&canonical_project) {
        return Err(VerificationError {
            code: "invalid_root",
            message: "The active LaTeX root resolves outside the opened project".to_string(),
        });
    }

    Ok(canonical_project.to_string_lossy().to_string())
}

fn render_error_payload(
    code: impl Into<String>,
    message: impl AsRef<str>,
    page_count: Option<u32>,
) -> Value {
    json!({
        "status": "error",
        "code": code.into(),
        "message": bounded_text(message.as_ref()),
        "pageCount": page_count
    })
}

fn normalized_render_error_code(code: Option<&str>) -> &'static str {
    match code {
        Some("missing_pdf") => "missing_pdf",
        Some("invalid_page") => "invalid_page",
        Some("render_failed") => "render_failed",
        Some("image_too_large") => "image_too_large",
        Some("page_too_large") => "page_too_large",
        _ => "render_failed",
    }
}

fn text_reply_to_result(
    requested_pages: &[u32],
    reply: VerificationRenderReply,
) -> Result<VerificationToolResult, VerificationError> {
    let pages = reply.text_pages.unwrap_or_default();
    if pages.len() != requested_pages.len()
        || pages.iter().zip(requested_pages).any(|(page, expected)| {
            page.page != *expected || reply.page_count.is_none_or(|count| page.page > count)
        })
    {
        return Err(VerificationError {
            code: "invalid_render_response",
            message: "The PDF reader returned unexpected pages".into(),
        });
    }
    if let Some(page) = pages.iter().find(|page| page.text.len() > MAX_PAGE_TEXT_BYTES) {
        return Err(VerificationError {
            code: "page_too_large",
            message: format!("Extracted text for page {} exceeds the tool limit", page.page),
        });
    }
    Ok(success(json!({
        "status": "success",
        "pageCount": reply.page_count,
        "pages": pages
    })))
}

pub(crate) fn render_reply_to_result(
    requested_pages: &[u32],
    reply: VerificationRenderReply,
) -> Result<VerificationToolResult, VerificationError> {
    if reply.status != "success" {
        return Err(VerificationError {
            code: "render_failed",
            message: bounded_text(
                reply
                    .message
                    .as_deref()
                    .unwrap_or(concat!(env!("APP_BRAND_NAME"), " could not render the requested PDF pages")),
            ),
        });
    }

    let rendered_pages = reply.pages.ok_or_else(|| VerificationError {
        code: "invalid_render_response",
        message: "The PDF renderer returned no page images".to_string(),
    })?;
    if rendered_pages.len() != requested_pages.len() {
        return Err(VerificationError {
            code: "invalid_render_response",
            message: "The PDF renderer returned an unexpected number of page images".to_string(),
        });
    }

    let mut total_data_url_bytes = 0usize;
    let mut images = Vec::with_capacity(rendered_pages.len());
    let mut metadata = Vec::with_capacity(rendered_pages.len());
    for (expected_page, rendered_page) in requested_pages.iter().zip(rendered_pages) {
        if rendered_page.page != *expected_page {
            return Err(VerificationError {
                code: "invalid_render_response",
                message: format!(
                    "The PDF renderer returned page {} while page {} was requested",
                    rendered_page.page, expected_page
                ),
            });
        }
        if rendered_page.width == 0
            || rendered_page.height == 0
            || rendered_page.width > 8_192
            || rendered_page.height > 8_192
        {
            return Err(VerificationError {
                code: "invalid_render_response",
                message: format!("Page {expected_page} has invalid image dimensions"),
            });
        }
        if !rendered_page
            .image_data_url
            .starts_with("data:image/png;base64,")
        {
            return Err(VerificationError {
                code: "invalid_render_response",
                message: format!("Page {expected_page} was not returned as a PNG image"),
            });
        }
        if rendered_page.image_data_url.len() > MAX_RENDER_IMAGE_DATA_URL_BYTES {
            return Err(VerificationError {
                code: "image_too_large",
                message: format!("The rendered image for page {expected_page} is too large"),
            });
        }
        total_data_url_bytes =
            total_data_url_bytes.saturating_add(rendered_page.image_data_url.len());
        if total_data_url_bytes > MAX_RENDER_TOTAL_DATA_URL_BYTES {
            return Err(VerificationError {
                code: "images_too_large",
                message: "The combined rendered page images are too large".to_string(),
            });
        }

        metadata.push(json!({
            "page": rendered_page.page,
            "width": rendered_page.width,
            "height": rendered_page.height,
            "mimeType": "image/png"
        }));
        images.push(rendered_page.image_data_url);
    }

    Ok(VerificationToolResult {
        success: true,
        payload: json!({
            "status": "success",
            "pageCount": reply.page_count,
            "pages": metadata
        }),
        images,
    })
}

async fn compile(
    window: &WindowContext,
    project_path: &str,
    tab_id: &str,
    context: &VerificationContext,
    canonical_project: &str,
    cancelled: &CancellationToken,
) -> VerificationToolResult {
    let request_id = format!(
        "verification-compile-{}",
        window.service.verification.next_request_id.fetch_add(1, Ordering::Relaxed)
    );
    let operation = match window.service.latex.operations.register_verification(
        &window.id, project_path, &request_id, cancelled.child_token(),
    ) {
        Ok(operation) => operation,
        Err(error) => return compile_target_failure("compile_failed", &error, Some(context)),
    };
    let backend = compiler_backend_name(context.backend);
    let engine = if context.auto_engine { "auto" } else { tex_engine_name(context.engine) };
    let _ = window.emit(
        "catalex-verification-compile",
        VerificationCompileEvent {
            request_id: request_id.clone(),
            tab_id: tab_id.to_string(),
            project_path: project_path.to_string(),
            root_id: context.root_id.clone(),
            main_file: context.target_path.clone(),
            backend: backend.to_string(),
            engine: engine.to_string(),
            status: "started".to_string(),
            duration_ms: None,
            error: None,
            diagnostics: Vec::new(),
        },
    );

    let started_at = Instant::now();
    let app = window.service.clone();
    let compiler_state = window.service.latex
        .clone();
    let compile_result = crate::latex::compile_latex_published(
        &app,
        &compiler_state,
        context.compile_inputs(project_path),
        None,
        operation.clone(),
    ).await;
    let stopped = compiler_state.operations.finish(&window.id, project_path, &request_id, &operation,
        compile_result.as_ref().err().map(|e| e.message.as_str()));
    let cleanup_failed = compile_result.as_ref().err().is_some_and(|error| error.message.starts_with(crate::compile_process::CLEANUP_FAILED));
    let compilation_cancelled = !cleanup_failed && (stopped || compile_result.as_ref().err().is_some_and(|error| error.code == "cancelled"));
    // Always send a terminal event after the compiler releases its lock. A
    // cancelled turn releases the renderer queue without publishing its result.
    let duration_ms = started_at.elapsed().as_millis() as u64;

    // A forced TeX run can publish an inspectable PDF even when the build failed.
    let (actual_engine, mut diagnostics, event_error, pdf, page_count, pdf_size) = match compile_result {
        Ok(result) => (
            result.actual_engine, result.diagnostics, result.compile_error,
            Some(result.pdf), result.page_count, Some(result.pdf_size),
        ),
        Err(error) => (
            error.actual_engine, error.diagnostics, Some(error.message), None, None, None,
        ),
    };
    let event_error = event_error.map(|message| bounded_text(&message));
    if let Some(message) = &event_error {
        if !diagnostics.iter().any(|item| item.severity == "error") {
            diagnostics.insert(0, crate::latex::CompileDiagnostic {
                severity: "error", message: message.clone(), file: None, line: None, end_line: None,
            });
        }
    }
    let success_value = event_error.is_none();
    let mut payload = json!({
        "status": if success_value { "success" } else { "error" },
        "rootFile": context.target_path,
        "rootFolder": context.root_folder,
        "chosenByUser": chosen_by_user(context),
        "backend": backend,
        "engine": engine,
        "actualEngine": actual_engine,
        "durationMs": duration_ms,
        "pdfAvailable": pdf.is_some(),
        "pageCount": page_count,
        "diagnostics": diagnostics
    });
    if let Some(size) = pdf_size {
        payload["pdfBytes"] = json!(size);
    }

    let state = window.service.verification
        .clone();
    {
        let mut results = state.last_compile_results.lock().await;
        if !cancelled.is_cancelled() && !compilation_cancelled {
            results.insert(canonical_project.to_string(), payload.clone());
        }
    }

    if success_value && !cancelled.is_cancelled() && !compilation_cancelled {
        if let Some(pdf) = pdf {
            state.save_pdf(VerificationPdf {
                window_id: window.id.clone(),
                project_path: project_path.to_string(),
                request_id: request_id.clone(),
                pdf,
            }).await;
        }
    }
    let was_cancelled = cancelled.is_cancelled() || compilation_cancelled;
    let _ = window.emit(
        "catalex-verification-compile",
        VerificationCompileEvent {
            request_id: request_id.clone(),
            tab_id: tab_id.to_string(),
            project_path: project_path.to_string(),
            root_id: context.root_id.clone(),
            main_file: context.target_path.clone(),
            backend: backend.to_string(),
            engine: engine.to_string(),
            status: if was_cancelled { "cancelled" } else if success_value { "succeeded" } else { "failed" }.to_string(),
            duration_ms: Some(duration_ms),
            error: if was_cancelled { None } else { event_error },
            diagnostics: if was_cancelled { Vec::new() } else { diagnostics },
        },
    );

    if compilation_cancelled && !cancelled.is_cancelled() {
        return failure("compile_cancelled", "Compilation cancelled by user");
    }
    if was_cancelled {
        return failure("turn_cancelled", concat!(env!("APP_BRAND_NAME"), " agent turn cancelled"));
    }

    VerificationToolResult {
        success: success_value,
        payload,
        images: Vec::new(),
    }
}

async fn diagnostics(window: &WindowContext, canonical_project: &str) -> VerificationToolResult {
    let last_compile = window.service.verification
        .last_compile_results
        .lock()
        .await
        .get(canonical_project)
        .cloned();
    let Some(last_compile) = last_compile else {
        return success(json!({
            "status": "not_compiled",
            "pdfAvailable": false,
            "pageCount": null,
            "diagnostics": [],
            "message": concat!("No ", env!("APP_BRAND_NAME"), " verification compile has run for this project yet")
        }));
    };

    success(json!({
        "status": "success",
        "pdfAvailable": last_compile["pdfAvailable"],
        "pageCount": last_compile["pageCount"],
        "compileStatus": last_compile.get("status").cloned().unwrap_or(Value::Null),
        "rootFile": last_compile.get("rootFile").cloned().unwrap_or(Value::Null),
        "backend": last_compile.get("backend").cloned().unwrap_or(Value::Null),
        "engine": last_compile.get("engine").cloned().unwrap_or(Value::Null),
        "actualEngine": last_compile.get("actualEngine").cloned().unwrap_or(Value::Null),
        "durationMs": last_compile.get("durationMs").cloned().unwrap_or(Value::Null),
        "diagnostics": last_compile.get("diagnostics").cloned().unwrap_or_else(|| json!([]))
    }))
}

fn workspace_root(context: &VerificationContext) -> Value {
    json!({
        "id": (!context.root_id.is_empty()).then_some(&context.root_id),
        "file": (!context.target_path.is_empty()).then_some(&context.target_path),
        "folder": context.root_folder,
        "chosenByUser": chosen_by_user(context),
        "backend": compiler_backend_name(context.backend),
        "engine": if context.auto_engine { "auto" } else { tex_engine_name(context.engine) }
    })
}

async fn workspace_state(
    window: &WindowContext,
    project_path: &str,
    canonical_project: &str,
    context: Option<&VerificationContext>,
) -> VerificationToolResult {
    let last_compile = window.service.verification
        .last_compile_results
        .lock()
        .await
        .get(canonical_project)
        .cloned();
    let last_compile_summary = last_compile.as_ref().map(|compile| {
        json!({
            "status": compile.get("status").cloned().unwrap_or(Value::Null),
            "rootFile": compile.get("rootFile").cloned().unwrap_or(Value::Null),
            "durationMs": compile.get("durationMs").cloned().unwrap_or(Value::Null),
            "pdfAvailable": compile["pdfAvailable"],
            "pageCount": compile["pageCount"],
            "pdfBytes": compile.get("pdfBytes").cloned().unwrap_or(Value::Null),
            "diagnosticCount": compile
                .get("diagnostics")
                .and_then(Value::as_array)
                .map_or(0, Vec::len)
        })
    });
    success(json!({
        "status": "success",
        "server": { "id": "catalex", "name": concat!(env!("APP_BRAND_NAME"), " Workspace") },
        "projectPath": project_path,
        "root": context.map(workspace_root),
        "lastCompile": last_compile_summary,
        "capabilities": ["compile", "diagnostics", "render_page", "read_page", "workspace_state"],
        "limits": {
            "maxRenderPages": MAX_RENDER_PAGES,
            "maxReadPages": MAX_READ_PAGES,
            "maxPageTextBytes": MAX_PAGE_TEXT_BYTES,
            "maxConcurrentCompilations": crate::latex::MAX_CONCURRENT_COMPILATIONS,
            "maxPendingRenderRequests": MAX_PENDING_RENDER_REQUESTS,
            "renderTargetWidth": RENDER_TARGET_WIDTH,
            "maxTextCharacters": MAX_TOOL_TEXT_CHARS
        }
    }))
}

fn compile_target_failure(
    code: &str,
    message: impl AsRef<str>,
    context: Option<&VerificationContext>,
) -> VerificationToolResult {
    let mut result = failure(code, message);
    result.payload["rootFile"] = json!(context
        .map(|context| context.target_path.as_str())
        .filter(|path| !path.is_empty()));
    result.payload["rootFolder"] = json!(context.map_or("", |context| context.root_folder.as_str()));
    result.payload["chosenByUser"] = context
        .map(chosen_by_user)
        .unwrap_or_else(|| json!({"rootFile": false, "rootFolder": false}));
    result.payload["actualEngine"] = Value::Null;
    result.payload["pdfAvailable"] = json!(false);
    result.payload["pageCount"] = Value::Null;
    if let Some(context) = context {
        result.payload["backend"] = json!(compiler_backend_name(context.backend));
        result.payload["engine"] = json!(if context.auto_engine {
            "auto"
        } else {
            tex_engine_name(context.engine)
        });
    }
    result
}

async fn inspect_pages(
    window: &WindowContext,
    project_path: &str,
    tab_id: &str,
    context: &VerificationContext,
    pages: Vec<u32>,
    target_width: Option<u32>,
    cancelled: &CancellationToken,
) -> VerificationToolResult {
    let state = &window.service.verification;
    let render_request_id = format!(
        "verification-render-{}",
        state.next_request_id.fetch_add(1, Ordering::Relaxed)
    );
    let (reply_sender, reply_receiver) = oneshot::channel();
    {
        let mut waiters = state.render_waiters.lock().await;
        if waiters.len() >= MAX_PENDING_RENDER_REQUESTS {
            return VerificationToolResult {
                success: false,
                payload: render_error_payload(
                    "server_busy",
                    concat!(env!("APP_BRAND_NAME"), " Workspace has too many pending render requests"),
                    None,
                ),
                images: Vec::new(),
            };
        }
        waiters.insert(render_request_id.clone(), reply_sender);
    }

    if let Err(error) = window.emit(
        "catalex-verification-render-page",
        VerificationRenderRequestEvent {
            request_id: render_request_id.clone(),
            tab_id: tab_id.to_string(),
            project_path: project_path.to_string(),
            root_id: context.root_id.clone(),
            pages: pages.clone(),
            target_width,
        },
    ) {
        state.render_waiters.lock().await.remove(&render_request_id);
        return VerificationToolResult {
            success: false,
            payload: render_error_payload(
                "render_failed",
                format!("Failed to start {PRODUCT_NAME}'s PDF renderer: {error}"),
                None,
            ),
            images: Vec::new(),
        };
    }

    let reply_result = tokio::select! {
        biased;
        _ = cancelled.cancelled() => {
            state.render_waiters.lock().await.remove(&render_request_id);
            return failure("turn_cancelled", concat!(env!("APP_BRAND_NAME"), " agent turn cancelled"));
        }
        result = tokio::time::timeout(RENDER_TIMEOUT, reply_receiver) => result,
    };
    let reply = match reply_result {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => {
            state.render_waiters.lock().await.remove(&render_request_id);
            return VerificationToolResult {
                success: false,
                payload: render_error_payload(
                    "render_failed",
                    concat!(env!("APP_BRAND_NAME"), "'s PDF renderer stopped before returning the requested pages"),
                    None,
                ),
                images: Vec::new(),
            };
        }
        Err(_) => {
            state.render_waiters.lock().await.remove(&render_request_id);
            return VerificationToolResult {
                success: false,
                payload: render_error_payload(
                    "render_timeout",
                    concat!(env!("APP_BRAND_NAME"), "'s PDF renderer timed out after 45 seconds"),
                    None,
                ),
                images: Vec::new(),
            };
        }
    };

    if reply.status != "success" {
        return VerificationToolResult {
            success: false,
            payload: render_error_payload(
                normalized_render_error_code(reply.code.as_deref()),
                reply
                    .message
                    .as_deref()
                    .unwrap_or(concat!(env!("APP_BRAND_NAME"), " could not render the requested PDF pages")),
                reply.page_count,
            ),
            images: Vec::new(),
        };
    }

    let result = if target_width.is_some() {
        render_reply_to_result(&pages, reply)
    } else {
        text_reply_to_result(&pages, reply)
    };
    match result {
        Ok(result) => result,
        Err(error) => VerificationToolResult {
            success: false,
            payload: render_error_payload(error.code, error.message, None),
            images: Vec::new(),
        },
    }
}

/// Execute a semantic Catalex verification operation. This service is shared by
/// the MCP transport and never accepts arbitrary filesystem or UI actions.
pub async fn execute_tool(
    window: &WindowContext,
    project_path: &str,
    tab_id: &str,
    context: Option<&VerificationContext>,
    tool: &str,
    arguments: &Value,
    cancelled: &CancellationToken,
) -> VerificationToolResult {
    if cancelled.is_cancelled() {
        return failure("turn_cancelled", concat!(env!("APP_BRAND_NAME"), " agent turn cancelled"));
    }
    // An unresolved selection describes a compile error. Diagnostics can still
    // report the last build, and rendering handles it as a missing target.
    let context = if matches!(tool, "diagnostics" | "render_page" | "read_page") {
        context.filter(|context| !context.has_unresolved_selection())
    } else {
        context
    };
    let canonical_project = match validate_project_scope(project_path, context) {
        Ok(project) => project,
        Err(error) if tool == "compile" => {
            return compile_target_failure(error.code, error.message, context);
        }
        Err(error) if tool == "workspace_state" => {
            let mut result = failure(error.code, error.message);
            result.payload["projectPath"] = json!(project_path);
            result.payload["root"] = json!(context.map(workspace_root));
            return result;
        }
        Err(error) => return failure(error.code, error.message),
    };

    match tool {
        "compile" => {
            if let Err(error) = require_empty_arguments(arguments, tool) {
                return failure(error.code, error.message);
            }
            let Some(context) = context else {
                return compile_target_failure(
                    "missing_root",
                    concat!("The active ", env!("APP_BRAND_NAME"), " project does not contain a compilable LaTeX root"),
                    None,
                );
            };
            compile(window, project_path, tab_id, context, &canonical_project, cancelled).await
        }
        "diagnostics" => {
            if let Err(error) = require_empty_arguments(arguments, tool) {
                return failure(error.code, error.message);
            }
            diagnostics(window, &canonical_project).await
        }
        "workspace_state" => {
            if let Err(error) = require_empty_arguments(arguments, tool) {
                return failure(error.code, error.message);
            }
            workspace_state(window, project_path, &canonical_project, context).await
        }
        "render_page" | "read_page" => {
            let pages = match parse_page_arguments(tool, arguments) {
                Ok(pages) => pages,
                Err(error) => return failure(error.code, error.message),
            };
            let Some(context) = context else {
                return VerificationToolResult {
                    success: false,
                    payload: render_error_payload(
                        "missing_pdf",
                        concat!("The active ", env!("APP_BRAND_NAME"), " project does not contain a compiled LaTeX document"),
                        None,
                    ),
                    images: Vec::new(),
                };
            };
            let target_width = (tool == "render_page").then_some(RENDER_TARGET_WIDTH);
            inspect_pages(window, project_path, tab_id, context, pages, target_width, cancelled).await
        }
        _ => failure(
            "unknown_tool",
            format!("{PRODUCT_NAME} Workspace does not provide the semantic operation `{tool}`"),
        ),
    }
}


use crate::workspace_mcp::{no_input, ToolCall, ToolDef, ToolFuture};

fn run_build_tool(call: ToolCall) -> ToolFuture {
    Box::pin(async move {
        execute_tool(
            &call.window,
            &call.scope.project_path,
            &call.tab_id,
            call.scope.context.as_ref(),
            call.name,
            &call.arguments,
            &call.scope.cancelled,
        )
        .await
    })
}

fn page_input(limit: usize) -> Value {
    json!({
            "type":"object", "properties":{"pages":{"type":"array","items":{"type":"integer","minimum":1},"minItems":1,"maxItems":limit,"uniqueItems":true}},
            "required":["pages"],"additionalProperties":false
        })
}

/// Building and inspecting the draft's LaTeX document.
pub(crate) const TOOLS: &[ToolDef] = &[
    ToolDef {
        name: "compile",
        description: "Compile the draft with app settings. Returns status, diagnostics, pdfAvailable and pageCount.",
        input: no_input,
        waits_on_app: false,
        run: run_build_tool,
    },
    ToolDef {
        name: "diagnostics",
        description: "Read the latest compile diagnostics and engine.",
        input: no_input,
        waits_on_app: false,
        run: run_build_tool,
    },
    ToolDef {
        name: "workspace_state",
        description: "Read the draft root, compiler settings and last compile status.",
        input: no_input,
        waits_on_app: false,
        run: run_build_tool,
    },
    ToolDef {
        name: "render_page",
        description: "Render compiled draft pages as PNG images.",
        input: || page_input(MAX_RENDER_PAGES),
        waits_on_app: false,
        run: run_build_tool,
    },
    ToolDef {
        name: "read_page",
        description: "Read selectable text from compiled draft pages in request order.",
        input: || page_input(MAX_READ_PAGES),
        waits_on_app: false,
        run: run_build_tool,
    },
];
pub async fn resolve_verification_render_request(
    state: &VerificationServiceState,
    request_id: String,
    result: VerificationRenderReply,
) -> Result<(), String> {
    let sender = state
        .render_waiters
        .lock()
        .await
        .remove(&request_id)
        .ok_or_else(|| format!("No active {PRODUCT_NAME} render request matches `{request_id}`"))?;
    sender
        .send(result)
        .map_err(|_| concat!("The ", env!("APP_BRAND_NAME"), " render request is no longer active").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn results_say_which_compile_settings_are_the_users_own() {
        let context = |folder: &str, chosen| VerificationContext {
            root_id: "main.tex".into(), target_path: "main.tex".into(), root_folder: folder.into(),
            main_file_chosen: chosen, backend: crate::latex::CompilerBackend::Tectonic,
            engine: crate::latex::TexEngine::XeLaTeX, auto_engine: true, installation: None,
        };
        assert_eq!(chosen_by_user(&context("", false)), json!({"rootFile": false, "rootFolder": false}));
        assert_eq!(chosen_by_user(&context("paper", true)), json!({"rootFile": true, "rootFolder": true}));
        // Requests from before this field existed mean an automatic main file.
        let old: VerificationContext = serde_json::from_value(json!({"rootId":"a.tex","targetPath":"a.tex","backend":"tectonic","engine":"xelatex"})).unwrap();
        assert!(!old.main_file_chosen);
        assert_eq!(old.compile_inputs("/project").installation, None);
    }

    #[test]
    fn verification_forwards_the_selected_latex_installation() {
        for installation in [None, Some("/custom/tex/bin")] {
            let context: VerificationContext = serde_json::from_value(json!({
                "rootId":"main.tex", "targetPath":"main.tex", "backend":"latexmk",
                "engine":"xelatex", "installation":installation
            })).unwrap();
            assert_eq!(context.compile_inputs("/project").installation.as_deref(), installation);
        }
    }
    use std::fs;
    use tempfile::TempDir;

    fn test_window(dir: &Path) -> WindowContext {
        let service = Arc::new(crate::host::ServiceState {
            custom_extensions: std::sync::Arc::new(crate::custom_extensions::CustomExtensionService::new(dir.join("data"))),
            reviewer_chat_storage: None,
            bound_project_storage: None,
            data_dir: dir.join("data"),
            cache_dir: dir.join("cache"),
            resource_dir: dir.join("resources"),
            cli_updates: Default::default(),
            claude: Default::default(),
            codex: Default::default(),
            pi: Default::default(),
            antigravity: Default::default(),
            latex: Default::default(),
            verification: Default::default(),
            comments: Default::default(),
            project_files: Default::default(),
            questions: Default::default(),
            zotero: Default::default(),
        });
        WindowContext { service, id: "verification-test".into() }
    }

    #[tokio::test]
    async fn compile_target_errors_report_settings_before_launching_a_compiler() {
        let dir = TempDir::new().unwrap();
        let window = test_window(dir.path());
        let project = dir.path().to_str().unwrap();
        fs::create_dir(dir.path().join("paper")).unwrap();
        let cancelled = CancellationToken::new();
        let chosen_file = VerificationContext {
            root_id: String::new(),
            target_path: "paper/main.tex".into(),
            root_folder: "paper".into(),
            main_file_chosen: true,
            backend: crate::latex::CompilerBackend::Latexmk,
            engine: crate::latex::TexEngine::Latex,
            auto_engine: false, installation: None,
        };
        let chosen_folder = VerificationContext {
            target_path: String::new(),
            root_folder: "missing".into(),
            main_file_chosen: false,
            ..chosen_file.clone()
        };
        let vanished_file = VerificationContext {
            root_id: "paper/main.tex".into(),
            ..chosen_file.clone()
        };
        for (context, code, file, chosen) in [
            (&chosen_file, "missing_root", json!("paper/main.tex"), true),
            (&chosen_folder, "missing_root", Value::Null, false),
            (&vanished_file, "invalid_root", json!("paper/main.tex"), true),
        ] {
            let compile = execute_tool(
                &window, project, "tab", Some(context), "compile", &json!({}), &cancelled,
            ).await;
            assert!(!compile.success);
            assert_eq!(compile.payload["code"], code);
            assert_eq!(compile.payload["pdfAvailable"], false);
            assert_eq!(compile.payload.get("pageCount"), Some(&Value::Null));
            assert_eq!(compile.payload["rootFile"], file);
            assert_eq!(compile.payload["rootFolder"], context.root_folder);
            assert_eq!(compile.payload["chosenByUser"], json!({"rootFile": chosen, "rootFolder": true}));
            assert_eq!(compile.payload.get("actualEngine"), Some(&Value::Null));
            let state = execute_tool(
                &window, project, "tab", Some(context), "workspace_state", &json!({}), &cancelled,
            ).await;
            assert!(!state.success);
            assert_eq!(state.payload["code"], code);
            assert_eq!(state.payload["root"]["file"], file);
            assert_eq!(state.payload["root"]["folder"], context.root_folder);
            assert_eq!(state.payload["root"]["chosenByUser"], compile.payload["chosenByUser"]);
        }

        let compile = execute_tool(
            &window, project, "tab", None, "compile", &json!({}), &cancelled,
        ).await;
        assert!(!compile.success);
        assert_eq!(compile.payload["code"], "missing_root");
        assert_eq!(compile.payload.get("rootFile"), Some(&Value::Null));
        assert_eq!(compile.payload["rootFolder"], "");
        assert_eq!(compile.payload["chosenByUser"], json!({"rootFile": false, "rootFolder": false}));

        let render = execute_tool(
            &window, project, "tab", Some(&chosen_file), "render_page",
            &json!({"pages": [1]}), &cancelled,
        ).await;
        assert_eq!(render.payload["code"], "missing_pdf");
    }

    // Exercise the real publication and MCP paths without requiring a local TeX installation.
    #[cfg(unix)]
    #[tokio::test]
    async fn compile_distinguishes_errors_warnings_and_missing_output() -> std::io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new()?;
        let window = test_window(dir.path());
        let project = dir.path().join("project");
        fs::create_dir(&project)?;
        let project = project.to_string_lossy();
        let compiler = dir.path().join("latexmk");
        fs::write(dir.path().join("pdflatex"), "")?;
        let mut context = VerificationContext {
            root_id: "main.tex".into(), target_path: "main.tex".into(), root_folder: String::new(),
            backend: crate::latex::CompilerBackend::Latexmk, engine: crate::latex::TexEngine::Latex,
            auto_engine: false, installation: Some(dir.path().to_string_lossy().into_owned()),
            main_file_chosen: false,
        };
        let cancelled = CancellationToken::new();
        let mut saved = 0;
        for (name, exit, log, pdf, clean) in [
            ("warning", 0, "LaTeX Font Warning: test", true, true),
            ("eight_bit", 0, r"Glyph \0272\nLaTeX Font Warning: test", true, true),
            ("warning_exit", 12, "LaTeX Font Warning: test", true, false),
            ("error", 0, "! Missing $ inserted.", true, false),
            ("forced", 12, "! Misplaced alignment tab character &.", true, false),
            ("silent", 12, "", true, false),
            ("missing", 12, "", false, false),
        ] {
            context.target_path = format!("{name}.tex");
            context.root_id = context.target_path.clone();
            fs::write(Path::new(&*project).join(&context.target_path), "source")?;
            let output = if pdf {
                format!("echo PDF > {name}.pdf\necho 'Output written on {name}.pdf (2 pages).' >> {name}.log")
            } else { String::new() };
            fs::write(&compiler, format!("#!/bin/sh\nprintf '%b\\n' '{log}' > {name}.log\n{output}\nexit {exit}\n"))?;
            fs::set_permissions(&compiler, fs::Permissions::from_mode(0o755))?;
            let result = compile(&window, &project, "tab", &context, &project, &cancelled).await;
            let status = if clean { "success" } else { "error" };
            assert_eq!(result.success, clean, "{name}: {:?}", result.payload);
            assert_eq!(result.payload["status"], status);
            assert_eq!(result.payload["diagnostics"][0]["severity"], if clean { "warning" } else { "error" });
            let diagnostics = diagnostics(&window, &project).await.payload;
            let state = workspace_state(&window, &project, &project, Some(&context)).await.payload;
            assert_eq!(diagnostics["compileStatus"], status);
            assert_eq!(diagnostics["diagnostics"], result.payload["diagnostics"]);
            assert_eq!(state["lastCompile"]["status"], status);
            assert!(state["capabilities"].as_array().is_some_and(|c| c.contains(&json!("read_page"))));
            for payload in [&result.payload, &diagnostics, &state["lastCompile"]] {
                assert_eq!(payload["pdfAvailable"], pdf, "{name}: {payload}");
                assert_eq!(payload.get("pageCount"), Some(&json!(pdf.then_some(2))));
            }
            if pdf {
                assert_eq!(result.payload["pdfBytes"], 4);
            }
            saved += usize::from(clean);
            assert_eq!(window.service.verification.compile_pdfs.lock().await.len(), saved);
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires installed latexmk and pdfLaTeX"]
    async fn compile_reports_partial_pdf_errors_and_warning_only_success() -> Result<(), Box<dyn std::error::Error>> {
        let dir = TempDir::new()?;
        let window = test_window(dir.path());
        let project = dir.path().join("project");
        fs::create_dir(&project)?;
        let project = project.to_string_lossy();
        for (name, body, clean) in [
            ("broken", "Hello & world", false),
            ("warning", r"\PackageWarning{example}{Harmless}Hello", true),
        ] {
            let file = format!("{name}.tex");
            fs::write(Path::new(&*project).join(&file),
                format!(r"\documentclass{{article}}\begin{{document}}{body}\newpage Second\end{{document}}"))?;
            let context = VerificationContext {
                root_id: file.clone(), target_path: file, root_folder: String::new(),
                backend: crate::latex::CompilerBackend::Latexmk, engine: crate::latex::TexEngine::Latex,
                auto_engine: false, installation: None, main_file_chosen: false,
            };
            let result = compile(&window, &project, "tab", &context, &project, &CancellationToken::new()).await;
            assert_eq!(result.success, clean, "{:?}", result.payload);
            assert_eq!(result.payload["pdfAvailable"], true);
            assert_eq!(result.payload["pageCount"], 2);
            assert_eq!(result.payload["status"], if clean { "success" } else { "error" });
            assert_eq!(result.payload["diagnostics"][0]["severity"], if clean { "warning" } else { "error" });
            assert!(crate::latex::latest_window_pdf(&window.service.latex, &window.id, &project).await.is_some());
            assert_eq!(window.service.verification.compile_pdfs.lock().await.len(), usize::from(clean));
            if !clean {
                let preview = crate::latex::compile_latex(
                    window.clone(), &window.service.latex, context.compile_inputs(&project), 1, None, None,
                ).await;
                assert!(preview.is_ok_and(|bytes| bytes.starts_with(b"%PDF-")));
            }
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires installed latexmk, pdfLaTeX, XeLaTeX and LuaLaTeX"]
    async fn compile_reports_actual_engine_and_preserves_it_in_diagnostics() {
        let dir = TempDir::new().unwrap();
        let window = test_window(dir.path());
        let project = dir.path().join("project");
        fs::create_dir(&project).unwrap();
        let project = project.to_str().unwrap();
        let cancelled = CancellationToken::new();
        for (name, source, engine, auto, expected, succeeds) in [
            ("auto", r"\documentclass{article}\begin{document}Hello\end{document}", crate::latex::TexEngine::Latex, true, Some("pdflatex"), true),
            ("fallback", r"\documentclass{article}\usepackage{fontspec}\begin{document}Hello\end{document}", crate::latex::TexEngine::Latex, true, Some("xelatex"), true),
            ("lua", r"\documentclass{article}\begin{document}Hello\end{document}", crate::latex::TexEngine::LuaLaTeX, false, Some("lualatex"), true),
            ("broken", r"\documentclass{article}\begin{document}\input{missing}\end{document}", crate::latex::TexEngine::XeLaTeX, false, Some("xelatex"), false),
            ("missing", "", crate::latex::TexEngine::Latex, true, None, false),
        ] {
            let file = format!("{name}.tex");
            if !source.is_empty() { fs::write(Path::new(project).join(&file), source).unwrap(); }
            let context = VerificationContext { root_id: file.clone(), target_path: file.clone(),
                root_folder: String::new(), backend: crate::latex::CompilerBackend::Latexmk, engine, auto_engine: auto, installation: None, main_file_chosen: false };
            let result = compile(&window, project, "tab", &context, project, &cancelled).await;
            assert_eq!(result.success, succeeds, "{name}: {:?}", result.payload);
            assert_eq!(result.payload["actualEngine"], json!(expected), "{name}");
            assert_eq!(result.payload["pdfAvailable"], succeeds, "{name}");
            assert_eq!(result.payload.get("pageCount"), Some(&json!(succeeds.then_some(1))), "{name}");
            assert_eq!(result.payload["engine"], if auto { "auto" } else { tex_engine_name(engine) });
            let saved = diagnostics(&window, project).await.payload;
            assert_eq!(saved["actualEngine"], json!(expected), "{name}");
            assert_eq!(saved["rootFile"], file);
            assert_eq!(workspace_state(&window, project, project, Some(&context)).await.payload["root"]["engine"], result.payload["engine"]);
        }
        fs::create_dir(Path::new(project).join("paper")).unwrap();
        fs::write(Path::new(project).join("shared.tex"), "Draft shared content").unwrap();
        fs::write(Path::new(project).join("paper/main.tex"), r"\documentclass{article}\begin{document}\input{../shared}\end{document}").unwrap();
        let context = VerificationContext {
            root_id: "paper/main.tex".into(), target_path: "paper/main.tex".into(),
            root_folder: "paper".into(), backend: crate::latex::CompilerBackend::Latexmk,
            engine: crate::latex::TexEngine::Latex, auto_engine: false, installation: None, main_file_chosen: false };
        assert!(validate_project_scope(project, Some(&context)).is_ok());
        let state = workspace_state(&window, project, project, Some(&context)).await;
        assert_eq!(state.payload["root"]["folder"], "paper");
        assert_eq!(state.payload["root"]["file"], "paper/main.tex");
        let result = compile(&window, project, "tab", &context, project, &cancelled).await;
        assert!(result.success, "{:?}", result.payload);
    }

    #[tokio::test]
    async fn pdf_results_are_request_scoped_consumable_and_bounded() {
        let state = VerificationServiceState::default();
        for index in 0..=MAX_PENDING_COMPILE_PDFS {
            let output = tempfile::tempdir().unwrap();
            let pdf_path = output.path().join("preview.pdf");
            std::fs::write(&pdf_path, [index as u8]).unwrap();
            state.save_pdf(VerificationPdf {
                window_id: "window".into(), project_path: "/project".into(),
                request_id: index.to_string(),
                pdf: crate::latex::PublishedPdf { _output: Arc::new(output), pdf_path },
            }).await;
        }
        assert!(state.take_pdf("window", "/project", "0").await.is_none());
        assert!(state.take_pdf("other", "/project", "1").await.is_none());
        assert!(state.take_pdf("window", "/other", "1").await.is_none());
        let pdf = state.take_pdf("window", "/project", "1").await.unwrap();
        let copy = tempfile::tempdir().unwrap();
        let path = copy.path().join("snapshot.pdf");
        pdf.snapshot(&path).unwrap();
        std::fs::write(&path, [42]).unwrap();
        assert_eq!(pdf.bytes().await.unwrap(), [1]);
        assert!(state.take_pdf("window", "/project", "1").await.is_none());
        assert_eq!(state.take_pdf("window", "/project", "2").await.unwrap().bytes().await.unwrap(), [2]);
    }

    #[test]
    fn validates_unique_one_based_pages_and_tool_limits() {
        for (tool, limit) in [("render_page", 3), ("read_page", 5)] {
            let pages: Vec<u32> = (1..=limit).rev().collect();
            assert_eq!(parse_page_arguments(tool, &json!({"pages":pages})), Ok(pages));
            for (input, code) in [
                (json!({}), "invalid_arguments"),
                (json!({"pages":[]}), "invalid_arguments"),
                (json!({"pages":[1],"file":"a.pdf"}), "invalid_arguments"),
                (json!({"pages":[1,1]}), "duplicate_page"),
                (json!({"pages":[0]}), "invalid_page"),
                (json!({"pages":[-1]}), "invalid_page"),
                (json!({"pages":[1.5]}), "invalid_page"),
                (json!({"pages":[4294967296_u64]}), "invalid_page"),
                (json!({"pages":(1..=limit+1).collect::<Vec<_>>()}), "too_many_pages"),
            ] {
                assert_eq!(parse_page_arguments(tool, &input).err().map(|e| e.code), Some(code));
            }
        }
    }

    #[tokio::test]
    async fn read_page_uses_the_existing_snapshot_reply_channel() -> Result<(), Box<dyn std::error::Error>> {
        let dir = TempDir::new()?;
        let window = test_window(dir.path());
        let project = dir.path().to_string_lossy();
        fs::write(dir.path().join("main.tex"), "source")?;
        let context: VerificationContext = serde_json::from_value(json!({
            "rootId":"main.tex", "targetPath":"main.tex", "backend":"tectonic", "engine":"xelatex"
        }))?;
        let cancelled = CancellationToken::new();
        let input = json!({"pages":[2,1]});
        let request = execute_tool(&window, &project, "tab", Some(&context), "read_page", &input, &cancelled);
        let pages = json!([{"page":2,"text":"Second"},{"page":1,"text":"First"}]);
        let reply = serde_json::from_value(json!({
            "status":"success", "pageCount":2, "textPages":pages
        }))?;
        // Poll the request first so its waiter is registered before the reply.
        let (result, resolved) = tokio::join!(
            biased;
            request,
            resolve_verification_render_request(&window.service.verification, "verification-render-1".into(), reply)
        );
        resolved?;
        assert!(result.success && result.images.is_empty());
        assert_eq!(result.payload["pages"], pages);
        assert!(window.service.verification.render_waiters.lock().await.is_empty());
        Ok(())
    }

    #[test]
    fn read_page_checks_order_count_and_utf8_bytes() -> Result<(), serde_json::Error> {
        let reply = |pages: Value| serde_json::from_value(json!({
            "status":"success", "pageCount":3, "textPages":pages
        }));
        let text = "é".repeat(40_000);
        let pages = json!([{"page":3,"text":text},{"page":1,"text":""}]);
        let result = text_reply_to_result(&[3,1], reply(pages.clone())?);
        assert!(result.is_ok_and(|r| r.success && r.images.is_empty()
            && r.payload == json!({"status":"success","pageCount":3,"pages":pages})));
        for invalid in [
            Value::Null,
            json!([{"page":3,"text":""}]),
            json!([{"page":1,"text":""},{"page":3,"text":""}]),
        ] {
            assert_eq!(text_reply_to_result(&[3,1], reply(invalid)?).err().map(|e| e.code),
                Some("invalid_render_response"));
        }
        let oversized = reply(json!([{"page":1,"text":text + "x"}]))?;
        assert_eq!(text_reply_to_result(&[1], oversized).err().map(|e| e.code), Some("page_too_large"));
        Ok(())
    }

    #[test]
    fn rejects_roots_outside_the_project_scope() {
        let project = TempDir::new().unwrap();
        fs::write(project.path().join("main.tex"), "content").unwrap();
        let valid = VerificationContext {
            root_id: "main.tex".to_string(),
            target_path: "main.tex".to_string(),
            root_folder: String::new(),
            backend: crate::latex::CompilerBackend::Latexmk,
            engine: crate::latex::TexEngine::XeLaTeX,
            auto_engine: false, installation: None, main_file_chosen: false };
        assert!(validate_project_scope(project.path().to_str().unwrap(), Some(&valid)).is_ok());

        let invalid = VerificationContext {
            target_path: "../main.tex".to_string(),
            ..valid };
        assert_eq!(
            validate_project_scope(project.path().to_str().unwrap(), Some(&invalid))
                .unwrap_err()
                .code,
            "invalid_root"
        );
    }

    #[test]
    fn render_result_keeps_images_separate_from_bounded_metadata() {
        let image_data_url = "data:image/png;base64,iVBORw0KGgo=".to_string();
        let result = render_reply_to_result(
            &[2],
            VerificationRenderReply {
                status: "success".to_string(),
                code: None,
                message: None,
                page_count: Some(5),
                text_pages: None,
                pages: Some(vec![VerificationRenderedPage {
                    page: 2,
                    width: 900,
                    height: 1_273,
                    image_data_url: image_data_url.clone(),
                }]),
            },
        )
        .unwrap();

        assert!(result.success);
        assert_eq!(result.payload["pageCount"], json!(5));
        assert_eq!(result.payload["pages"][0]["page"], json!(2));
        assert_eq!(result.images, vec![image_data_url]);
        assert!(!result.payload.to_string().contains("data:image/png"));
    }
}
