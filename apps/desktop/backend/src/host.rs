//! Process-wide domain services and the small event boundary to Electron.
use serde::Serialize;
use serde_json::json;
use std::{io::Write, path::{Path, PathBuf}, sync::Arc};

pub type ServiceContext = Arc<ServiceState>;

pub struct ServiceState {
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub resource_dir: PathBuf,
    pub reviewer_chat_storage: Option<(PathBuf, String, PathBuf)>,
    pub(crate) bound_project_storage: Option<(PathBuf, crate::project_storage::ProjectStoragePaths, String)>,
    pub cli_updates: crate::cli_updates::CliUpdateState,
    pub claude: crate::claude::ClaudeProcessState,
    pub codex: crate::codex::CodexProcessState,
    pub pi: crate::pi::PiProcessState,
    pub antigravity: crate::antigravity::AntigravityProcessState,
    pub latex: crate::latex::LatexCompilerState,
    pub verification: crate::verification::VerificationServiceState,
    pub comments: Arc<crate::comments::CommentService>,
    pub project_files: Arc<crate::project_files::ProjectFiles>,
    pub questions: crate::agent_questions::AgentQuestions,
    pub custom_extensions: Arc<crate::custom_extensions::CustomExtensionService>,
    pub zotero: Arc<crate::zotero::ZoteroService>,
}

impl ServiceState {
    pub fn from_environment() -> Result<ServiceContext, String> {
        fn directory(name: &str) -> Result<PathBuf, String> {
            std::env::var_os(name)
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| format!("Missing service environment variable {name}"))
        }
        Ok(Self::with_storage(
            directory("CATALEX_DATA_DIR")?,
            directory("CATALEX_CACHE_DIR")?,
            directory("CATALEX_RESOURCE_DIR")?,
        ))
    }

    pub fn with_storage(
        data_dir: PathBuf,
        cache_dir: PathBuf,
        resource_dir: PathBuf,
    ) -> ServiceContext {
        let extensions = Arc::new(crate::custom_extensions::CustomExtensionService::new(data_dir.clone()));
        Self::with_bound_project(data_dir, cache_dir, resource_dir, None, None, extensions)
    }

    pub(crate) fn with_bound_project(
        data_dir: PathBuf,
        cache_dir: PathBuf,
        resource_dir: PathBuf,
        project: Option<(PathBuf, crate::project_storage::ProjectStoragePaths, String)>,
        retained: Option<&ServiceContext>,
        custom_extensions: Arc<crate::custom_extensions::CustomExtensionService>,
    ) -> ServiceContext {
        let reviewer_chat_storage = project.as_ref().map(|(root, paths, _)| {
            (root.clone(), paths.project_id.clone(), data_dir.with_file_name("sessions"))
        });
        let zotero = retained
            .map(|base| base.zotero.clone())
            .unwrap_or_else(|| Arc::new(crate::zotero::ZoteroService::new(data_dir.clone())));
        Arc::new(Self {
            data_dir,
            cache_dir,
            resource_dir,
            reviewer_chat_storage,
            bound_project_storage: project,
            cli_updates: retained.map(|base| base.cli_updates.clone()).unwrap_or_default(),
            claude: Default::default(),
            codex: Default::default(),
            pi: Default::default(),
            antigravity: Default::default(),
            latex: Default::default(),
            verification: Default::default(),
            comments: retained.map(|base| base.comments.clone()).unwrap_or_default(),
            project_files: retained.map(|base| base.project_files.clone()).unwrap_or_default(),
            questions: Default::default(),
            custom_extensions,
            zotero,
        })
    }

    pub(crate) fn bound_round_id(&self) -> Option<&str> {
        self.bound_project_storage.as_ref().map(|(_, _, id)| id.as_str())
    }

    pub(crate) fn reviewer_round_dir(&self) -> Option<&Path> {
        self.bound_project_storage.as_ref()?;
        self.data_dir.parent()
    }

    pub(crate) fn agent_project_role(&self) -> crate::project_storage::ProjectRole {
        use crate::project_storage::ProjectRole;
        match self.bound_project_storage {
            Some(_) => ProjectRole::Reviewer,
            None => ProjectRole::Author,
        }
    }

    pub(crate) fn agent_comment_root<'a>(&'a self, project_root: &'a str) -> &'a Path {
        self.bound_project_storage.as_ref().map_or(Path::new(project_root), |(source, _, _)| source.as_path())
    }

    /// Events without a window ID are broadcast by Electron to all windows.
    pub fn emit(&self, event: &str, payload: impl Serialize) -> Result<(), String> {
        let storage = self.bound_project_storage.as_ref()
            .map_or(&self.data_dir, |(_, paths, _)| &paths.data_dir);
        write_message(&json!({"event": event, "payload": payload, "storageContext": storage}))
    }

    pub fn emit_global(&self, event: &str, payload: impl Serialize) -> Result<(), String> {
        write_message(&json!({"event": event, "payload": payload}))
    }

    pub async fn close_window(&self, window_id: &str) {
        crate::git_credentials::close_window(window_id);
        self.project_files.close_window(window_id);
        self.questions.close_window(window_id);
        self.close_agent_processes(window_id).await;
    }

    pub(crate) async fn close_agent_processes(&self, window_id: &str) {
        tokio::join!(
            crate::claude::kill_process_for_window(&self.claude, window_id),
            crate::codex::kill_process_for_window(&self.codex, window_id),
            crate::pi::kill_process_for_window(&self.pi, window_id),
            crate::antigravity::close_window(&self.antigravity, window_id),
        );
    }
}

#[derive(Clone)]
pub struct WindowContext {
    pub service: ServiceContext,
    pub id: String,
}

impl WindowContext {
    pub fn label(&self) -> &str {
        &self.id
    }

    pub fn emit(&self, event: &str, payload: impl Serialize) -> Result<(), String> {
        write_message(&json!({"windowId": self.id, "event": event, "payload": payload}))
    }
}

/// Stdout is reserved for this protocol. One lock covers a complete line so
/// concurrent responses and filesystem/agent events cannot interleave.
pub fn write_message(message: &impl Serialize) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(message).map_err(|error| error.to_string())?;
    bytes.push(b'\n');
    let mut stdout = std::io::stdout().lock();
    stdout
        .write_all(&bytes)
        .map_err(|error| error.to_string())?;
    stdout.flush().map_err(|error| error.to_string())
}

/// Hold the same stdout lock across the header and payload, so events cannot
/// split a binary PDF response. The PDF bytes themselves are never serialized.
pub fn write_binary_message(id: u64, bytes: &[u8]) -> Result<(), String> {
    let header = serde_json::to_vec(&json!({"id": id, "binaryLength": bytes.len()}))
        .map_err(|error| error.to_string())?;
    let mut stdout = std::io::stdout().lock();
    stdout
        .write_all(&header)
        .and_then(|_| stdout.write_all(b"\n"))
        .and_then(|_| stdout.write_all(bytes))
        .and_then(|_| stdout.flush())
        .map_err(|error| error.to_string())
}
