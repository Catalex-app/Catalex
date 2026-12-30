//! Review navigation, completion and assessment metadata, with stage text in the round project.
use crate::{
    host::ServiceContext, project_files::replace_file, project_storage::reviewer_agent_project_path,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::ErrorKind, path::{Path, PathBuf}, sync::Mutex};

mod guidance;
pub(crate) mod project_mirror;
mod trace;

const VERSION: u32 = 1;
const MAX_TEXT: usize = 200_000;
const STAGE_TEXT_CHANGED: &str = "reviewer_stage_text_changed";
static WORKFLOW_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Step {
    FreeDiscussion,
    Summary,
    StrongPoints,
    WeakPoints,
    Questions,
    Feedback,
    OtherComments,
    Assessment,
    Review,
    Trace,
}

impl Step {
    const ALL: [Self; 8] = [
        Self::FreeDiscussion,
        Self::Summary,
        Self::StrongPoints,
        Self::WeakPoints,
        Self::Questions,
        Self::Feedback,
        Self::OtherComments,
        Self::Assessment,
    ];

    pub(crate) fn label(self) -> &'static str {
        // Native workflow text uses the review heading. The renderer uses the sidebar label.
        &guidance::stage(self).review_heading
    }

    fn file(self) -> Option<&'static str> {
        match self {
            Self::Summary => Some("summary.md"),
            Self::StrongPoints => Some("strong-points.md"),
            Self::WeakPoints => Some("weak-points.md"),
            Self::Questions => Some("questions.md"),
            Self::Feedback => Some("feedback.md"),
            Self::OtherComments => Some("other-comments.md"),
            _ => None,
        }
    }

    pub(crate) fn is_text(self) -> bool {
        self.file().is_some()
    }

    fn starts_unlocked(self) -> bool {
        matches!(self, Self::Summary | Self::FreeDiscussion)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Speaker {
    Human,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StepData {
    pub id: Step,
    pub done: bool,
    #[serde(skip)]
    pub text: String,
}

impl StepData {
    fn has_text(&self) -> bool {
        !self.text.trim().is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Dimension {
    pub id: String,
    pub label: String,
    pub min: f64,
    pub max: f64,
    pub step: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Score {
    pub dimension_id: String,
    pub value: Option<f64>,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Event {
    pub id: String,
    pub at: String,
    pub actor: Speaker,
    pub kind: String,
    pub step: Option<Step>,
    pub detail: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Workflow {
    pub version: u32,
    pub review_id: String,
    pub reviewer_project_id: String,
    #[serde(skip)]
    pub main_pdf: String,
    pub revision: u64,
    pub viewing_step: Step,
    pub steps: Vec<StepData>,
    pub dimensions: Vec<Dimension>,
    pub assessment: Vec<Score>,
    pub assessment_done: bool,
    pub events: Vec<Event>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ProposalOutcome {
    Accepted,
    Declined,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Action {
    View {
        step: Step,
    },
    SetStageText {
        step: Step,
        text: String,
        expected: String,
    },
    SetStageDone {
        step: Step,
        done: bool,
    },
    StageProposalSettled {
        step: Step,
        outcome: ProposalOutcome,
        before: String,
        proposed: String,
        text_changed: bool,
        previously_empty: bool,
        #[serde(default)]
        from_free_discussion: bool,
    },
    ConfigureAssessment {
        dimensions: Vec<Dimension>,
    },
    SetAssessment {
        scores: Vec<Score>,
    },
    SetAssessmentDone {
        done: bool,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    version: u32,
    id: String,
    reviewer_project_id: String,
    #[serde(skip)]
    main_pdf: String,
    initial_dimensions: Option<Vec<Dimension>>,
    #[serde(skip)]
    files: Vec<String>,
}

fn storage(app: &ServiceContext) -> Result<(PathBuf, Binding), String> {
    // The service dispatcher admits these commands only for a host-registered
    // reviewer context. No path from a renderer is used to select this scope.
    if app.data_dir.file_name().and_then(|v| v.to_str()) != Some("runtime-data") {
        return Err("Reviewer workflow requires a registered reviewer context".into());
    }
    let root = app.data_dir.parent().ok_or("Missing review storage")?;
    let (path, binding) = storage_at(root)?;
    if binding.files.is_empty() {
        return Err("Choose the files to review before starting the review".into());
    }
    Ok((path, binding))
}

fn storage_at(root: &std::path::Path) -> Result<(PathBuf, Binding), String> {
    let bytes =
        fs::read(root.join("review.json")).map_err(|e| format!("Cannot read saved review: {e}"))?;
    let mut binding: Binding =
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid saved review: {e}"))?;
    if binding.version != VERSION {
        return Err("Unsupported saved review version".into());
    }
    uuid::Uuid::parse_str(&binding.id).map_err(|_| "Invalid review ID")?;
    uuid::Uuid::parse_str(&binding.reviewer_project_id)
        .map_err(|_| "Invalid reviewer project ID")?;
    if root.file_name().and_then(|v| v.to_str()) != Some(binding.id.as_str()) {
        return Err("Review identity does not match its storage".into());
    }
    let project = root.parent().and_then(std::path::Path::parent)
        .ok_or("Missing reviewer project storage")?;
    binding.files = crate::reviewer_project::project_review_files(project, &binding.reviewer_project_id)?;
    binding.main_pdf = binding.files.first().cloned().unwrap_or_default();
    Ok((root.join("workflow.json"), binding))
}

fn default_dimensions() -> Vec<Dimension> {
    [
        ("overall", "Overall Assessment", 10),
        ("confidence", "Confidence", 5),
        ("novelty", "Novelty", 5),
        ("soundness", "Soundness", 5),
        ("clarity", "Clarity", 5),
    ]
    .into_iter()
    .map(|(id, label, max)| Dimension {
        id: id.into(),
        label: label.into(),
        min: 1.0,
        max: f64::from(max),
        step: 1.0,
    })
    .collect()
}

pub(crate) fn bound_review_files(app: &ServiceContext) -> Result<Vec<String>, String> {
    let (_, binding) = storage(app)?;
    Ok(binding.files)
}

pub(crate) fn is_stage_file(path: &str) -> bool {
    Step::ALL
        .into_iter()
        .filter_map(Step::file)
        .any(|name| name == path)
}

pub(crate) fn initialize_stage_files(round: &Path) -> Result<(), String> {
    let project = reviewer_agent_project_path(round);
    fs::create_dir_all(round).map_err(|e| format!("Cannot create review directory: {e}"))?;
    fs::create_dir(&project).map_err(|e| format!("Cannot create review project: {e}"))?;
    for file in Step::ALL.into_iter().filter_map(Step::file) {
        fs::File::create_new(project.join(file)).map_err(|e| format!("Cannot create {file}: {e}"))?;
    }
    Ok(())
}

fn load_saved(app: &ServiceContext) -> Result<(PathBuf, Workflow), String> {
    let (path, binding) = storage(app)?;
    read_saved(path, binding)
}

pub(crate) fn read_round(root: &Path) -> Result<Workflow, String> {
    let _guard = WORKFLOW_LOCK.lock().map_err(|_| "HAD workflow lock is poisoned")?;
    let (path, binding) = storage_at(root)?;
    read_saved(path, binding).map(|(_, workflow)| workflow)
}

fn read_saved(path: PathBuf, binding: Binding) -> Result<(PathBuf, Workflow), String> {
    let mut workflow = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("Invalid saved HAD workflow: {e}"))?,
        Err(e) if e.kind() == ErrorKind::NotFound => Workflow {
            version: VERSION,
            review_id: binding.id.clone(),
            reviewer_project_id: binding.reviewer_project_id.clone(),
            main_pdf: String::new(),
            revision: 0,
            viewing_step: Step::Summary,
            steps: Step::ALL
                .into_iter()
                .filter(|step| step.is_text())
                .map(|id| StepData {
                    id,
                    done: false,
                    text: String::new(),
                })
                .collect(),
            dimensions: binding.initial_dimensions.unwrap_or_else(default_dimensions),
            assessment: vec![],
            assessment_done: false,
            events: vec![],
        },
        Err(e) => return Err(format!("Cannot read HAD workflow: {e}")),
    };
    if workflow.version != VERSION {
        return Err("Unsupported HAD workflow version; the original file was preserved".into());
    }
    if workflow.review_id != binding.id
        || workflow.reviewer_project_id != binding.reviewer_project_id
    {
        return Err("Saved workflow belongs to a different review".into());
    }
    workflow.validate()?;
    workflow.main_pdf = binding.main_pdf;
    let project = reviewer_agent_project_path(path.parent().ok_or("Missing review directory")?);
    for stage in &mut workflow.steps {
        let file = stage.id.file().ok_or("Invalid saved review stage")?;
        stage.text = match fs::read_to_string(project.join(file)) {
            Ok(text) => text,
            Err(e) if e.kind() == ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("Cannot read review stage {file}: {e}")),
        };
    }
    Ok((path, workflow))
}

fn save(path: &Path, workflow: &Workflow) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(workflow).map_err(|e| e.to_string())?;
    replace_file(path, &bytes)
}

pub(crate) fn load(app: &ServiceContext) -> Result<Workflow, String> {
    let _guard = WORKFLOW_LOCK
        .lock()
        .map_err(|_| "HAD workflow lock is poisoned")?;
    let (path, workflow) = load_saved(app)?;
    if !path.exists() {
        save(&path, &workflow)?;
    }
    Ok(workflow)
}

pub(crate) fn update(
    app: &ServiceContext,
    expected_revision: u64,
    action: Action,
) -> Result<Workflow, String> {
    // Hold the same lock as draft application through the stage read and write.
    let project_lock = if matches!(&action, Action::SetStageText { .. }) {
        let round = app.data_dir.parent().ok_or("Missing review directory")?;
        Some(crate::agent_workspace::project_apply_lock(
            &reviewer_agent_project_path(round).to_string_lossy(),
        )?)
    } else {
        None
    };
    let _project_guard = project_lock
        .as_ref()
        .map(|lock| lock.lock())
        .transpose()
        .map_err(|_| "Project lock unavailable")?;
    let _guard = WORKFLOW_LOCK
        .lock()
        .map_err(|_| "HAD workflow lock is poisoned")?;
    let (path, mut workflow) = load_saved(app)?;
    if let Action::SetStageText { step, expected, .. } = &action {
        if workflow.step(*step)?.text != *expected {
            return Err(STAGE_TEXT_CHANGED.into());
        }
    }
    if workflow.revision != expected_revision {
        return Err("The review changed; reload it before saving your changes".into());
    }
    workflow.revision = workflow
        .revision
        .checked_add(1)
        .ok_or("Workflow revision overflow")?;
    let text_change = workflow.apply(action)?;
    if let Some((step, previous)) = text_change {
        let file = step.file().ok_or("Missing stage filename")?;
        let project = reviewer_agent_project_path(path.parent().ok_or("Missing review directory")?);
        let stage_path = project.join(file);
        replace_file(&stage_path, workflow.step(step)?.text.as_bytes())?;
        if let Err(error) = save(&path, &workflow) {
            replace_file(&stage_path, previous.as_bytes())
                .map_err(|restore| format!("{error}; cannot restore {file}: {restore}"))?;
            return Err(error);
        }
    } else {
        save(&path, &workflow)?;
    }
    Ok(workflow)
}

pub(crate) fn text(value: &str, allow_empty: bool) -> Result<(), String> {
    if !allow_empty && value.trim().is_empty() {
        return Err("Enter some text first".into());
    }
    if value.len() > MAX_TEXT {
        return Err("Review text is too long".into());
    }
    if value.contains('\0') {
        return Err("Review text contains an invalid character".into());
    }
    Ok(())
}


const GRID_TOLERANCE: f64 = 1e-9;

impl Dimension {
    fn last_index(&self) -> f64 {
        ((self.max - self.min) / self.step + GRID_TOLERANCE).floor()
    }

    fn includes(&self, value: f64) -> bool {
        let index = (value - self.min) / self.step;
        let nearest = index.round();
        (0.0..=self.last_index()).contains(&nearest)
            && (index - nearest).abs() <= GRID_TOLERANCE
    }

    fn value_at(&self, index: f64) -> f64 {
        let decimals = |value: f64| value.to_string().split('.').nth(1).map_or(0, str::len);
        let places = decimals(self.min).max(decimals(self.step));
        let value = self.min + index * self.step;
        format!("{value:.places$}").parse().unwrap_or(value)
    }
}

fn dimensions_valid(dimensions: &[Dimension]) -> Result<(), String> {
    if dimensions.is_empty() || dimensions.len() > 20 {
        return Err("Choose between 1 and 20 assessment dimensions".into());
    }
    let mut unique = HashSet::new();
    for dim in dimensions {
        if dim.id.is_empty()
            || dim.id.len() > 80
            || !dim
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            || !unique.insert(&dim.id)
            || ![dim.min, dim.max, dim.step].into_iter().all(f64::is_finite)
            || dim.min >= dim.max
            || dim.step <= 0.0
            || dim.last_index() > 2000.0
        {
            return Err("Invalid assessment dimension".into());
        }
        text(&dim.label, false)?;
    }
    Ok(())
}

impl Workflow {
    pub(crate) fn done_count(&self) -> usize {
        Step::ALL.into_iter().filter(|&step| {
            // Optional stages do not count toward progress.
            self.reachable(step).is_ok() && !guidance::stage(step).optional && match step {
                Step::Assessment => self.assessment_done,
                _ => self.step(step).is_ok_and(|stage| stage.done && stage.has_text()),
            }
        }).count()
    }

    pub(crate) fn step(&self, step: Step) -> Result<&StepData, String> {
        self.steps
            .iter()
            .find(|s| s.id == step)
            .ok_or_else(|| "Missing review step".into())
    }

    pub(crate) fn step_mut(&mut self, step: Step) -> Result<&mut StepData, String> {
        self.steps
            .iter_mut()
            .find(|s| s.id == step)
            .ok_or_else(|| "Missing review step".into())
    }

    pub(crate) fn reachable(&self, step: Step) -> Result<(), String> {
        if !step.starts_unlocked() && !self.step(Step::Summary)?.has_text() {
            return Err("Start Summary first".into());
        }
        Ok(())
    }

    fn event(&mut self, actor: Speaker, kind: &str, step: Option<Step>, detail: Value) {
        self.events.push(Event {
            id: uuid::Uuid::new_v4().to_string(),
            at: chrono::Utc::now().to_rfc3339(),
            actor,
            kind: kind.into(),
            step,
            detail,
        });
    }

    fn scores_valid(&self, scores: &[Score]) -> Result<(), String> {
        let mut unique = HashSet::new();
        for score in scores {
            let dim = self
                .dimensions
                .iter()
                .find(|d| d.id == score.dimension_id)
                .ok_or("Unknown assessment dimension")?;
            if !unique.insert(&score.dimension_id)
                || score
                    .value
                    .is_some_and(|value| !dim.includes(value))
            {
                return Err(format!(
                    "{} must be on its assessment scale",
                    dim.label
                ));
            }
            text(&score.rationale, true)?;
        }
        Ok(())
    }

    fn validate(&self) -> Result<(), String> {
        if !self
            .steps
            .iter()
            .map(|stage| stage.id)
            .eq(Step::ALL.into_iter().filter(|step| step.is_text()))
        {
            return Err("Invalid saved review steps".into());
        }
        dimensions_valid(&self.dimensions)?;
        self.scores_valid(&self.assessment)
    }

    fn assessment_has_scores(&self) -> bool {
        self.dimensions.iter().all(|dimension| {
            self.assessment
                .iter()
                .any(|score| score.dimension_id == dimension.id && score.value.is_some())
        })
    }

    fn empty_text_steps(&self) -> impl Iterator<Item = Step> + '_ {
        self.steps
            .iter()
            .filter(|step| !guidance::stage(step.id).optional && !step.has_text())
            .map(|step| step.id)
    }

    pub(crate) fn has_review_text(&self) -> bool {
        self.steps.iter().any(StepData::has_text)
    }

    pub(crate) fn record_progress(&self) -> Value {
        json!({
            "hasText": self.has_review_text(),
            "emptyTextSteps": self.empty_text_steps().collect::<Vec<_>>(),
            "dimensions": self.dimensions,
            "assessment": self.assessment,
        })
    }

    pub(crate) fn view(&self, round: &Path) -> Result<Value, String> {
        let mut view = serde_json::to_value(self).map_err(|error| error.to_string())?;
        view["mainPdf"] = json!(self.main_pdf);
        for (index, stage) in self.steps.iter().enumerate() {
            view["steps"][index]["text"] = json!(stage.text);
        }
        view["emptyTextSteps"] = json!(self.empty_text_steps().collect::<Vec<_>>());
        if matches!(self.viewing_step, Step::Review | Step::Trace) && self.reachable(self.viewing_step).is_ok() {
            view["outputs"] = json!({"review": self.render_review()?, "trace": self.trace_disclosure(round)?});
        }
        Ok(view)
    }

    fn apply(&mut self, action: Action) -> Result<Option<(Step, String)>, String> {
        match action {
            Action::View { step } => self.viewing_step = step,
            Action::SetStageText { step, text: value, .. } => {
                self.reachable(step)?;
                text(&value, true)?;
                let stage = self.step_mut(step)?;
                if value == stage.text {
                    return Ok(None);
                }
                let first = !stage.has_text() && !value.trim().is_empty();
                stage.done = false;
                let previous = std::mem::replace(&mut stage.text, value);
                if first
                    && !self.events.iter().any(|event| {
                        event.step == Some(step) && event.kind == "stageFirstDraft"
                    })
                {
                    self.event(Speaker::Human, "stageFirstDraft", Some(step), Value::Null);
                }
                return Ok(Some((step, previous)));
            }
            Action::SetStageDone { step, done } => {
                self.reachable(step)?;
                let stage = self.step_mut(step)?;
                if !stage.has_text() {
                    return Err("Enter some text first".into());
                }
                stage.done = done;
                self.event(
                    Speaker::Human,
                    "stageDoneChanged",
                    Some(step),
                    json!({"done":done}),
                );
            }
            Action::StageProposalSettled {
                step,
                outcome,
                before,
                proposed,
                text_changed,
                previously_empty,
                from_free_discussion,
            } => {
                text(&before, true)?;
                text(&proposed, true)?;
                // update() already hydrated the stage from the settled file under the lock.
                let stage = self.step_mut(step)?;
                let mut detail = json!({"outcome": outcome, "before": before, "proposed": proposed});
                if from_free_discussion { detail["fromFreeDiscussion"] = json!(true); }
                if matches!(outcome, ProposalOutcome::Accepted) {
                    detail["after"] = json!(stage.text);
                }
                if matches!(outcome, ProposalOutcome::Accepted) && text_changed {
                    stage.done = false;
                    if previously_empty
                        && stage.has_text()
                        && !self.events.iter().any(|event| {
                            event.step == Some(step) && event.kind == "stageFirstDraft"
                        })
                    {
                        self.event(Speaker::Assistant, "stageFirstDraft", Some(step), Value::Null);
                    }
                }
                self.event(
                    Speaker::Assistant,
                    "stageProposalSettled",
                    Some(step),
                    detail,
                );
            }
            Action::ConfigureAssessment { dimensions } => {
                self.reachable(Step::Assessment)?;
                dimensions_valid(&dimensions)?;
                let previous = self.dimensions.clone();
                if previous != dimensions {
                    self.assessment_done = false;
                }
                self.dimensions = dimensions;
                self.assessment.retain(|score| {
                    self.dimensions
                        .iter()
                        .any(|dim| dim.id == score.dimension_id)
                });
                for score in &mut self.assessment {
                    if let Some(dim) = self
                        .dimensions
                        .iter()
                        .find(|dim| dim.id == score.dimension_id)
                    {
                        if !previous.iter().any(|old| {
                            old.id == dim.id
                                && (old.min, old.max, old.step) == (dim.min, dim.max, dim.step)
                        }) {
                            // Keep the rationale while requiring a new human rating.
                            score.value = None;
                        }
                    }
                }
                self.scores_valid(&self.assessment)?;
                self.event(
                    Speaker::Human,
                    "assessmentConfigured",
                    Some(Step::Assessment),
                    json!({"before":previous,"after":self.dimensions}),
                );
            }
            Action::SetAssessment { scores } => {
                self.reachable(Step::Assessment)?;
                self.scores_valid(&scores)?;
                self.assessment_done = false;
                self.assessment = scores;
                self.event(
                    Speaker::Human,
                    "assessmentEntered",
                    Some(Step::Assessment),
                    json!({"scores":self.assessment}),
                );
            }
            Action::SetAssessmentDone { done } => {
                self.reachable(Step::Assessment)?;
                if !self.assessment_has_scores() {
                    return Err("Score every dimension before setting the assessment status".into());
                }
                self.assessment_done = done;
                self.event(
                    Speaker::Human,
                    "stageDoneChanged",
                    Some(Step::Assessment),
                    json!({"done":done}),
                );
            }
        }
        Ok(None)
    }

    pub(crate) fn render_review(&self) -> Result<String, String> {
        let mut sections = Vec::new();
        for step in Step::ALL.into_iter().filter(|step| step.is_text()) {
            let stage = self.step(step)?;
            if !stage.has_text() && guidance::stage(step).optional {
                continue;
            }
            let content = if stage.has_text() { &stage.text } else { "None provided." };
            sections.push(format!("## {}\n\n{}", step.label(), content));
        }
        sections.push(self.render_assessment());
        Ok(sections.join("\n\n"))
    }

    fn render_assessment(&self) -> String {
        let scores = self
            .assessment
            .iter()
            .filter_map(|score| {
                let dimension = self.dimensions.iter().find(|dim| dim.id == score.dimension_id)?;
                let rating = score.value.map_or_else(|| "Not scored".into(), |value| {
                    let index = ((value - dimension.min) / dimension.step).round();
                    let value = dimension.value_at(index);
                    let highest = dimension.value_at(dimension.last_index());
                    format!("{value} / {highest}")
                });
                Some(format!(
                    "- {}: {rating}{}",
                    dimension.label,
                    if score.rationale.is_empty() {
                        String::new()
                    } else {
                        format!(" — {}", score.rationale.replace('\n', "\n  "))
                    }
                ))
            })
            .chain(self.dimensions.iter()
                .filter(|dim| !self.assessment.iter().any(|score| score.dimension_id == dim.id))
                .map(|dim| format!("- {}: Not scored", dim.label)))
            .collect::<Vec<_>>()
            .join("\n");
        format!("## {}\n\n{scores}", Step::Assessment.label())
    }

}


#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn fixture() -> (tempfile::TempDir, ServiceContext) {
        let temp = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let project_id = uuid::Uuid::new_v4().to_string();
        let project = temp.path().join("reviewer");
        let root = project.join("reviews").join(&id);
        initialize_stage_files(&root).unwrap();
        fs::write(project.join("reviewer.json"), serde_json::to_vec(&json!({
            "version":1,"id":project_id,"currentReviewId":id,"reviewIds":[id],
            "reviewFiles":{"revision":1,"paths":["paper.pdf"]}
        })).unwrap()).unwrap();
        fs::write(
            root.join("review.json"),
            serde_json::to_vec(&json!({
                "version":1,"id":id,"reviewerProjectId":project_id,
                "name":"Review","createdAt":"2026-12-02T02:30:00Z"
            }))
            .unwrap(),
        )
        .unwrap();
        let app = crate::host::ServiceState::with_storage(
            root.join("runtime-data"),
            temp.path().join("cache"),
            temp.path().join("resources"),
        );
        (temp, app)
    }

    fn apply(app: &ServiceContext, state: &mut Workflow, action: Action) {
        *state = update(app, state.revision, action).unwrap();
    }

    fn set_text(app: &ServiceContext, state: &mut Workflow, step: Step, value: &str) {
        let expected = state.step(step).unwrap().text.clone();
        apply(app, state, Action::SetStageText { step, text: value.into(), expected });
    }

    fn assessment_stage(app: &ServiceContext) -> Workflow {
        let mut state = load(app).unwrap();
        set_text(app, &mut state, Step::Summary, "Original human summary.");
        apply(app, &mut state, Action::SetStageDone { step: Step::Summary, done: true });
        apply(
            app,
            &mut state,
            Action::View {
                step: Step::Assessment,
            },
        );
        state
    }

    fn minimal_review(app: &ServiceContext) -> Workflow {
        let mut state = assessment_stage(app);
        apply(
            app,
            &mut state,
            Action::ConfigureAssessment {
                dimensions: vec![Dimension {
                    id: "overall".into(),
                    label: "Overall Assessment".into(),
                    min: 1.0,
                    max: 10.0,
                    step: 1.0,
                }],
            },
        );
        apply(
            app,
            &mut state,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "overall".into(),
                    value: Some(6.0),
                    rationale: "Human judgment.".into(),
                }],
            },
        );
        apply(app, &mut state, Action::View { step: Step::Review });
        state
    }

    #[test]
    fn initializes_one_stable_workflow_without_touching_other_data() {
        let (temp, app) = fixture();
        let author = temp.path().join("author-comments.json");
        fs::write(&author, b"author-only").unwrap();
        let first = load(&app).unwrap();
        assert_eq!(first.revision, 0);
        assert_eq!(first.dimensions.len(), 5);
        let restarted = crate::host::ServiceState::with_storage(
            app.data_dir.clone(),
            app.cache_dir.clone(),
            app.resource_dir.clone(),
        );
        assert_eq!(
            serde_json::to_value(first).unwrap(),
            serde_json::to_value(load(&restarted).unwrap()).unwrap()
        );
        assert_eq!(fs::read(author).unwrap(), b"author-only");
    }

    #[test]
    fn stage_file_is_the_only_saved_wording() {
        let (_temp, app) = fixture();
        let round = app.data_dir.parent().unwrap();
        let project = round.join("project");
        let mut state = load(&app).unwrap();
        for file in Step::ALL.into_iter().filter_map(Step::file) {
            assert_eq!(fs::read(project.join(file)).unwrap(), b"");
            assert!(!round.join(file).exists());
        }
        fs::remove_file(project.join("summary.md")).unwrap();
        assert!(load(&app).unwrap().step(Step::Summary).unwrap().text.is_empty());
        let wording = "## A title 🌊\n\n<!-- a note -->\n";
        set_text(&app, &mut state, Step::Summary, wording);
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), wording);
        let metadata = fs::read_to_string(round.join("workflow.json")).unwrap();
        let value: Value = serde_json::from_str(&metadata).unwrap();
        assert_eq!(value["steps"][0], json!({"id":"summary","done":false}));
        assert!(!metadata.contains("A title"));
        assert!(!round.join("assessment.json").exists());
        assert!(!round.join(".workflow-write.json").exists());
        let output = load(&app).unwrap().view(round).unwrap();
        assert_eq!(output["steps"][0], json!({"id":"summary","text":wording,"done":false}));

        let accepted = "New wording from the project file.";
        fs::write(project.join("summary.md"), accepted).unwrap();
        apply(&app, &mut state, Action::View { step: Step::Review });
        assert!(state.render_review().unwrap().contains(accepted));
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), accepted);
        let entries = |dir: &Path| {
            fs::read_dir(dir)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<std::collections::BTreeSet<_>>()
        };
        println!("reviews/<round> entries: {:?}", entries(round));
        println!("reviews/<round>/project entries: {:?}", entries(&project));
    }

    #[test]
    fn drafts_record_one_human_event_and_edits_reopen_done_stages() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let done = Action::SetStageDone { step: Step::Summary, done: true };
        assert!(update(&app, state.revision, done.clone()).is_err());
        set_text(&app, &mut state, Step::Summary, " \n");
        assert!(state.events.is_empty());
        set_text(&app, &mut state, Step::Summary, "Draft.");
        apply(&app, &mut state, done);
        assert!(load(&app).unwrap().step(Step::Summary).unwrap().done);
        set_text(&app, &mut state, Step::Summary, "Changed draft.");
        assert!(!state.step(Step::Summary).unwrap().done);
        set_text(&app, &mut state, Step::Summary, "");
        set_text(&app, &mut state, Step::Summary, "Redrafted.");
        let events: Vec<_> = state.events.iter().filter(|event| event.kind == "stageFirstDraft").collect();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].actor, Speaker::Human);
        assert_eq!(events[0].step, Some(Step::Summary));
        assert!(events[0].detail.is_null());
        let trace = state.trace_disclosure(app.data_dir.parent().unwrap()).unwrap();
        assert_eq!(json!(trace)["stages"][0]["first"], "Reviewer");
    }

    #[test]
    fn clearing_summary_locks_records_and_later_stages_without_discarding_work() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        set_text(&app, &mut state, Step::Summary, "A draft.");
        set_text(&app, &mut state, Step::StrongPoints, "A useful result.");
        let records = [Step::Review, Step::Trace];
        for step in records {
            apply(&app, &mut state, Action::View { step });
            let open = state.view(app.data_dir.parent().unwrap()).unwrap();
            assert!(open["outputs"].is_object());
            assert!(open.get("reviewDone").is_none());
        }
        set_text(&app, &mut state, Step::Summary, "");
        for step in Step::ALL.into_iter().filter(|step| !step.starts_unlocked()).chain(records) {
            apply(&app, &mut state, Action::View { step });
            assert_eq!(state.viewing_step, step);
            assert_eq!(state.reachable(step).unwrap_err(), "Start Summary first");
            assert!(state.view(app.data_dir.parent().unwrap()).unwrap().get("outputs").is_none());
        }
        assert!(update(&app, state.revision, Action::SetStageText {
            step: Step::StrongPoints,
            text: "Should not save".into(),
            expected: "A useful result.".into(),
        }).is_err());
        set_text(&app, &mut state, Step::Summary, "A replacement.");
        assert_eq!(state.step(Step::StrongPoints).unwrap().text, "A useful result.");
    }

    #[test]
    fn review_text_counts_unfinished_and_optional_sections() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        assert!(!state.has_review_text());
        set_text(&app, &mut state, Step::Summary, "  ");
        assert!(!state.has_review_text());
        set_text(&app, &mut state, Step::Summary, "Summary draft.");
        assert!(state.has_review_text());
        set_text(&app, &mut state, Step::OtherComments, "A comment for the form.");
        set_text(&app, &mut state, Step::Summary, "  ");
        assert!(state.has_review_text());
        set_text(&app, &mut state, Step::Summary, "Summary draft.");
        set_text(&app, &mut state, Step::OtherComments, "");
        let sections = Step::ALL.into_iter().filter(|step| {
            step.is_text() && *step != Step::Summary && !guidance::stage(*step).optional
        });
        for step in sections {
            set_text(&app, &mut state, step, "Unresolved draft.");
        }
        let scores = state.dimensions.iter().map(|dimension| Score {
            dimension_id: dimension.id.clone(),
            value: Some(dimension.min),
            rationale: String::new(),
        }).collect();
        apply(&app, &mut state, Action::SetAssessment { scores });
        assert_eq!(state.done_count(), 0);
        assert_eq!(state.view(app.data_dir.parent().unwrap()).unwrap()["emptyTextSteps"], json!([]));
        let review = state.render_review().unwrap();
        assert!(!review.contains("## Other Comments"));
        assert!(review.contains("## Additional Feedback\n\nUnresolved draft.\n\n## Assessment"));
        set_text(&app, &mut state, Step::OtherComments, "A comment for the form.");
        assert!(state.render_review().unwrap().contains(concat!(
            "## Additional Feedback\n\nUnresolved draft.\n\n",
            "## Other Comments\n\nA comment for the form.\n\n## Assessment"
        )));
    }

    #[test]
    fn live_documents_render_complete_and_incomplete_reviews() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let output = state.view(app.data_dir.parent().unwrap()).unwrap();
        let review = output["outputs"]["review"].as_str().unwrap();
        assert_eq!(review.matches("None provided.").count(), 4);
        assert_eq!(state.render_review().unwrap(), review);
        assert_eq!(output["outputs"]["trace"], json!(state.trace_disclosure(app.data_dir.parent().unwrap()).unwrap()));

        set_text(&app, &mut state, Step::WeakPoints, "Unresolved concern.");
        apply(&app, &mut state, Action::SetAssessment { scores: vec![] });
        apply(&app, &mut state, Action::View { step: Step::Review });
        let output = state.view(app.data_dir.parent().unwrap()).unwrap();
        assert!(output["outputs"]["review"].as_str().unwrap().contains("Overall Assessment: Not scored"));
        assert_eq!(output["outputs"]["trace"]["stages"][2]["first"], "Reviewer");
        assert!(state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains("No scores entered yet."));
    }

    #[test]
    fn disclosure_scans_once_and_keeps_stage_and_chat_order() {
        use crate::shared_sessions::SESSION_SCANS;
        let (_temp, app) = fixture();
        let state = minimal_review(&app);
        let round = app.data_dir.parent().unwrap();
        let sessions = round.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(sessions.join("broken.json"), "{").unwrap();
        let mut expected = Vec::new();
        for step in Step::ALL.into_iter().filter(|s| *s == Step::FreeDiscussion || s.is_text()) {
            for time in [2, 1] {
                let title = format!("{step:?}-{time}");
                let chat = json!({
                    "id": title, "title": title, "last_provider": "claude",
                    "created_at": 0, "updated_at": time, "provider_session_ids": {},
                    "reviewStage": step, "messages": [{"type": "user", "result": title}]
                });
                fs::write(sessions.join(format!("{title}.json")), chat.to_string()).unwrap();
                expected.push(format!("Reviewer\n{title}"));
            }
        }
        SESSION_SCANS.set(0);
        let output = state.view(round).unwrap();
        assert_eq!(SESSION_SCANS.get(), 1);
        let trace = &output["outputs"]["trace"];
        assert_eq!(trace["stages"].as_array().unwrap().len(), 6);
        let record = trace["record"].as_array().unwrap();
        assert_eq!(record.iter().map(|turn| turn[1].as_str().unwrap()).collect::<Vec<_>>(), expected);
        assert_eq!(output["outputs"]["review"], state.render_review().unwrap());
        assert_eq!(*trace, json!(state.trace_disclosure(round).unwrap()));
        assert_eq!(SESSION_SCANS.get(), 2);
        let markdown = state.render_trace(round).unwrap();
        assert_eq!(SESSION_SCANS.get(), 3);
        assert!(markdown.contains("FreeDiscussion-2") && markdown.contains("OtherComments-1"));

        // A valid summary with an invalid payload must still fail the next disclosure.
        fs::write(sessions.join("invalid.json"), json!({
            "id": "invalid", "title": "Invalid", "updated_at": 3,
            "last_provider": "claude", "reviewStage": "summary"
        }).to_string()).unwrap();
        assert!(state.render_trace(round).unwrap_err().contains("invalid.json"));
    }

    #[test]
    fn trace_omits_optional_text_sections_without_current_text_or_assistant_use() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        set_text(&app, &mut state, Step::Summary, "Summary draft.");
        let heading = "## Other (Optional)";
        let trace = state.render_trace(app.data_dir.parent().unwrap()).unwrap();
        assert!(!trace.contains(heading));
        assert!(trace.contains("I wrote the first draft of 1 of 5 sections."));
        set_text(&app, &mut state, Step::OtherComments, "A comment.");
        assert!(state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains(heading));
        set_text(&app, &mut state, Step::OtherComments, "");
        assert!(!state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains(heading));
        let round = app.data_dir.parent().unwrap();
        let sessions = round.join("sessions");
        fs::create_dir_all(&sessions).unwrap();
        fs::write(
            sessions.join("empty-stage-chat.json"),
            serde_json::to_vec(&json!({
                "id": "empty-stage-chat", "title": "New Chat", "last_provider": "claude",
                "created_at": 0, "updated_at": 0, "provider_session_ids": {},
                "reviewStage": "otherComments", "messages": []
            })).unwrap(),
        ).unwrap();
        assert!(!state.render_trace(round).unwrap().contains(heading));
        fs::write(
            sessions.join("optional-chat.json"),
            serde_json::to_vec(&json!({
                "id": "optional-chat", "title": "Chat 1", "last_provider": "claude",
                "created_at": 0, "updated_at": 0, "provider_session_ids": {},
                "reviewStage": "otherComments",
                "messages": [
                    {"type": "user", "message": {"content": [{"type": "text", "text": "What is the scope?"}]}},
                    {"type": "result", "is_error": true, "result": "Cancelled"}
                ]
            })).unwrap(),
        ).unwrap();
        let trace = state.render_trace(round).unwrap();
        assert!(trace.contains(heading));
        assert!(trace.contains("I wrote the first draft of 2 of 6 sections."));
        assert!(trace.contains("1 chat · 0 exchanges"));
        assert!(trace.contains("What is the scope?"));
        assert!(!trace.contains("Cancelled"));
    }

    #[test]
    fn reviewer_trace_exports_settled_wording_and_retained_credit() {
        let (_temp, app) = fixture();
        let round = app.data_dir.parent().unwrap();
        let mut state = load(&app).unwrap();
        let summary = "Method clear clear.";
        for (step, outcome, before, proposed, after, current) in [
            (Step::Summary, ProposalOutcome::Accepted, "Method.", summary, summary, summary),
            (Step::Summary, ProposalOutcome::Accepted, summary, summary, summary, summary),
            (Step::WeakPoints, ProposalOutcome::Accepted, "Scope limited.", "Scope limited calibration.", "Scope limited calibration.", "Scope limited."),
            (Step::Questions, ProposalOutcome::Declined, "Why now?", "Why later?", "Why now?", "Why now?"),
        ] {
            set_text(&app, &mut state, step, after);
            apply(&app, &mut state, Action::StageProposalSettled {
                step,
                outcome,
                before: before.into(),
                proposed: proposed.into(),
                text_changed: before != after,
                previously_empty: false,
                from_free_discussion: step == Step::WeakPoints,
            });
            set_text(&app, &mut state, step, current);
        }
        let trace = json!(state.trace_disclosure(round).unwrap());
        assert_eq!(trace["overview"], json!(["3 of 5", "0", "3 of 4", "29%"]));
        assert_eq!(trace["word_count"], "2 of 7 words");
        let summary = &trace["stages"][0];
        assert_eq!(summary["word_count"], "2 of 3 words");
        assert_eq!(summary["accepted"][0]["after"], json!([["Method ", false], ["clear clear.", true]]));
        assert_eq!(summary["accepted"][1]["after"], json!([["Method clear clear.", false]]));
        assert_eq!(summary["accepted"][1]["rewritten"], false);
        assert_eq!(trace["stages"][2]["accepted"][0]["rewritten"], true);
        assert_eq!(trace["stages"][2]["accepted"][0]["from_free_discussion"], true);
        assert_eq!(trace["stages"][3]["declined"][0]["after"], json!([["Why now?", false]]));
        assert!(state.events.last().unwrap().detail.get("after").is_none());

        let markdown = state.render_trace(round).unwrap();
        assert!(markdown.contains("**2 of 7 words** from accepted suggestions, still in the review."));
        assert!(markdown.contains("- Suggestions accepted: 3 of 4"));
        assert!(markdown.contains("- From accepted suggestions: 2 of 3 words\n- Suggestions accepted: 2 of 2"));
        assert!(markdown.contains(trace["statement"].as_str().unwrap()));
        assert!(markdown.contains("I accepted 3 of 4 recorded wording suggestions. 2 of 7 words in the current text come from accepted suggestions (about 29%)."));
        assert!(markdown.contains("### Suggest wording · accepted, later rewritten · Free Discussion"));
        assert!(markdown.contains("Reviewer kept\n\n> Why now?\n\nAssistant offered\n\n> Why later?"));
    }

    #[test]
    fn revisiting_and_editing_summary_preserves_later_work() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let done_count = state.done_count();
        apply(&app, &mut state, Action::View { step: Step::Summary });
        set_text(&app, &mut state, Step::Summary, "A corrected summary.");
        assert_eq!(state.assessment[0].value, Some(6.0));
        assert!(state.done_count() < done_count);
        let review = state.render_review().unwrap();
        assert!(!review.contains("Original human summary."));
        assert!(review.contains("A corrected summary."));
        apply(&app, &mut state, Action::SetStageDone { step: Step::Summary, done: true });
        assert!(state.step(Step::Summary).unwrap().done);
        assert!(state.render_review().unwrap().contains("A corrected summary."));
        assert!(state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains("I wrote the first draft of"));
    }

    #[test]
    fn stale_workflow_mutations_never_replace_newer_work() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        set_text(&app, &mut state, Step::Summary, "Before.");
        let stale_revision = state.revision;
        set_text(&app, &mut state, Step::Summary, "After.");
        let expected = fs::read(storage(&app).unwrap().0).unwrap();
        for action in [
            Action::SetStageText { step: Step::Summary, text: "Stale text.".into(), expected: "After.".into() },
            Action::SetStageDone { step: Step::Summary, done: true },
        ] {
            assert!(update(&app, stale_revision, action).unwrap_err().contains("reload"));
        }
        assert_eq!(fs::read(storage(&app).unwrap().0).unwrap(), expected);
        let loaded = load(&app).unwrap();
        assert_eq!(loaded.step(Step::Summary).unwrap().text, "After.");
        assert!(!loaded.step(Step::Summary).unwrap().done);
    }

    #[test]
    fn stale_stage_text_cannot_replace_an_applied_change_at_the_same_revision() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        set_text(&app, &mut state, Step::Summary, "Before.");
        apply(&app, &mut state, Action::SetStageDone { step: Step::Summary, done: true });
        let stage = reviewer_agent_project_path(app.data_dir.parent().unwrap()).join("summary.md");
        fs::write(&stage, "Applied wording.").unwrap();
        let workflow_path = storage(&app).unwrap().0;
        let metadata = fs::read(&workflow_path).unwrap();

        let error = update(&app, state.revision, Action::SetStageText {
            step: Step::Summary,
            expected: "Before.".into(),
            text: "Reviewer typing.".into(),
        }).unwrap_err();
        assert_eq!(error, STAGE_TEXT_CHANGED);
        assert_eq!(fs::read_to_string(&stage).unwrap(), "Applied wording.");
        assert_eq!(fs::read(&workflow_path).unwrap(), metadata);
    }

    #[test]
    fn assessment_grids_validate_endpoints_steps_and_scores() {
        let mut scale = Dimension {
            id: "precision".into(),
            label: "Precision".into(),
            min: 0.1,
            max: 0.35,
            step: 0.1,
        };
        assert!(dimensions_valid(&[scale.clone()]).is_ok());
        assert_eq!(scale.last_index(), 2.0);
        assert_eq!(scale.value_at(scale.last_index()), 0.3);
        assert!(scale.includes(0.1));
        assert!(scale.includes(0.30000000000000004));
        for value in [0.0, 0.25, 0.35, 0.4, f64::NAN] {
            assert!(!scale.includes(value));
        }
        for step in [0.0, -0.1, f64::INFINITY] {
            assert!(dimensions_valid(&[Dimension { step, ..scale.clone() }]).is_err());
        }
        assert!(dimensions_valid(&[Dimension { max: scale.min, ..scale.clone() }]).is_err());
        scale.min = 0.0;
        scale.max = 200.0;
        assert!(dimensions_valid(&[scale.clone()]).is_ok());
        scale.max = 200.1;
        assert!(dimensions_valid(&[scale]).is_err());
    }

    #[test]
    fn scores_are_human_entered_validated_and_survive_restart() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let dimensions = vec![Dimension {
            id: "overall".into(),
            label: "Recommendation".into(),
            min: 1.0,
            max: 10.0,
            step: 1.0,
        }];
        apply(&app, &mut state, Action::ConfigureAssessment { dimensions });
        assert_eq!(state.assessment[0].value, Some(6.0));
        assert!(update(
            &app,
            state.revision,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "overall".into(),
                    value: Some(11.0),
                    rationale: String::new()
                }]
            }
        )
        .is_err());
        let small_scale = vec![Dimension {
            id: "overall".into(),
            label: "Recommendation".into(),
            min: 1.0,
            max: 7.0,
            step: 1.0,
        }];
        let rationale = state.assessment[0].rationale.clone();
        apply(
            &app,
            &mut state,
            Action::ConfigureAssessment {
                dimensions: small_scale,
            },
        );
        let restored = load(&app).unwrap();
        assert_eq!(restored.assessment[0].value, None);
        assert_eq!(restored.assessment[0].rationale, rationale);
        assert_eq!(restored.dimensions[0].max, 7.0);
        assert!(!restored.assessment_has_scores());
    }

    #[test]
    fn assessment_done_persists_and_resets_after_score_note_or_scale_changes() {
        let (_temp, app) = fixture();
        let mut state = assessment_stage(&app);
        let done = || Action::SetAssessmentDone { done: true };
        assert!(update(&app, state.revision, done()).is_err());
        let scores: Vec<_> = state
            .dimensions
            .iter()
            .map(|dimension| Score {
                dimension_id: dimension.id.clone(),
                value: Some(dimension.min),
                rationale: String::new(),
            })
            .collect();
        apply(
            &app,
            &mut state,
            Action::SetAssessment {
                scores: scores.clone(),
            },
        );
        let baseline_done = state.done_count();
        assert!(!state.assessment_done);
        apply(&app, &mut state, done());
        let restored = load(&app).unwrap();
        assert!(restored.assessment_done);
        assert_eq!(restored.done_count(), baseline_done + 1);
        apply(
            &app,
            &mut state,
            Action::SetAssessmentDone { done: false },
        );
        assert!(!state.assessment_done);

        let mut scores = scores;
        let mut dimensions = state.dimensions.clone();
        for change in [
            {
                scores[0].value = Some(dimensions[0].max);
                Action::SetAssessment {
                    scores: scores.clone(),
                }
            },
            {
                scores[0].rationale = "An optional note".into();
                Action::SetAssessment { scores }
            },
            {
                dimensions[0].step = 0.5;
                Action::ConfigureAssessment { dimensions }
            },
        ] {
            apply(&app, &mut state, done());
            apply(&app, &mut state, change);
            assert!(!load(&app).unwrap().assessment_done);
        }
    }

    #[test]
    fn corrupt_unsupported_and_wrong_identity_files_are_preserved() {
        let (_temp, app) = fixture();
        let state = load(&app).unwrap();
        let path = storage(&app).unwrap().0;
        let valid = serde_json::to_value(&state).unwrap();
        let mut future = valid.clone();
        future["version"] = json!(999);
        let mut other = valid.clone();
        other["reviewId"] = json!(uuid::Uuid::new_v4().to_string());
        let mut malformed = valid.clone();
        malformed["steps"] = json!([]);
        for bytes in [
            b"{broken".to_vec(),
            serde_json::to_vec(&future).unwrap(),
            serde_json::to_vec(&other).unwrap(),
            serde_json::to_vec(&malformed).unwrap(),
        ] {
            fs::write(&path, &bytes).unwrap();
            assert!(load(&app).is_err());
            assert!(update(
                &app,
                0,
                Action::SetStageText {
                    step: Step::Summary,
                    text: "replacement".into(),
                    expected: "".into(),
                }
            )
            .is_err());
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }

    #[test]
    fn unbound_papers_and_nonreviewer_storage_are_rejected() {
        let (temp, app) = fixture();
        let plain = crate::host::ServiceState::with_storage(
            temp.path().join("author"),
            temp.path().join("cache"),
            temp.path().join("resources"),
        );
        assert!(load(&plain).unwrap_err().contains("registered reviewer"));
        let binding = app.data_dir.ancestors().nth(3).unwrap().join("reviewer.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&binding).unwrap()).unwrap();
        value["reviewFiles"]["paths"] = json!([]);
        fs::write(&binding, serde_json::to_vec(&value).unwrap()).unwrap();
        assert!(load(&app)
            .unwrap_err()
            .contains("Choose the files to review"));
        assert!(!app
            .data_dir
            .parent()
            .unwrap()
            .join("workflow.json")
            .exists());
    }

    #[test]
    fn workflow_follows_the_project_when_its_main_paper_changes() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        set_text(&app, &mut state, Step::Summary, "Saved summary");
        let root = app.data_dir.parent().unwrap();
        let binding = app.data_dir.ancestors().nth(3).unwrap().join("reviewer.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&binding).unwrap()).unwrap();
        value["reviewFiles"]["paths"] = json!(["appendix.pdf", "paper.pdf"]);
        fs::write(&binding, serde_json::to_vec(&value).unwrap()).unwrap();
        let reloaded = load(&app).unwrap();
        assert_eq!(reloaded.main_pdf, "appendix.pdf");
        // Earlier work is kept, and following the review is not an edit.
        assert_eq!(reloaded.revision, state.revision);
        assert_eq!(reloaded.step(Step::Summary).unwrap().text, "Saved summary");
        let saved: Value =
            serde_json::from_slice(&fs::read(root.join("workflow.json")).unwrap()).unwrap();
        assert!(saved.get("mainPdf").is_none());
        assert_eq!(load(&app).unwrap().main_pdf, "appendix.pdf");
    }

    #[test]
    fn two_writers_with_same_revision_cannot_both_commit() {
        let (_temp, app) = fixture();
        load(&app).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let workers: Vec<_> = ["first", "second"]
            .into_iter()
            .map(|value| {
                let context = app.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    update(
                        &context,
                        0,
                        Action::SetStageText {
                            step: Step::Summary,
                            text: value.into(),
                            expected: "".into(),
                        },
                    )
                })
            })
            .collect();
        let outcomes: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
        let final_state = load(&app).unwrap();
        assert_eq!(final_state.revision, 1);
        let stage = final_state.step(Step::Summary).unwrap();
        assert!(["first", "second"].contains(&stage.text.as_str()));
        let project = app.data_dir.parent().unwrap().join("project");
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), stage.text);
        assert_eq!(final_state.events.len(), 1);
    }
}
