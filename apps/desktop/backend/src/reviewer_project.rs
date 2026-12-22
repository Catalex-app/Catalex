//! Author and reviewer projects have independent role-bound registry identities.
#[cfg(test)]
use crate::project_storage::resolve_project_storage;
use crate::{
    host::{ServiceContext, ServiceState},
    project_storage::{resolve_project_storage_for_role, reviewer_agent_project_path, ProjectRole, ProjectStoragePaths},
    reviewer_workflow as workflow,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

const VERSION: u32 = 1;
static REVIEWER_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewRecord {
    version: u32,
    id: String,
    reviewer_project_id: String,
    name: String,
    created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    initial_dimensions: Option<Vec<workflow::Dimension>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewFiles {
    revision: u64,
    /// Ordered project-relative PDFs. The first is the main paper.
    pub(crate) paths: Vec<String>,
}

/// More files than any review needs; bounds the saved record.
const MAX_REVIEW_FILES: usize = 100;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewerManifest {
    version: u32,
    id: String,
    // Read the manifest used before reviewer projects became registry peers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_project_id: Option<String>,
    current_review_id: String,
    review_ids: Vec<String>,
    review_files: ReviewFiles,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(crate) enum RoundAction {
    List,
    Rename { id: String, name: String },
    Delete { ids: Vec<String> },
    Export { id: String, trace: bool },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum RoundSwitch {
    Create { name: String, carry_scales: bool },
    Open { id: String },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewerProject {
    pub(crate) id: String,
    role: ProjectRole,
    review: ReviewRecord,
    review_files: ReviewFiles,
}

struct ReviewerStorage {
    source: PathBuf,
    paths: ProjectStoragePaths,
}

fn export_filename(kind: &str, name: Option<&str>, date: chrono::NaiveDate) -> String {
    let clean = name.unwrap_or_default().replace(|ch: char| !ch.is_whitespace() && (ch.is_control() || r#"<>:"/\|?*"#.contains(ch)), "");
    let mut compact = clean.clone();
    for (start, part) in clean.as_bytes().windows(10).enumerate().rev() {
        let [year @ .., b'-', m1, m2, b'-', d1, d2] = part else { continue };
        let adjacent_digit = (start > 0 && clean.as_bytes()[start - 1].is_ascii_digit()) || clean.as_bytes().get(start + 10).is_some_and(u8::is_ascii_digit);
        if adjacent_digit || !year.iter().chain([m1, m2, d1, d2]).all(u8::is_ascii_digit) { continue; }
        compact.replace_range(start..start + 10, &clean[start..start + 10].replace('-', ""));
    }
    let slug = compact.split_whitespace().collect::<Vec<_>>().join("-").to_lowercase();
    format!("{kind}{}{slug}-{}.md", if slug.is_empty() { "" } else { "-" }, date.format("%Y%m%d"))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewerContext {
    pub project: ReviewerProject,
    pub project_root: PathBuf,
    pub agent_project_root: PathBuf,
    pub project_data_dir: PathBuf,
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    #[serde(skip)]
    pub(crate) project_paths: ProjectStoragePaths,
}

impl ReviewerContext {
    pub(crate) fn bind(&self, base: &ServiceContext, retain_project: bool) -> ServiceContext {
        ServiceState::with_bound_project(
            self.data_dir.clone(),
            self.cache_dir.clone(),
            base.resource_dir.clone(),
            Some((self.project_root.clone(), self.project_paths.clone(), self.project.review.id.clone())),
            retain_project.then_some(base),
            base.custom_extensions.clone(),
        )
    }
}

/// Called during host-only window registration, never to select a context from
/// ordinary renderer request arguments. All roots are derived from saved IDs.
pub fn reviewer_context(
    app: ServiceContext,
    project_root: String,
) -> Result<ReviewerContext, String> {
    let _guard = REVIEWER_LOCK
        .lock()
        .map_err(|_| "Reviewer storage lock is poisoned")?;
    let storage = ReviewerStorage::resolve(&app, &project_root)?;
    storage.context(storage.open()?)
}

impl ReviewerStorage {
    fn resolve(app: &ServiceContext, project_root: &str) -> Result<Self, String> {
        let source = fs::canonicalize(project_root).map_err(|e| e.to_string())?;
        let paths = resolve_project_storage_for_role(app, project_root, ProjectRole::Reviewer)?;
        Ok(Self { source, paths })
    }

    fn review_path(&self, id: &str) -> Result<PathBuf, String> {
        uuid::Uuid::parse_str(id).map_err(|_| "Invalid review ID".to_string())?;
        Ok(self.paths.data_dir.join("reviews").join(id).join("review.json"))
    }

    fn open(&self) -> Result<ReviewerProject, String> {
        let manifest = self.manifest()?;
        let review = self.member(&manifest, &manifest.current_review_id)?;
        Ok(self.project(&manifest, review))
    }

    fn project(&self, manifest: &ReviewerManifest, review: ReviewRecord) -> ReviewerProject {
        ReviewerProject {
            id: manifest.id.clone(),
            role: ProjectRole::Reviewer,
            review,
            review_files: manifest.review_files.clone(),
        }
    }

    fn context(&self, project: ReviewerProject) -> Result<ReviewerContext, String> {
        let round = Path::new("reviews").join(&project.review.id);
        let round_dir = self.paths.data_dir.join(&round).canonicalize().map_err(|error| error.to_string())?;
        Ok(ReviewerContext {
            project,
            project_root: self.source.clone(),
            agent_project_root: reviewer_agent_project_path(&round_dir),
            project_data_dir: self.paths.data_dir.clone(),
            data_dir: round_dir.join("runtime-data"),
            cache_dir: self.paths.cache_dir.join(round),
            project_paths: self.paths.clone(),
        })
    }

    fn manifest(&self) -> Result<ReviewerManifest, String> {
        let manifest_path = self.paths.data_dir.join("reviewer.json");
        if let Some(manifest) = self.read_manifest()? {
            return Ok(manifest);
        }
        let review = self.new_round(chrono::Local::now().format("%Y-%m-%d %H:%M").to_string());
        let manifest = ReviewerManifest {
            version: VERSION,
            id: self.paths.project_id.clone(),
            source_project_id: None,
            current_review_id: review.id.clone(),
            review_ids: vec![review.id.clone()],
            review_files: ReviewFiles::default(),
        };
        // Publish the pointer last. An interrupted creation may leave
        // an orphan, but never an acknowledged project missing its review.
        workflow::initialize_stage_files(&self.paths.data_dir.join("reviews").join(&review.id))?;
        write_json(&self.review_path(&review.id)?, &review)?;
        write_json(&manifest_path, &manifest)?;
        Ok(manifest)
    }

    fn read_manifest(&self) -> Result<Option<ReviewerManifest>, String> {
        let Some(manifest) = read_json::<ReviewerManifest>(&self.paths.data_dir.join("reviewer.json"))? else {
            return Ok(None);
        };
        if manifest.version != VERSION {
            return Err("Unsupported reviewer project version".into());
        }
        uuid::Uuid::parse_str(&manifest.id)
            .map_err(|_| "Invalid reviewer project ID".to_string())?;
        if manifest.id != self.paths.project_id {
            return Err("Reviewer identity does not match its registered project".into());
        }
        manifest.review_files.validate()?;
        Ok(Some(manifest))
    }

    fn bound_manifest(&self, app: &ServiceContext) -> Result<ReviewerManifest, String> {
        let manifest = self.read_manifest()?.ok_or("Saved reviewer project is missing")?;
        if app.bound_round_id() != Some(manifest.current_review_id.as_str()) {
            return Err("The active review changed in another window".into());
        }
        Ok(manifest)
    }

    fn new_round(&self, name: String) -> ReviewRecord {
        ReviewRecord {
            version: VERSION,
            id: uuid::Uuid::new_v4().to_string(),
            reviewer_project_id: self.paths.project_id.clone(),
            name,
            created_at: chrono::Utc::now().to_rfc3339(),
            initial_dimensions: None,
        }
    }

    fn member(&self, manifest: &ReviewerManifest, id: &str) -> Result<ReviewRecord, String> {
        if !manifest.review_ids.iter().any(|member| member == id) {
            return Err("Review does not belong to this reviewer project".into());
        }
        let review =
            read_json::<ReviewRecord>(&self.review_path(id)?)?
                .ok_or("Saved review is missing; refusing to replace it")?;
        if review.version != VERSION {
            return Err("Unsupported review version".into());
        }
        if review.id != id || review.reviewer_project_id != manifest.id {
            return Err("Saved review identity does not match its reviewer project".into());
        }
        Ok(review)
    }

    fn read_workflow(&self, manifest: &ReviewerManifest, review: &ReviewRecord) -> Result<Option<workflow::Workflow>, String> {
        if manifest.review_files.paths.is_empty() {
            return Ok(None);
        }
        workflow::read_round(&self.paths.data_dir.join("reviews").join(&review.id)).map(Some)
    }

    fn rounds(&self, action: RoundAction) -> Result<Value, String> {
        let mut manifest = self.manifest()?;
        match action {
            RoundAction::List => {
                let rows = manifest.review_ids.iter().map(|id| {
                    let round = self.member(&manifest, id)?;
                    let saved = workflow::read_round(&self.paths.data_dir.join("reviews").join(&round.id))?;
                    Ok(json!({"id":id,"name":round.name,"createdAt":round.created_at,
                        "current":*id == manifest.current_review_id,
                        "progress":saved.record_progress(),
                        "done":saved.done_count()}))
                }).collect::<Result<Vec<_>, String>>()?;
                return Ok(json!(rows));
            }
            RoundAction::Export { id, trace } => {
                let round = self.member(&manifest, &id)?;
                let dir = self.paths.data_dir.join("reviews").join(&round.id);
                let saved = workflow::read_round(&dir)?;
                let (markdown, progress) = if trace {
                    (saved.render_trace(&dir)?, None)
                } else {
                    if !saved.has_review_text() {
                        return Err("Write something in a review section to export.".into());
                    }
                    (saved.render_review()?, Some(saved.record_progress()))
                };
                return Ok(json!([export_filename(if trace { "trace" } else { "full-review" }, Some(&round.name), chrono::Local::now().date_naive()), markdown, progress]));
            }
            RoundAction::Rename { id, name } => {
                let mut round = self.member(&manifest, &id)?;
                round.name = checked_name(&name)?.to_owned();
                write_json(&self.review_path(&id)?, &round)?;
                return Ok(Value::Null);
            }
            RoundAction::Delete { ids } => {
                if ids.contains(&manifest.current_review_id) {
                    return Err("The current review round cannot be deleted.".into());
                }
                for id in &ids {
                    self.member(&manifest, id)?;
                }
                manifest.review_ids.retain(|id| !ids.contains(id));
                write_json(&self.paths.data_dir.join("reviewer.json"), &manifest)?;
                for id in ids {
                    for root in [&self.paths.data_dir, &self.paths.cache_dir] {
                        match fs::remove_dir_all(root.join("reviews").join(&id)) {
                            Ok(()) => (),
                            Err(error) if error.kind() == ErrorKind::NotFound => (),
                            Err(error) => return Err(error.to_string()),
                        }
                    }
                }
                return Ok(Value::Null);
            }
        }
    }

    fn set_files(
        &self,
        project_id: &str,
        expected_revision: u64,
        files: &[String],
    ) -> Result<ReviewFiles, String> {
        let mut manifest = self.manifest()?;
        if manifest.id != project_id {
            return Err("The file list does not belong to this reviewer project".into());
        }
        let review_files = &mut manifest.review_files;
        if review_files.revision != expected_revision {
            return Err("Review files changed in another window; reopen the project before saving".into());
        }
        if files.is_empty() {
            return Err("Choose at least one file to review".into());
        }
        if files.len() > MAX_REVIEW_FILES {
            return Err(format!(
                "A review can have at most {MAX_REVIEW_FILES} files"
            ));
        }
        let mut selected: Vec<String> = Vec::with_capacity(files.len());
        for file in files {
            validate_relative_pdf(file)?;
            // A file already under review stays as saved, so the list can be
            // reordered or trimmed while one of its files is missing.
            let relative = if review_files.paths.contains(file) {
                file.clone()
            } else {
                self.checked_pdf(file)?
            };
            if selected.contains(&relative) {
                return Err(format!("{relative} is listed twice"));
            }
            selected.push(relative);
        }
        if selected == review_files.paths {
            return Ok(review_files.clone());
        }
        review_files.paths = selected;
        review_files.revision = review_files
            .revision
            .checked_add(1)
            .ok_or("Review revision overflow")?;
        write_json(&self.paths.data_dir.join("reviewer.json"), &manifest)?;
        Ok(manifest.review_files)
    }

    /// The canonical project-relative path of an existing PDF in the source.
    fn checked_pdf(&self, file: &str) -> Result<String, String> {
        let selected = fs::canonicalize(self.source.join(file))
            .map_err(|e| format!("Cannot open {file}: {e}"))?;
        if !selected.starts_with(&self.source) || !selected.is_file() {
            return Err(format!("{file} must be a file inside the source project"));
        }
        // Store a canonical relative path, so internal symlink aliases cannot
        // list one file twice. Never follow a symlink outside the source.
        let relative = selected
            .strip_prefix(&self.source)
            .map_err(|e| e.to_string())?
            .to_str()
            .ok_or("Review file path is not valid UTF-8")?
            .replace('\\', "/");
        validate_relative_pdf(&relative)?;
        let mut header = [0; 5];
        use std::io::Read;
        fs::File::open(&selected)
            .and_then(|mut file| file.read_exact(&mut header))
            .map_err(|e| format!("Cannot read {file}: {e}"))?;
        if &header != b"%PDF-" {
            return Err(format!("{file} is not a PDF"));
        }
        Ok(relative)
    }
}

fn validate_relative_pdf(value: &str) -> Result<(), String> {
    let path = Path::new(value);
    if value.is_empty()
        || value.contains('\\')
        || value.contains(':')
        || path.is_absolute()
        || path
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        || !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
    {
        return Err("Review files must be project-relative .pdf paths".into());
    }
    Ok(())
}

impl ReviewFiles {
    fn validate(&self) -> Result<(), String> {
        // Missing files stay in the list until the user removes them.
        if self.paths.len() > MAX_REVIEW_FILES {
            return Err("Saved review lists too many files".into());
        }
        for (index, pdf) in self.paths.iter().enumerate() {
            validate_relative_pdf(pdf)?;
            if self.paths[..index].contains(pdf) {
                return Err("Saved review lists a file twice".into());
            }
        }
        Ok(())
    }
}

pub(crate) fn project_review_files(root: &Path, project_id: &str) -> Result<Vec<String>, String> {
    let manifest = read_json::<ReviewerManifest>(&root.join("reviewer.json"))?
        .ok_or("Saved reviewer project is missing")?;
    if manifest.id != project_id || manifest.version != VERSION {
        return Err("Saved reviewer project does not match the bound review".into());
    }
    manifest.review_files.validate()?;
    Ok(manifest.review_files.paths)
}

fn checked_name(name: &str) -> Result<&str, String> {
    workflow::text(name.trim(), false)?;
    Ok(name.trim())
}

fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("Invalid reviewer data at {}: {e}", path.display())),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Cannot read reviewer data: {error}")),
    }
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("Reviewer storage has no parent")?)
        .map_err(|e| e.to_string())?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    crate::project_files::replace_file(path, &bytes)
}

pub fn open_reviewer_project(
    app: ServiceContext,
    project_root: String,
) -> Result<ReviewerProject, String> {
    let _guard = REVIEWER_LOCK
        .lock()
        .map_err(|_| "Reviewer storage lock is poisoned")?;
    ReviewerStorage::resolve(&app, &project_root)?.open()
}

/// Replaces the ordered files under review; the first is the main paper.
pub fn set_review_files(
    app: ServiceContext,
    project_root: String,
    project_id: String,
    expected_revision: u64,
    files: Vec<String>,
) -> Result<ReviewFiles, String> {
    let _guard = REVIEWER_LOCK
        .lock()
        .map_err(|_| "Reviewer storage lock is poisoned")?;
    ReviewerStorage::resolve(&app, &project_root)?.set_files(
        &project_id,
        expected_revision,
        &files,
    )
}

fn bound_storage(app: &ServiceContext) -> Result<ReviewerStorage, String> {
    let (source, paths, _) = app.bound_project_storage.as_ref()
        .ok_or("Round switching requires a registered Reviewer project")?;
    Ok(ReviewerStorage { source: source.clone(), paths: paths.clone() })
}

pub(crate) fn validate_round_switch(app: &ServiceContext, action: &RoundSwitch) -> Result<(), String> {
    let _guard = REVIEWER_LOCK.lock().map_err(|_| "Reviewer storage lock is poisoned")?;
    let storage = bound_storage(app)?;
    let manifest = storage.bound_manifest(app)?;
    match action {
        RoundSwitch::Open { id } if id == &manifest.current_review_id =>
            return Err("This review round is already open".into()),
        RoundSwitch::Open { id } => { storage.member(&manifest, id)?; }
        RoundSwitch::Create { name, .. } => { checked_name(name)?; }
    }
    Ok(())
}

pub(crate) fn switch_round(app: &ServiceContext, action: RoundSwitch) -> Result<(ReviewerContext, ServiceContext), String> {
    let _guard = REVIEWER_LOCK.lock().map_err(|_| "Reviewer storage lock is poisoned")?;
    let storage = bound_storage(app)?;
    let mut manifest = storage.bound_manifest(app)?;
    let round = match action {
        RoundSwitch::Create { name, carry_scales } => {
            let mut round = storage.new_round(checked_name(&name)?.to_owned());
            if carry_scales {
                let current = storage.member(&manifest, &manifest.current_review_id)?;
                round.initial_dimensions = storage.read_workflow(&manifest, &current)?
                    .map(|saved| saved.dimensions).or(current.initial_dimensions);
            }
            workflow::initialize_stage_files(&storage.paths.data_dir.join("reviews").join(&round.id))?;
            write_json(&storage.review_path(&round.id)?, &round)?;
            manifest.review_ids.push(round.id.clone());
            round
        }
        RoundSwitch::Open { id } => storage.member(&manifest, &id)?,
    };
    if let Some(workflow) = storage.read_workflow(&manifest, &round)? {
        workflow.view(&storage.paths.data_dir.join("reviews").join(&round.id))?;
    }
    manifest.current_review_id.clone_from(&round.id);
    let scope = storage.context(storage.project(&manifest, round))?;
    let binding = scope.bind(app, true);
    // Every fallible preparation step precedes replacement of the active pointer.
    write_json(&storage.paths.data_dir.join("reviewer.json"), &manifest)?;
    Ok((scope, binding))
}

pub(crate) fn review_rounds(
    app: &ServiceContext,
    project_root: String,
    action: RoundAction,
) -> Result<Value, String> {
    let _guard = REVIEWER_LOCK.lock().map_err(|_| "Reviewer storage lock is poisoned")?;
    let paths = crate::project_storage::resolve_project_storage(app, &project_root)?;
    ReviewerStorage { source: PathBuf::from(project_root), paths }.rounds(action)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(root: &Path) -> ServiceContext {
        crate::host::ServiceState::with_storage(
            root.join("data"),
            root.join("cache"),
            root.join("resources"),
        )
    }

    fn select(
        context: ServiceContext,
        root: String,
        project_id: String,
        expected_revision: u64,
        file: &str,
    ) -> Result<ReviewFiles, String> {
        set_review_files(context, root, project_id, expected_revision, vec![file.into()])
    }

    fn fixture() -> (tempfile::TempDir, ServiceContext, String) {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("source");
        fs::create_dir(&project).unwrap();
        fs::write(project.join("paper.pdf"), b"%PDF-1.7\nfixture").unwrap();
        let context = app(temp.path());
        (temp, context, project.to_str().unwrap().to_owned())
    }

    #[test]
    fn default_review_survives_service_restart_without_touching_author_data() {
        let (temp, context, root) = fixture();
        let author = resolve_project_storage(&context, &root).unwrap();
        fs::create_dir_all(&author.sessions_dir).unwrap();
        let author_chat = author.sessions_dir.join("author.json");
        fs::write(&author_chat, b"author-only").unwrap();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        assert_ne!(first.id, author.project_id);
        assert_ne!(first.id, first.review.id);
        assert_eq!(first.role, ProjectRole::Reviewer);
        let registry: serde_json::Value = serde_json::from_slice(
            &fs::read(context.data_dir.join("project-registry.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(registry["projects"].as_array().unwrap().len(), 2);
        assert!(registry["projects"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == first.id && entry["role"] == "reviewer"));
        assert_eq!(first.review_files.paths, Vec::<String>::new());
        let selected = select(
            context,
            root.clone(),
            first.id.clone(),
            0,
            "paper.pdf".into(),
        )
        .unwrap();
        let restored = open_reviewer_project(app(temp.path()), root.clone()).unwrap();
        assert_eq!(restored.id, first.id);
        assert_eq!(restored.review_files, selected);
        assert_eq!(selected.revision, 1);
        assert_eq!(fs::read(author_chat).unwrap(), b"author-only");
        assert_eq!(fs::read_dir(root).unwrap().count(), 1);
    }

    #[test]
    fn reviewer_export_filename_uses_the_round_slug_and_export_date() {
        let date = chrono::NaiveDate::from_ymd_opt(2026, 12, 3).unwrap();
        assert_eq!(export_filename("full-review", Some("2026-12-01 14:20"), date), "full-review-20261201-1420-20261203.md");
        assert_eq!(export_filename("full-review", Some("  Round   2  "), date), "full-review-round-2-20261203.md");
        assert_eq!(export_filename("trace", Some("RÉSUMÉ:/\t東京<>\"\\|?*\u{7f}"), date), "trace-résumé-東京-20261203.md");
        assert_eq!(export_filename("trace", Some("東京-pre-2026-12-01-to-2026-12-02-final"), date), "trace-東京-pre-20261201-to-20261202-final-20261203.md");
        assert_eq!(export_filename("trace", Some("20261-12-01 2026-12-031 2026 12 02"), date), "trace-20261-12-01-2026-12-031-2026-12-02-20261203.md");
        for empty in ["", " \t/:?* "] {
            assert_eq!(export_filename("trace", Some(empty), date), "trace-20261203.md");
        }
        assert_eq!(export_filename("trace", None, date), "trace-20261203.md");
    }

    #[test]
    fn inactive_round_exports_its_live_workflow() {
        use workflow::{Action, Dimension, Step};
        let (_temp, context, root) = fixture();
        let storage = ReviewerStorage::resolve(&context, &root).unwrap();
        let first = storage.open().unwrap().review;
        let export = |trace| storage.rounds(RoundAction::Export { id: first.id.clone(), trace });
        assert_eq!(export(false).unwrap_err(), "Write something in a review section to export.");
        assert!(export(true).unwrap()[1].as_str().unwrap().starts_with("# Trace\n"));
        storage.set_files(&first.reviewer_project_id, 0, &["paper.pdf".into()]).unwrap();
        let registered = reviewer_context(context.clone(), root).unwrap();
        let app = registered.bind(&context, false);
        assert!(std::sync::Arc::ptr_eq(&app.custom_extensions, &context.custom_extensions));
        let mut state = workflow::load(&app).unwrap();
        let mut update = |action| {
            state = workflow::update(&app, state.revision, action).unwrap();
            state.clone()
        };
        update(Action::SetStageText { step: Step::Summary, text: "Earlier round summary.".into(), expected: "".into() });
        update(Action::SetStageDone { step: Step::Summary, done: true });
        update(Action::ConfigureAssessment { dimensions: vec![Dimension {
            id: "overall".into(), label: "Overall".into(), min: 1.0, max: 5.0, step: 1.0,
        }] });
        let saved = update(Action::View { step: Step::Review });
        storage.rounds(RoundAction::Rename { id: first.id.clone(), name: "Round 2".into() }).unwrap();
        switch_round(&app, RoundSwitch::Create { name: "Another round".into(), carry_scales: false }).unwrap();
        assert_ne!(storage.open().unwrap().review.id, first.id);
        let dir = registered.data_dir.parent().unwrap();
        let view = saved.view(dir).unwrap();
        let rows = storage.rounds(RoundAction::List).unwrap();
        assert_eq!(rows[0]["progress"], saved.record_progress());
        assert_eq!(rows[1]["progress"]["hasText"], false);
        for trace in [false, true] {
            let exported = export(trace).unwrap();
            let kind = if trace { "trace" } else { "full-review" };
            let filename = exported[0].as_str().unwrap();
            let date = filename.strip_prefix(&format!("{kind}-round-2-")).unwrap().strip_suffix(".md").unwrap();
            assert_eq!(date.len(), 8);
            assert!(date.bytes().all(|byte| byte.is_ascii_digit()));
            let markdown = exported[1].as_str().unwrap();
            if trace {
                assert_eq!(markdown, saved.render_trace(dir).unwrap());
                assert!(exported[2].is_null());
            } else {
                assert_eq!(exported[1], view["outputs"]["review"]);
                assert!(markdown.contains("Earlier round summary."));
                assert!(markdown.contains("None provided."));
                assert!(markdown.contains("Overall: Not scored"));
                assert!(!markdown.contains("## Other Comments"));
                assert_eq!(exported[2], rows[0]["progress"]);
            }
            assert!(!dir.join(filename).exists());
        }
    }

    #[test]
    fn existing_nested_review_reopens_as_an_independent_registered_project() {
        let (temp, context, root) = fixture();
        let author = resolve_project_storage(&context, &root).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let review_id = uuid::Uuid::new_v4().to_string();
        let old = author.data_dir.join("reviewer");
        let review = old.join("reviews").join(&review_id);
        fs::create_dir_all(&review).unwrap();
        write_json(
            &old.join("project.json"),
            &serde_json::json!({
                "version":1,"id":id,"sourceProjectId":author.project_id,"currentReviewId":review_id,"reviewIds":[review_id],
                "reviewFiles":{"revision":3,"paths":["paper.pdf"]}
            }),
        )
        .unwrap();
        let saved = ReviewRecord {
            version: 1,
            id: review_id.clone(),
            reviewer_project_id: id.clone(),
            name: "Earlier review".into(),
            created_at: "2026-12-02T14:30:00Z".into(),
            initial_dimensions: None,
        };
        write_json(&review.join("review.json"), &saved).unwrap();
        fs::write(review.join("workflow.json"), b"retained workflow").unwrap();
        let opened = open_reviewer_project(context.clone(), root.clone()).unwrap();
        assert_eq!(opened.id, id);
        assert_eq!(opened.review, saved);
        let registered = reviewer_context(context, root.clone()).unwrap();
        assert_eq!(
            registered.data_dir,
            temp.path()
                .join("data/projects")
                .join(&id)
                .join("reviews")
                .join(&review_id)
                .canonicalize()
                .unwrap()
                .join("runtime-data")
        );
        assert_eq!(
            fs::read(registered.data_dir.parent().unwrap().join("workflow.json")).unwrap(),
            b"retained workflow"
        );
        assert_eq!(
            open_reviewer_project(app(temp.path()), root)
                .unwrap()
                .review,
            saved
        );
        assert!(!old.exists());
    }

    #[test]
    fn stale_window_and_other_project_cannot_change_review() {
        let (temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let selected = select(
            context.clone(),
            root.clone(),
            first.id.clone(),
            0,
            "paper.pdf".into(),
        )
        .unwrap();
        assert!(select(
            context.clone(),
            root.clone(),
            first.id.clone(),
            0,
            "paper.pdf".into()
        )
        .unwrap_err()
        .contains("another window"));
        assert_eq!(
            select(
                context.clone(),
                root.clone(),
                first.id.clone(),
                1,
                "paper.pdf".into()
            )
            .unwrap(),
            selected
        );
        let other = temp.path().join("other");
        fs::create_dir(&other).unwrap();
        assert!(select(
            context.clone(),
            other.to_str().unwrap().into(),
            first.id.clone(),
            1,
            "paper.pdf".into()
        )
        .unwrap_err()
        .contains("does not belong"));
        assert_eq!(
            open_reviewer_project(context, root).unwrap().review_files,
            selected
        );
    }

    #[test]
    fn invalid_selections_do_not_bind_review() {
        let (_temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        fs::write(Path::new(&root).join("fake.pdf"), b"plain text").unwrap();
        fs::create_dir(Path::new(&root).join("directory.pdf")).unwrap();
        for invalid in [
            "../paper.pdf",
            "/paper.pdf",
            "paper.txt",
            "fake.pdf",
            "missing.pdf",
            "directory.pdf",
            "C:\\paper.pdf",
            "nested/../../paper.pdf",
        ] {
            assert!(
                select(
                    context.clone(),
                    root.clone(),
                    first.id.clone(),
                    0,
                    invalid.into()
                )
                .is_err(),
                "accepted {invalid}"
            );
        }
        assert_eq!(
            open_reviewer_project(context, root).unwrap().review,
            first.review
        );
    }

    #[test]
    fn missing_review_file_is_retained_until_the_list_drops_it() {
        let (_temp, context, root) = fixture();
        let source = Path::new(&root);
        fs::write(source.join("appendix.pdf"), b"%PDF-1.7\nfixture").unwrap();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let id = first.id.clone();
        let files = |names: &[&str]| names.iter().map(|name| name.to_string()).collect();
        let selected = set_review_files(
            context.clone(),
            root.clone(),
            id.clone(),
            0,
            files(&["paper.pdf", "appendix.pdf"]),
        )
        .unwrap();
        assert_eq!(selected.paths[0], "paper.pdf");
        fs::rename(source.join("paper.pdf"), source.join("renamed.pdf")).unwrap();
        assert_eq!(
            open_reviewer_project(context.clone(), root.clone())
                .unwrap()
                .review_files,
            selected
        );
        // The missing file may move within the list; the first is the main paper.
        let reordered = set_review_files(
            context.clone(),
            root.clone(),
            id.clone(),
            1,
            files(&["appendix.pdf", "paper.pdf"]),
        )
        .unwrap();
        assert_eq!(reordered.paths, ["appendix.pdf", "paper.pdf"]);
        assert_eq!(reordered.revision, 2);
        let replaced = set_review_files(
            context.clone(),
            root.clone(),
            id.clone(),
            2,
            files(&["renamed.pdf", "appendix.pdf"]),
        )
        .unwrap();
        assert_eq!(replaced.paths, ["renamed.pdf", "appendix.pdf"]);
        // Once dropped, a missing file cannot be added again.
        assert!(set_review_files(
            context.clone(),
            root.clone(),
            id.clone(),
            3,
            files(&["renamed.pdf", "paper.pdf"]),
        )
        .unwrap_err()
        .contains("Cannot open paper.pdf"));
        assert_eq!(
            open_reviewer_project(context, root).unwrap().review_files,
            replaced
        );
    }

    #[test]
    fn empty_duplicate_and_oversized_lists_do_not_change_review() {
        let (_temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let set = |files: Vec<String>| {
            set_review_files(context.clone(), root.clone(), first.id.clone(), 0, files)
        };
        assert!(set(vec![]).unwrap_err().contains("at least one"));
        assert!(set(vec!["paper.pdf".into(), "paper.pdf".into()])
            .unwrap_err()
            .contains("listed twice"));
        assert!(set(vec!["paper.pdf".into(); MAX_REVIEW_FILES + 1])
            .unwrap_err()
            .contains("at most"));
        assert_eq!(
            open_reviewer_project(context.clone(), root.clone())
                .unwrap()
                .review,
            first.review
        );
    }

    #[test]
    fn reviewed_files_are_saved_only_in_the_project_manifest() {
        let (_temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let storage = ReviewerStorage::resolve(&context, &root).unwrap();
        let record = storage.review_path(&first.review.id).unwrap();
        let saved = fs::read(&record).unwrap();
        let selected = select(context.clone(), root.clone(), first.id, 0, "paper.pdf").unwrap();
        assert_eq!(storage.open().unwrap().review_files, selected);
        assert_eq!(fs::read(record).unwrap(), saved);

        let mut manifest = storage.manifest().unwrap();
        manifest.review_files.paths.push("paper.pdf".into());
        write_json(&storage.paths.data_dir.join("reviewer.json"), &manifest).unwrap();
        assert!(open_reviewer_project(context, root).unwrap_err().contains("twice"));
    }

    #[test]
    fn corrupt_or_future_records_are_not_reset() {
        let (_temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let storage = ReviewerStorage::resolve(&context, &root).unwrap();
        let record = storage.review_path(&first.review.id).unwrap();
        for bytes in [
            b"not json".to_vec(),
            serde_json::to_vec(&ReviewRecord {
                version: 2,
                ..first.review.clone()
            })
            .unwrap(),
        ] {
            fs::write(&record, &bytes).unwrap();
            assert!(open_reviewer_project(context.clone(), root.clone()).is_err());
            assert_eq!(fs::read(&record).unwrap(), bytes);
        }
        fs::remove_file(&record).unwrap();
        assert!(open_reviewer_project(context.clone(), root.clone())
            .unwrap_err()
            .contains("missing"));
        let manifest = storage.paths.data_dir.join("reviewer.json");
        fs::write(&manifest, b"bad manifest").unwrap();
        assert!(open_reviewer_project(context, root).is_err());
        assert_eq!(fs::read(manifest).unwrap(), b"bad manifest");
    }

    #[cfg(unix)]
    #[test]
    fn canonical_aliases_share_review_but_pdf_symlinks_cannot_escape() {
        use std::os::unix::fs::symlink;
        let (temp, context, root) = fixture();
        let alias = temp.path().join("alias");
        symlink(&root, &alias).unwrap();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let aliased =
            open_reviewer_project(context.clone(), alias.to_str().unwrap().into()).unwrap();
        assert_eq!(first.review, aliased.review);
        let outside = temp.path().join("outside.pdf");
        fs::write(&outside, b"%PDF-1.7\nfixture").unwrap();
        symlink(outside, Path::new(&root).join("escape.pdf")).unwrap();
        assert!(select(
            context.clone(),
            root.clone(),
            first.id.clone(),
            0,
            "escape.pdf".into()
        )
        .is_err());
        symlink(
            Path::new(&root).join("paper.pdf"),
            Path::new(&root).join("internal.pdf"),
        )
        .unwrap();
        assert_eq!(
            select(context, root, first.id, 0, "internal.pdf".into())
                .unwrap()
                .paths,
            ["paper.pdf"]
        );
    }

    #[test]
    fn concurrent_windows_create_one_default_review() {
        let (_temp, context, root) = fixture();
        let handles: Vec<_> = (0..6)
            .map(|_| {
                let context = context.clone();
                let root = root.clone();
                std::thread::spawn(move || open_reviewer_project(context, root).unwrap().review)
            })
            .collect();
        let reviews: Vec<_> = handles
            .into_iter()
            .map(|handle| handle.join().unwrap())
            .collect();
        assert!(reviews.iter().all(|review| *review == reviews[0]));
    }
}
