use crate::branding::PRODUCT_NAME;
use crate::host::ServiceContext;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const STORAGE_SCHEMA_VERSION: u32 = 1;
const PROJECTS_DIR_NAME: &str = "projects";
const REGISTRY_FILE_NAME: &str = "project-registry.json";
const PROJECT_METADATA_FILE_NAME: &str = "project.json";

// Compilations share this gate from registration through their final cache read.
// Cleanup never waits for a build: an open-project pass can retry later.
pub(crate) static COMPILATION_STORAGE_GATE: tokio::sync::RwLock<()> =
    tokio::sync::RwLock::const_new(());

// Order: comments -> project apply -> registry (release before History) -> History.
static REGISTRY_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProjectRole {
    #[default]
    Author,
    Reviewer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectStoragePaths {
    pub project_id: String,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub history_dir: PathBuf,
    pub history_exclude_file: PathBuf,
    pub history_settings_file: PathBuf,
    pub(crate) shared_comments_dir: Option<PathBuf>,
    pub sessions_dir: PathBuf,
    pub agent_workspaces_dir: PathBuf,
    pub latex_build_dir: PathBuf,
}

impl ProjectStoragePaths {
    fn new(project_id: String, data_dir: PathBuf, cache_dir: PathBuf) -> Self {
        Self {
            project_id,
            history_dir: data_dir.join("history.git"),
            history_exclude_file: data_dir.join("history-exclude"),
            history_settings_file: data_dir.join("history-settings.json"),
            shared_comments_dir: None,
            sessions_dir: data_dir.join("sessions"),
            agent_workspaces_dir: data_dir.join("agent-workspaces"),
            latex_build_dir: cache_dir.join("latex-build"),
            data_dir,
            cache_dir,
        }
    }

    pub(crate) fn comment_dir(&self) -> PathBuf {
        self.shared_comments_dir.clone().unwrap_or_else(|| self.data_dir.join("comments"))
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct ProjectRegistry {
    version: u32,
    projects: Vec<ProjectRegistryEntry>,
}

impl Default for ProjectRegistry {
    fn default() -> Self {
        Self {
            version: STORAGE_SCHEMA_VERSION,
            projects: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRegistryEntry {
    id: String,
    paths: Vec<String>,
    #[serde(default)]
    role: ProjectRole,
    /// Retained until an older nested reviewer directory is fully promoted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    legacy_reviewer_source_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectMetadata<'a> {
    version: u32,
    project_id: &'a str,
    current_path: &'a str,
    role: ProjectRole,
}

pub fn resolve_project_storage(
    app: &ServiceContext,
    project_root: &str,
) -> Result<ProjectStoragePaths, String> {
    if let Some((source, paths, _)) = &app.bound_project_storage {
        if canonical_project_path(project_root)? != *source {
            return Err("Project storage requires the registered reviewer project".into());
        }
        return Ok(paths.clone());
    }
    resolve_project_storage_in_roots(&app.data_dir, &app.cache_dir, project_root)
}

pub(crate) fn reviewer_agent_project_path(round: &Path) -> PathBuf {
    round.join("project")
}

pub(crate) fn reviewer_agent_project_root(app: &ServiceContext) -> Result<PathBuf, String> {
    let round = app.reviewer_round_dir().ok_or("Missing registered review round")?;
    let root = reviewer_agent_project_path(round);
    if !plain_directory_or_missing(&root)? {
        return Err("Invalid registered review project".into());
    }
    Ok(root)
}

pub(crate) fn resolve_agent_storage(
    app: &ServiceContext,
    project_root: &str,
) -> Result<ProjectStoragePaths, String> {
    let Some((source, registered, _)) = &app.bound_project_storage else {
        return resolve_project_storage(app, project_root);
    };
    let root = reviewer_agent_project_root(app)?;
    if !root.is_dir() {
        return Err("Sync the papers before preparing a review draft".into());
    }
    if canonical_project_path(project_root)? != root {
        return Err("Draft storage requires the registered review project".into());
    }
    let round = root.parent().ok_or("Missing review directory")?;
    let mut paths = ProjectStoragePaths::new(registered.project_id.clone(), round.into(), app.data_dir.clone());
    paths.shared_comments_dir = Some(project_comment_storage(app, &source.to_string_lossy())?);
    Ok(paths)
}

pub(crate) fn project_session_storage(
    app: &ServiceContext,
    project_root: &str,
) -> Result<(String, PathBuf), String> {
    if let Some((_, project_id, sessions)) = &app.reviewer_chat_storage {
        if Path::new(project_root) != reviewer_agent_project_root(app)?
            || !plain_directory_or_missing(sessions)?
        {
            return Err("Chat storage requires the registered review round".into());
        }
        return Ok((project_id.clone(), sessions.clone()));
    }
    resolve_project_storage(app, project_root).map(|paths| (paths.project_id, paths.sessions_dir))
}

pub(crate) fn project_comment_storage(
    app: &ServiceContext,
    project_root: &str,
) -> Result<PathBuf, String> {
    if app.reviewer_chat_storage.is_some() {
        let project_id = resolve_project_storage(app, project_root)?.project_id;
        let review = app.data_dir.parent().ok_or("Missing review storage")?;
        let reviews = review.parent().ok_or("Missing review collection")?;
        let reviewer_project = reviews.parent().ok_or("Missing reviewer project storage")?;
        if reviewer_project.file_name() != Some(std::ffi::OsStr::new(&project_id))
            || reviews.file_name() != Some(std::ffi::OsStr::new("reviews"))
        {
            return Err("Reviewer comment storage must use its registered directories".into());
        }
        let comments = reviewer_project.join("comments");
        for directory in [reviewer_project, reviews, review, comments.as_path()] {
            match fs::symlink_metadata(directory) {
                Ok(metadata) if metadata.is_dir() => {}
                Err(error) if error.kind() == ErrorKind::NotFound && directory == comments => {}
                _ => return Err("Reviewer comment storage must use its registered directories".into()),
            }
        }
        return Ok(comments);
    }
    Ok(resolve_project_storage(app, project_root)?.comment_dir())
}

pub fn resolve_project_storage_for_role(
    app: &ServiceContext,
    project_root: &str,
    role: ProjectRole,
) -> Result<ProjectStoragePaths, String> {
    resolve_role_storage_in_roots(&app.data_dir, &app.cache_dir, project_root, role)
}

pub fn prepare_project_storage(
    app: ServiceContext,
    project_root: String,
) -> Result<String, String> {
    let paths = resolve_project_storage(&app, &project_root)?;
    cleanup_missing_draft_storage(&app, &paths);
    Ok(paths.project_id)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Relocation {
    Moved,
    /// Nothing is stored for the old folder in this role.
    NothingStored,
    /// The new folder has none of the project's files; nothing was changed.
    Mismatch,
}

/// Point a project's stored data at another folder, keeping its storage ID.
/// Unless forced, a folder with none of the project's files is not accepted.
pub fn relocate_project(
    app: &ServiceContext,
    from: &str,
    to: &str,
    role: ProjectRole,
    force: bool,
) -> Result<Relocation, String> {
    relocate_and_record_in_roots(&app.data_dir, from, to, role, force)
}

fn relocate_and_record_in_roots(
    app_data_dir: &Path,
    from: &str,
    to: &str,
    role: ProjectRole,
    force: bool,
) -> Result<Relocation, String> {
    let (outcome, moved, source, target) =
        relocate_project_in_roots(app_data_dir, from, to, role, force)?;
    // The move is done; a history that cannot take the note must not undo it.
    if outcome == Relocation::Moved && role == ProjectRole::Author {
        for id in moved {
            let history = app_data_dir
                .join(PROJECTS_DIR_NAME)
                .join(id)
                .join("history.git");
            if let Err(error) = crate::history::record_folder_change(&history, &source, &target) {
                eprintln!("[history] Folder change was not recorded: {error}");
            }
        }
    }
    Ok(outcome)
}

/// Files the project is known to contain: its latest snapshot as Author, or
/// the Reviewer project's selected papers.
fn known_project_files(data_dir: &Path, role: ProjectRole) -> Vec<PathBuf> {
    if role == ProjectRole::Author {
        return crate::history::latest_snapshot_paths(&data_dir.join("history.git"));
    }
    let Some(id) = data_dir.file_name().and_then(|name| name.to_str()) else {
        return Vec::new();
    };
    crate::reviewer_project::project_review_files(data_dir, id)
        .unwrap_or_default()
        .into_iter()
        .map(PathBuf::from)
        .collect()
}

#[cfg(test)]
thread_local! {
    static BEFORE_HISTORY_LOOKUP: std::cell::Cell<Option<std::sync::Arc<std::sync::Barrier>>> =
        const { std::cell::Cell::new(None) };
}

fn relocate_project_in_roots(
    app_data_dir: &Path,
    from: &str,
    to: &str,
    role: ProjectRole,
    force: bool,
) -> Result<(Relocation, Vec<String>, String, String), String> {
    let target = canonical_project_path(to)?;
    if !target.is_dir() {
        return Err("The new project folder is not a directory".into());
    }
    let target = target.to_string_lossy().to_string();
    // The old folder may already be gone; the registry holds its canonical path.
    let source = fs::canonicalize(from)
        .map(|path| path.to_string_lossy().to_string())
        .unwrap_or_else(|_| from.trim_end_matches(['/', '\\']).to_string());
    if source == target {
        return Err("Choose a different folder".into());
    }

    let registry_path = app_data_dir.join(REGISTRY_FILE_NAME);
    let registry_lock = REGISTRY_LOCK.get_or_init(|| Mutex::new(()));
    let snapshot = || {
        let guard = registry_lock.lock()
            .map_err(|_| format!("{PRODUCT_NAME} project registry lock is poisoned"))?;
        let mut registry = load_registry(&registry_path)?;
        if registry.version != STORAGE_SCHEMA_VERSION {
            return Err("Unsupported project registry version".into());
        }
        let repaired = repair_roles_for_paths(app_data_dir, &mut registry, &[&source, &target])?;
        if registry
            .projects
            .iter()
            .any(|entry| entry.role == role && entry.paths.contains(&target))
        {
            return Err("That folder is already a project in this role".into());
        }
        let moved = registry
            .projects
            .iter()
            .filter(|entry| entry.role == role && entry.paths.contains(&source))
            .map(|entry| entry.id.clone())
            .collect::<Vec<_>>();
        Ok::<_, String>((guard, registry, repaired, moved))
    };
    // Never wait for History with the registry locked. Discard the first
    // registry so an unrelated project opened during lookup is preserved.
    let moved = snapshot()?.3;
    #[cfg(test)]
    BEFORE_HISTORY_LOOKUP.with(|hook| {
        if let Some(barrier) = hook.take() {
            barrier.wait();
        }
    });
    // A renamed or moved folder still has some of the project's files. One with
    // none of them is probably another project, so it needs a deliberate choice.
    let known = moved
        .iter()
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .flat_map(|id| known_project_files(&app_data_dir.join(PROJECTS_DIR_NAME).join(id), role))
        .collect::<Vec<_>>();
    let mismatch = !force
        && !known.is_empty()
        && !known
            .iter()
            .any(|file| Path::new(&target).join(file).exists());
    let (_guard, mut registry, repaired, current) = snapshot()?;
    if current != moved {
        return Err("The project location changed during relocation. Try again.".into());
    }
    if moved.is_empty() || mismatch {
        if repaired {
            write_json(&registry_path, &registry)?;
        }
        let outcome = if mismatch {
            Relocation::Mismatch
        } else {
            Relocation::NothingStored
        };
        return Ok((outcome, Vec::new(), source, target));
    }
    for entry in &mut registry.projects {
        if entry.role == role {
            for path in &mut entry.paths {
                if *path == source {
                    *path = target.clone();
                }
            }
        }
    }
    write_json(&registry_path, &registry)?;
    // Opening the project rewrites this too; doing it now keeps Storage from
    // listing the old folder as a second location.
    for id in &moved {
        let data_dir = app_data_dir.join(PROJECTS_DIR_NAME).join(id);
        if uuid::Uuid::parse_str(id).is_err() || !data_dir.is_dir() {
            continue;
        }
        let metadata = ProjectMetadata {
            version: STORAGE_SCHEMA_VERSION,
            project_id: id,
            current_path: &target,
            role,
        };
        write_json(&data_dir.join(PROJECT_METADATA_FILE_NAME), &metadata)?;
    }
    Ok((Relocation::Moved, moved, source, target))
}

/// Best effort only: cache cleanup must not fail project opening or acceptance.
/// Retained session directories (including recovery journals) are never touched.
pub(crate) fn cleanup_missing_draft_storage(app: &ServiceContext, owner: &ProjectStoragePaths) {
    if app.bound_project_storage.is_some() {
        return;
    }
    let Ok(_build_guard) = COMPILATION_STORAGE_GATE.try_write() else {
        return;
    };
    if let Err(error) = cleanup_missing_draft_storage_in_roots(&app.data_dir, &app.cache_dir, owner)
    {
        eprintln!("Draft cache cleanup deferred: {error}");
    }
}

fn cleanup_missing_draft_storage_in_roots(
    app_data_dir: &Path,
    app_cache_dir: &Path,
    owner: &ProjectStoragePaths,
) -> Result<(), String> {
    let _guard = REGISTRY_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|_| {
            concat!(env!("APP_BRAND_NAME"), " project registry lock is poisoned").to_string()
        })?;
    // Do not let a redirected storage root turn cleanup into deletion outside
    // the app-owned tree. Match the Electron storage manager's boundary checks.
    for root in [app_data_dir, app_cache_dir] {
        if !plain_directory_or_missing(root)?
            || !plain_directory_or_missing(&root.join(PROJECTS_DIR_NAME))?
        {
            return Ok(());
        }
    }
    let data_projects =
        fs::canonicalize(app_data_dir.join(PROJECTS_DIR_NAME)).map_err(|e| e.to_string())?;
    let cache_projects =
        fs::canonicalize(app_cache_dir.join(PROJECTS_DIR_NAME)).map_err(|e| e.to_string())?;
    if uuid::Uuid::parse_str(&owner.project_id).is_err() {
        return Ok(());
    }
    let owner_dir = data_projects.join(&owner.project_id);
    let workspaces = owner_dir.join("agent-workspaces");
    if !plain_directory_or_missing(&owner_dir)? || !plain_directory_or_missing(&workspaces)? {
        return Ok(());
    }
    let registry_path = app_data_dir.join(REGISTRY_FILE_NAME);
    let mut registry = load_registry(&registry_path)?;
    if registry.version != STORAGE_SCHEMA_VERSION {
        return Err("Unsupported project registry version".into());
    }
    // An alias or an unexpected registry relationship is not a cleanup target.
    let mut removed = Vec::new();
    for entry in &registry.projects {
        if entry.role != ProjectRole::Author
            || entry.id == owner.project_id
            || uuid::Uuid::parse_str(&entry.id).is_err()
            || entry.paths.len() != 1
            || registry
                .projects
                .iter()
                .filter(|other| other.id == entry.id)
                .count()
                != 1
        {
            continue;
        }
        let candidate = Path::new(&entry.paths[0]);
        let Some(session) = candidate.parent() else {
            continue;
        };
        let Some(session_id) = session.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if uuid::Uuid::parse_str(session_id).is_err()
            || candidate != workspaces.join(session_id).join("candidate")
            || !path_is_missing(session)?
        {
            continue;
        }
        let data_dir = data_projects.join(&entry.id);
        let cache_dir = cache_projects.join(&entry.id);
        if !plain_directory_or_missing(&data_dir)? || !plain_directory_or_missing(&cache_dir)? {
            continue;
        }
        if !path_is_missing(&data_dir)? {
            let children = fs::read_dir(&data_dir)
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            // Empty/missing metadata is allowed after interrupted cleanup. Any
            // history, chat, comments, or other unexpected data is preserved.
            if children
                .iter()
                .any(|child| child.file_name() != PROJECT_METADATA_FILE_NAME)
            {
                continue;
            }
            if let Some(child) = children.first() {
                if !child.file_type().map_err(|e| e.to_string())?.is_file() {
                    continue;
                }
                let metadata: serde_json::Value = match fs::read(child.path())
                    .ok()
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                {
                    Some(value) => value,
                    None => continue,
                };
                if metadata["version"] != STORAGE_SCHEMA_VERSION
                    || metadata["projectId"] != entry.id
                    || metadata["currentPath"] != entry.paths[0]
                {
                    continue;
                }
            }
        }
        // Keep the registry entry until both deletions succeed, making retries
        // safe even if the process exits between these operations.
        if !path_is_missing(&cache_dir)? {
            fs::remove_dir_all(&cache_dir).map_err(|e| e.to_string())?;
        }
        let metadata_path = data_dir.join(PROJECT_METADATA_FILE_NAME);
        if !path_is_missing(&metadata_path)? {
            fs::remove_file(&metadata_path).map_err(|e| e.to_string())?;
        }
        if !path_is_missing(&data_dir)? {
            fs::remove_dir(&data_dir).map_err(|e| e.to_string())?;
        }
        removed.push(entry.id.clone());
    }
    if !removed.is_empty() {
        registry
            .projects
            .retain(|entry| !removed.contains(&entry.id));
        write_json(&registry_path, &registry)?;
    }
    Ok(())
}

fn path_is_missing(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error.to_string()),
    }
}

fn plain_directory_or_missing(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(metadata.file_type().is_dir()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error.to_string()),
    }
}

fn resolve_project_storage_in_roots(
    app_data_dir: &Path,
    app_cache_dir: &Path,
    project_root: &str,
) -> Result<ProjectStoragePaths, String> {
    resolve_role_storage_in_roots(
        app_data_dir,
        app_cache_dir,
        project_root,
        ProjectRole::Author,
    )
}

fn resolve_role_storage_in_roots(
    app_data_dir: &Path,
    app_cache_dir: &Path,
    project_root: &str,
    role: ProjectRole,
) -> Result<ProjectStoragePaths, String> {
    let registry_lock = REGISTRY_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = registry_lock.lock().map_err(|_| {
        concat!(env!("APP_BRAND_NAME"), " project registry lock is poisoned").to_string()
    })?;

    let canonical_path = canonical_project_path(project_root)?;
    let canonical_path_string = canonical_path.to_string_lossy().to_string();
    fs::create_dir_all(app_data_dir)
        .map_err(|error| format!("Failed to create {PRODUCT_NAME} app-data directory: {error}"))?;

    let registry_path = app_data_dir.join(REGISTRY_FILE_NAME);
    let mut registry = load_registry(&registry_path)?;
    if registry.version != STORAGE_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported {PRODUCT_NAME} project registry version: {}",
            registry.version
        ));
    }

    if repair_roles_for_paths(app_data_dir, &mut registry, &[&canonical_path_string])? {
        write_json(&registry_path, &registry)?;
    }

    let index = match registry.projects.iter().position(|entry| {
        entry.role == role
            && entry
                .paths
                .iter()
                .any(|path| path == &canonical_path_string)
    }) {
        Some(index) => index,
        None => {
            let legacy = if role == ProjectRole::Reviewer {
                legacy_reviewer(app_data_dir, &registry, &canonical_path_string)?
            } else {
                None
            };
            let id = legacy
                .as_ref()
                .map(|(id, _)| id.clone())
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            if registry.projects.iter().any(|entry| entry.id == id) {
                return Err("Reviewer identity is already registered to another project".into());
            }
            registry.projects.push(ProjectRegistryEntry {
                id,
                paths: vec![canonical_path_string.clone()],
                role,
                legacy_reviewer_source_id: legacy.map(|(_, source)| source),
            });
            // Publish the recovery pointer before moving legacy data. A restart
            // can finish either side of the rename without creating a new ID.
            write_json(&registry_path, &registry)?;
            registry.projects.len() - 1
        }
    };
    let project_id = registry.projects[index].id.clone();
    uuid::Uuid::parse_str(&project_id).map_err(|_| "Invalid project storage ID")?;
    let promoting = registry.projects[index].legacy_reviewer_source_id.is_some();
    if let Some(source_id) = &registry.projects[index].legacy_reviewer_source_id {
        if role != ProjectRole::Reviewer || source_id == &project_id {
            return Err("Invalid reviewer storage promotion".into());
        }
        promote_legacy_reviewer(app_data_dir, app_cache_dir, source_id, &project_id)?;
    }

    let data_dir = app_data_dir.join(PROJECTS_DIR_NAME).join(&project_id);
    let cache_dir = app_cache_dir.join(PROJECTS_DIR_NAME).join(&project_id);
    let paths = ProjectStoragePaths::new(project_id, data_dir, cache_dir);

    fs::create_dir_all(&paths.data_dir)
        .map_err(|error| format!("Failed to create project app-data directory: {error}"))?;
    fs::create_dir_all(&paths.cache_dir)
        .map_err(|error| format!("Failed to create project cache directory: {error}"))?;

    write_project_metadata(&paths, &canonical_path_string, role)?;
    if promoting {
        registry.projects[index].legacy_reviewer_source_id = None;
        write_json(&registry_path, &registry)?;
    }
    if role == ProjectRole::Author {
        remove_legacy_source_gitlink(&canonical_path, &paths)?;
    }
    Ok(paths)
}

fn legacy_reviewer(
    data: &Path,
    registry: &ProjectRegistry,
    source: &str,
) -> Result<Option<(String, String)>, String> {
    let Some(author) = registry.projects.iter().find(|entry| {
        entry.role == ProjectRole::Author && entry.paths.iter().any(|path| path == source)
    }) else {
        return Ok(None);
    };
    uuid::Uuid::parse_str(&author.id).map_err(|_| "Invalid legacy source project ID")?;
    let root = data.join("projects").join(&author.id).join("reviewer");
    if !root.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let manifest: serde_json::Value = serde_json::from_slice(
        &fs::read(root.join("project.json"))
            .map_err(|e| format!("Cannot read existing reviewer project: {e}"))?,
    )
    .map_err(|e| format!("Invalid existing reviewer project: {e}"))?;
    let id = manifest["id"]
        .as_str()
        .ok_or("Missing existing reviewer identity")?;
    let review = manifest["currentReviewId"]
        .as_str()
        .ok_or("Missing existing review identity")?;
    uuid::Uuid::parse_str(id).map_err(|_| "Invalid existing reviewer identity")?;
    uuid::Uuid::parse_str(review).map_err(|_| "Invalid existing review identity")?;
    if manifest["version"] != 1 || manifest["sourceProjectId"] != author.id {
        return Err("Existing reviewer project does not match its source project".into());
    }
    let record: serde_json::Value = serde_json::from_slice(
        &fs::read(root.join("reviews").join(review).join("review.json"))
            .map_err(|e| format!("Cannot read existing review: {e}"))?,
    )
    .map_err(|e| format!("Invalid existing review: {e}"))?;
    if record["version"] != 1 || record["id"] != review || record["reviewerProjectId"] != id {
        return Err("Existing review identity does not match its project".into());
    }
    Ok(Some((id.into(), author.id.clone())))
}

fn promote_legacy_reviewer(
    data: &Path,
    cache: &Path,
    source_id: &str,
    id: &str,
) -> Result<(), String> {
    uuid::Uuid::parse_str(source_id).map_err(|_| "Invalid legacy source project ID")?;
    let old = data.join("projects").join(source_id).join("reviewer");
    let target = data.join("projects").join(id);
    if old.try_exists().map_err(|e| e.to_string())? {
        if target.try_exists().map_err(|e| e.to_string())? {
            return Err(
                "Both old and new reviewer storage exist; refusing to overwrite either".into(),
            );
        }
        fs::rename(&old, &target).map_err(|e| format!("Cannot promote reviewer storage: {e}"))?;
    }
    if !target
        .join("reviewer.json")
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        fs::rename(target.join("project.json"), target.join("reviewer.json"))
            .map_err(|e| format!("Cannot preserve reviewer manifest: {e}"))?;
    }
    let old_cache = cache.join("projects").join(source_id).join("reviewer");
    let project_cache = cache.join("projects").join(id);
    let new_cache = project_cache.join("reviews");
    if old_cache.try_exists().map_err(|e| e.to_string())? {
        if new_cache.try_exists().map_err(|e| e.to_string())? {
            return Err(
                "Both old and new reviewer caches exist; refusing to overwrite either".into(),
            );
        }
        fs::create_dir_all(project_cache).map_err(|e| e.to_string())?;
        fs::rename(old_cache, new_cache)
            .map_err(|e| format!("Cannot promote reviewer cache: {e}"))?;
    }
    Ok(())
}

/// Remove the `.git` gitfile created by older automatic-history initializers.
///
/// Those versions placed the repository elsewhere, but told libgit2 that the
/// source project was its worktree. libgit2 consequently wrote a `.git` file
/// into the source root, making a non-Git project look like a user repository.
/// Only exact, known Catalex history targets are removed; all other Git
/// metadata is left untouched.
fn remove_legacy_source_gitlink(
    canonical_project_root: &Path,
    paths: &ProjectStoragePaths,
) -> Result<bool, String> {
    let source_git_path = canonical_project_root.join(".git");
    let metadata = match fs::symlink_metadata(&source_git_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        Err(error) => {
            return Err(format!(
                "Failed to inspect source Git metadata at {}: {error}",
                source_git_path.display()
            ))
        }
    };

    // A real repository uses a directory. Git worktrees and user-created
    // layouts can use symlinks. Neither belongs to this migration.
    if !metadata.file_type().is_file() || metadata.file_type().is_symlink() {
        return Ok(false);
    }

    let contents = match fs::read_to_string(&source_git_path) {
        Ok(contents) => contents,
        Err(_) => return Ok(false),
    };
    let Some(raw_target) = parse_gitdir_file(&contents) else {
        return Ok(false);
    };
    let target = PathBuf::from(raw_target);
    let resolved_target = if target.is_absolute() {
        target
    } else {
        canonical_project_root.join(target)
    };

    let recognized = paths_refer_to_same_location(&resolved_target, &paths.history_dir)
        || paths_refer_to_same_location(&resolved_target, &paths.history_dir.join(".git"));
    if !recognized {
        return Ok(false);
    }

    fs::remove_file(&source_git_path).map_err(|error| {
        format!(
            "{PRODUCT_NAME} found its legacy source .git link at {}, but could not remove it: {error}. Remove that file manually; automatic history at {} was not changed.",
            source_git_path.display(),
            resolved_target.display()
        )
    })?;
    Ok(true)
}

fn parse_gitdir_file(contents: &str) -> Option<&str> {
    let mut lines = contents
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let line = lines.next()?;
    if lines.next().is_some() {
        return None;
    }
    let target = line.strip_prefix("gitdir:")?.trim();
    (!target.is_empty()).then_some(target)
}

fn paths_refer_to_same_location(left: &Path, right: &Path) -> bool {
    if let (Ok(left), Ok(right)) = (fs::canonicalize(left), fs::canonicalize(right)) {
        return left == right;
    }

    let left = normalize_path(left);
    let right = normalize_path(right);
    if cfg!(windows) {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    } else {
        left == right
    }
}

fn normalize_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            component => normalized.push(component.as_os_str()),
        }
    }
    normalized
}

fn canonical_project_path(project_root: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(project_root);
    fs::canonicalize(&path)
        .map_err(|error| format!("Failed to resolve project path {}: {error}", path.display()))
}

/// Builds without roles drop them when they rewrite the registry, so a Reviewer
/// project would then read as Author. Each project's own metadata keeps its
/// role; entries registered for these folders are corrected from it before
/// they are matched. An unknown role in the metadata is an error.
fn repair_roles_for_paths(
    app_data_dir: &Path,
    registry: &mut ProjectRegistry,
    folders: &[&str],
) -> Result<bool, String> {
    let mut repaired = false;
    for entry in &mut registry.projects {
        if uuid::Uuid::parse_str(&entry.id).is_err()
            || !entry
                .paths
                .iter()
                .any(|path| folders.contains(&path.as_str()))
        {
            continue;
        }
        let metadata_path = app_data_dir
            .join(PROJECTS_DIR_NAME)
            .join(&entry.id)
            .join(PROJECT_METADATA_FILE_NAME);
        let Some(metadata) = fs::read(&metadata_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        else {
            continue;
        };
        let Some(saved) = metadata.get("role") else {
            continue;
        };
        let role: ProjectRole = serde_json::from_value(saved.clone())
            .map_err(|_| format!("Project {} has an unknown role", entry.id))?;
        if entry.role != role {
            entry.role = role;
            repaired = true;
        }
    }
    Ok(repaired)
}

fn load_registry(path: &Path) -> Result<ProjectRegistry, String> {
    if !path.exists() {
        return Ok(ProjectRegistry::default());
    }
    let raw = fs::read_to_string(path)
        .map_err(|error| format!("Failed to read {PRODUCT_NAME} project registry: {error}"))?;
    serde_json::from_str(&raw)
        .map_err(|error| format!("Failed to parse {PRODUCT_NAME} project registry: {error}"))
}

fn write_project_metadata(
    paths: &ProjectStoragePaths,
    canonical_project_path: &str,
    role: ProjectRole,
) -> Result<(), String> {
    let metadata = ProjectMetadata {
        version: STORAGE_SCHEMA_VERSION,
        project_id: &paths.project_id,
        current_path: canonical_project_path,
        role,
    };
    write_json(&paths.data_dir.join(PROJECT_METADATA_FILE_NAME), &metadata)
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(value)
        .map_err(|error| format!("Failed to serialize {}: {error}", path.display()))?;
    crate::project_files::replace_file(path, format!("{serialized}\n").as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::{Repository, RepositoryInitOptions, Signature};
    use tempfile::TempDir;

    #[test]
    fn relocation_releases_registry_before_history_and_rechecks_target() {
        use std::sync::{mpsc, Arc, Barrier};
        let temp = TempDir::new().unwrap();
        let data = temp.path().join("data");
        let cache = temp.path().join("cache");
        let source = temp.path().join("source");
        let target = temp.path().join("target");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&target).unwrap();
        let source = source.to_str().unwrap();
        let target = target.to_str().unwrap();
        let original = resolve_project_storage_in_roots(&data, &cache, source).unwrap();
        let barrier = Arc::new(Barrier::new(2));
        let (tx, rx) = mpsc::channel();
        std::thread::scope(|scope| {
            let history = crate::history::lock_history_operations();
            let relocation = scope.spawn(|| {
                BEFORE_HISTORY_LOOKUP.with(|hook| hook.set(Some(barrier.clone())));
                relocate_project_in_roots(&data, source, target, ProjectRole::Author, false)
            });
            barrier.wait();
            // Claim the target while relocation waits for History. Bound the
            // wait so a regression releases History and fails instead of hanging.
            scope.spawn(|| {
                tx.send(resolve_project_storage_in_roots(&data, &cache, target)).unwrap();
            });
            let claimed = rx.recv_timeout(std::time::Duration::from_secs(10));
            drop(history);
            assert_ne!(claimed.unwrap().unwrap().project_id, original.project_id);
            assert!(relocation.join().unwrap().unwrap_err().contains("already a project"));
        });
        assert_eq!(resolve_project_storage_in_roots(&data, &cache, source).unwrap(), original);
    }

    #[test]
    fn roles_dropped_from_the_registry_are_restored_from_project_metadata() {
        let temp = TempDir::new().unwrap();
        let data = temp.path().join("data");
        let cache = temp.path().join("cache");
        let source = temp.path().join("source");
        fs::create_dir_all(&source).unwrap();
        let folder = source.to_str().unwrap();
        let author = resolve_project_storage_in_roots(&data, &cache, folder).unwrap();
        let reviewer =
            resolve_role_storage_in_roots(&data, &cache, folder, ProjectRole::Reviewer).unwrap();
        fs::write(reviewer.data_dir.join("keep"), b"saved review").unwrap();

        // A build without roles rewrites the registry with only IDs and paths.
        let registry_path = data.join(REGISTRY_FILE_NAME);
        let strip_roles = || {
            let mut registry: serde_json::Value =
                serde_json::from_slice(&fs::read(&registry_path).unwrap()).unwrap();
            for entry in registry["projects"].as_array_mut().unwrap() {
                entry.as_object_mut().unwrap().remove("role");
            }
            fs::write(&registry_path, serde_json::to_vec(&registry).unwrap()).unwrap();
        };
        strip_roles();

        // Opening as Author first must not adopt or relabel the Reviewer project.
        let author_again = resolve_project_storage_in_roots(&data, &cache, folder).unwrap();
        assert_eq!(author_again.project_id, author.project_id);
        let reviewer_again =
            resolve_role_storage_in_roots(&data, &cache, folder, ProjectRole::Reviewer).unwrap();
        assert_eq!(reviewer_again.project_id, reviewer.project_id);
        assert_eq!(fs::read(reviewer_again.data_dir.join("keep")).unwrap(), b"saved review");
        let registry = load_registry(&registry_path).unwrap();
        assert_eq!(registry.projects.len(), 2);
        let role_of = |id: &str| {
            registry
                .projects
                .iter()
                .find(|entry| entry.id == id)
                .unwrap()
                .role
        };
        assert_eq!(role_of(&author.project_id), ProjectRole::Author);
        assert_eq!(role_of(&reviewer.project_id), ProjectRole::Reviewer);

        // An unknown role in the metadata stops the lookup instead of guessing.
        strip_roles();
        fs::write(
            reviewer.data_dir.join(PROJECT_METADATA_FILE_NAME),
            br#"{"version":1,"role":"editor"}"#,
        )
        .unwrap();
        assert!(resolve_project_storage_in_roots(&data, &cache, folder)
            .unwrap_err()
            .contains("unknown role"));
    }

    #[test]
    fn relocating_to_a_folder_without_the_project_files_needs_force_and_is_recorded() {
        let temp = TempDir::new().unwrap();
        let data = temp.path().join("data");
        let cache = temp.path().join("cache");
        let old = temp.path().join("old");
        let renamed = temp.path().join("renamed");
        let other = temp.path().join("other");
        for folder in [&old, &renamed, &other] {
            fs::create_dir_all(folder).unwrap();
        }
        let path = |folder: &Path| folder.to_str().unwrap().to_string();
        fs::write(old.join("main.tex"), "paper").unwrap();
        fs::write(renamed.join("main.tex"), "paper, edited elsewhere").unwrap();
        fs::write(other.join("thesis.tex"), "another project").unwrap();
        let author = resolve_project_storage_in_roots(&data, &cache, &path(&old)).unwrap();

        // The project's latest snapshot records main.tex.
        let repo = Repository::init_bare(&author.history_dir).unwrap();
        let blob = repo.blob(b"paper").unwrap();
        let mut builder = repo.treebuilder(None).unwrap();
        builder.insert("main.tex", blob, 0o100644).unwrap();
        let tree = repo.find_tree(builder.write().unwrap()).unwrap();
        let signature = Signature::now("Catalex", "test@catalex.local").unwrap();
        repo.commit(Some("HEAD"), &signature, &signature, "[manual] Saved", &tree, &[])
            .unwrap();
        let messages = || {
            let mut walk = repo.revwalk().unwrap();
            walk.push_head().unwrap();
            walk.map(|oid| {
                repo.find_commit(oid.unwrap())
                    .unwrap()
                    .message()
                    .unwrap()
                    .to_string()
            })
            .collect::<Vec<_>>()
        };
        let relocate = |to: &Path, force| {
            relocate_and_record_in_roots(&data, &path(&old), &path(to), ProjectRole::Author, force)
        };

        // A folder with none of its files is left alone until it is confirmed.
        assert_eq!(relocate(&other, false).unwrap(), Relocation::Mismatch);
        assert_eq!(
            resolve_project_storage_in_roots(&data, &cache, &path(&old))
                .unwrap()
                .project_id,
            author.project_id
        );
        assert_eq!(messages(), vec!["[manual] Saved"]);

        // A renamed folder still has main.tex and is accepted without asking.
        assert_eq!(relocate(&renamed, false).unwrap(), Relocation::Moved);
        let history = messages();
        assert_eq!(history.len(), 2);
        assert!(history[0].starts_with("[folder] Folder changed from "));
        assert!(history[0].ends_with(&format!(
            " to {}",
            fs::canonicalize(&renamed).unwrap().to_str().unwrap()
        )));
        // The note changes no files.
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.tree_id(), tree.id());

        // Forcing accepts the unrelated folder.
        assert_eq!(
            relocate_and_record_in_roots(
                &data,
                &path(&renamed),
                &path(&other),
                ProjectRole::Author,
                true
            )
            .unwrap(),
            Relocation::Moved
        );
        assert_eq!(
            resolve_project_storage_in_roots(&data, &cache, &path(&other))
                .unwrap()
                .project_id,
            author.project_id
        );
    }

    #[test]
    fn relocating_a_reviewer_project_compares_the_papers_its_reviews_use() {
        let temp = TempDir::new().unwrap();
        let data = temp.path().join("data");
        let cache = temp.path().join("cache");
        let old = temp.path().join("old");
        let renamed = temp.path().join("renamed");
        let other = temp.path().join("other");
        for folder in [&old, &renamed, &other] {
            fs::create_dir_all(folder).unwrap();
        }
        let path = |folder: &Path| folder.to_str().unwrap().to_string();
        fs::write(renamed.join("paper.pdf"), "the reviewed paper").unwrap();
        fs::write(other.join("thesis.pdf"), "another paper").unwrap();
        let reviewer =
            resolve_role_storage_in_roots(&data, &cache, &path(&old), ProjectRole::Reviewer)
                .unwrap();
        let round_id = uuid::Uuid::new_v4().to_string();
        fs::create_dir_all(&reviewer.data_dir).unwrap();
        fs::write(reviewer.data_dir.join("reviewer.json"), serde_json::to_vec(&serde_json::json!({
            "version":1,"id":reviewer.project_id,"currentReviewId":round_id,"reviewIds":[round_id],
            "reviewFiles":{"revision":1,"paths":["paper.pdf"]}
        })).unwrap()).unwrap();

        let relocate = |to: &Path| {
            relocate_and_record_in_roots(&data, &path(&old), &path(to), ProjectRole::Reviewer, false)
        };
        assert_eq!(relocate(&other).unwrap(), Relocation::Mismatch);
        assert_eq!(relocate(&renamed).unwrap(), Relocation::Moved);
        assert_eq!(
            resolve_role_storage_in_roots(&data, &cache, &path(&renamed), ProjectRole::Reviewer)
                .unwrap()
                .project_id,
            reviewer.project_id
        );
    }

    #[test]
    fn relocating_keeps_one_role_storage_and_refuses_taken_folders() {
        let temp = TempDir::new().unwrap();
        let data = temp.path().join("data");
        let cache = temp.path().join("cache");
        let old = temp.path().join("old");
        let new = temp.path().join("new");
        let taken = temp.path().join("taken");
        for folder in [&old, &new, &taken] {
            fs::create_dir_all(folder).unwrap();
        }
        let path = |folder: &Path| folder.to_str().unwrap().to_string();
        let author = resolve_project_storage_in_roots(&data, &cache, &path(&old)).unwrap();
        let reviewer =
            resolve_role_storage_in_roots(&data, &cache, &path(&old), ProjectRole::Reviewer)
                .unwrap();
        resolve_project_storage_in_roots(&data, &cache, &path(&taken)).unwrap();
        fs::write(author.data_dir.join("keep"), b"author history").unwrap();

        let relocate = |from: &Path, to: &Path, role| {
            relocate_and_record_in_roots(&data, &path(from), &path(to), role, false)
        };
        assert!(relocate(&old, &taken, ProjectRole::Author)
            .unwrap_err()
            .contains("already a project"));
        assert!(relocate(&old, &old, ProjectRole::Author)
            .unwrap_err()
            .contains("different folder"));
        assert!(relocate(&old, &temp.path().join("missing"), ProjectRole::Author).is_err());
        // Nothing is stored for a folder that was never opened.
        assert_eq!(
            relocate(&temp.path().join("never"), &new, ProjectRole::Author).unwrap(),
            Relocation::NothingStored
        );

        // The folder was renamed outside the app, so the old path is gone.
        fs::remove_dir(&new).unwrap();
        let old_canonical = fs::canonicalize(&old).unwrap();
        fs::rename(&old, &new).unwrap();
        assert_eq!(
            relocate_and_record_in_roots(
                &data,
                old_canonical.to_str().unwrap(),
                &path(&new),
                ProjectRole::Author,
                false
            )
            .unwrap(),
            Relocation::Moved
        );
        let moved = resolve_project_storage_in_roots(&data, &cache, &path(&new)).unwrap();
        assert_eq!(moved.project_id, author.project_id);
        assert_eq!(fs::read(moved.data_dir.join("keep")).unwrap(), b"author history");
        let metadata: serde_json::Value = serde_json::from_slice(
            &fs::read(moved.data_dir.join(PROJECT_METADATA_FILE_NAME)).unwrap(),
        )
        .unwrap();
        assert_eq!(
            metadata["currentPath"],
            fs::canonicalize(&new).unwrap().to_str().unwrap()
        );

        // The Reviewer project for the old folder is a separate project and stays.
        let registry = load_registry(&data.join(REGISTRY_FILE_NAME)).unwrap();
        let reviewer_entry = registry
            .projects
            .iter()
            .find(|entry| entry.id == reviewer.project_id)
            .unwrap();
        assert_eq!(reviewer_entry.paths, vec![old_canonical.to_str().unwrap()]);
    }

    #[test]
    fn legacy_author_identity_and_data_survive_role_registration() {
        let temp = TempDir::new().unwrap();
        let data = temp.path().join("data");
        let cache = temp.path().join("cache");
        let source = temp.path().join("source");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir_all(&data).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        fs::write(
            data.join(REGISTRY_FILE_NAME),
            serde_json::to_vec(&serde_json::json!({
                "version":1,"projects":[{"id":id,"paths":[fs::canonicalize(&source).unwrap()]}]
            }))
            .unwrap(),
        )
        .unwrap();
        let stored = data.join("projects").join(&id);
        fs::create_dir_all(stored.join("comments")).unwrap();
        fs::write(stored.join("comments/keep"), b"author comment database").unwrap();
        let author =
            resolve_project_storage_in_roots(&data, &cache, source.to_str().unwrap()).unwrap();
        assert_eq!(author.project_id, id);
        let reviewer = resolve_role_storage_in_roots(
            &data,
            &cache,
            source.to_str().unwrap(),
            ProjectRole::Reviewer,
        )
        .unwrap();
        assert_ne!(reviewer.project_id, id);
        assert_eq!(
            reviewer.data_dir,
            data.join("projects").join(&reviewer.project_id)
        );
        assert_eq!(
            resolve_role_storage_in_roots(
                &data,
                &cache,
                source.to_str().unwrap(),
                ProjectRole::Reviewer
            )
            .unwrap(),
            reviewer
        );
        assert_eq!(
            resolve_project_storage_in_roots(&data, &cache, source.to_str().unwrap()).unwrap(),
            author
        );
        assert_eq!(
            fs::read(stored.join("comments/keep")).unwrap(),
            b"author comment database"
        );
        let registry: serde_json::Value =
            serde_json::from_slice(&fs::read(data.join(REGISTRY_FILE_NAME)).unwrap()).unwrap();
        assert_eq!(registry["projects"].as_array().unwrap().len(), 2);
        assert_eq!(registry["projects"][0]["role"], "author");
        assert_eq!(registry["projects"][1]["role"], "reviewer");
        let metadata: serde_json::Value =
            serde_json::from_slice(&fs::read(reviewer.data_dir.join("project.json")).unwrap())
                .unwrap();
        assert_eq!(metadata["role"], "reviewer");
    }

    #[test]
    fn reviewer_only_registration_does_not_create_an_author_project() {
        let temp = TempDir::new().unwrap();
        let source = temp.path().join("source");
        fs::create_dir(&source).unwrap();
        let data = temp.path().join("data");
        resolve_role_storage_in_roots(
            &data,
            &temp.path().join("cache"),
            source.to_str().unwrap(),
            ProjectRole::Reviewer,
        )
        .unwrap();
        let registry = load_registry(&data.join(REGISTRY_FILE_NAME)).unwrap();
        assert_eq!(registry.projects.len(), 1);
        assert_eq!(registry.projects[0].role, ProjectRole::Reviewer);
    }

    #[test]
    fn invalid_saved_roles_fail_without_rewriting_the_registry() {
        for role in [serde_json::json!("invalid"), serde_json::Value::Null] {
            let temp = TempDir::new().unwrap();
            let source = temp.path().join("source");
            fs::create_dir(&source).unwrap();
            let path = temp.path().join(REGISTRY_FILE_NAME);
            let raw = serde_json::to_vec(&serde_json::json!({"version":1,"projects":[{
                "id":uuid::Uuid::new_v4().to_string(),"paths":[source],"role":role
            }]}))
            .unwrap();
            fs::write(&path, &raw).unwrap();
            assert!(resolve_project_storage_in_roots(
                temp.path(),
                &temp.path().join("cache"),
                source.to_str().unwrap()
            )
            .is_err());
            assert_eq!(fs::read(path).unwrap(), raw);
        }
    }

    #[test]
    fn legacy_reviewer_promotion_preserves_identity_and_resumes_after_each_move() {
        for interrupted_after in 0..=3 {
            let temp = TempDir::new().unwrap();
            let data = temp.path().join("data");
            let cache = temp.path().join("cache");
            let source = temp.path().join("source");
            fs::create_dir(&source).unwrap();
            let author =
                resolve_project_storage_in_roots(&data, &cache, source.to_str().unwrap()).unwrap();
            let id = uuid::Uuid::new_v4().to_string();
            let review_id = uuid::Uuid::new_v4().to_string();
            let old = author.data_dir.join("reviewer");
            let review = old.join("reviews").join(&review_id);
            fs::create_dir_all(review.join("comments")).unwrap();
            fs::write(old.join("project.json"), serde_json::to_vec(&serde_json::json!({
                "version":1,"id":id,"sourceProjectId":author.project_id,"currentReviewId":review_id,"reviewIds":[review_id],
                "reviewFiles":{"revision":7,"paths":["paper.pdf"]}
            })).unwrap()).unwrap();
            fs::write(review.join("review.json"), serde_json::to_vec(&serde_json::json!({
                "version":1,"id":review_id,"reviewerProjectId":id,
                "name":"Earlier review","createdAt":"2026-12-02T02:30:00Z"
            })).unwrap()).unwrap();
            fs::write(review.join("workflow.json"), b"saved decisions").unwrap();
            fs::write(review.join("comments/database"), b"saved comments").unwrap();
            let old_cache = author.cache_dir.join("reviewer");
            fs::create_dir_all(&old_cache).unwrap();
            fs::write(old_cache.join("keep"), b"cached evidence").unwrap();
            let target = data.join("projects").join(&id);
            if interrupted_after > 0 {
                let path = data.join(REGISTRY_FILE_NAME);
                let mut registry = load_registry(&path).unwrap();
                registry.projects.push(ProjectRegistryEntry {
                    id: id.clone(),
                    paths: vec![fs::canonicalize(&source).unwrap().to_str().unwrap().into()],
                    role: ProjectRole::Reviewer,
                    legacy_reviewer_source_id: Some(author.project_id.clone()),
                });
                write_json(&path, &registry).unwrap();
            }
            if interrupted_after > 1 {
                fs::rename(&old, &target).unwrap();
            }
            if interrupted_after > 2 {
                fs::rename(target.join("project.json"), target.join("reviewer.json")).unwrap();
            }
            let result = resolve_role_storage_in_roots(
                &data,
                &cache,
                source.to_str().unwrap(),
                ProjectRole::Reviewer,
            )
            .unwrap();
            assert_eq!(result.project_id, id);
            assert_eq!(
                fs::read(
                    target
                        .join("reviews")
                        .join(&review_id)
                        .join("workflow.json")
                )
                .unwrap(),
                b"saved decisions"
            );
            assert_eq!(
                fs::read(
                    target
                        .join("reviews")
                        .join(&review_id)
                        .join("comments/database")
                )
                .unwrap(),
                b"saved comments"
            );
            assert_eq!(
                fs::read(result.cache_dir.join("reviews/keep")).unwrap(),
                b"cached evidence"
            );
            assert!(target.join("reviewer.json").exists());
            assert!(!old.exists());
            assert_eq!(
                resolve_project_storage_in_roots(&data, &cache, source.to_str().unwrap()).unwrap(),
                author
            );
            assert!(load_registry(&data.join(REGISTRY_FILE_NAME))
                .unwrap()
                .projects
                .iter()
                .all(|entry| entry.legacy_reviewer_source_id.is_none()));
        }
    }

    struct DraftStorageFixture {
        _temp: TempDir,
        app: ServiceContext,
        owner: ProjectStoragePaths,
        candidate: PathBuf,
        draft: ProjectStoragePaths,
    }

    impl DraftStorageFixture {
        fn new() -> Self {
            let temp = TempDir::new().unwrap();
            let app = std::sync::Arc::new(crate::host::ServiceState {
                custom_extensions: std::sync::Arc::new(crate::custom_extensions::CustomExtensionService::new(temp.path().join("data"))),
                reviewer_chat_storage: None,
                bound_project_storage: None,
                data_dir: temp.path().join("data"),
                cache_dir: temp.path().join("cache"),
                resource_dir: temp.path().join("resources"),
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
            let source = temp.path().join("source");
            fs::create_dir(&source).unwrap();
            let owner = resolve_project_storage(&app, source.to_str().unwrap()).unwrap();
            let candidate = owner
                .agent_workspaces_dir
                .join(uuid::Uuid::new_v4().to_string())
                .join("candidate");
            fs::create_dir_all(&candidate).unwrap();
            let draft = resolve_project_storage(&app, candidate.to_str().unwrap()).unwrap();
            fs::create_dir_all(&draft.latex_build_dir).unwrap();
            fs::write(draft.latex_build_dir.join("main.pdf"), "cached PDF").unwrap();
            Self {
                _temp: temp,
                app,
                owner,
                candidate,
                draft,
            }
        }
        fn cleanup(&self) {
            cleanup_missing_draft_storage_in_roots(
                &self.app.data_dir,
                &self.app.cache_dir,
                &self.owner,
            )
            .unwrap();
        }
        fn remove_session(&self) {
            fs::remove_dir_all(self.candidate.parent().unwrap()).unwrap();
        }
        fn registered(&self) -> bool {
            load_registry(&self.app.data_dir.join(REGISTRY_FILE_NAME))
                .unwrap()
                .projects
                .iter()
                .any(|entry| entry.id == self.draft.project_id)
        }
    }

    #[test]
    fn draft_cleanup_preserves_live_and_recoverable_sessions() {
        let fixture = DraftStorageFixture::new();
        for status in [
            "active",
            "review",
            "failed",
            "cancelled",
            "resume-backup",
            "settled",
        ] {
            fs::write(
                fixture.candidate.parent().unwrap().join("session.json"),
                status,
            )
            .unwrap();
            fixture.cleanup();
            assert!(fixture.registered());
            assert!(fixture.draft.latex_build_dir.join("main.pdf").exists());
        }
        // Missing worktree alone is insufficient: recovery metadata still exists.
        fs::remove_dir_all(&fixture.candidate).unwrap();
        fixture.cleanup();
        assert!(fixture.registered());
        assert!(fixture.draft.cache_dir.exists());
    }

    #[test]
    fn draft_cleanup_removes_only_missing_draft_storage_and_is_repeatable() {
        let fixture = DraftStorageFixture::new();
        fs::create_dir_all(&fixture.owner.history_dir).unwrap();
        fs::write(fixture.owner.history_dir.join("keep"), "accepted history").unwrap();
        fs::create_dir_all(&fixture.owner.sessions_dir).unwrap();
        fs::write(fixture.owner.sessions_dir.join("chat.json"), "chat record").unwrap();
        fs::write(fixture.owner.cache_dir.join("keep.pdf"), "source PDF").unwrap();
        fixture.remove_session();
        fixture.cleanup();
        fixture.cleanup();
        assert!(!fixture.registered());
        assert!(!fixture.draft.data_dir.exists());
        assert!(!fixture.draft.cache_dir.exists());
        assert!(fixture.owner.history_dir.join("keep").exists());
        assert!(fixture.owner.sessions_dir.join("chat.json").exists());
        assert!(fixture.owner.cache_dir.join("keep.pdf").exists());
    }

    #[test]
    fn draft_cleanup_retries_partial_deletion() {
        for remove_data in [false, true] {
            let fixture = DraftStorageFixture::new();
            fixture.remove_session();
            fs::remove_dir_all(&fixture.draft.cache_dir).unwrap();
            fs::remove_file(fixture.draft.data_dir.join(PROJECT_METADATA_FILE_NAME)).unwrap();
            if remove_data {
                fs::remove_dir(&fixture.draft.data_dir).unwrap();
            }
            assert!(fixture.registered());
            fixture.cleanup();
            assert!(!fixture.registered());
            assert!(!fixture.draft.data_dir.exists());
        }
    }

    #[test]
    fn draft_cleanup_preserves_unexpected_data_and_metadata_mismatch() {
        let fixture = DraftStorageFixture::new();
        fixture.remove_session();
        let extra = fixture.draft.data_dir.join("sessions");
        fs::create_dir(&extra).unwrap();
        fixture.cleanup();
        assert!(fixture.registered());
        assert!(fixture.draft.cache_dir.exists());
        fs::remove_dir(extra).unwrap();
        fs::write(
            fixture.draft.data_dir.join(PROJECT_METADATA_FILE_NAME),
            "{}",
        )
        .unwrap();
        fixture.cleanup();
        assert!(fixture.registered());
        assert!(fixture.draft.cache_dir.exists());
    }

    #[test]
    fn draft_cleanup_is_scoped_to_owner_and_rejects_aliases() {
        let fixture = DraftStorageFixture::new();
        fixture.remove_session();
        let other = fixture._temp.path().join("other");
        fs::create_dir(&other).unwrap();
        let other = resolve_project_storage(&fixture.app, other.to_str().unwrap()).unwrap();
        cleanup_missing_draft_storage_in_roots(
            &fixture.app.data_dir,
            &fixture.app.cache_dir,
            &other,
        )
        .unwrap();
        assert!(fixture.registered());
        let path = fixture.app.data_dir.join(REGISTRY_FILE_NAME);
        let mut registry = load_registry(&path).unwrap();
        registry
            .projects
            .iter_mut()
            .find(|entry| entry.id == fixture.draft.project_id)
            .unwrap()
            .paths
            .push("/some/other/project".into());
        write_json(&path, &registry).unwrap();
        fixture.cleanup();
        assert!(fixture.registered());
        assert!(fixture.draft.cache_dir.exists());
    }

    #[tokio::test]
    async fn draft_cleanup_skips_in_flight_compilation() {
        let fixture = DraftStorageFixture::new();
        fixture.remove_session();
        let build = COMPILATION_STORAGE_GATE.read().await;
        cleanup_missing_draft_storage(&fixture.app, &fixture.owner);
        assert!(fixture.registered());
        assert!(fixture.draft.cache_dir.exists());
        drop(build);
        // Exercise the retry without a global gate shared by concurrent tests.
        fixture.cleanup();
        assert!(!fixture.registered());
    }

    #[cfg(unix)]
    #[test]
    fn draft_cleanup_preserves_redirected_storage_roots() {
        use std::os::unix::fs::symlink;
        for target in ["data", "cache", "data-projects", "cache-projects"] {
            let fixture = DraftStorageFixture::new();
            fixture.remove_session();
            let root = match target {
                "data" => fixture.app.data_dir.clone(),
                "cache" => fixture.app.cache_dir.clone(),
                "data-projects" => fixture.app.data_dir.join(PROJECTS_DIR_NAME),
                _ => fixture.app.cache_dir.join(PROJECTS_DIR_NAME),
            };
            let outside = fixture._temp.path().join("redirected");
            fs::rename(&root, &outside).unwrap();
            symlink(&outside, &root).unwrap();
            fixture.cleanup();
            assert!(fixture.registered(), "{target}");
            assert!(
                fixture
                    .draft
                    .cache_dir
                    .join("latex-build/main.pdf")
                    .exists(),
                "{target}"
            );
            assert!(
                fixture
                    .draft
                    .data_dir
                    .join(PROJECT_METADATA_FILE_NAME)
                    .exists(),
                "{target}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn draft_cleanup_does_not_follow_symlinks() {
        use std::os::unix::fs::symlink;
        for target in ["session", "cache", "data", "workspaces"] {
            let fixture = DraftStorageFixture::new();
            fixture.remove_session();
            let outside = fixture._temp.path().join("outside");
            fs::create_dir(&outside).unwrap();
            fs::write(outside.join("keep"), "keep").unwrap();
            let link = match target {
                "session" => fixture.candidate.parent().unwrap(),
                "cache" => &fixture.draft.cache_dir,
                "data" => &fixture.draft.data_dir,
                _ => &fixture.owner.agent_workspaces_dir,
            };
            if link.exists() {
                fs::remove_dir_all(link).unwrap();
            }
            symlink(&outside, link).unwrap();
            fixture.cleanup();
            assert!(fixture.registered(), "{target}");
            assert_eq!(fs::read_to_string(outside.join("keep")).unwrap(), "keep");
        }
    }

    #[test]
    fn assigns_stable_ids_and_separates_data_from_cache() {
        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();
        let project = TempDir::new().unwrap();

        let first = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();
        let second = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();

        assert_eq!(first.project_id, second.project_id);
        assert!(first.data_dir.starts_with(app_data.path()));
        assert!(first.cache_dir.starts_with(app_cache.path()));
        assert_eq!(first.history_dir, first.data_dir.join("history.git"));
        assert_eq!(
            first.history_settings_file,
            first.data_dir.join("history-settings.json")
        );
        assert_eq!(
            first.agent_workspaces_dir,
            first.data_dir.join("agent-workspaces")
        );
        assert_eq!(first.latex_build_dir, first.cache_dir.join("latex-build"));
    }

    #[test]
    fn gives_distinct_projects_distinct_ids() {
        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();
        let project_a = TempDir::new().unwrap();
        let project_b = TempDir::new().unwrap();

        let a = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project_a.path().to_string_lossy(),
        )
        .unwrap();
        let b = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project_b.path().to_string_lossy(),
        )
        .unwrap();

        assert_ne!(a.project_id, b.project_id);
    }

    #[test]
    fn leaves_existing_project_contents_untouched() {
        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();
        let project = TempDir::new().unwrap();
        let existing_file = project.path().join(".texbuddy/legacy.txt");
        fs::create_dir_all(existing_file.parent().unwrap()).unwrap();
        fs::write(&existing_file, "leave me alone").unwrap();

        resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();

        assert_eq!(fs::read_to_string(existing_file).unwrap(), "leave me alone");
    }

    #[test]
    fn removes_legacy_app_history_gitlink_and_preserves_snapshots_and_labels() {
        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();
        let project = TempDir::new().unwrap();
        fs::write(project.path().join("main.tex"), "legacy snapshot").unwrap();

        let paths = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();

        // Reproduce the old initializer: the repository lives in app data,
        // while libgit2 writes a gitdir link into the source worktree.
        let mut options = RepositoryInitOptions::new();
        options
            .bare(false)
            .workdir_path(project.path())
            .no_reinit(true);
        let repo = Repository::init_opts(&paths.history_dir, &options).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("main.tex")).unwrap();
        index.write().unwrap();
        let tree_oid = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_oid).unwrap();
        let signature = Signature::now("Catalex", "history@catalex.local").unwrap();
        let commit_oid = repo
            .commit(
                Some("HEAD"),
                &signature,
                &signature,
                "legacy snapshot",
                &tree,
                &[],
            )
            .unwrap();
        let commit = repo.find_commit(commit_oid).unwrap();
        repo.tag_lightweight("keep-me", commit.as_object(), false)
            .unwrap();
        drop(commit);
        drop(tree);
        drop(index);
        drop(repo);

        assert!(project.path().join(".git").is_file());
        let resolved = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();

        assert!(!project.path().join(".git").exists());
        assert!(Repository::discover(project.path()).is_err());
        let preserved_repo = Repository::open(&resolved.history_dir).unwrap();
        assert_eq!(preserved_repo.head().unwrap().target(), Some(commit_oid));
        assert_eq!(
            preserved_repo
                .find_reference("refs/tags/keep-me")
                .unwrap()
                .target(),
            Some(commit_oid)
        );
    }

    #[test]
    fn removes_app_history_gitlink_even_when_history_is_missing() {
        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();

        let app_history_project = TempDir::new().unwrap();
        let paths = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &app_history_project.path().to_string_lossy(),
        )
        .unwrap();
        fs::write(
            app_history_project.path().join(".git"),
            format!("gitdir: {}\n", paths.history_dir.display()),
        )
        .unwrap();

        resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &app_history_project.path().to_string_lossy(),
        )
        .unwrap();

        assert!(!app_history_project.path().join(".git").exists());
    }

    #[test]
    fn preserves_real_git_directory_and_unrecognized_gitdir_file() {
        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();
        let repository_project = TempDir::new().unwrap();
        Repository::init(repository_project.path()).unwrap();

        resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &repository_project.path().to_string_lossy(),
        )
        .unwrap();

        assert!(repository_project.path().join(".git").is_dir());
        assert!(Repository::open(repository_project.path()).is_ok());

        let linked_project = TempDir::new().unwrap();
        let user_gitdir = linked_project.path().join("user-owned.git");
        fs::write(
            linked_project.path().join(".git"),
            format!("gitdir: {}\n", user_gitdir.display()),
        )
        .unwrap();

        resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &linked_project.path().to_string_lossy(),
        )
        .unwrap();

        assert_eq!(
            fs::read_to_string(linked_project.path().join(".git")).unwrap(),
            format!("gitdir: {}\n", user_gitdir.display())
        );
    }

    #[cfg(unix)]
    #[test]
    fn preserves_symlinked_git_metadata_even_when_it_targets_history() {
        use std::os::unix::fs::symlink;

        let app_data = TempDir::new().unwrap();
        let app_cache = TempDir::new().unwrap();
        let project = TempDir::new().unwrap();
        let paths = resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();
        fs::write(&paths.history_dir, "not a repository").unwrap();
        symlink(&paths.history_dir, project.path().join(".git")).unwrap();

        resolve_project_storage_in_roots(
            app_data.path(),
            app_cache.path(),
            &project.path().to_string_lossy(),
        )
        .unwrap();

        assert!(fs::symlink_metadata(project.path().join(".git"))
            .unwrap()
            .file_type()
            .is_symlink());
    }
}
