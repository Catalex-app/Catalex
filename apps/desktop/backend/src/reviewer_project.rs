//! Author and reviewer projects have independent role-bound registry identities.
#[cfg(test)]
use crate::project_storage::resolve_project_storage;
use crate::{
    host::ServiceContext,
    project_storage::{resolve_project_storage_for_role, ProjectRole, ProjectStoragePaths},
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
    revision: u64,
    /// The main paper: always the first of `files`.
    main_pdf: Option<String>,
    /// Ordered project-relative PDFs under review. Records saved before
    /// several files could be chosen hold only `main_pdf`.
    #[serde(default)]
    files: Vec<String>,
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
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(crate) enum RoundAction {
    List,
    Create { name: String, carry_files: bool, carry_scales: bool },
    Open { id: String },
    Rename { id: String, name: String },
    Delete { ids: Vec<String> },
    Export { id: String, trace: bool },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewerProject {
    pub(crate) id: String,
    role: ProjectRole,
    review: ReviewRecord,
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
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    #[serde(skip)]
    pub(crate) project_paths: ProjectStoragePaths,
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
    let project = storage.open()?;
    let data_dir = storage
        .paths.data_dir
        .join("reviews")
        .join(&project.review.id)
        .join("runtime-data");
    let cache_dir = storage.paths.cache_dir.join("reviews").join(&project.review.id);
    Ok(ReviewerContext {
        project,
        project_root: storage.source,
        data_dir,
        cache_dir,
        project_paths: storage.paths,
    })
}

/// Read the current selection for the review already bound by the host.
pub(crate) fn registered_review_files(app: &ServiceContext) -> Result<Vec<String>, String> {
    let directory = app.data_dir.parent().ok_or("Missing review storage")?;
    read_json::<ReviewRecord>(&directory.join("review.json"))?
        .map(|review| review.files)
        .ok_or_else(|| "Missing registered review".into())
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
        Ok(ReviewerProject { id: manifest.id, role: ProjectRole::Reviewer, review })
    }

    fn manifest(&self) -> Result<ReviewerManifest, String> {
        let manifest_path = self.paths.data_dir.join("reviewer.json");
        let manifest = match read_json::<ReviewerManifest>(&manifest_path) {
            Ok(Some(manifest)) => manifest,
            Ok(None) => {
                let review = self.new_round(chrono::Local::now().format("%Y-%m-%d %H:%M").to_string());
                let manifest = ReviewerManifest {
                    version: VERSION,
                    id: self.paths.project_id.clone(),
                    source_project_id: None,
                    current_review_id: review.id.clone(),
                    review_ids: vec![review.id.clone()],
                };
                // Publish the pointer last. An interrupted creation may leave
                // an orphan, but never an acknowledged project missing its review.
                write_json(&self.review_path(&review.id)?, &review)?;
                write_json(&manifest_path, &manifest)?;
                manifest
            }
            Err(error) => return Err(error),
        };
        if manifest.version != VERSION {
            return Err("Unsupported reviewer project version".into());
        }
        uuid::Uuid::parse_str(&manifest.id)
            .map_err(|_| "Invalid reviewer project ID".to_string())?;
        if manifest.id != self.paths.project_id {
            return Err("Reviewer identity does not match its registered project".into());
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
            revision: 0,
            main_pdf: None,
            files: Vec::new(),
        }
    }

    fn member(&self, manifest: &ReviewerManifest, id: &str) -> Result<ReviewRecord, String> {
        if !manifest.review_ids.iter().any(|member| member == id) {
            return Err("Review does not belong to this reviewer project".into());
        }
        let mut review =
            read_json::<ReviewRecord>(&self.review_path(id)?)?
                .ok_or("Saved review is missing; refusing to replace it")?;
        if review.version != VERSION {
            return Err("Unsupported review version".into());
        }
        if review.id != id || review.reviewer_project_id != manifest.id {
            return Err("Saved review identity does not match its reviewer project".into());
        }
        // Do not require the selected PDFs to still exist: reopening must retain
        // review identity and let the UI report a missing/renamed source file.
        if review.files.is_empty() {
            review.files = review.main_pdf.iter().cloned().collect();
        }
        if review.files.first() != review.main_pdf.as_ref() {
            return Err("Saved review files do not start with its main PDF".into());
        }
        for (index, pdf) in review.files.iter().enumerate() {
            validate_relative_pdf(pdf)?;
            if review.files[..index].contains(pdf) {
                return Err("Saved review lists a file twice".into());
            }
        }
        Ok(review)
    }

    fn rounds(&self, action: RoundAction) -> Result<Value, String> {
        let mut manifest = self.manifest()?;
        let rounds_dir = self.paths.data_dir.join("reviews");
        let load = |review: &ReviewRecord| review.main_pdf.as_ref()
            .map(|_| workflow::read_round(&rounds_dir.join(&review.id)))
            .transpose();
        let checked_name = |name: String| -> Result<String, String> {
            workflow::text(name.trim(), false)?;
            Ok(name.trim().to_owned())
        };
        match action {
            RoundAction::List => {
                let rows = manifest.review_ids.iter().map(|id| {
                    let round = self.member(&manifest, id)?;
                    let saved = load(&round)?;
                    Ok(json!({"id":id,"name":round.name,"createdAt":round.created_at,
                        "current":*id == manifest.current_review_id,
                        "missing":saved.as_ref().map_or_else(|| Some("Missing: main paper".into()), workflow::Workflow::missing),
                        "done":saved.as_ref().map_or(0, workflow::Workflow::done_count)}))
                }).collect::<Result<Vec<_>, String>>()?;
                return Ok(json!(rows));
            }
            RoundAction::Export { id, trace } => {
                let round = self.member(&manifest, &id)?;
                let saved = load(&round)?.ok_or("Missing: main paper")?;
                saved.missing().map_or(Ok(()), Err)?;
                return Ok(json!([export_filename(if trace { "trace" } else { "full-review" }, Some(&round.name), chrono::Local::now().date_naive()), if trace { saved.render_trace() } else { saved.render_review()? }]));
            }
            RoundAction::Create { name, carry_files, carry_scales } => {
                let current = self.member(&manifest, &manifest.current_review_id)?;
                let mut round = self.new_round(checked_name(name)?);
                if carry_scales {
                    round.initial_dimensions = load(&current)?.map(|saved| saved.dimensions).or(current.initial_dimensions);
                }
                if carry_files {
                    round.main_pdf = current.main_pdf;
                    round.files = current.files;
                }
                write_json(&self.review_path(&round.id)?, &round)?;
                manifest.review_ids.push(round.id.clone());
                manifest.current_review_id = round.id;
            }
            RoundAction::Open { id } => {
                self.member(&manifest, &id)?;
                manifest.current_review_id = id;
            }
            RoundAction::Rename { id, name } => {
                let mut round = self.member(&manifest, &id)?;
                round.name = checked_name(name)?;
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
        write_json(&self.paths.data_dir.join("reviewer.json"), &manifest)?;
        Ok(Value::Null)
    }

    fn set_files(
        &self,
        review_id: &str,
        expected_revision: u64,
        files: &[String],
    ) -> Result<ReviewRecord, String> {
        let mut review = self.open()?.review;
        if review.id != review_id {
            return Err("Review does not belong to this reviewer project".into());
        }
        if review.revision != expected_revision {
            return Err("Review changed in another window; reopen it before saving".into());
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
            let relative = if review.files.contains(file) {
                file.clone()
            } else {
                self.checked_pdf(file)?
            };
            if selected.contains(&relative) {
                return Err(format!("{relative} is listed twice"));
            }
            selected.push(relative);
        }
        if selected == review.files {
            return Ok(review);
        }
        review.main_pdf = selected.first().cloned();
        review.files = selected;
        review.revision = review
            .revision
            .checked_add(1)
            .ok_or("Review revision overflow")?;
        write_json(&self.review_path(&review.id)?, &review)?;
        Ok(review)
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
    review_id: String,
    expected_revision: u64,
    files: Vec<String>,
) -> Result<ReviewRecord, String> {
    let _guard = REVIEWER_LOCK
        .lock()
        .map_err(|_| "Reviewer storage lock is poisoned")?;
    ReviewerStorage::resolve(&app, &project_root)?.set_files(
        &review_id,
        expected_revision,
        &files,
    )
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
        review_id: String,
        expected_revision: u64,
        file: &str,
    ) -> Result<ReviewRecord, String> {
        set_review_files(context, root, review_id, expected_revision, vec![file.into()])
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
        assert_eq!(first.review.main_pdf, None);
        let selected = select(
            context,
            root.clone(),
            first.review.id,
            0,
            "paper.pdf".into(),
        )
        .unwrap();
        let restored = open_reviewer_project(app(temp.path()), root.clone()).unwrap();
        assert_eq!(restored.id, first.id);
        assert_eq!(restored.review, selected);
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
        use workflow::{Action, Dimension, Score, Step};
        let (_temp, context, root) = fixture();
        let storage = ReviewerStorage::resolve(&context, &root).unwrap();
        let first = storage.open().unwrap().review;
        storage.set_files(&first.id, first.revision, &["paper.pdf".into()]).unwrap();
        let registered = reviewer_context(context.clone(), root).unwrap();
        let app = crate::host::ServiceState::with_storage(
            registered.data_dir.clone(), registered.cache_dir, context.resource_dir.clone(),
        );
        let mut state = workflow::load(&app).unwrap();
        let mut update = |action| {
            state = workflow::update(&app, state.revision, action).unwrap();
            state.clone()
        };
        let added = update(Action::AddPoint { step: Step::Summary, text: "Earlier round summary.".into() });
        update(Action::SetStageDone { point_id: added.viewing_point_id.unwrap(), done: true });
        update(Action::ConfigureAssessment { dimensions: vec![Dimension {
            id: "overall".into(), label: "Overall".into(), min: 1.0, max: 5.0, step: 1.0,
        }] });
        let export = |trace| storage.rounds(RoundAction::Export { id: first.id.clone(), trace });
        for trace in [false, true] {
            assert_eq!(export(trace).unwrap_err(), "Available when every section has content.");
        }
        for step in [Step::StrongPoints, Step::WeakPoints, Step::Questions, Step::Feedback] {
            update(Action::AddPoint { step, text: "Draft.".into() });
        }
        update(Action::SetAssessment { scores: vec![Score {
            dimension_id: "overall".into(), value: Some(4.0), rationale: "Round-specific rationale.".into(),
        }] });
        storage.rounds(RoundAction::Rename { id: first.id.clone(), name: "Round 2".into() }).unwrap();
        storage.rounds(RoundAction::Create { name: "Another round".into(), carry_files: true, carry_scales: false }).unwrap();
        assert_ne!(storage.open().unwrap().review.id, first.id);
        let dir = registered.data_dir.parent().unwrap();
        for (trace, expected) in [(false, "Earlier round summary."), (true, "I wrote the first draft of every section.")] {
            let exported = export(trace).unwrap();
            let kind = if trace { "trace" } else { "full-review" };
            let filename = exported[0].as_str().unwrap();
            let date = filename.strip_prefix(&format!("{kind}-round-2-")).unwrap().strip_suffix(".md").unwrap();
            assert_eq!(date.len(), 8);
            assert!(date.bytes().all(|byte| byte.is_ascii_digit()));
            assert!(exported[1].as_str().unwrap().contains(expected));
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
                "version":1,"id":id,"sourceProjectId":author.project_id,"currentReviewId":review_id,"reviewIds":[review_id]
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
            revision: 3,
            main_pdf: Some("paper.pdf".into()),
            files: vec!["paper.pdf".into()],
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
            first.review.id.clone(),
            0,
            "paper.pdf".into(),
        )
        .unwrap();
        assert!(select(
            context.clone(),
            root.clone(),
            first.review.id.clone(),
            0,
            "paper.pdf".into()
        )
        .unwrap_err()
        .contains("another window"));
        assert_eq!(
            select(
                context.clone(),
                root.clone(),
                first.review.id.clone(),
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
            first.review.id.clone(),
            1,
            "paper.pdf".into()
        )
        .unwrap_err()
        .contains("does not belong"));
        assert_eq!(
            open_reviewer_project(context, root).unwrap().review,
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
                    first.review.id.clone(),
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
        let id = first.review.id.clone();
        let files = |names: &[&str]| names.iter().map(|name| name.to_string()).collect();
        let selected = set_review_files(
            context.clone(),
            root.clone(),
            id.clone(),
            0,
            files(&["paper.pdf", "appendix.pdf"]),
        )
        .unwrap();
        assert_eq!(selected.main_pdf.as_deref(), Some("paper.pdf"));
        fs::rename(source.join("paper.pdf"), source.join("renamed.pdf")).unwrap();
        assert_eq!(
            open_reviewer_project(context.clone(), root.clone())
                .unwrap()
                .review,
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
        assert_eq!(reordered.files, ["appendix.pdf", "paper.pdf"]);
        assert_eq!(reordered.main_pdf.as_deref(), Some("appendix.pdf"));
        assert_eq!(reordered.revision, 2);
        let replaced = set_review_files(
            context.clone(),
            root.clone(),
            id.clone(),
            2,
            files(&["renamed.pdf", "appendix.pdf"]),
        )
        .unwrap();
        assert_eq!(replaced.files, ["renamed.pdf", "appendix.pdf"]);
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
            open_reviewer_project(context, root).unwrap().review,
            replaced
        );
    }

    #[test]
    fn empty_duplicate_and_oversized_lists_do_not_change_review() {
        let (_temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let set = |files: Vec<String>| {
            set_review_files(context.clone(), root.clone(), first.review.id.clone(), 0, files)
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
    fn review_saved_with_only_a_main_pdf_lists_it_as_its_one_file() {
        let (_temp, context, root) = fixture();
        let first = open_reviewer_project(context.clone(), root.clone()).unwrap();
        let storage = ReviewerStorage::resolve(&context, &root).unwrap();
        let record = storage.review_path(&first.review.id).unwrap();
        write_json(
            &record,
            &serde_json::json!({
                "version": 1, "id": first.review.id, "reviewerProjectId": first.id,
                "name": first.review.name, "createdAt": first.review.created_at,
                "revision": 4, "mainPdf": "paper.pdf"
            }),
        )
        .unwrap();
        let saved = fs::read(&record).unwrap();
        let opened = open_reviewer_project(context.clone(), root.clone()).unwrap();
        assert_eq!(opened.review.files, ["paper.pdf"]);
        // Opening only reads; the record is rewritten when the list changes.
        assert_eq!(fs::read(&record).unwrap(), saved);
        write_json(
            &record,
            &serde_json::json!({
                "version": 1, "id": first.review.id, "reviewerProjectId": first.id,
                "name": first.review.name, "createdAt": first.review.created_at,
                "revision": 4, "mainPdf": "paper.pdf", "files": ["other.pdf", "paper.pdf"]
            }),
        )
        .unwrap();
        assert!(open_reviewer_project(context, root)
            .unwrap_err()
            .contains("main PDF"));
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
            first.review.id.clone(),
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
            select(context, root, first.review.id, 0, "internal.pdf".into())
                .unwrap()
                .main_pdf
                .as_deref(),
            Some("paper.pdf")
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
