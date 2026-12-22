//! App-scoped extension registry. Drafts are data only. No code is run here.
use crate::extension_mcp::{
    blocking, discover_tools, validate_cached, ExtensionMcpSupervisor, Launch, Session,
};
use crate::{
    extension_manifest::{
        mcp_signature, validate_extension_id, ExtensionManifest, ExtensionRole, SidebarAction,
        SidebarItem, ValidationDiagnostic,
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
    read_json(path, true)
}
fn read_json<T: DeserializeOwned + Default>(path: &Path, bounded: bool) -> Result<T, String> {
    if !file_exists(path)? {
        return Ok(T::default());
    }
    // Never include deserializer input (potentially a secret) in an RPC error.
    let file = open_file(path)?;
    if bounded && file.metadata().map_err(problem)?.len() > 65536 {
        return Err("Extension settings file exceeds 64 KiB.".into());
    }
    serde_json::from_reader(io::BufReader::new(file)).map_err(|e| {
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

fn write_json(path: &Path, value: &impl Serialize, bounded: bool) -> Result<(), String> {
    file_exists(path)?;
    if bounded && serde_json::to_vec(value).map_err(|e| e.to_string())?.len() > 65536 {
        return Err("Extension settings file exceeds 64 KiB.".into());
    }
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
    metadata(&service.data_dir.join("projects"))?;
    let paths = resolve_project_storage(service, project_root)?;
    let root = directory(&paths.data_dir)?;
    if !root.starts_with(directory(&service.data_dir)?) {
        return Err("Invalid project storage root.".into());
    }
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
            if !draft && m.is_dir() && matches!(name.as_str(), ".DS_Store" | "Thumbs.db") {
                return Err("Invalid metadata directory in installed extension.".into());
            }
            if (draft && name == ".git")
                || (m.is_file() && matches!(name.as_str(), ".DS_Store" | "Thumbs.db"))
            {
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
            #[cfg(unix)]
            if files.get(&path).is_some_and(|file| !file.executable) {
                errors.push(ValidationDiagnostic::error(
                    "mcp.command",
                    "Bundled executable must have execute permission.",
                ));
            }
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
    resets_agent_tools: bool,
    retained_secret_keys: Vec<String>,
    removed_secret_keys: Vec<String>,
    baseline_tampered: bool,
    pub expected_previous_revision: Option<String>,
}

fn preview(dir: &Path, storage: Option<&Storage<'_>>) -> Result<DraftPreview, String> {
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
    let project_role = manifest
        .roles
        .iter()
        .any(|role| matches!(role, ExtensionRole::Author | ExtensionRole::Reviewer));
    if let Some(sidebar) = manifest.sidebar.as_ref().filter(|_| project_role) {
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
    if manifest.roles.contains(&ExtensionRole::Welcome) {
        capabilities.push("Declares the Welcome screen role (reserved for future use).".into());
    }
    if manifest.roles.contains(&ExtensionRole::Reviewer) {
        capabilities.push("Available in Reviewer projects.".into());
    }
    if manifest.mcp.is_some() {
        capabilities.push(
            "MCP runs local code as the same user, with access to your files and network.".into(),
        );
    }
    let live = digest(&files);
    let previous = storage.and_then(|s| Some((s, s.state.extensions.get(&manifest.id)?)));
    let (retained_secret_keys, removed_secret_keys) = match previous {
        Some((s, _)) => s
            .read_secrets(&manifest.id)?
            .into_keys()
            .partition(|key| manifest.declares_secret(key)),
        None => Default::default(),
    };
    let resets_agent_tools = previous.is_some_and(|(_, record)| {
        !record.enabled_tools.is_empty()
            && mcp_signature(&live, &manifest) != record.trusted_mcp_signature
    });
    let old = previous.and_then(|(s, record)| {
        let files = collect(&s.installed.join(&manifest.id), false).ok()?;
        let live = digest(&files);
        (live == record.installed_digest && live == record.trusted_digest).then_some(files)
    });
    Ok(DraftPreview {
        valid: true,
        manifest: Some(manifest),
        digest: Some(live),
        resets_agent_tools,
        retained_secret_keys,
        removed_secret_keys,
        capabilities,
        is_update: previous.is_some(),
        expected_previous_revision: previous.map(|(_, record)| record.install_revision.clone()),
        baseline_tampered: previous.is_some() && old.is_none(),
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
    #[serde(default)]
    install_revision: String,
    #[serde(default)]
    pub config_revision: u64,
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

#[derive(Default)]
pub(crate) struct ActiveAgentTools {
    pub extensions: Vec<ActiveCustomExtensionTools>,
    pub degraded: bool,
}

pub(crate) struct ActiveCustomExtensionTools {
    pub extension_id: String,
    pub prompt_rule: Option<String>,
    pub tools: Vec<(String, DiscoveredTool, CancellationToken)>,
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
    fn check_revision(&self, id: &str, expected: Option<&str>) -> Result<(), String> {
        let record = self.record(id)?;
        if expected.is_some_and(|rev| rev != record.install_revision) {
            return Err("Extension changed. Refresh and try again.".into());
        }
        Ok(())
    }
    fn check_order(&self, role: ProjectRole, order: &[String]) -> Result<(), String> {
        let mut seen = BTreeSet::new();
        if order.iter().any(|id| {
            !seen.insert(id)
                || if id == "zotero" {
                    role != ProjectRole::Author
                } else {
                    !self.extensions.contains_key(id)
                }
        }) {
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

#[derive(Serialize, Deserialize)]
struct Removal {
    id: String,
    install_revision: String,
}

impl Storage<'_> {
    fn removal_paths(&self, id: &str) -> [(&'static str, PathBuf); 3] {
        [
            ("snapshot", self.installed.join(id)),
            ("config", self.config_path(id)),
            ("secrets", self.secrets_path(id)),
        ]
    }

    // Keep the marker until every staged entry has been restored or deleted.
    fn finish_removal(&self, trash: &Path, marker: &Removal, restore: bool) -> Result<(), String> {
        for (name, path) in self.removal_paths(&marker.id) {
            let staged = trash.join(name);
            let Some(meta) = metadata(&staged)? else {
                continue;
            };
            if meta.is_dir() != (name == "snapshot") {
                return Err("Invalid staged extension entry.".into());
            }
            if restore && metadata(&path)?.is_none() {
                fs::rename(staged, path).map_err(problem)?;
            } else if meta.is_dir() {
                fs::remove_dir_all(staged).map_err(problem)?;
            } else {
                fs::remove_file(staged).map_err(problem)?;
            }
        }
        fs::remove_file(trash.join("removal.json")).map_err(problem)?;
        fs::remove_dir_all(trash).map_err(problem)
    }

    fn recover_removals(&self) -> Result<(), String> {
        for entry in fs::read_dir(&self.root).map_err(problem)? {
            let entry = entry.map_err(problem)?;
            if !entry.file_name().to_string_lossy().starts_with(".trash.") {
                continue;
            }
            let trash = directory(&entry.path())?;
            let Some(marker) = read_json_checked::<Option<Removal>>(&trash.join("removal.json"))?
            else {
                continue;
            };
            validate_extension_id(&marker.id)?;
            let restore = self
                .state
                .extensions
                .get(&marker.id)
                .is_some_and(|r| r.install_revision == marker.install_revision);
            self.finish_removal(&trash, &marker, restore)?;
        }
        Ok(())
    }

    fn remove_transaction(&mut self, id: &str) -> Result<(), String> {
        let marker = Removal {
            id: id.into(),
            install_revision: self.state.record(id)?.install_revision.clone(),
        };
        let trash = self.root.join(format!(".trash.{}", Uuid::new_v4()));
        fs::create_dir(&trash).map_err(problem)?;
        write_json(&trash.join("removal.json"), &marker, true)?;
        let commit = (|| {
            for (name, path) in self.removal_paths(id) {
                if let Some(meta) = metadata(&path)? {
                    if meta.is_dir() != (name == "snapshot") {
                        return Err("Invalid extension storage entry.".into());
                    }
                    let staged = trash.join(name);
                    fs::rename(&path, &staged).map_err(problem)?;
                }
            }
            self.state.extensions.remove(id);
            self.state.sidebar_order.author.retain(|v| v != id);
            self.state.sidebar_order.reviewer.retain(|v| v != id);
            self.save()
        })();
        if let Err(error) = commit {
            self.finish_removal(&trash, &marker, true)?;
            return Err(error);
        }
        // A failed cleanup is retried under the registry lock on the next open.
        let _ = self.finish_removal(&trash, &marker, false);
        Ok(())
    }

    fn config_changed(&mut self, id: &str) -> Result<(), String> {
        self.mcp.shutdown_extension(id);
        let record = self
            .state
            .extensions
            .get_mut(id)
            .ok_or("Extension removed.")?;
        record.config_revision = record
            .config_revision
            .checked_add(1)
            .ok_or("Invalid config revision.")?;
        self.save()
    }

    fn save(&self) -> Result<(), String> {
        write_json(&self.root.join("state.json"), &self.state, false)?;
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
                manifest.roles.iter().any(|r| r.matches_project_role(role))
                    && r.mcp_enabled
                    && r.enabled_tools.iter().any(|name| name == tool)
                    && r.discovered_tools.iter().any(|entry| entry.name == tool)
            }
            Access::Sidebar(role, revision) => {
                manifest.roles.iter().any(|r| r.matches_project_role(role))
                    && r.install_revision == revision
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
        let mut saved = self.read_settings(id)?;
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

    fn read_settings(&self, id: &str) -> Result<Values, String> {
        let saved: Values = read_json_checked(&self.config_path(id))?;
        if saved.values().any(|value| {
            value
                .as_str()
                .is_some_and(|s| s.len() > crate::extension_manifest::MAX_SETTING_BYTES)
        }) {
            return Err("Setting exceeds 8 KiB.".into());
        }
        Ok(saved)
    }

    fn read_secrets(&self, id: &str) -> Result<Secrets, String> {
        let secrets: Secrets = read_json_checked(&self.secrets_path(id))?;
        if secrets
            .values()
            .any(|v| v.len() > crate::extension_manifest::MAX_SETTING_BYTES)
        {
            return Err("Secret exceeds 8 KiB.".into());
        }
        Ok(secrets)
    }

    fn prune_secrets(&self, manifest: &ExtensionManifest) -> Result<(), String> {
        let mut secrets = self.read_secrets(&manifest.id)?;
        let before = secrets.len();
        secrets.retain(|key, _| manifest.declares_secret(key));
        if secrets.len() != before {
            write_json(&self.secrets_path(&manifest.id), &secrets, true)?;
        }
        Ok(())
    }

    fn check_settings_files(&self, id: &str) -> Result<(), String> {
        self.read_settings(id)?;
        self.read_secrets(id)?;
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

    pub(crate) fn root(&self) -> PathBuf {
        self.base_data_dir.join("extensions")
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
        let mut state: Registry = read_json(&root.join("state.json"), false)?;
        if state.version != 1 {
            return Err("Unsupported extension registry version.".into());
        }
        self.mcp
            .retain_enabled(|id| state.extensions.get(id).is_some_and(|r| r.enabled));
        for (id, record) in &mut state.extensions {
            validate_extension_id(id)?;
            validate_cached(&record.discovered_tools)?;
            if record.install_revision.trim().is_empty() {
                record.install_revision = format!("legacy-{}", record.installed_digest);
            }
        }
        state.check_order(ProjectRole::Author, &state.sidebar_order.author)?;
        state.check_order(ProjectRole::Reviewer, &state.sidebar_order.reviewer)?;
        let storage = Storage {
            _guard: guard,
            policy: &self.policy,
            mcp: &self.mcp,
            state,
            installed: child_dir(&root, "installed")?,
            config: child_dir(&root, "config")?,
            secrets: child_dir(&root, "secrets")?,
            root,
        };
        storage.recover_removals()?;
        Ok(storage)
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
        let result = s.draft(dir).and_then(|dir| preview(&dir, Some(&s)));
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
        expected_previous_revision: Option<String>,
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
        if s.state.extensions.get(id).map(|r| &r.install_revision)
            != expected_previous_revision.as_ref()
        {
            return Err("Installation changed. Preview the draft again.".into());
        }
        s.check_settings_files(id)?;
        let target = s.installed.join(id);
        let existing = metadata(&target)?;
        if let Some(meta) = &existing {
            if !s.state.extensions.contains_key(id) {
                return Err("Unregistered snapshot already exists.".into());
            }
            if !meta.is_dir() {
                return Err("Expected an installed snapshot directory.".into());
            }
        }
        let existing = existing.is_some();
        let old = s.state.extensions.get(id);
        let signature = mcp_signature(&live, &manifest);
        let keep_mcp = old.filter(|_| signature.is_some() && trust_mcp);
        let record = StoredExtensionRecord {
            install_revision: Uuid::new_v4().to_string(),
            config_revision: old.map_or(0, |r| r.config_revision),
            enabled: old.is_none_or(|r| r.enabled),
            installed_digest: live.clone(),
            trusted_digest: live,
            installed_at: chrono::Utc::now().to_rfc3339(),
            source_path_hint,
            mcp_enabled: keep_mcp.is_some_and(|r| r.mcp_enabled),
            enabled_tools: keep_mcp
                .filter(|r| r.trusted_mcp_signature == signature)
                .map(|r| r.enabled_tools.clone())
                .unwrap_or_default(),
            trusted_mcp_signature: signature,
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
            let _ = fs::remove_dir_all(&stage);
        }
        if expected_previous_revision.is_some() {
            s.prune_secrets(&manifest).map_err(|e| {
                format!("Extension updated, but unused secrets could not be removed. {e}")
            })?;
        }
        Ok(s.summary(id, &record))
    }

    pub fn remove(&self, id: &str, expected: Option<String>) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_revision(id, expected.as_deref())?;
        s.check_settings_files(id)?;
        self.mcp.shutdown_extension(id);
        s.remove_transaction(id)
    }

    pub fn set_enabled(
        &self,
        id: &str,
        enabled: bool,
        expected: Option<String>,
    ) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_revision(id, expected.as_deref())?;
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
        s.state.check_order(role, &order)?;
        match role {
            ProjectRole::Author => s.state.sidebar_order.author = order,
            ProjectRole::Reviewer => s.state.sidebar_order.reviewer = order,
        }
        s.save()
    }

    pub fn get_settings(&self, id: &str) -> Result<ExtensionSettings, String> {
        let s = self.storage()?;
        let manifest = s.manifest(id)?;
        s.settings(id, &manifest, &s.read_secrets(id)?)
    }

    pub(crate) fn policy_generation(&self) -> u64 {
        self.policy.generation()
    }

    #[cfg(test)]
    pub(crate) fn revocation(&self, id: &str) -> CancellationToken {
        self.mcp.session(id).revoked.clone()
    }

    pub(crate) fn active_agent_tools(&self, role: ProjectRole) -> Result<ActiveAgentTools, String> {
        let s = self.storage()?;
        let mut active = ActiveAgentTools::default();
        for (id, r) in &s.state.extensions {
            if !r.enabled || !r.mcp_enabled || r.enabled_tools.is_empty() {
                continue;
            }
            let Ok(manifest) = s.manifest(id) else {
                self.mcp.shutdown_extension(id);
                active.degraded = true;
                continue;
            };
            if !manifest.roles.iter().any(|r| r.matches_project_role(role)) {
                continue;
            }
            let session = self.mcp.session(id);
            let tools = r
                .discovered_tools
                .iter()
                .filter(|t| r.enabled_tools.contains(&t.name))
                .map(|t| {
                    (
                        crate::extensions::custom_tool_public_name(id, &t.name),
                        t.clone(),
                        session.grant(&t.name),
                    )
                })
                .collect::<Vec<_>>();
            if !tools.is_empty() {
                active.extensions.push(ActiveCustomExtensionTools {
                    extension_id: id.clone(),
                    prompt_rule: manifest.mcp.and_then(|m| m.prompt_rule),
                    tools,
                });
            }
        }
        Ok(active)
    }

    fn session(&self, id: &str, access: Access<'_>) -> Result<(Arc<Session>, Duration), String> {
        blocking(|| {
            let s = self.storage()?;
            let mcp = s
                .check_access(id, access)?
                .mcp
                .ok_or("Missing MCP configuration.")?;
            Ok((
                self.mcp.session(id),
                Duration::from_secs(mcp.timeout_seconds.clamp(5, 120).into()),
            ))
        })
    }

    pub async fn refresh_mcp_tools(&self, id: &str) -> Result<InstalledExtensionSummary, String> {
        let (session, duration) = self.session(id, Access::Discovery)?;
        let tools = session
            .request(
                duration,
                || self.launch(id, Access::Discovery),
                "tools/list",
                json!({}),
                CancellationToken::new(),
                discover_tools,
            )
            .await?;
        blocking(|| {
            let mut s = self.storage()?;
            s.check_access(id, Access::Discovery)?;
            if session.revoked.is_cancelled() {
                return Err("Extension changed during discovery.".into());
            }
            let r = s.state.extensions.get_mut(id).ok_or("Extension removed.")?;
            for name in &r.enabled_tools {
                if !tools.iter().any(|t| &t.name == name) {
                    session.revoke_tool(name);
                }
            }
            r.enabled_tools
                .retain(|name| tools.iter().any(|t| &t.name == name));
            r.discovered_tools = tools;
            s.save()?;
            Ok(s.summary(id, s.state.record(id)?))
        })
    }

    pub fn set_mcp_enabled(
        &self,
        id: &str,
        enabled: bool,
        expected: Option<String>,
    ) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_revision(id, expected.as_deref())?;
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

    pub fn set_tool_enabled(
        &self,
        id: &str,
        tool: &str,
        enabled: bool,
        expected: Option<String>,
    ) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_revision(id, expected.as_deref())?;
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
            self.mcp.session(id).revoke_tool(tool);
        }
        s.save()
    }

    fn launch(&self, id: &str, access: Access<'_>) -> Result<Launch<'_>, String> {
        let s = self.storage()?;
        let manifest = s.check_access(id, access)?;
        let secrets = s.read_secrets(id)?;
        let settings = s.settings(id, &manifest, &secrets)?.values;
        let dir = directory(&s.installed.join(id))?;
        let config = manifest.mcp.ok_or("Missing MCP configuration.")?;
        let (args, env) = config.expand(
            dir.to_str().ok_or("Invalid extension path.")?,
            &settings,
            &secrets,
        )?;
        let bytes = serde_json::to_vec(&(
            &s.state.record(id)?.trusted_digest,
            &config.command,
            &args,
            &env,
            &secrets,
        ))
        .map_err(|_| "Invalid MCP configuration.")?;
        Ok(Launch {
            fingerprint: format!("{:x}", Sha256::digest(bytes)),
            dir,
            config,
            args,
            env,
            secrets: secrets.into_values().collect(),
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
        let (session, duration) = self.session(id, access)?;
        let result = session
            .request(
                duration,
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
        blocking(|| self.storage()?.check_access(id, access))?;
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
        index: usize,
        revision: &str,
    ) -> Result<Value, String> {
        let access = Access::Sidebar(role, revision);
        let manifest = blocking(|| self.storage()?.check_access(id, access))?;
        let Some(SidebarItem::Action {
            action: SidebarAction::McpTool { tool, arguments },
            ..
        }) = manifest
            .sidebar
            .as_ref()
            .and_then(|sidebar| sidebar.items.get(index))
        else {
            return Err("Unknown sidebar MCP action.".into());
        };
        let result = self
            .call(id, access, tool, json!(arguments), CancellationToken::new())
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

    pub fn update_settings(
        &self,
        id: &str,
        values: Values,
        expected: Option<String>,
    ) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_revision(id, expected.as_deref())?;
        let manifest = s.manifest(id)?;
        let path = s.config_path(id);
        let mut saved = s.read_settings(id)?;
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
        write_json(&path, &saved, true)?;
        s.config_changed(id)
    }

    pub fn set_secret(
        &self,
        id: &str,
        key: &str,
        value: String,
        expected: Option<String>,
    ) -> Result<(), String> {
        self.edit_secret(id, key, Some(value), expected)
    }

    pub fn clear_secret(
        &self,
        id: &str,
        key: &str,
        expected: Option<String>,
    ) -> Result<(), String> {
        self.edit_secret(id, key, None, expected)
    }

    fn edit_secret(
        &self,
        id: &str,
        key: &str,
        value: Option<String>,
        expected: Option<String>,
    ) -> Result<(), String> {
        let mut s = self.storage()?;
        s.state.check_revision(id, expected.as_deref())?;
        if !s.manifest(id)?.declares_secret(key) {
            return Err("Unknown secret setting.".into());
        }
        let path = s.secrets_path(id);
        let mut secrets = s.read_secrets(id)?;
        if let Some(v) = value {
            if v.len() > crate::extension_manifest::MAX_SETTING_BYTES {
                return Err("Secret exceeds 8 KiB.".into());
            }
            if v.trim().len() < 4 {
                return Err("Secret must be at least 4 characters.".into());
            }
            secrets.insert(key.into(), v);
        } else {
            secrets.remove(key);
        }
        write_json(&path, &secrets, true)?;
        s.config_changed(id)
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
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dir.join("bin/server"), fs::Permissions::from_mode(0o700))?;
            }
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
            self.service.install_from_draft(
                &self.dir,
                &self.reviewed()?,
                true,
                self.service
                    .preview_draft(&self.dir)?
                    .expected_previous_revision,
            )
        }
    }

    #[test]
    fn update_keeps_tool_grants_only_for_the_same_mcp_signature() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        f.install()?;
        {
            let mut storage = s.storage()?;
            let r = storage.state.extensions.get_mut("demo").ok_or("record")?;
            r.mcp_enabled = true;
            r.enabled_tools = vec!["find".into()];
            storage.save()?;
        }
        assert!(!s.preview_draft(&f.dir)?.resets_agent_tools);
        let unchanged = f.install()?.record;
        assert!(unchanged.mcp_enabled);
        assert_eq!(unchanged.enabled_tools, ["find"]);

        fs::write(f.dir.join("bin/server"), "new code")?;
        assert!(s.preview_draft(&f.dir)?.resets_agent_tools);
        let changed = f.install()?.record;
        assert!(changed.mcp_enabled);
        assert!(changed.enabled_tools.is_empty());

        let path = f.dir.join("extension.json");
        let mut doc: Value = serde_json::from_slice(&fs::read(&path)?)?;
        doc.as_object_mut().ok_or("manifest")?.remove("mcp");
        fs::write(path, serde_json::to_vec(&doc)?)?;
        assert!(!s.preview_draft(&f.dir)?.resets_agent_tools);
        assert!(!f.install()?.record.mcp_enabled);
        Ok(())
    }

    #[test]
    fn update_previews_only_secret_names_and_prunes_removed_or_retyped_fields() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        let path = f.dir.join("extension.json");
        let mut doc: Value = serde_json::from_slice(&fs::read(&path)?)?;
        for id in ["unused", "extra", "alias"] {
            doc["settings"]
                .as_array_mut()
                .ok_or("settings")?
                .push(json!({"type":"secret","id":id,"label":id}));
        }
        fs::write(&path, serde_json::to_vec(&doc)?)?;
        f.install()?;
        for key in ["unused", "token", "extra", "alias"] {
            s.set_secret("demo", key, format!("private-{key}"), None)?;
        }
        doc["settings"].as_array_mut().ok_or("settings")?.remove(4);
        doc["settings"][5]["type"] = json!("string");
        fs::write(&path, serde_json::to_vec(&doc)?)?;
        let preview = s.preview_draft(&f.dir)?;
        assert_eq!(preview.retained_secret_keys, ["extra", "token"]);
        assert_eq!(preview.removed_secret_keys, ["alias", "unused"]);
        assert!(!serde_json::to_string(&preview)?.contains("private-"));
        assert_eq!(s.storage()?.read_secrets("demo")?.len(), 4);
        f.install()?;
        assert_eq!(
            s.storage()?.read_secrets("demo")?,
            Secrets::from([
                ("extra".into(), "private-extra".into()),
                ("token".into(), "private-token".into())
            ])
        );
        doc["settings"] = json!([]);
        doc["mcp"]["env"] = json!({});
        fs::write(&path, serde_json::to_vec(&doc)?)?;
        f.install()?;
        assert!(s.storage()?.read_secrets("demo")?.is_empty());
        Ok(())
    }

    #[test]
    fn boolean_without_default_matches_explicit_false_in_settings_and_launch() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        let path = f.dir.join("extension.json");
        let mut doc: Value = serde_json::from_slice(&fs::read(&path)?)?;
        doc["settings"][0]
            .as_object_mut()
            .ok_or("field")?
            .remove("default");
        doc["mcp"]["env"]["ACTIVE"] = json!("${setting:active}");
        fs::write(path, serde_json::to_vec(&doc)?)?;
        f.install()?;
        for value in [None, Some(true), Some(false)] {
            if let Some(active) = value {
                s.update_settings("demo", [("active".into(), json!(active))].into(), None)?;
            }
            let expected = value.unwrap_or(false);
            assert_eq!(s.get_settings("demo")?.values["active"], expected);
            assert_eq!(
                s.launch("demo", Access::Discovery)?.env["ACTIVE"],
                expected.to_string()
            );
        }
        Ok(())
    }

    #[test]
    fn stale_writes_and_untrusted_diff_baselines() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        let draft = f.reviewed()?;
        let installed = f.install()?;
        let stale = Some(installed.record.install_revision);
        assert!(s.install_from_draft(&f.dir, &draft, true, None).is_err());
        let snapshot = f.storage.join("installed/demo/bin/server");
        fs::write(&snapshot, "changed")?;
        fs::write(f.dir.join("bin/server"), "changed")?;
        let preview = s.preview_draft(&f.dir)?;
        assert!(preview.baseline_tampered);
        assert_eq!(preview.expected_previous_revision, stale);
        assert_eq!((preview.diff.added, preview.diff.unchanged), (2, 0));
        fs::remove_file(&snapshot)?;
        assert!(s.preview_draft(&f.dir)?.baseline_tampered);
        f.install()?;
        let current = f.install()?.record.install_revision;
        assert_ne!(stale.as_ref(), Some(&current));
        assert!(s
            .install_from_draft(&f.dir, &f.reviewed()?, true, stale.clone())
            .is_err());
        assert!(s.set_enabled("demo", false, stale.clone()).is_err());
        assert!(s.set_mcp_enabled("demo", true, stale.clone()).is_err());
        assert!(s
            .update_settings("demo", Values::new(), stale.clone())
            .is_err());
        assert!(s
            .set_secret("demo", "token", "old".into(), stale.clone())
            .is_err());
        assert!(s.clear_secret("demo", "token", stale.clone()).is_err());
        assert!(s.remove("demo", stale).is_err());
        assert!(s
            .set_sidebar_order(ProjectRole::Reviewer, vec!["zotero".into()])
            .is_err());
        s.remove("demo", Some(current))?;
        Ok(())
    }

    #[test]
    fn config_revisions_and_snapshot_repair_preserve_private_settings() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        assert_eq!(f.install()?.record.config_revision, 0);
        assert_eq!(
            s.set_secret("demo", "token", "  99 ".into(), None)
                .err()
                .as_deref(),
            Some("Secret must be at least 4 characters.")
        );
        s.update_settings("demo", [("size".into(), json!(4))].into(), None)?;
        s.set_secret("demo", "token", "saved".into(), None)?;
        assert_eq!(s.list()?.extensions[0].record.config_revision, 2);
        let target = f.storage.join("installed/demo");
        fs::write(target.join("oversize"), vec![0; 2 * 1024 * 1024 + 1])?;
        assert!(s.preview_draft(&f.dir)?.baseline_tampered);
        assert!(f.install()?.trusted);
        assert!(!target.join("oversize").exists());
        assert_eq!(s.get_settings("demo")?.values["size"], 4);
        assert_eq!(s.storage()?.read_secrets("demo")?["token"], "saved");
        s.clear_secret("demo", "token", None)?;
        assert_eq!(s.list()?.extensions[0].record.config_revision, 3);
        s.remove("demo", None)?;
        fs::create_dir(&target)?;
        assert!(f.install().is_err());
        #[cfg(unix)]
        {
            fs::remove_dir(&target)?;
            std::os::unix::fs::symlink(&f.dir, &target)?;
            assert!(f.install().is_err());
        }
        Ok(())
    }

    #[test]
    fn interrupted_removals_follow_the_committed_revision() -> TestResult {
        for committed in [false, true] {
            let f = Fixture::new()?;
            let s = &f.service;
            let marker = Removal {
                id: "demo".into(),
                install_revision: f.install()?.record.install_revision,
            };
            s.set_secret("demo", "token", "saved".into(), None)?;
            s.update_settings("demo", [("size".into(), json!(4))].into(), None)?;
            let trash = f.storage.join(format!(".trash.{}", Uuid::new_v4()));
            {
                let mut storage = s.storage()?;
                fs::create_dir(&trash)?;
                write_json(&trash.join("removal.json"), &marker, true)?;
                for (name, path) in storage.removal_paths("demo") {
                    fs::rename(path, trash.join(name))?;
                }
                if committed {
                    storage.state.extensions.remove("demo");
                    storage.save()?;
                }
            }
            let storage = s.storage()?;
            assert!(!trash.exists());
            for (_, path) in storage.removal_paths("demo") {
                assert_eq!(path.exists(), !committed);
            }
            if !committed {
                assert_eq!(storage.read_secrets("demo")?["token"], "saved");
                assert_eq!(storage.read_settings("demo")?["size"], 4);
                storage.manifest("demo")?;
            }
        }
        Ok(())
    }

    #[test]
    fn failed_registry_commit_restores_snapshot_settings_and_secret() -> TestResult {
        let f = Fixture::new()?;
        f.install()?;
        let s = &f.service;
        s.set_secret("demo", "token", "saved".into(), None)?;
        s.update_settings("demo", [("size".into(), json!(4))].into(), None)?;
        {
            let mut storage = s.storage()?;
            let registry = storage.root.join("state.json");
            let backup = storage.root.join("backup");
            fs::rename(&registry, &backup)?;
            fs::create_dir(&registry)?;
            assert!(storage.remove_transaction("demo").is_err());
            fs::remove_dir(&registry)?;
            fs::rename(backup, registry)?;
        }
        let settings = s.get_settings("demo")?;
        assert_eq!(settings.values["size"], 4);
        assert_eq!(settings.secret_keys_set, ["token"]);
        assert!(s.list()?.extensions[0].trusted);
        Ok(())
    }

    #[test]
    fn rejects_oversized_settings_and_invalid_registry_tools() -> TestResult {
        let f = Fixture::new()?;
        f.install()?;
        let s = &f.service;
        assert!(s
            .set_secret("demo", "token", "x".repeat(8193), None)
            .is_err());
        let secret_file = f.storage.join("secrets/demo.json");
        let too_big: Secrets = (0..9)
            .map(|i| (format!("k{i}"), "x".repeat(8192)))
            .collect();
        assert!(write_json(&secret_file, &too_big, true).is_err());
        fs::write(&secret_file, serde_json::to_vec(&too_big)?)?;
        assert!(s.get_settings("demo").is_err());
        let path = f.storage.join("state.json");
        let mut state: Value = serde_json::from_slice(&fs::read(&path)?)?;
        let valid = json!({"name":"a","description":"ok"});
        for bad in [
            json!([valid, valid]),
            json!([{"name":"a","description":"x".repeat(601)}]),
            json!([{"name":"a","description":"ok","inputSchema":[]}]),
            json!([{"name":"a?","description":"ok"}]),
            json!(vec![valid; 129]),
        ] {
            state["extensions"]["demo"]["discoveredTools"] = bad;
            fs::write(&path, serde_json::to_vec(&state)?)?;
            assert!(s.list().is_err());
            assert!(s.active_agent_tools(ProjectRole::Reviewer).is_err());
        }
        Ok(())
    }

    #[test]
    fn welcome_only_grants_never_authorize_project_actions() -> TestResult {
        for shared in [false, true] {
            let f = Fixture::new()?;
            let s = &f.service;
            let path = f.dir.join("extension.json");
            let mut doc: Value = serde_json::from_slice(&fs::read(&path)?)?;
            doc["roles"] = if shared {
                json!(["welcome", "author", "reviewer"])
            } else {
                json!(["welcome"])
            };
            doc["sidebar"] = json!({"items":[{"type":"action","label":"Find","action":{"type":"mcp_tool","tool":"find","arguments":{}}}]});
            fs::write(path, serde_json::to_vec(&doc)?)?;
            let capabilities = s.preview_draft(&f.dir)?.capabilities;
            assert!(capabilities
                .iter()
                .any(|text| text.contains("reserved for future use")));
            assert!(capabilities
                .iter()
                .any(|text| text.contains("MCP runs local code")));
            for badge in ["Adds a sidebar panel.", "Calls local MCP tools on click."] {
                assert_eq!(capabilities.iter().any(|text| text == badge), shared);
            }
            let revision = f.install()?.record.install_revision;
            {
                let mut storage = s.storage()?;
                let record = storage.state.extensions.get_mut("demo").ok_or("record")?;
                record.discovered_tools.push(DiscoveredTool {
                    name: "find".into(),
                    description: String::new(),
                    input_schema: default_tool_schema(),
                });
                storage.save()?;
            }
            s.set_mcp_enabled("demo", true, None)?;
            s.set_tool_enabled("demo", "find", true, None)?;
            for role in [ProjectRole::Author, ProjectRole::Reviewer] {
                assert_eq!(
                    s.active_agent_tools(role)?.extensions.len(),
                    usize::from(shared)
                );
                let storage = s.storage()?;
                assert_eq!(
                    storage
                        .check_access("demo", Access::Agent(role, "find"))
                        .is_ok(),
                    shared
                );
                assert_eq!(
                    storage
                        .check_access("demo", Access::Sidebar(role, &revision))
                        .is_ok(),
                    shared
                );
            }
        }
        Ok(())
    }

    #[test]
    fn damaged_snapshot_revokes_only_its_own_tools_in_either_order() -> TestResult {
        for bad in ["alpha", "zulu"] {
            let f = Fixture::new()?;
            let s = &f.service;
            let path = f.dir.join("extension.json");
            let mut doc: Value = serde_json::from_slice(&fs::read(&path)?)?;
            for (id, role) in [
                (bad, "author"),
                ("healthy", "author"),
                ("review", "reviewer"),
            ] {
                doc["id"] = json!(id);
                doc["roles"] = json!([role]);
                fs::write(&path, serde_json::to_vec(&doc)?)?;
                f.install()?;
                let mut storage = s.storage()?;
                let r = storage.state.extensions.get_mut(id).ok_or("record")?;
                r.mcp_enabled = true;
                r.enabled_tools = vec!["find".into()];
                r.discovered_tools = vec![DiscoveredTool {
                    name: "find".into(),
                    description: String::new(),
                    input_schema: default_tool_schema(),
                }];
                storage.save()?;
            }
            let author = ProjectRole::Author;
            assert_eq!(s.active_agent_tools(author)?.extensions.len(), 2);
            let token = s.revocation(bad);
            let extra = f.storage.join("installed").join(bad).join("extra");
            fs::write(&extra, "tampered")?;
            for (role, id) in [(author, "healthy"), (ProjectRole::Reviewer, "review")] {
                let active = s.active_agent_tools(role)?;
                assert!(active.degraded);
                assert_eq!(active.extensions.len(), 1);
                assert_eq!(active.extensions[0].extension_id, id);
                assert!(!active.extensions[0].tools[0].2.is_cancelled());
            }
            assert!(token.is_cancelled());
            fs::remove_file(extra)?;
            let restored = s.active_agent_tools(author)?;
            assert!(!restored.degraded);
            assert_eq!(restored.extensions.len(), 2);
        }
        Ok(())
    }

    #[test]
    fn multiple_extensions_expose_all_enabled_tools_without_global_cap() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        let path = f.dir.join("extension.json");
        let doc = fs::read_to_string(&path)?;
        for id in ["first", "second", "third"] {
            fs::write(&path, doc.replace("demo", id))?;
            f.install()?;
            {
                let mut storage = s.storage()?;
                let r = storage.state.extensions.get_mut(id).ok_or("record")?;
                r.discovered_tools = (0..32)
                    .map(|i| DiscoveredTool {
                        name: format!("tool{i}"),
                        description: String::new(),
                        input_schema: default_tool_schema(),
                    })
                    .collect();
                r.enabled_tools = r.discovered_tools.iter().map(|t| t.name.clone()).collect();
                storage.save()?;
            }
            s.set_mcp_enabled(id, true, None)?;
        }
        let active = s.active_agent_tools(ProjectRole::Reviewer)?;
        let count: usize = active.extensions.iter().map(|ext| ext.tools.len()).sum();
        assert_eq!(count, 96);
        assert!(s
            .active_agent_tools(ProjectRole::Author)?
            .extensions
            .is_empty());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn rejects_linked_projects_and_nonexecutable_programs() -> TestResult {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let f = Fixture::new()?;
        fs::set_permissions(f.dir.join("bin/server"), fs::Permissions::from_mode(0o600))?;
        assert!(check_extension_dir(&f.dir)
            .diagnostics
            .iter()
            .any(|d| d.field == "mcp.command"));
        let data = f.temp.path().join("data");
        fs::create_dir_all(&data)?;
        symlink(&f.dir, data.join("projects"))?;
        let app = crate::host::ServiceState::with_storage(
            data,
            f.temp.path().join("cache"),
            f.temp.path().into(),
        );
        assert!(project_extension_data_path(&app, f.dir.to_str().ok_or("path")?, "demo").is_err());
        Ok(())
    }

    #[test]
    fn review_install_diff_update_and_remove() -> TestResult {
        let f = Fixture::new()?;
        let s = &f.service;
        let initial = f.reviewed()?;
        assert!(s.install_from_draft(&f.dir, &initial, false, None).is_err());
        fs::write(f.dir.join("delete"), "gone")?;
        assert!(s.install_from_draft(&f.dir, &initial, true, None).is_err());
        assert!(s.list()?.extensions.is_empty());
        let summary = f.install()?;
        assert!(
            summary.trusted
                && summary.record.enabled
                && summary.record.trusted_mcp_signature.is_some()
        );
        let snapshot = f.storage.join("installed/demo");
        s.set_enabled("demo", false, None)?;
        s.update_settings(
            "demo",
            serde_json::from_value(json!({"size":5,"mode":"b"}))?,
            None,
        )?;
        s.set_secret("demo", "token", "do-not-return".into(), None)?;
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
        s.clear_secret("demo", "token", None)?;
        assert!(s.get_settings("demo")?.secret_keys_set.is_empty());
        s.set_secret("demo", "token", "delete-me".into(), None)?;
        s.set_sidebar_order(ProjectRole::Reviewer, vec!["demo".into()])?;
        s.remove("demo", None)?;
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
                .update_settings("demo", serde_json::from_value(v)?, None)
                .is_err());
        }
        assert!(s.set_secret("demo", "mode", "x".into(), None).is_err());
        assert!(s.clear_secret("demo", "unknown", None).is_err());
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
            assert!(s.remove("demo", None).is_err());
            match key {
                "state.json" => assert!(s.set_enabled("demo", false, None).is_err()),
                "config/demo.json" => {
                    assert!(s.update_settings("demo", Values::new(), None).is_err())
                }
                _ => assert!(s.set_secret("demo", "token", "x".into(), None).is_err()),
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
        assert!(f
            .service
            .set_secret("demo", "token", "x".into(), None)
            .is_err());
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
            .install_from_draft(&f.dir, &reviewed, true, None)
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

    #[test]
    fn finder_metadata_does_not_tamper_installed_snapshot() -> TestResult {
        let f = Fixture::new()?;
        f.install()?;
        let installed = f.storage.join("installed/demo");
        fs::write(installed.join(".DS_Store"), b"finder-layout")?;
        let summary = f
            .service
            .list()?
            .extensions
            .into_iter()
            .find(|e| e.id == "demo")
            .ok_or("missing demo")?;
        assert!(summary.trusted);
        assert_eq!(summary.status, "installed");
        // Even an empty directory disguised as .DS_Store is rejected in installed snapshots.
        fs::remove_file(installed.join(".DS_Store"))?;
        fs::create_dir(installed.join(".DS_Store"))?;
        let empty_dir = f
            .service
            .list()?
            .extensions
            .into_iter()
            .find(|e| e.id == "demo")
            .ok_or("missing demo")?;
        assert!(!empty_dir.trusted);
        assert_eq!(empty_dir.status, "error");
        fs::write(installed.join(".DS_Store/payload.js"), b"evil")?;
        let tampered = f
            .service
            .list()?
            .extensions
            .into_iter()
            .find(|e| e.id == "demo")
            .ok_or("missing demo")?;
        assert!(!tampered.trusted);
        assert_eq!(tampered.status, "error");
        Ok(())
    }

    #[test]
    fn legacy_record_without_install_revision_can_be_disabled_and_removed() -> TestResult {
        let f = Fixture::new()?;
        f.install()?;
        let state_path = f.storage.join("state.json");
        let mut raw: Value = serde_json::from_str(&fs::read_to_string(&state_path)?)?;
        raw["extensions"]["demo"]
            .as_object_mut()
            .ok_or("missing demo record")?
            .remove("installRevision");
        fs::write(&state_path, serde_json::to_vec(&raw)?)?;
        let summary = f
            .service
            .list()?
            .extensions
            .into_iter()
            .find(|e| e.id == "demo")
            .ok_or("missing demo")?;
        assert!(!summary.record.install_revision.is_empty());
        let rev = summary.record.install_revision.clone();
        f.service.set_enabled("demo", false, Some(rev.clone()))?;
        f.service.remove("demo", Some(rev))?;
        assert!(f.service.list()?.extensions.is_empty());
        Ok(())
    }
}
