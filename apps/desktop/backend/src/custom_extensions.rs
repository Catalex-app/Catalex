//! App-scoped extension registry. Drafts are data only. No code is run here.
use crate::extension_mcp::{discover_tools, ExtensionMcpSupervisor, Launch, Session};
use crate::{
    extension_manifest::{
        mcp_signature, validate_extension_id, ExtensionManifest, SidebarAction, SidebarItem,
        ValidationDiagnostic,
    },
    extensions::ExtensionPolicy,
    host::ServiceContext,
    project_storage::{resolve_project_storage, ProjectRole},
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::sync::Arc;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::Duration,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_FILE: usize = 2 * 1024 * 1024;
const MAX_TOTAL: usize = 10 * 1024 * 1024;
const MAX_FILES: usize = 200;

fn problem(e: io::Error) -> String {
    e.to_string()
}

// Only missing entries are optional. In particular a dangling link is never missing.
fn metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() || m.is_file() => {
            #[cfg(unix)]
            if m.is_file() && m.nlink() != 1 {
                return Err(format!("Hard links are not allowed: {}", path.display()));
            }
            Ok(Some(m))
        }
        Ok(_) => Err(format!(
            "Symlinks and special files are not allowed: {}",
            path.display()
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot inspect {}: {e}", path.display())),
    }
}

fn directory(path: &Path) -> Result<PathBuf, String> {
    // A trailing separator would otherwise make lstat follow a directory link.
    let normalized: PathBuf = path.components().collect();
    let path = normalized.as_path();
    if !metadata(path)?.is_some_and(|m| m.is_dir()) {
        return Err(format!("Expected a directory at {}", path.display()));
    }
    path.canonicalize().map_err(problem)
}

fn child_dir(root: &Path, name: &str) -> Result<PathBuf, String> {
    let path = root.join(name);
    if metadata(&path)?.is_none() {
        fs::create_dir(&path).map_err(problem)?;
    }
    let actual = directory(&path)?;
    if actual.parent() != Some(root) {
        return Err("Extension directory escapes storage.".into());
    }
    Ok(actual)
}

fn file_exists(path: &Path) -> Result<bool, String> {
    let Some(m) = metadata(path)? else {
        return Ok(false);
    };
    if !m.is_file() || path.canonicalize().map_err(problem)?.parent() != path.parent() {
        return Err(format!("Invalid extension file {}", path.display()));
    }
    Ok(true)
}

fn open_file(path: &Path) -> Result<fs::File, String> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let file = opts.open(path).map_err(problem)?;
    if !file.metadata().map_err(problem)?.is_file() {
        return Err("Expected a regular file.".into());
    }
    Ok(file)
}

fn read_json_checked<T: DeserializeOwned + Default>(path: &Path) -> Result<T, String> {
    if !file_exists(path)? {
        return Ok(T::default());
    }
    // Never include deserializer input (potentially a secret) in an RPC error.
    serde_json::from_reader(io::BufReader::new(open_file(path)?)).map_err(|e| {
        format!(
            "Cannot read {} at line {}, column {}.",
            path.display(),
            e.line(),
            e.column()
        )
    })
}

fn new_file(path: &Path, executable: bool) -> Result<fs::File, String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(if executable { 0o700 } else { 0o600 });
    #[cfg(not(unix))]
    let _ = executable;
    opts.open(path).map_err(problem)
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    file_exists(path)?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4()));
    let mut file = new_file(&tmp, false)?;
    let result = (|| {
        serde_json::to_writer(&mut file, value).map_err(|e| e.to_string())?;
        file.sync_all().map_err(problem)?;
        drop(file);
        fs::rename(&tmp, path).map_err(problem)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

pub fn project_extension_data_path(
    service: &ServiceContext,
    project_root: &str,
    id: &str,
) -> Result<PathBuf, String> {
    validate_extension_id(id)?;
    let paths = resolve_project_storage(service, project_root)?;
    let root = directory(&paths.data_dir)?;
    let path = child_dir(&root, "extensions")?.join(format!("{id}.json"));
    file_exists(&path)?;
    Ok(path)
}

#[derive(PartialEq)]
struct SnapshotFile {
    bytes: Vec<u8>,
    executable: bool,
}
type Files = BTreeMap<String, SnapshotFile>;

fn collect(dir: &Path, draft: bool) -> Result<Files, String> {
    let root = directory(dir)?;
    let mut pending = vec![root.clone()];
    let mut files = Files::new();
    let mut total = 0;
    let mut entries = 0;
    while let Some(folder) = pending.pop() {
        if !directory(&folder)?.starts_with(&root) {
            return Err("Directory escapes extension root.".into());
        }
        for entry in fs::read_dir(folder).map_err(problem)? {
            entries += 1;
            if entries > 1024 {
                return Err("Too many directory entries.".into());
            }
            let entry = entry.map_err(problem)?;
            let path = entry.path();
            let m = metadata(&path)?.ok_or("File disappeared during inspection.")?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "Paths must be UTF-8.")?;
            if name.contains(['\\', ':']) || name.chars().any(char::is_control) {
                return Err("Invalid file name.".into());
            }
            if draft && matches!(name.as_str(), ".git" | ".DS_Store" | "Thumbs.db") {
                continue;
            }
            if !path.canonicalize().map_err(problem)?.starts_with(&root) {
                return Err("File escapes extension directory.".into());
            }
            if m.is_dir() {
                pending.push(path);
                continue;
            }
            if files.len() >= MAX_FILES {
                return Err("At most 200 files are allowed.".into());
            }
            let mut bytes = Vec::new();
            let file = open_file(&path)?;
            #[cfg(unix)]
            {
                let opened = file.metadata().map_err(problem)?;
                if (opened.dev(), opened.ino(), opened.nlink()) != (m.dev(), m.ino(), 1) {
                    return Err("File changed during inspection.".into());
                }
            }
            file.take(MAX_FILE as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(problem)?;
            if bytes.len() > MAX_FILE {
                return Err("File exceeds 2 MB.".into());
            }
            total += bytes.len();
            if total > MAX_TOTAL {
                return Err("Extension exceeds 10 MB.".into());
            }
            let key = path
                .strip_prefix(&root)
                .map_err(|_| "Invalid path.")?
                .to_str()
                .ok_or("Invalid file name.")?
                .replace('\\', "/");
            #[cfg(unix)]
            let executable = m.mode() & 0o111 != 0;
            #[cfg(not(unix))]
            let executable = false;
            files.insert(key, SnapshotFile { bytes, executable });
        }
    }
    Ok(files)
}

// Frame both variable-length fields. Include executable permission in the trust decision.
fn digest(files: &Files) -> String {
    let mut hash = Sha256::new();
    for (name, file) in files {
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update([file.executable as u8]);
        hash.update((file.bytes.len() as u64).to_be_bytes());
        hash.update(&file.bytes);
    }
    format!("{:x}", hash.finalize())
}

fn parse(files: &Files) -> Result<ExtensionManifest, Vec<ValidationDiagnostic>> {
    let invalid = |message: String| vec![ValidationDiagnostic::error("extension.json", message)];
    let file = files
        .get("extension.json")
        .ok_or_else(|| invalid("Missing extension.json.".into()))?;
    let manifest: ExtensionManifest = serde_json::from_slice(&file.bytes)
        .map_err(|e| invalid(e.to_string().chars().take(512).collect()))?;
    let mut errors = manifest.validate();
    if let Some(m) = &manifest.mcp {
        if m.command.contains('/') {
            let path = m
                .command
                .split('/')
                .filter(|s| *s != ".")
                .collect::<Vec<_>>()
                .join("/");
            if !files.contains_key(&path) {
                errors.push(ValidationDiagnostic::error(
                    "mcp.command",
                    "Executable is missing from the extension directory.",
                ));
            }
        }
    }
    if errors.is_empty() {
        Ok(manifest)
    } else {
        Err(errors)
    }
}

#[derive(Default, Serialize)]
pub struct DraftFileDiff {
    added: usize,
    removed: usize,
    modified: usize,
    unchanged: usize,
    files: Vec<DiffEntry>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DiffEntry {
    path: String,
    change: &'static str,
    old_bytes: usize,
    new_bytes: usize,
    unified_diff: Option<String>,
}

fn unified(path: &str, a: &[u8], b: &[u8], budget: &mut usize) -> Option<String> {
    if *budget == 0 || a.len().max(b.len()) > 65536 || a.contains(&0) || b.contains(&0) {
        return None;
    }
    let diff = similar::TextDiff::configure()
        .timeout(Duration::from_millis(30))
        .diff_lines(std::str::from_utf8(a).ok()?, std::str::from_utf8(b).ok()?);
    let text = diff
        .unified_diff()
        .header(&format!("a/{path}"), &format!("b/{path}"))
        .to_string();
    if text.is_empty() || text.len() > 8192.min(*budget) {
        return None;
    }
    *budget -= text.len();
    Some(text)
}

fn compare(old: &Files, new: &Files) -> DraftFileDiff {
    let mut result = DraftFileDiff::default();
    let mut budget = 64 * 1024;
    for path in old.keys().chain(new.keys()).collect::<BTreeSet<_>>() {
        let (change, a, b) = match (old.get(path), new.get(path)) {
            (None, Some(b)) => {
                result.added += 1;
                ("added", &[][..], b.bytes.as_slice())
            }
            (Some(a), None) => {
                result.removed += 1;
                ("removed", a.bytes.as_slice(), &[][..])
            }
            (Some(a), Some(b)) if a != b => {
                result.modified += 1;
                ("modified", a.bytes.as_slice(), b.bytes.as_slice())
            }
            _ => {
                result.unchanged += 1;
                continue;
            }
        };
        if result.files.len() >= MAX_FILES {
            result.truncated = true;
            continue;
        }
        result.files.push(DiffEntry {
            path: path.clone(),
            change,
            old_bytes: a.len(),
            new_bytes: b.len(),
            unified_diff: unified(path, a, b, &mut budget),
        });
    }
    result
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftPreview {
    pub valid: bool,
    pub diagnostics: Vec<ValidationDiagnostic>,
    pub manifest: Option<ExtensionManifest>,
    pub digest: Option<String>,
    capabilities: Vec<String>,
    diff: DraftFileDiff,
    is_update: bool,
}

fn preview(dir: &Path, installed: Option<(&Path, &Registry)>) -> Result<DraftPreview, String> {
    let files = collect(dir, true)?;
    let manifest = match parse(&files) {
        Ok(m) => m,
        Err(diagnostics) => {
            return Ok(DraftPreview {
                diagnostics,
                ..Default::default()
            })
        }
    };
    let mut capabilities = Vec::new();
    if !manifest.settings.is_empty() {
        capabilities.push("Stores local settings.".into());
    }
    if manifest.settings.iter().any(|f| f.kind.secret()) {
        capabilities.push("Stores local secrets.".into());
    }
    if let Some(sidebar) = &manifest.sidebar {
        capabilities.push("Adds a sidebar panel.".into());
        for item in &sidebar.items {
            let SidebarItem::Action { action, .. } = item else {
                continue;
            };
            let capability = match action {
                SidebarAction::OpenSettings {} => continue,
                SidebarAction::OpenUrl { .. } => "Opens HTTPS links on click.",
                SidebarAction::CopyText { .. } => "Copies text to the clipboard on click.",
                SidebarAction::McpTool { .. } => "Calls local MCP tools on click.",
            };
            if !capabilities.iter().any(|s| s == capability) {
                capabilities.push(capability.into());
            }
        }
    }
    if manifest.roles.contains(&ProjectRole::Reviewer) {
        capabilities.push("Available in Reviewer projects.".into());
    }
    if manifest.mcp.is_some() {
        capabilities.push(
            "MCP runs local code as the same user, with access to your files and network.".into(),
        );
    }
    let old = installed
        .filter(|(_, state)| state.extensions.contains_key(&manifest.id))
        .map(|(root, _)| {
            let path = root.join(&manifest.id);
            if metadata(&path)?.is_none() {
                // A missing snapshot can be repaired by reviewing every file as added.
                Ok(Files::new())
            } else {
                collect(&path, false)
            }
        })
        .transpose()?;
    Ok(DraftPreview {
        valid: true,
        manifest: Some(manifest),
        digest: Some(digest(&files)),
        capabilities,
        is_update: old.is_some(),
        diff: compare(&old.unwrap_or_default(), &files),
        diagnostics: vec![],
    })
}

pub fn check_extension_dir(dir: &Path) -> DraftPreview {
    preview(dir, None).unwrap_or_else(|e| DraftPreview {
        diagnostics: vec![ValidationDiagnostic::error("draftDir", e)],
        ..Default::default()
    })
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SidebarOrder {
    author: Vec<String>,
    reviewer: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredExtensionRecord {
    enabled: bool,
    installed_digest: String,
    trusted_digest: String,
    trusted_mcp_signature: Option<String>,
    installed_at: String,
    source_path_hint: PathBuf,
    mcp_enabled: bool,
    enabled_tools: Vec<String>,
    discovered_tools: Vec<DiscoveredTool>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DiscoveredTool {
    pub name: String,
    pub description: String,
    #[serde(default = "default_tool_schema")]
    pub input_schema: Value,
}
pub(crate) fn default_tool_schema() -> Value {
    json!({"type":"object","properties":{}})
}

pub(crate) struct ActiveCustomExtensionTools {
    pub extension_id: String,
    pub prompt_rule: Option<String>,
    pub revocation_token: CancellationToken,
    pub tools: Vec<(String, DiscoveredTool)>,
}

#[derive(Clone, Copy)]
enum Access<'a> {
    Discovery,
    Sidebar(ProjectRole, &'a str),
    Agent(ProjectRole, &'a str),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Registry {
    version: u32,
    extensions: BTreeMap<String, StoredExtensionRecord>,
    sidebar_order: SidebarOrder,
}
impl Default for Registry {
    fn default() -> Self {
        Self {
            version: 1,
            extensions: BTreeMap::new(),
            sidebar_order: SidebarOrder::default(),
        }
    }
}

impl Registry {
    fn check_order(&self, order: &[String]) -> Result<(), String> {
        let mut seen = BTreeSet::new();
        if order
            .iter()
            .any(|id| !seen.insert(id) || (id != "zotero" && !self.extensions.contains_key(id)))
        {
            return Err("Unknown or duplicate sidebar extension.".into());
        }
        Ok(())
    }
    fn record(&self, id: &str) -> Result<&StoredExtensionRecord, String> {
        validate_extension_id(id)?;
        self.extensions
            .get(id)
            .ok_or_else(|| "Extension is not installed.".into())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledExtensionSummary {
    id: String,
    #[serde(flatten)]
    record: StoredExtensionRecord,
    manifest: Option<ExtensionManifest>,
    status: &'static str,
    trusted: bool,
    error: Option<String>,
    last_error: Option<String>,
    last_stderr: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionList {
    extensions: Vec<InstalledExtensionSummary>,
    sidebar_order: SidebarOrder,
}

type Values = BTreeMap<String, Value>;
type Secrets = BTreeMap<String, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionSettings {
    values: Values,
    secret_keys_set: Vec<String>,
}

#[derive(Serialize)]
pub struct StarterTemplateInfo {
    id: &'static str,
    label: &'static str,
}

const TEMPLATES: [StarterTemplateInfo; 2] = [
    StarterTemplateInfo {
        id: "declarative",
        label: "Declarative",
    },
    StarterTemplateInfo {
        id: "mcp-node",
        label: "MCP (Node)",
    },
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthoringInfo {
    sdk_dir: PathBuf,
    agents_guide_path: PathBuf,
    schema_path: PathBuf,
    cli_check_command: String,
    templates: [StarterTemplateInfo; 2],
    agent_prompt: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStarterResult {
    destination_dir: PathBuf,
    manifest_path: PathBuf,
}

fn resolve_sdk_root(resource_dir: &Path) -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    let resource_dir = {
        let _ = resource_dir;
        Path::new(env!("CARGO_MANIFEST_DIR")).join("resources")
    };
    let root = directory(
        &resource_dir
            .join(crate::branding::NAMESPACE)
            .join("extensions-sdk"),
    )?;
    let starters = directory(&root.join("starters"))?;
    for template in TEMPLATES {
        let dir = directory(&starters.join(template.id))?;
        if !file_exists(&dir.join("extension.json"))? {
            return Err(format!("Missing starter manifest in {}", dir.display()));
        }
    }
    for name in ["AGENTS.md", "extension.schema.json"] {
        if !file_exists(&root.join(name))? {
            return Err(format!("Missing {name} in {}", root.display()));
        }
    }
    Ok(root)
}

pub fn authoring_info(resource_dir: &Path) -> Result<AuthoringInfo, String> {
    let sdk_dir = resolve_sdk_root(resource_dir)?;
    let agents_guide_path = sdk_dir.join("AGENTS.md");
    let schema_path = sdk_dir.join("extension.schema.json");
    let executable = std::env::current_exe().map_err(problem)?;
    let path = executable.to_str().ok_or("Invalid executable path.")?;
    #[cfg(windows)]
    let command = format!("& '{}'", path.replace('\'', "''"));
    #[cfg(not(windows))]
    let command = format!("'{}'", path.replace('\'', "'\\''"));
    let cli_check_command = format!("{command} --check-extension . --json");
    let agent_prompt = format!(
        "Build a Catalex extension in my exported starter folder. Read {} and {} first. \
         Ask what I want it to do, prefer declarative actions, and explain any local code. \
         From the draft folder run {cli_check_command} and fix diagnostics until valid. \
         Leave installation and trust to me.",
        agents_guide_path.display(),
        schema_path.display(),
    );
    Ok(AuthoringInfo {
        sdk_dir,
        agents_guide_path,
        schema_path,
        cli_check_command,
        templates: TEMPLATES,
        agent_prompt,
    })
}

pub struct CustomExtensionService {
    base_data_dir: PathBuf,
    lock: Mutex<()>,
    policy: ExtensionPolicy,
    mcp: Arc<ExtensionMcpSupervisor>,
}

// Hold the same guard through each read/modify/write and through snapshot verification.
struct Storage<'a> {
    _guard: MutexGuard<'a, ()>,
    policy: &'a ExtensionPolicy,
    mcp: &'a ExtensionMcpSupervisor,
    root: PathBuf,
    installed: PathBuf,
    config: PathBuf,
    secrets: PathBuf,
    state: Registry,
}

impl Storage<'_> {
    fn save(&self) -> Result<(), String> {
        write_json(&self.root.join("state.json"), &self.state)?;
        self.policy.committed(None, false);
        Ok(())
    }

    fn draft(&self, dir: &Path) -> Result<PathBuf, String> {
        let dir = directory(dir)?;
        if dir.starts_with(&self.root) || self.root.starts_with(&dir) {
            return Err("Choose a draft outside extension storage.".into());
        }
        Ok(dir)
    }

    fn summary(&self, id: &str, record: &StoredExtensionRecord) -> InstalledExtensionSummary {
        let (last_error, last_stderr) = self.mcp.diagnostics(id);
        let mut summary = InstalledExtensionSummary {
            last_error,
            last_stderr,
            id: id.into(),
            record: record.clone(),
            manifest: None,
            status: "error",
            trusted: false,
            error: None,
        };
        self.verify_snapshot(id, record, &mut summary);
        if !summary.trusted || !record.enabled {
            self.mcp.shutdown_extension(id);
        }
        summary
    }

    fn verify_snapshot(
        &self,
        id: &str,
        record: &StoredExtensionRecord,
        summary: &mut InstalledExtensionSummary,
    ) {
        let files = match collect(&self.installed.join(id), false) {
            Ok(files) => files,
            Err(e) => {
                summary.error = Some(e);
                return;
            }
        };
        let live = digest(&files);
        if live != record.installed_digest || live != record.trusted_digest {
            summary.status = "tampered";
            summary.error =
                Some("Installed files changed. Review and reinstall this extension.".into());
            return;
        }
        match parse(&files) {
            Ok(m) if m.id == id && mcp_signature(&live, &m) == record.trusted_mcp_signature => {
                summary.manifest = Some(m);
                summary.status = "installed";
                summary.trusted = true;
            }
            _ => {
                summary.error = Some("Invalid installed manifest or MCP signature.".into());
            }
        }
    }

    fn check_access(&self, id: &str, access: Access<'_>) -> Result<ExtensionManifest, String> {
        let r = self.state.record(id)?;
        let manifest = self.manifest(id)?;
        if !r.enabled || manifest.mcp.is_none() {
            return Err("Extension disabled or missing MCP configuration.".into());
        }
        let allowed = match access {
            Access::Discovery => true,
            Access::Agent(role, tool) => {
                manifest.roles.contains(&role)
                    && r.mcp_enabled
                    && r.enabled_tools.iter().any(|name| name == tool)
                    && r.discovered_tools.iter().any(|entry| entry.name == tool)
            }
            Access::Sidebar(role, tool) => {
                manifest.roles.contains(&role)
                    && manifest.sidebar.as_ref().is_some_and(|sidebar| {
                        sidebar.items.iter().any(|item| {
                            matches!(
                                item,
                                SidebarItem::Action {
                                    action: SidebarAction::McpTool { tool: name, .. },
                                    ..
                                } if name == tool
                            )
                        })
                    })
            }
        };
        if !allowed {
            return Err("Extension tool is not enabled or declared for this role.".into());
        }
        Ok(manifest)
    }

    fn manifest(&self, id: &str) -> Result<ExtensionManifest, String> {
        let summary = self.summary(id, self.state.record(id)?);
        summary
            .manifest
            .ok_or_else(|| "Extension is no longer trusted. Review and reinstall it.".into())
    }

    fn settings(
        &self,
        id: &str,
        manifest: &ExtensionManifest,
        secrets: &Secrets,
    ) -> Result<ExtensionSettings, String> {
        let mut saved: Values = read_json_checked(&self.config_path(id))?;
        let mut values = Values::new();
        let mut secret_keys_set = vec![];
        for f in &manifest.settings {
            if f.kind.secret() {
                if secrets.contains_key(&f.id) {
                    secret_keys_set.push(f.id.clone());
                }
            } else if let Some(v) = saved
                .remove(&f.id)
                .filter(|v| f.kind.accepts(v))
                .or_else(|| f.kind.default_value())
            {
                values.insert(f.id.clone(), v);
            }
        }
        Ok(ExtensionSettings {
            values,
            secret_keys_set,
        })
    }

    fn config_path(&self, id: &str) -> PathBuf {
        self.config.join(format!("{id}.json"))
    }
    fn secrets_path(&self, id: &str) -> PathBuf {
        self.secrets.join(format!("{id}.json"))
    }

    fn check_settings_files(&self, id: &str) -> Result<(), String> {
        read_json_checked::<Values>(&self.config_path(id))?;
        read_json_checked::<Secrets>(&self.secrets_path(id))?;
        Ok(())
    }
}

fn stage_snapshot(stage: &Path, files: &Files) -> Result<(), String> {
    for (key, file) in files {
        let mut parent = stage.to_owned();
        let mut parts = key.split('/').peekable();
        while let Some(name) = parts.next() {
            if parts.peek().is_some() {
                parent = child_dir(&parent, name)?;
            } else {
                new_file(&parent.join(name), file.executable)?
                    .write_all(&file.bytes)
                    .map_err(problem)?;
            }
        }
    }
    if collect(stage, false)? != *files {
        return Err("Staged snapshot differs from the reviewed files.".into());
    }
    Ok(())
}

// On update the old directory remains at the staging path until state.json commits.
// A second exchange rolls the update back if the registry write fails.
#[cfg(any(target_os = "macos", all(target_os = "linux", target_env = "gnu")))]
fn exchange(a: &Path, b: &Path) -> io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let a = CString::new(a.as_os_str().as_bytes())?;
    let b = CString::new(b.as_os_str().as_bytes())?;
    // SAFETY: Both paths are live, NUL-terminated strings for the entire syscall.
    let rc = unsafe {
        #[cfg(target_os = "macos")]
        {
            libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_SWAP)
        }
        #[cfg(target_os = "linux")]
        {
            libc::renameat2(
                libc::AT_FDCWD,
                a.as_ptr(),
                libc::AT_FDCWD,
                b.as_ptr(),
                libc::RENAME_EXCHANGE,
            )
        }
    };
    if rc == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

// Platforms without directory exchange use guarded renames under the service lock.
#[cfg(not(any(target_os = "macos", all(target_os = "linux", target_env = "gnu"))))]
fn exchange(a: &Path, b: &Path) -> io::Result<()> {
    let backup = b.with_extension(format!("previous.{}", Uuid::new_v4()));
    fs::rename(b, &backup)?;
    if let Err(e) = fs::rename(a, b) {
        fs::rename(&backup, b)?;
        return Err(e);
    }
    if let Err(e) = fs::rename(&backup, a) {
        fs::rename(b, a)?;
        fs::rename(&backup, b)?;
        return Err(e);
    }
    Ok(())
}

impl Drop for CustomExtensionService {
    fn drop(&mut self) {
        self.mcp.shutdown_all();
    }
}
impl CustomExtensionService {
    pub fn new(base_data_dir: PathBuf) -> Self {
        Self {
            base_data_dir,
            lock: Mutex::new(()),
            policy: ExtensionPolicy::default(),
            mcp: Default::default(),
        }
    }

    pub(crate) fn shutdown_all(&self) {
        self.mcp.shutdown_all();
    }

    fn storage(&self) -> Result<Storage<'_>, String> {
        self.open_storage().inspect_err(|_| self.mcp.shutdown_all())
    }

    fn open_storage(&self) -> Result<Storage<'_>, String> {
        let guard = self
            .lock
            .lock()
            .map_err(|_| "Extension registry lock failed.")?;
        fs::create_dir_all(&self.base_data_dir).map_err(problem)?;
        let root = child_dir(&directory(&self.base_data_dir)?, "extensions")?;
        let state: Registry = read_json_checked(&root.join("state.json"))?;
        if state.version != 1 {
            return Err("Unsupported extension registry version.".into());
        }
        for id in state.extensions.keys() {
            validate_extension_id(id)?;
        }
        state.check_order(&state.sidebar_order.author)?;
        state.check_order(&state.sidebar_order.reviewer)?;
        Ok(Storage {
            _guard: guard,
            policy: &self.policy,
            mcp: &self.mcp,
            state,
            installed: child_dir(&root, "installed")?,
            config: child_dir(&root, "config")?,
            secrets: child_dir(&root, "secrets")?,
            root,
        })
    }

    pub fn export_starter(
        &self,
        resource_dir: &Path,
        destination_dir: &Path,
        template: &str,
    ) -> Result<ExportStarterResult, String> {
        if !TEMPLATES.iter().any(|entry| entry.id == template) {
            return Err("Unknown starter template.".into());
        }
        let sdk = resolve_sdk_root(resource_dir)?;
        let mut files = collect(&sdk.join("starters").join(template), false)?;
        for name in ["AGENTS.md", "extension.schema.json"] {
            let mut bytes = Vec::new();
            open_file(&sdk.join(name))?
                .read_to_end(&mut bytes)
                .map_err(problem)?;
            files.insert(
                name.into(),
                SnapshotFile {
                    bytes,
                    executable: false,
                },
            );
        }
        let destination: PathBuf = destination_dir.components().collect();
        if !destination.is_absolute()
            || destination
                .components()
                .any(|part| part == std::path::Component::ParentDir)
        {
            return Err("Choose an absolute path without parent references.".into());
        }
        let parent = destination.parent().ok_or("Choose a starter folder.")?;
        // Inspect every component before canonicalization can hide a link.
        for ancestor in parent.ancestors() {
            if !metadata(ancestor)?.is_some_and(|m| m.is_dir()) {
                return Err("Choose an existing parent directory.".into());
            }
        }
        let storage = self.storage()?;
        if directory(parent)?.starts_with(&storage.root) {
            return Err("Choose a folder outside extension storage.".into());
        }
        if metadata(&destination)?.is_none() {
            fs::create_dir(&destination).map_err(problem)?;
        }
        let destination_dir = storage.draft(&destination)?;
        if fs::read_dir(&destination_dir)
            .map_err(problem)?
            .next()
            .is_some()
        {
            return Err("Choose an empty folder for the starter extension.".into());
        }
        // stage_snapshot uses create_new for each file, even after the empty check.
        stage_snapshot(&destination_dir, &files)?;
        Ok(ExportStarterResult {
            manifest_path: destination_dir.join("extension.json"),
            destination_dir,
        })
    }

    pub fn list(&self) -> Result<ExtensionList, String> {
        let s = self.storage()?;
        let extensions = s
            .state
            .extensions
            .iter()
            .map(|(id, r)| s.summary(id, r))
            .collect();
        Ok(ExtensionList {
            extensions,
            sidebar_order: s.state.sidebar_order,
        })
    }

    pub fn preview_draft(&self, dir: &Path) -> Result<DraftPreview, String> {
        let s = self.storage()?;
        let result = s
            .draft(dir)
            .and_then(|dir| preview(&dir, Some((&s.installed, &s.state))));
        Ok(result.unwrap_or_else(|e| DraftPreview {
            diagnostics: vec![ValidationDiagnostic::error("draftDir", e)],
            ..Default::default()
        }))
    }

    pub fn install_from_draft(
        &self,
        dir: &Path,
        expected_digest: &str,
        trust_mcp: bool,
    ) -> Result<InstalledExtensionSummary, String> {
        let mut s = self.storage()?;
        let source_path_hint = s.draft(dir)?;
        let files = collect(&source_path_hint, true)?;
        let live = digest(&files);
        if live != expected_digest {
            return Err("Draft changed. Preview it again before installing.".into());
        }
        let manifest = parse(&files).map_err(|errors| {
            errors
                .into_iter()
                .map(|e| e.message)
                .collect::<Vec<_>>()
                .join("\n")
        })?;
        if manifest.mcp.is_some() && !trust_mcp {
            return Err("Explicit trust is required to install local MCP code.".into());
        }
        let id = &manifest.id;
        s.check_settings_files(id)?;
        let target = s.installed.join(id);
        let existing = metadata(&target)?.is_some();
        if existing {
            if !s.state.extensions.contains_key(id) {
                return Err("Unregistered snapshot already exists.".into());
            }
            collect(&target, false)?;
        }
        let old = s.state.extensions.get(id);
        let signature = mcp_signature(&live, &manifest);
        let keep_mcp = old.filter(|_| signature.is_some() && trust_mcp);
        let record = StoredExtensionRecord {
            enabled: old.is_none_or(|r| r.enabled),
            installed_digest: live.clone(),
            trusted_digest: live,
            trusted_mcp_signature: signature,
            installed_at: chrono::Utc::now().to_rfc3339(),
            source_path_hint,
            mcp_enabled: keep_mcp.is_some_and(|r| r.mcp_enabled),
            enabled_tools: keep_mcp
                .map(|r| r.enabled_tools.clone())
                .unwrap_or_default(),
            discovered_tools: vec![],
        };
        let stage = s.installed.join(format!("{id}.staging.{}", Uuid::new_v4()));
        fs::create_dir(&stage).map_err(problem)?;
        let publish = |from: &Path, to: &Path| {
            if existing {
                exchange(from, to)
            } else {
                fs::rename(from, to)
            }
            .map_err(problem)
        };
        if let Err(e) = stage_snapshot(&stage, &files).and_then(|()| {
            self.mcp.shutdown_extension(id);
            publish(&stage, &target)
        }) {
            let _ = fs::remove_dir_all(&stage);
            return Err(e);
        }
        s.state.extensions.insert(id.clone(), record.clone());
        if let Err(e) = s.save() {
            publish(&target, &stage)?;
            fs::remove_dir_all(&stage).map_err(problem)?;
            return Err(e);
        }
        if existing {
            fs::remove_dir_all(&stage).map_err(problem)?;
        }
        Ok(s.summary(id, &record))
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.record(id)?;
        s.check_settings_files(id)?;
        self.mcp.shutdown_extension(id);
        let target = s.installed.join(id);
        if let Some(m) = metadata(&target)? {
            if !m.is_dir() {
                return Err("Invalid installed directory.".into());
            }
            fs::remove_dir_all(target).map_err(problem)?;
        }
        for path in [s.secrets_path(id), s.config_path(id)] {
            if file_exists(&path)? {
                fs::remove_file(path).map_err(problem)?;
            }
        }
        s.state.extensions.remove(id);
        s.state.sidebar_order.author.retain(|v| v != id);
        s.state.sidebar_order.reviewer.retain(|v| v != id);
        s.save()
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let mut s = self.storage()?;
        if enabled {
            s.manifest(id)?;
        }
        s.state
            .extensions
            .get_mut(id)
            .ok_or("Extension is not installed.")?
            .enabled = enabled;
        if !enabled {
            self.mcp.shutdown_extension(id);
        }
        s.save()
    }

    pub fn set_sidebar_order(&self, role: ProjectRole, order: Vec<String>) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_order(&order)?;
        match role {
            ProjectRole::Author => s.state.sidebar_order.author = order,
            ProjectRole::Reviewer => s.state.sidebar_order.reviewer = order,
        }
        s.save()
    }

    pub fn get_settings(&self, id: &str) -> Result<ExtensionSettings, String> {
        let s = self.storage()?;
        let manifest = s.manifest(id)?;
        s.settings(id, &manifest, &read_json_checked(&s.secrets_path(id))?)
    }

    pub(crate) fn policy_generation(&self) -> u64 {
        self.policy.generation()
    }

    pub(crate) fn revocation(&self, id: &str) -> CancellationToken {
        self.mcp.session(id).revoked.clone()
    }

    pub(crate) fn active_agent_tools(&self, role: ProjectRole) -> Vec<ActiveCustomExtensionTools> {
        let Ok(s) = self.storage() else {
            return vec![];
        };
        s.state
            .extensions
            .iter()
            .filter_map(|(id, r)| {
                if !r.enabled || !r.mcp_enabled || r.enabled_tools.is_empty() {
                    return None;
                }
                let manifest = s.manifest(id).ok()?;
                if !manifest.roles.contains(&role) {
                    return None;
                }
                let tools = r
                    .discovered_tools
                    .iter()
                    .filter(|t| r.enabled_tools.contains(&t.name))
                    .map(|t| {
                        (
                            crate::extensions::custom_tool_public_name(id, &t.name),
                            t.clone(),
                        )
                    })
                    .collect::<Vec<_>>();
                if tools.is_empty() {
                    return None;
                }
                Some(ActiveCustomExtensionTools {
                    extension_id: id.clone(),
                    prompt_rule: manifest.mcp?.prompt_rule,
                    revocation_token: self.revocation(id),
                    tools,
                })
            })
            .collect()
    }

    fn session(&self, id: &str) -> Result<Arc<Session>, String> {
        let s = self.storage()?;
        s.state.record(id)?;
        Ok(self.mcp.session(id))
    }

    pub async fn refresh_mcp_tools(&self, id: &str) -> Result<InstalledExtensionSummary, String> {
        let session = self.session(id)?;
        let tools = session
            .request(
                || self.launch(id, Access::Discovery),
                "tools/list",
                json!({}),
                CancellationToken::new(),
                discover_tools,
            )
            .await?;
        let mut s = self.storage()?;
        s.check_access(id, Access::Discovery)?;
        if session.revoked.is_cancelled() {
            return Err("Extension changed during discovery.".into());
        }
        let r = s.state.extensions.get_mut(id).ok_or("Extension removed.")?;
        let before = r.enabled_tools.len();
        r.enabled_tools
            .retain(|name| tools.iter().any(|t| &t.name == name));
        r.discovered_tools = tools;
        if before != r.enabled_tools.len() {
            self.mcp.shutdown_extension(id);
        }
        s.save()?;
        Ok(s.summary(id, s.state.record(id)?))
    }

    pub fn set_mcp_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let mut s = self.storage()?;
        s.manifest(id)?
            .mcp
            .ok_or("Extension does not declare MCP.")?;
        s.state
            .extensions
            .get_mut(id)
            .ok_or("Extension removed.")?
            .mcp_enabled = enabled;
        if !enabled {
            self.mcp.shutdown_extension(id);
        }
        s.save()
    }

    pub fn set_tool_enabled(&self, id: &str, tool: &str, enabled: bool) -> Result<(), String> {
        let mut s = self.storage()?;
        s.manifest(id)?
            .mcp
            .ok_or("Extension does not declare MCP.")?;
        let r = s.state.extensions.get_mut(id).ok_or("Extension removed.")?;
        if !r.discovered_tools.iter().any(|t| t.name == tool) {
            return Err("Unknown MCP tool.".into());
        }
        r.enabled_tools.retain(|v| v != tool);
        if enabled {
            r.enabled_tools.push(tool.to_owned());
        } else {
            self.mcp.shutdown_extension(id);
        }
        s.save()
    }

    fn launch(&self, id: &str, access: Access<'_>) -> Result<Launch<'_>, String> {
        let s = self.storage()?;
        let manifest = s.check_access(id, access)?;
        let secrets = read_json_checked(&s.secrets_path(id))?;
        let settings = s.settings(id, &manifest, &secrets)?.values;
        Ok(Launch {
            dir: directory(&s.installed.join(id))?,
            config: manifest.mcp.ok_or("Missing MCP configuration.")?,
            settings,
            secrets,
            _guard: s._guard,
        })
    }

    async fn call(
        &self,
        id: &str,
        access: Access<'_>,
        tool: &str,
        arguments: Value,
        cancelled: CancellationToken,
    ) -> Result<Value, String> {
        if !arguments.is_object() {
            return Err("Tool arguments must be an object.".into());
        }
        let session = self.session(id)?;
        let result = session
            .request(
                || self.launch(id, access),
                "tools/call",
                json!({"name":tool,"arguments":arguments}),
                cancelled.clone(),
                |result| {
                    if result["isError"] == true {
                        return Err("MCP tool reported an error.".into());
                    }
                    Ok(result)
                },
            )
            .await?;
        let s = self.storage()?;
        s.check_access(id, access)?;
        if session.revoked.is_cancelled() || cancelled.is_cancelled() {
            return Err("Tool cancelled.".into());
        }
        Ok(result)
    }

    pub async fn call_agent_tool(
        &self,
        role: ProjectRole,
        id: &str,
        tool: &str,
        arguments: Value,
        cancelled: CancellationToken,
    ) -> Result<Value, String> {
        self.call(id, Access::Agent(role, tool), tool, arguments, cancelled)
            .await
    }

    pub async fn invoke_sidebar_action(
        &self,
        role: ProjectRole,
        id: &str,
        tool: &str,
        arguments: Value,
    ) -> Result<Value, String> {
        let result = self
            .call(
                id,
                Access::Sidebar(role, tool),
                tool,
                arguments,
                CancellationToken::new(),
            )
            .await?;
        if let Some(content) = result.get("structuredContent") {
            return Ok(content.clone());
        }
        let text = result["content"]
            .as_array()
            .and_then(|items| items.iter().find(|v| v["type"] == "text"))
            .and_then(|item| item["text"].as_str())
            .ok_or("Missing sidebar tool content.")?;
        Ok(serde_json::from_str::<Value>(text)
            .ok()
            .filter(|v| {
                ["status", "items", "text"]
                    .iter()
                    .any(|key| v.get(key).is_some())
            })
            .unwrap_or_else(|| json!({"text":text})))
    }

    pub fn update_settings(&self, id: &str, values: Values) -> Result<(), String> {
        let s = self.storage()?;
        let manifest = s.manifest(id)?;
        let path = s.config_path(id);
        let mut saved: Values = read_json_checked(&path)?;
        for (key, value) in values {
            if !manifest
                .settings
                .iter()
                .any(|f| f.id == key && f.kind.accepts(&value))
            {
                return Err(format!("Unknown, secret or invalid setting: {key}"));
            }
            saved.insert(key, value);
        }
        write_json(&path, &saved)?;
        self.mcp.shutdown_extension(id);
        self.policy.committed(None, false);
        Ok(())
    }

    pub fn set_secret(&self, id: &str, key: &str, value: String) -> Result<(), String> {
        self.edit_secret(id, key, Some(value))
    }

    pub fn clear_secret(&self, id: &str, key: &str) -> Result<(), String> {
        self.edit_secret(id, key, None)
    }

    fn edit_secret(&self, id: &str, key: &str, value: Option<String>) -> Result<(), String> {
        let s = self.storage()?;
        if !s
            .manifest(id)?
            .settings
            .iter()
            .any(|f| f.id == key && f.kind.secret())
        {
            return Err("Unknown secret setting.".into());
        }
        let path = s.secrets_path(id);
        let mut secrets: Secrets = read_json_checked(&path)?;
        if let Some(v) = value {
            secrets.insert(key.into(), v);
        } else {
            secrets.remove(key);
        }
        write_json(&path, &secrets)?;
        self.mcp.shutdown_extension(id);
        self.policy.committed(None, false);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    type TestResult = Result<(), Box<dyn std::error::Error>>;

    #[test]
    fn authoring_kit_and_exported_starters_validate_offline() -> TestResult {
        let f = Fixture::new()?;
        let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let info = authoring_info(&resources)?;
        assert!(info.agents_guide_path.is_file() && info.schema_path.is_file());
        assert!(info.agent_prompt.contains("--check-extension . --json"));
        assert!(info.agent_prompt.contains("AGENTS.md"));
        let root = f.temp.path().canonicalize()?;
        for template in info.templates {
            let source = info.sdk_dir.join("starters").join(template.id);
            assert!(check_extension_dir(&source).valid);
            let dest = root.join(template.id);
            if template.id == "declarative" {
                fs::create_dir(&dest)?;
            }
            let exported = f.service.export_starter(&resources, &dest, template.id)?;
            assert_eq!(exported.destination_dir, dest);
            assert_eq!(exported.manifest_path, dest.join("extension.json"));
            assert!(check_extension_dir(&dest).valid);
            for name in ["AGENTS.md", "extension.schema.json"] {
                assert_eq!(
                    fs::read(dest.join(name))?,
                    fs::read(info.sdk_dir.join(name))?
                );
            }
            for entry in fs::read_dir(source)? {
                let entry = entry?;
                assert_eq!(
                    fs::read(dest.join(entry.file_name()))?,
                    fs::read(entry.path())?
                );
            }
            fs::write(&exported.manifest_path, "keep")?;
            assert!(f
                .service
                .export_starter(&resources, &dest, template.id)
                .is_err());
            assert_eq!(fs::read(&exported.manifest_path)?, b"keep");
        }
        Ok(())
    }

    #[test]
    fn starter_export_rejects_invalid_paths_and_templates() -> TestResult {
        let f = Fixture::new()?;
        let root = f.temp.path().canonicalize()?;
        let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let export = |path: &Path| f.service.export_starter(&resources, path, "declarative");
        let empty = root.join("empty");
        fs::create_dir(&empty)?;
        assert!(f
            .service
            .export_starter(&resources, &empty, "../mcp-node")
            .is_err());
        assert!(export(&root.join("missing/child")).is_err());
        assert!(export(&root.join("empty/../draft2")).is_err());
        let storage = f.service.storage()?.root;
        assert!(export(&storage.join("installed/new")).is_err());
        assert!(!storage.join("installed/new").exists());
        #[cfg(unix)]
        {
            let link = root.join("link");
            std::os::unix::fs::symlink(&empty, &link)?;
            assert!(export(&link).is_err());
            assert!(export(&link.join("child")).is_err());
        }
        assert!(fs::read_dir(empty)?.next().is_none());
        Ok(())
    }

    struct Fixture {
        temp: tempfile::TempDir,
        dir: PathBuf,
        storage: PathBuf,
        service: CustomExtensionService,
    }
    impl Fixture {
        fn new() -> Result<Self, Box<dyn std::error::Error>> {
            let temp = tempfile::tempdir()?;
            let dir = temp.path().join("draft");
            fs::create_dir_all(dir.join("bin"))?;
            fs::write(
                dir.join("extension.json"),
                serde_json::to_vec(&json!({
                    "schemaVersion":1,"id":"demo","name":"Demo","description":"Example","version":"1","roles":["reviewer"],
                    "settings":[
                        {"type":"boolean","id":"active","label":"Active","default":true},
                        {"type":"number","id":"size","label":"Size","min":0,"max":10},
                        {"type":"select","id":"mode","label":"Mode","options":["a","b"]},
                        {"type":"secret","id":"token","label":"Token"}
                    ],
                    "mcp":{"command":"./bin/server","env":{"TOKEN":"${secret:token}"}}
                }))?,
            )?;
            fs::write(dir.join("bin/server"), "example\n")?;
            let base = temp.path().join("data");
            let storage = base.join("extensions");
            Ok(Self {
                temp,
                dir,
                storage,
                service: CustomExtensionService::new(base),
            })
        }
        fn reviewed(&self) -> Result<String, String> {
            self.service
                .preview_draft(&self.dir)?
                .digest
                .ok_or_else(|| "Invalid draft".into())
        }
        fn install(&self) -> Result<InstalledExtensionSummary, String> {
            self.service
                .install_from_draft(&self.dir, &self.reviewed()?, true)
        }
    }

    #[test]
    fn review_install_diff_update_and_remove() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        let initial = f.reviewed()?;
        assert!(s.install_from_draft(&f.dir, &initial, false).is_err());
        fs::write(f.dir.join("delete"), "gone")?;
        assert!(s.install_from_draft(&f.dir, &initial, true).is_err());
        assert!(s.list()?.extensions.is_empty());
        let summary = f.install()?;
        assert!(
            summary.trusted
                && summary.record.enabled
                && summary.record.trusted_mcp_signature.is_some()
        );
        let snapshot = f.storage.join("installed/demo");
        s.set_enabled("demo", false)?;
        s.update_settings(
            "demo",
            serde_json::from_value(json!({"size":5,"mode":"b"}))?,
        )?;
        s.set_secret("demo", "token", "do-not-return".into())?;
        fs::remove_file(f.dir.join("delete"))?;
        fs::write(f.dir.join("bin/server"), "changed\n")?;
        fs::write(f.dir.join("new"), "new")?;
        assert_eq!(
            fs::read_to_string(snapshot.join("bin/server"))?,
            "example\n"
        );
        let preview = s.preview_draft(&f.dir)?;
        assert!(preview.valid && preview.is_update);
        let diff = preview.diff;
        assert_eq!(
            (diff.added, diff.modified, diff.removed, diff.unchanged),
            (1, 1, 1, 1)
        );
        assert!(diff.files.iter().any(|e| e
            .unified_diff
            .as_ref()
            .is_some_and(|text| text.contains("-example\n+changed"))));
        assert!(preview.capabilities.iter().any(|c| c.contains("Reviewer")));
        assert!(preview.capabilities.iter().any(|c| c.contains("same user")));
        let updated = f.install()?;
        assert!(!updated.record.enabled && updated.trusted);
        assert_eq!(
            fs::read_to_string(snapshot.join("bin/server"))?,
            "changed\n"
        );
        assert!(!snapshot.join("delete").exists());
        assert_eq!(fs::read_dir(f.storage.join("installed"))?.count(), 1);
        let settings = serde_json::to_value(s.get_settings("demo")?)?;
        assert_eq!(
            settings,
            json!({"values":{"active":true,"size":5,"mode":"b"},"secretKeysSet":["token"]})
        );
        assert!(!serde_json::to_string(&s.list()?)?.contains("do-not-return"));
        #[cfg(unix)]
        for key in ["config/demo.json", "secrets/demo.json", "state.json"] {
            assert_eq!(fs::metadata(f.storage.join(key))?.mode() & 0o777, 0o600);
        }
        s.clear_secret("demo", "token")?;
        assert!(s.get_settings("demo")?.secret_keys_set.is_empty());
        s.set_secret("demo", "token", "delete-me".into())?;
        s.set_sidebar_order(ProjectRole::Reviewer, vec!["demo".into()])?;
        s.remove("demo")?;
        assert!(s.list()?.extensions.is_empty());
        assert!(s.list()?.sidebar_order.reviewer.is_empty());
        for key in ["installed/demo", "config/demo.json", "secrets/demo.json"] {
            assert!(!f.storage.join(key).exists());
        }
        Ok(())
    }

    #[test]
    fn settings_and_sidebar_reject_invalid_changes_and_survive_restart() -> TestResult {
        let f = Fixture::new()?;
        f.install()?;
        let s = &f.service;
        for v in [
            json!({"bad":true}),
            json!({"token":"x"}),
            json!({"size":11}),
            json!({"mode":"c"}),
            json!({"active":"yes"}),
        ] {
            assert!(s
                .update_settings("demo", serde_json::from_value(v)?)
                .is_err());
        }
        assert!(s.set_secret("demo", "mode", "x".into()).is_err());
        assert!(s.clear_secret("demo", "unknown").is_err());
        assert!(s.get_settings("../demo").is_err());
        for key in ["../demo", "absent", "zotero", "demo/sub"] {
            assert!(s
                .set_sidebar_order(ProjectRole::Author, vec!["zotero".into(), key.into()])
                .is_err());
        }
        s.set_sidebar_order(ProjectRole::Author, vec!["demo".into(), "zotero".into()])?;
        let restarted = CustomExtensionService::new(f.temp.path().join("data"));
        assert_eq!(restarted.list()?.sidebar_order.author, ["demo", "zotero"]);
        assert!(restarted.list()?.sidebar_order.reviewer.is_empty());
        Ok(())
    }

    #[test]
    fn preserves_corrupt_files_even_on_reinstall() -> TestResult {
        for key in ["state.json", "config/demo.json", "secrets/demo.json"] {
            let f = Fixture::new()?;
            f.install()?;
            let path = f.storage.join(key);
            fs::write(&path, "{broken")?;
            let s = &f.service;
            assert!(s.get_settings("demo").is_err());
            assert!(f.install().is_err());
            assert!(s.remove("demo").is_err());
            match key {
                "state.json" => assert!(s.set_enabled("demo", false).is_err()),
                "config/demo.json" => assert!(s.update_settings("demo", Values::new()).is_err()),
                _ => assert!(s.set_secret("demo", "token", "x".into()).is_err()),
            }
            assert_eq!(fs::read_to_string(&path)?, "{broken");
        }
        Ok(())
    }

    #[test]
    fn tampering_cannot_break_other_extensions_or_change_settings() -> TestResult {
        let f = Fixture::new()?;
        f.install()?;
        let doc = f.dir.join("extension.json");
        fs::write(&doc, fs::read_to_string(&doc)?.replace("demo", "other"))?;
        f.install()?;
        let installed = f.storage.join("installed/demo");
        fs::write(installed.join("bin/server"), "changed")?;
        let list = f.service.list()?;
        assert_eq!(list.extensions[0].status, "tampered");
        assert!(!list.extensions[0].trusted);
        assert!(list.extensions[1].trusted);
        assert!(f.service.set_secret("demo", "token", "x".into()).is_err());
        fs::remove_file(installed.join("extension.json"))?;
        assert!(!f.service.list()?.extensions[0].trusted);
        fs::remove_dir_all(installed)?;
        assert_eq!(f.service.list()?.extensions[0].status, "error");
        fs::write(&doc, fs::read_to_string(&doc)?.replace("other", "demo"))?;
        assert!(f.install()?.trusted);
        Ok(())
    }

    #[test]
    fn limits_and_ignored_files() -> TestResult {
        let f = Fixture::new()?;
        let before = f.reviewed()?;
        fs::create_dir(f.dir.join(".git"))?;
        for name in [".git/config", ".DS_Store", "Thumbs.db"] {
            fs::write(f.dir.join(name), "skip")?;
        }
        assert_eq!(before, f.reviewed()?);
        for i in 0..199 {
            fs::write(f.dir.join(i.to_string()), "")?;
        }
        assert!(collect(&f.dir, true)
            .err()
            .is_some_and(|e| e.contains("200")));
        let g = Fixture::new()?;
        let bytes = vec![b'x'; MAX_FILE];
        fs::write(g.dir.join("big"), &bytes)?;
        let p = g.service.preview_draft(&g.dir)?;
        assert!(
            p.valid
                && p.diff
                    .files
                    .iter()
                    .any(|e| e.path == "big" && e.unified_diff.is_none())
        );
        fs::File::create(g.dir.join("over"))?.set_len(MAX_FILE as u64 + 1)?;
        assert!(collect(&g.dir, true)
            .err()
            .is_some_and(|e| e.contains("2 MB")));
        fs::remove_file(g.dir.join("over"))?;
        for i in 0..4 {
            fs::write(g.dir.join(i.to_string()), &bytes)?;
        }
        assert!(collect(&g.dir, true)
            .err()
            .is_some_and(|e| e.contains("10 MB")));
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_in_drafts_and_every_storage_root() -> TestResult {
        use std::os::unix::fs::symlink;
        let f = Fixture::new()?;
        let reviewed = f.reviewed()?;
        symlink(&f.dir, f.temp.path().join("link"))?;
        assert!(!check_extension_dir(&f.temp.path().join("link")).valid);
        assert!(!check_extension_dir(&f.temp.path().join("link/")).valid);
        symlink(f.temp.path(), f.dir.join("escape"))?;
        assert!(!check_extension_dir(&f.dir).valid);
        assert!(f
            .service
            .install_from_draft(&f.dir, &reviewed, true)
            .is_err());
        fs::remove_file(f.dir.join("escape"))?;
        assert!(metadata(Path::new("/dev/null")).is_err());
        for key in [
            "",
            "installed",
            "config",
            "secrets",
            "state.json",
            "installed/demo",
            "config/demo.json",
            "secrets/demo.json",
        ] {
            let g = Fixture::new()?;
            g.install()?;
            let path = if key.is_empty() {
                g.storage.clone()
            } else {
                g.storage.join(key)
            };
            let link = g.temp.path().join("redirect");
            if path.exists() {
                fs::rename(&path, &link)?;
            }
            symlink(link, &path)?;
            assert!(g.service.get_settings("demo").is_err(), "{key}");
            assert!(g.install().is_err(), "{key}");
        }
        Ok(())
    }

    #[test]
    fn project_data_uses_registered_storage() -> TestResult {
        let f = Fixture::new()?;
        let app = crate::host::ServiceState::with_storage(
            f.temp.path().join("data"),
            f.temp.path().join("cache"),
            f.temp.path().join("res"),
        );
        let root = f.dir.to_str().ok_or("path")?;
        assert!(project_extension_data_path(&app, root, "../escape").is_err());
        let path = project_extension_data_path(&app, root, "demo")?;
        let project = resolve_project_storage(&app, root)?;
        assert_eq!(
            path,
            project
                .data_dir
                .canonicalize()?
                .join("extensions/demo.json")
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(f.dir.join("extension.json"), &path)?;
            assert!(project_extension_data_path(&app, root, "demo").is_err());
        }
        Ok(())
    }

    #[test]
    fn cli_checks_relative_command_without_running_it() -> TestResult {
        let f = Fixture::new()?;
        let marker = f.temp.path().join("executed");
        let server = f.dir.join("bin/server");
        fs::write(
            &server,
            format!("#!/bin/sh\ntouch '{}'\n", marker.display()),
        )?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&server, fs::Permissions::from_mode(0o700))?;
        }
        let p: Value = serde_json::from_str(&crate::check_extension_cli(&f.dir, true)?)?;
        assert_eq!(p["valid"], true);
        assert!(crate::check_extension_cli(&f.dir, false)?.contains("demo"));
        f.install()?;
        assert!(!marker.exists());
        fs::remove_file(server)?;
        let err = crate::check_extension_cli(&f.dir, true)
            .err()
            .ok_or("invalid draft accepted")?;
        assert_eq!(
            serde_json::from_str::<Value>(&err)?["diagnostics"][0]["field"],
            "mcp.command"
        );
        assert!(crate::check_extension_cli(&f.dir, false).is_err());
        Ok(())
    }
}
