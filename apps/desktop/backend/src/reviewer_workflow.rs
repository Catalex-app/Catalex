//! Durable, human-led review decisions. Provider responses propose text; only
//! explicit human resolutions select the material used in the final review.
use crate::host::ServiceContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::ErrorKind, path::PathBuf, sync::Mutex};

mod documents;
mod guidance;

const VERSION: u32 = 1;
const MAX_TEXT: usize = 200_000;
const MAX_POINTS: usize = 200;
static WORKFLOW_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Step {
    Summary,
    StrongPoints,
    WeakPoints,
    Questions,
    Feedback,
    Assessment,
    Review,
}

impl Step {
    const ALL: [Self; 7] = [
        Self::Summary,
        Self::StrongPoints,
        Self::WeakPoints,
        Self::Questions,
        Self::Feedback,
        Self::Assessment,
        Self::Review,
    ];

    pub(crate) fn label(self) -> &'static str {
        // Native workflow text uses the review heading. The renderer uses the sidebar label.
        &guidance::stage(self).review_heading
    }

    fn had_separate_points(self) -> bool {
        matches!(
            self,
            Self::StrongPoints | Self::WeakPoints | Self::Questions
        )
    }

    pub(crate) fn instructions(self) -> &'static str {
        &guidance::stage(self).instructions
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Speaker {
    Human,
    Assistant,
    System,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Status {
    Drafting,
    AiResponded,
    Discussing,
    Accepted,
    KeptOriginal,
    AutoApproved,
    AiProposed,
    Skipped,
    Discarded,
}

impl Status {
    pub(crate) fn resolved(self) -> bool {
        matches!(
            self,
            Self::Accepted
                | Self::KeptOriginal
                | Self::AutoApproved
                | Self::Skipped
                | Self::Discarded
        )
    }
    fn listed(self) -> bool {
        !matches!(self, Self::Skipped | Self::Discarded)
    }

    fn included(self) -> bool {
        matches!(
            self,
            Self::Accepted | Self::KeptOriginal | Self::AutoApproved
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Message {
    pub id: String,
    pub at: String,
    pub role: Speaker,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Point {
    pub id: String,
    pub revision: u64,
    pub done: bool,
    pub original_text: String,
    #[serde(default)]
    pub submitted_text: Option<String>,
    pub proposed_by: Speaker,
    pub status: Status,
    pub ai_response: String,
    pub proposed_text: Option<String>,
    pub final_text: Option<String>,
    pub discussion: Vec<Message>,
    #[serde(default)]
    pub discussion_draft: String,
}

impl Point {
    fn checked_by_assistant(&self) -> bool {
        !self.ai_response.is_empty()
            || self
                .discussion
                .iter()
                .any(|message| message.role == Speaker::Assistant)
    }

    // Older workflows stored the initial human text outside discussion. Preserve
    // it before editing so the shared transcript never rewrites past messages.
    fn preserve_legacy_submission(&mut self) {
        if self.submitted_text.is_some()
            || self.proposed_by != Speaker::Human
            || (self.ai_response.is_empty()
                && !self.status.included()
                && !self
                    .discussion
                    .iter()
                    .any(|message| message.role == Speaker::Assistant))
        {
            return;
        }
        let value = self.original_text.clone();
        self.discussion.insert(
            0,
            Message {
                id: uuid::Uuid::new_v4().to_string(),
                at: self
                    .discussion
                    .first()
                    .map(|message| message.at.clone())
                    .unwrap_or_else(|| chrono::Utc::now().to_rfc3339()),
                role: Speaker::Human,
                text: value.clone(),
            },
        );
        self.submitted_text = Some(value);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Conversation {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub draft: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StepData {
    #[serde(default)]
    pub conversations: Vec<Conversation>,
    #[serde(default)]
    pub selected_conversation_id: Option<String>,
    pub id: Step,
    pub points: Vec<Point>,
}

impl StepData {
    fn active_point(&self) -> Option<&Point> {
        self.points.iter().find(|point| point.status.listed())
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
    pub point_id: Option<String>,
    pub detail: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Outputs {
    pub review: String,
    pub trace: String,
    pub source_revision: u64,
    pub stale: bool,
    pub edited: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SummaryPhase {
    Writing,
    Discussion,
    Completed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SummaryView {
    Writing,
    Discussion,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SummaryProgress {
    pub phase: SummaryPhase,
    pub view: SummaryView,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Workflow {
    pub version: u32,
    pub review_id: String,
    pub reviewer_project_id: String,
    pub main_pdf: String,
    pub revision: u64,
    pub unlocked_steps: Vec<Step>,
    pub viewing_step: Step,
    pub viewing_point_id: Option<String>,
    pub summary: SummaryProgress,
    pub steps: Vec<StepData>,
    pub dimensions: Vec<Dimension>,
    pub assessment: Vec<Score>,
    pub assessment_done: bool,
    pub events: Vec<Event>,
    pub outputs: Option<Outputs>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Resolution {
    Accepted,
    KeptOriginal,
    Skipped,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Verdict {
    ChangesSuggested,
    NoChanges,
    Answer,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Action {
    NewConversation {
        step: Step,
    },
    SelectConversation {
        step: Step,
        conversation_id: String,
    },
    SetConversationDraft {
        step: Step,
        conversation_id: String,
        text: String,
    },
    #[serde(skip_deserializing)]
    RecordExchange {
        step: Step,
        point_id: Option<String>,
        detail: Value,
    },
    ViewSummary {
        view: SummaryView,
    },
    View {
        step: Step,
    },
    AddPoint {
        step: Step,
        text: String,
    },
    EditPoint {
        point_id: String,
        text: String,
    },
    SetStageDone {
        point_id: String,
        done: bool,
    },
    SubmitPoint {
        point_id: String,
    },
    Discuss {
        point_id: String,
        text: String,
    },
    SetDiscussionDraft {
        point_id: String,
        text: String,
    },
    ResolvePoint {
        point_id: String,
        resolution: Resolution,
        #[serde(default)]
        final_text: Option<String>,
    },
    RecordAgentResult {
        point_id: String,
        point_revision: u64,
        response: String,
        #[serde(default)]
        proposed_text: Option<String>,
        verdict: Verdict,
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
    GenerateOutputs {
        #[serde(default)]
        replace_edited: bool,
    },
    EditOutputs {
        review: String,
        trace: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Binding {
    version: u32,
    id: String,
    reviewer_project_id: String,
    main_pdf: Option<String>,
    initial_dimensions: Option<Vec<Dimension>>,
}

fn storage(app: &ServiceContext) -> Result<(PathBuf, Binding), String> {
    // The service dispatcher admits these commands only for a host-registered
    // reviewer context. No path from a renderer is used to select this scope.
    if app.data_dir.file_name().and_then(|v| v.to_str()) != Some("runtime-data") {
        return Err("Reviewer workflow requires a registered reviewer context".into());
    }
    let root = app.data_dir.parent().ok_or("Missing review storage")?;
    storage_at(root)
}

fn storage_at(root: &std::path::Path) -> Result<(PathBuf, Binding), String> {
    let bytes =
        fs::read(root.join("review.json")).map_err(|e| format!("Cannot read saved review: {e}"))?;
    let binding: Binding =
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
    let pdf = binding
        .main_pdf
        .as_deref()
        .ok_or("Choose the files to review before starting the review")?;
    let path = std::path::Path::new(pdf);
    if pdf.is_empty()
        || pdf.contains(['\\', ':'])
        || path.is_absolute()
        || path
            .components()
            .any(|p| !matches!(p, std::path::Component::Normal(_)))
        || !path
            .extension()
            .is_some_and(|v| v.eq_ignore_ascii_case("pdf"))
    {
        return Err("Invalid main PDF in saved review".into());
    }
    Ok((root.join("workflow.json"), binding))
}

pub(crate) fn bound_review(app: &ServiceContext) -> Result<(String, String), String> {
    let (_, binding) = storage(app)?;
    Ok((
        binding.id,
        binding
            .main_pdf
            .ok_or("Choose the files to review before starting the review")?,
    ))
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

fn load_saved(app: &ServiceContext) -> Result<(PathBuf, Workflow), String> {
    let (path, binding) = storage(app)?;
    read_saved(path, binding)
}

pub(crate) fn read_round(root: &std::path::Path) -> Result<Workflow, String> {
    let _guard = WORKFLOW_LOCK.lock().map_err(|_| "HAD workflow lock is poisoned")?;
    let (path, binding) = storage_at(root)?;
    read_saved(path, binding).map(|(_, workflow)| workflow)
}

fn read_saved(path: PathBuf, binding: Binding) -> Result<(PathBuf, Workflow), String> {
    documents::recover(&path, &binding)?;
    let (mut workflow, legacy_navigation) = match fs::read(&path) {
        Ok(_) => documents::read(&path)?,
        Err(e) if e.kind() == ErrorKind::NotFound => (
            Workflow {
                version: VERSION,
                review_id: binding.id.clone(),
                reviewer_project_id: binding.reviewer_project_id.clone(),
                main_pdf: binding.main_pdf.clone().ok_or("Missing main PDF")?,
                revision: 0,
                unlocked_steps: vec![Step::Summary],
                viewing_step: Step::Summary,
                viewing_point_id: None,
                summary: SummaryProgress {
                    phase: SummaryPhase::Writing,
                    view: SummaryView::Writing,
                },
                steps: Step::ALL
                    .into_iter()
                    .map(|id| StepData {
                        id,
                        conversations: vec![],
                        selected_conversation_id: None,
                        points: vec![],
                    })
                    .collect(),
                dimensions: binding.initial_dimensions.clone().unwrap_or_else(default_dimensions),
                assessment: vec![],
                assessment_done: false,
                events: vec![],
                outputs: None,
            },
            false,
        ),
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
    // The review owns its files. When their order changes the main paper, the
    // workflow follows; earlier citations keep the file they were made on.
    let main_pdf = binding.main_pdf.clone().ok_or("Missing main PDF")?;
    let rebound = workflow.main_pdf != main_pdf;
    workflow.main_pdf = main_pdf;
    let upgraded = workflow.restore_conversations();
    let merged = workflow.merge_stage_points();
    workflow.validate(false)?;
    if upgraded || rebound || legacy_navigation || merged {
        save(&path, &workflow)?;
    }
    Ok((path, workflow))
}

fn save(path: &std::path::Path, workflow: &Workflow) -> Result<(), String> {
    documents::save(path, workflow)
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExchangeSource {
    pub id: String,
    pub file: String,
    pub page: usize,
    pub quote: String,
    pub document_revision: String,
}

pub(crate) fn update(
    app: &ServiceContext,
    expected_revision: u64,
    action: Action,
) -> Result<Workflow, String> {
    let _guard = WORKFLOW_LOCK
        .lock()
        .map_err(|_| "HAD workflow lock is poisoned")?;
    let (path, mut workflow) = load_saved(app)?;
    if workflow.revision != expected_revision {
        return Err("The review changed; reload it before saving your changes".into());
    }
    workflow.apply(action)?;
    workflow.unlock_steps()?;
    workflow.revision = workflow
        .revision
        .checked_add(1)
        .ok_or("Workflow revision overflow")?;
    workflow.validate(false)?;
    save(&path, &workflow)?;
    Ok(workflow)
}

pub(crate) fn text(value: &str, allow_empty: bool) -> Result<(), String> {
    text_with_limit(value, allow_empty, MAX_TEXT)
}

fn stage_text(step: Step, value: &str, allow_empty: bool) -> Result<(), String> {
    // A merged Markdown list can contain the text of every formerly listed point.
    let limit = if step.had_separate_points() {
        (MAX_TEXT * 3 + 3) * MAX_POINTS
    } else {
        MAX_TEXT
    };
    text_with_limit(value, allow_empty, limit)
}

fn text_with_limit(value: &str, allow_empty: bool, limit: usize) -> Result<(), String> {
    if !allow_empty && value.trim().is_empty() {
        return Err("Enter some text first".into());
    }
    if value.len() > limit {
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
            self.unlocked_steps.contains(&step) && match step {
                Step::Assessment => self.assessment_done,
                Step::Review => self.completed(step).unwrap_or(false),
                _ => self.step(step).ok().and_then(StepData::active_point).is_some_and(|p| p.done),
            }
        }).count()
    }

    // Older workflows kept chats on points. Preserve those as each stage's
    // first conversation without changing any point or accepted decision.
    fn restore_conversations(&mut self) -> bool {
        let mut changed = false;
        for (index, data) in self.steps.iter_mut().enumerate() {
            let has_history = self
                .events
                .iter()
                .any(|event| event.step == Some(data.id) && event.kind == "agentExchange")
                || data.points.iter().any(|point| {
                    !point.discussion.is_empty()
                        || !point.discussion_draft.is_empty()
                        || !point.ai_response.is_empty()
                });
            if data.conversations.is_empty() && has_history {
                let id = format!("legacy-{}-{index}", self.review_id);
                let draft = data
                    .points
                    .iter()
                    .find(|point| Some(&point.id) == self.viewing_point_id.as_ref())
                    .or_else(|| {
                        data.points
                            .iter()
                            .find(|point| !point.discussion_draft.is_empty())
                    })
                    .map(|point| point.discussion_draft.clone())
                    .unwrap_or_default();
                data.conversations.push(Conversation {
                    id: id.clone(),
                    title: format!("{} chat", data.id.label()),
                    created_at: self
                        .events
                        .iter()
                        .find(|event| event.step == Some(data.id))
                        .map(|event| event.at.clone())
                        .unwrap_or_default(),
                    draft,
                });
                data.selected_conversation_id = Some(id);
                changed = true;
            }
            if let Some(first) = data.conversations.first() {
                for event in self
                    .events
                    .iter_mut()
                    .filter(|event| event.step == Some(data.id) && event.kind == "agentExchange")
                {
                    if event.detail.get("conversationId").is_none() {
                        event.detail["conversationId"] = json!(first.id);
                        changed = true;
                    }
                }
            }
        }
        changed
    }

    pub(crate) fn conversation(&self, step: Step, id: &str) -> Result<&Conversation, String> {
        self.step(step)?
            .conversations
            .iter()
            .find(|conversation| conversation.id == id)
            .ok_or_else(|| "Conversation does not belong to this review stage".into())
    }

    fn new_conversation(&mut self, step: Step) -> Result<(), String> {
        self.reachable(step)?;
        let data = self.step_mut(step)?;
        if data.conversations.len() >= 200 {
            return Err("Too many conversations in this stage".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        data.conversations.push(Conversation {
            id: id.clone(),
            title: format!("{} chat {}", step.label(), data.conversations.len() + 1),
            created_at: chrono::Utc::now().to_rfc3339(),
            draft: String::new(),
        });
        data.selected_conversation_id = Some(id);
        Ok(())
    }

    fn step(&self, step: Step) -> Result<&StepData, String> {
        self.steps
            .iter()
            .find(|s| s.id == step)
            .ok_or_else(|| "Missing review step".into())
    }

    fn step_mut(&mut self, step: Step) -> Result<&mut StepData, String> {
        self.steps
            .iter_mut()
            .find(|s| s.id == step)
            .ok_or_else(|| "Missing review step".into())
    }

    pub(crate) fn find_point(&self, id: &str) -> Result<(Step, &Point), String> {
        self.steps
            .iter()
            .find_map(|s| s.points.iter().find(|p| p.id == id).map(|p| (s.id, p)))
            .ok_or_else(|| "Review point was not found".into())
    }

    fn point_mut(&mut self, id: &str) -> Result<&mut Point, String> {
        let step = self.find_point(id)?.0;
        self.reachable(step)?;
        self.step_mut(step)?
            .points
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "Review point was not found".into())
    }

    pub(crate) fn reachable(&self, step: Step) -> Result<(), String> {
        if !self.unlocked_steps.contains(&step) {
            let prerequisites = guidance::stage(step)
                .requires
                .iter()
                .map(|required| required.label())
                .collect::<Vec<_>>()
                .join(" and ");
            return Err(format!("Finish {prerequisites} first"));
        }
        Ok(())
    }

    fn event(
        &mut self,
        actor: Speaker,
        kind: &str,
        step: Option<Step>,
        point_id: Option<String>,
        detail: Value,
    ) {
        self.events.push(Event {
            id: uuid::Uuid::new_v4().to_string(),
            at: chrono::Utc::now().to_rfc3339(),
            actor,
            kind: kind.into(),
            step,
            point_id,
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

    fn merge_stage_points(&mut self) -> bool {
        let mut changed = false;
        for stage in self
            .steps
            .iter_mut()
            .filter(|stage| stage.id.had_separate_points())
        {
            let mut listed = stage
                .points
                .iter()
                .enumerate()
                .filter(|(_, point)| point.status.listed());
            let Some((first, _)) = listed.next() else {
                continue;
            };
            if listed.next().is_some() {
                let mut merged = stage.points.remove(first);
                let mut wording = Vec::new();
                let mut done = true;
                let mut include = |point: &Point| {
                    let value = point.final_text.as_deref().unwrap_or_else(|| {
                        if point.proposed_by == Speaker::Assistant {
                            point
                                .proposed_text
                                .as_deref()
                                .unwrap_or(&point.original_text)
                        } else {
                            &point.original_text
                        }
                    });
                    wording.push(format!("- {}", value.replace('\n', "\n  ")));
                    done &= point.status.resolved();
                };
                include(&merged);
                merged.preserve_legacy_submission();
                stage.points.retain_mut(|point| {
                    if !point.status.listed() {
                        return true;
                    }
                    include(point);
                    point.preserve_legacy_submission();
                    if merged.submitted_text.is_none() {
                        merged.submitted_text = point.submitted_text.take();
                    }
                    merged.discussion.append(&mut point.discussion);
                    false
                });
                merged.original_text = wording.join("\n");
                merged.proposed_by = Speaker::Human;
                merged.proposed_text = None;
                merged.ai_response.clear();
                merged.done = false;
                merged.final_text = done.then(|| merged.original_text.clone());
                merged.status = if done {
                    Status::KeptOriginal
                } else {
                    Status::Drafting
                };
                if self.viewing_step == stage.id {
                    self.viewing_point_id = Some(merged.id.clone());
                }
                stage.points.insert(first, merged);
                if let Some(outputs) = &mut self.outputs {
                    outputs.stale = true;
                }
                changed = true;
            }
        }
        changed
    }

    fn validate(&self, allow_legacy_points: bool) -> Result<(), String> {
        let mut conversation_ids = HashSet::new();
        for data in &self.steps {
            if data.conversations.len() > 200 {
                return Err("Too many conversations".into());
            }
            for conversation in &data.conversations {
                if conversation.id.is_empty() || !conversation_ids.insert(&conversation.id) {
                    return Err("Invalid conversation ID".into());
                }
                text(&conversation.title, false)?;
                text(&conversation.draft, true)?;
            }
            if let Some(id) = &data.selected_conversation_id {
                self.conversation(data.id, id)?;
            }
        }

        let summary = self.step(Step::Summary)?.active_point();
        if (self.summary.phase == SummaryPhase::Writing
            && self.summary.view != SummaryView::Writing)
            || (self.summary.phase != SummaryPhase::Writing
                && summary
                    .and_then(|point| point.submitted_text.as_ref())
                    .is_none())
            || ((self.summary.phase == SummaryPhase::Completed)
                != summary.is_some_and(|point| point.done))
        {
            return Err("Invalid saved summary progress".into());
        }
        if self.steps.iter().map(|s| s.id).collect::<Vec<_>>() != Step::ALL {
            return Err("Invalid saved review steps".into());
        }
        if !self.unlocked_steps.contains(&Step::Summary)
            || self.unlocked_steps.iter().collect::<HashSet<_>>().len() != self.unlocked_steps.len()
        {
            return Err("Invalid saved unlocked review steps".into());
        }
        dimensions_valid(&self.dimensions)?;
        self.scores_valid(&self.assessment)?;
        let mut unique = HashSet::new();
        for step in &self.steps {
            if step.points.len() > MAX_POINTS
                || (!(allow_legacy_points && step.id.had_separate_points())
                    && step
                        .points
                        .iter()
                        .filter(|point| point.status.listed())
                        .count()
                        > 1)
                || (step.id >= Step::Assessment && !step.points.is_empty())
                || (!self.unlocked_steps.contains(&step.id)
                    && (!step.points.is_empty() || !step.conversations.is_empty()))
            {
                return Err("Invalid saved step state".into());
            }
            for point in &step.points {
                uuid::Uuid::parse_str(&point.id).map_err(|_| "Invalid point ID")?;
                if !unique.insert(&point.id) || point.proposed_by == Speaker::System {
                    return Err("Invalid saved point identity".into());
                }
                stage_text(
                    step.id,
                    &point.original_text,
                    point.proposed_by == Speaker::Assistant,
                )?;
                text(&point.ai_response, true)?;
                text(&point.discussion_draft, true)?;
                if let Some(value) = &point.submitted_text {
                    stage_text(step.id, value, false)?;
                }
                if let Some(value) = &point.proposed_text {
                    text(value, false)?;
                }
                if let Some(value) = &point.final_text {
                    stage_text(step.id, value, false)?;
                }
                if point.status.included() != point.final_text.is_some()
                    || (point.done && !point.status.included())
                {
                    return Err("Saved point resolution is missing its final text".into());
                }
                if matches!(point.status, Status::KeptOriginal | Status::AutoApproved)
                    && (point.proposed_by != Speaker::Human
                        || point.final_text.as_deref() != Some(point.original_text.as_str()))
                {
                    return Err("Saved original resolution does not preserve the human text".into());
                }
                for message in &point.discussion {
                    stage_text(step.id, &message.text, false)?;
                    if message.role == Speaker::System {
                        return Err("Invalid discussion speaker".into());
                    }
                }
            }
        }
        if let Some(id) = &self.viewing_point_id {
            if self.find_point(id)?.0 != self.viewing_step {
                return Err("Saved view points to a different step".into());
            }
        }
        if let Some(outputs) = &self.outputs {
            if outputs.source_revision > self.revision {
                return Err("Invalid output source revision".into());
            }
            text(&outputs.review, true)?;
            // A trace includes all discussion and can legitimately exceed a single entry.
            if outputs.trace.contains('\0') {
                return Err("Invalid deliberation trace".into());
            }
        }
        Ok(())
    }

    fn unlock_steps(&mut self) -> Result<(), String> {
        for step in Step::ALL {
            if self.unlocked_steps.contains(&step) {
                continue;
            }
            let mut ready = true;
            for required in &guidance::stage(step).requires {
                if !self.completed(*required)? {
                    ready = false;
                    break;
                }
            }
            if ready {
                self.unlocked_steps.push(step);
            }
        }
        Ok(())
    }

    fn completed(&self, step: Step) -> Result<bool, String> {
        match step {
            Step::Summary => Ok(self.summary.phase == SummaryPhase::Completed),
            Step::Assessment => Ok(self.dimensions.iter().all(|dimension| {
                self.assessment
                    .iter()
                    .any(|score| score.dimension_id == dimension.id && score.value.is_some())
            })),
            Step::Review => Ok(self.outputs.as_ref().is_some_and(|outputs| !outputs.stale)),
            _ => Ok(self
                .step(step)?
                .active_point()
                .is_some_and(|point| point.done)),
        }
    }

    fn require_generation_ready(&self) -> Result<(), String> {
        if !self.completed(Step::Summary)? {
            return Err("Resolve Summary before generating the review".into());
        }
        for step in &self.steps {
            if step.points.iter().any(|point| !point.status.resolved()) {
                return Err(format!(
                    "Resolve {} before generating the review",
                    step.id.label()
                ));
            }
        }
        if !self.completed(Step::Assessment)? {
            return Err(
                "Enter a human score for every configured assessment dimension before continuing"
                    .into(),
            );
        }
        Ok(())
    }

    fn add_point(&mut self, step: Step, value: String) -> Result<(), String> {
        self.reachable(step)?;
        if step >= Step::Assessment {
            return Err("This step does not accept text".into());
        }
        let data = self.step(step)?;
        if data.points.len() >= MAX_POINTS || data.points.iter().any(|point| point.status.listed())
        {
            return Err("This step cannot accept another point".into());
        }
        text(&value, false)?;
        let id = uuid::Uuid::new_v4().to_string();
        self.step_mut(step)?.points.push(Point {
            id: id.clone(),
            revision: 0,
            done: false,
            original_text: value.clone(),
            submitted_text: None,
            proposed_by: Speaker::Human,
            status: Status::Drafting,
            ai_response: String::new(),
            proposed_text: None,
            final_text: None,
            discussion: vec![],
            discussion_draft: String::new(),
        });
        self.event(
            Speaker::Human,
            "pointAdded",
            Some(step),
            Some(id.clone()),
            json!({"text":value}),
        );
        self.viewing_step = step;
        self.viewing_point_id = Some(id);
        Ok(())
    }

    fn apply(&mut self, action: Action) -> Result<(), String> {
        let mut changes_material = !matches!(
            &action,
            Action::NewConversation { .. }
                | Action::SelectConversation { .. }
                | Action::SetConversationDraft { .. }
                | Action::View { .. }
                | Action::ViewSummary { .. }
                | Action::SetDiscussionDraft { .. }
                | Action::SetAssessmentDone { .. }
                | Action::GenerateOutputs { .. }
                | Action::EditOutputs { .. }
        );
        match action {
            Action::NewConversation { step } => self.new_conversation(step)?,
            Action::SelectConversation {
                step,
                conversation_id,
            } => {
                self.reachable(step)?;
                self.conversation(step, &conversation_id)?;
                self.step_mut(step)?.selected_conversation_id = Some(conversation_id);
            }
            Action::SetConversationDraft {
                step,
                conversation_id,
                text: value,
            } => {
                self.reachable(step)?;
                text(&value, true)?;
                self.conversation(step, &conversation_id)?;
                self.step_mut(step)?
                    .conversations
                    .iter_mut()
                    .find(|conversation| conversation.id == conversation_id)
                    .unwrap()
                    .draft = value;
            }
            Action::RecordExchange {
                step,
                point_id,
                mut detail,
            } => {
                self.reachable(step)?;
                if self.step(step)?.conversations.is_empty() {
                    self.new_conversation(step)?;
                }
                let id = detail
                    .get("conversationId")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
                    .or_else(|| self.step(step).ok()?.selected_conversation_id.clone())
                    .ok_or("Missing conversation")?;
                self.conversation(step, &id)?;
                let fields = detail.as_object_mut().ok_or("Invalid exchange detail")?;
                fields.remove("system");
                fields.remove("context");
                fields.insert("conversationId".into(), json!(id));
                self.event(
                    Speaker::Assistant,
                    "agentExchange",
                    Some(step),
                    point_id,
                    detail,
                );
            }
            Action::ViewSummary { view } => {
                if view == SummaryView::Discussion && self.summary.phase == SummaryPhase::Writing {
                    return Err("Check your summary before opening its discussion".into());
                }
                self.summary.view = view;
                self.viewing_step = Step::Summary;
                self.viewing_point_id = self
                    .step(Step::Summary)?
                    .active_point()
                    .map(|point| point.id.clone());
            }
            Action::View { step } => {
                if self.unlocked_steps.contains(&step)
                    && step != Step::Summary
                    && self.step(step)?.conversations.is_empty()
                {
                    self.new_conversation(step)?;
                }
                self.viewing_step = step;
                self.viewing_point_id = self
                    .step(step)?
                    .active_point()
                    .map(|point| point.id.clone());
            }
            Action::AddPoint { step, text } => self.add_point(step, text)?,
            Action::EditPoint {
                point_id,
                text: value,
            } => {
                let step = self.find_point(&point_id)?.0;
                stage_text(step, &value, true)?;
                let clear = value.trim().is_empty();
                if step == Step::Summary {
                    if clear {
                        self.summary.phase = SummaryPhase::Writing;
                        self.summary.view = SummaryView::Writing;
                    } else if self.summary.phase == SummaryPhase::Completed {
                        self.summary.phase = SummaryPhase::Discussion;
                    }
                }
                let point = self.point_mut(&point_id)?;
                point.preserve_legacy_submission();
                // Editing an AI proposal is a human-authored position from this moment.
                let previous = point.original_text.clone();
                point.done = false;
                point.status = if clear {
                    Status::Discarded
                } else {
                    point.original_text = value.clone();
                    point.proposed_by = Speaker::Human;
                    Status::Drafting
                };
                point.final_text = None;
                point.proposed_text = None;
                point.ai_response.clear();
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                if clear && self.viewing_point_id.as_ref() == Some(&point_id) {
                    self.viewing_point_id = None;
                }
                self.event(
                    Speaker::Human,
                    "pointEdited",
                    Some(step),
                    Some(point_id),
                    json!({"before":previous,"after":value}),
                );
            }
            Action::SetStageDone { point_id, done } => {
                let (step, point) = self.find_point(&point_id)?;
                let resolved = point.status.included();
                if !point.status.listed() || (!resolved && point.proposed_text.is_some()) {
                    return Err("Settle the suggested wording first".into());
                }
                changes_material = done && !resolved;
                if changes_material {
                    if step == Step::Summary && self.step(step)?.conversations.is_empty() {
                        self.new_conversation(step)?;
                    }
                    self.apply(Action::SubmitPoint {
                        point_id: point_id.clone(),
                    })?;
                    let point = self.point_mut(&point_id)?;
                    point.status = Status::KeptOriginal;
                    point.final_text = Some(point.original_text.clone());
                    point.revision = point
                        .revision
                        .checked_add(1)
                        .ok_or("Point revision overflow")?;
                }
                self.point_mut(&point_id)?.done = done;
                if step == Step::Summary {
                    self.summary.phase = if done {
                        SummaryPhase::Completed
                    } else {
                        SummaryPhase::Discussion
                    };
                }
                self.event(
                    Speaker::Human,
                    "stageDoneChanged",
                    Some(step),
                    Some(point_id),
                    json!({"done":done}),
                );
            }
            Action::SubmitPoint { point_id } => {
                let step = self.find_point(&point_id)?.0;
                if step == Step::Summary {
                    if self.summary.phase == SummaryPhase::Writing {
                        self.summary.phase = SummaryPhase::Discussion;
                    }
                    self.summary.view = SummaryView::Discussion;
                }
                let point = self.point_mut(&point_id)?;
                if point.proposed_by != Speaker::Human {
                    return Err("Only a human-authored point can be submitted".into());
                }
                stage_text(step, &point.original_text, false)?;
                point.preserve_legacy_submission();
                if point.submitted_text.as_deref() == Some(point.original_text.as_str()) {
                    return Ok(());
                }
                let value = point.original_text.clone();
                point.discussion.push(Message {
                    id: uuid::Uuid::new_v4().to_string(),
                    at: chrono::Utc::now().to_rfc3339(),
                    role: Speaker::Human,
                    text: value.clone(),
                });
                point.submitted_text = Some(value.clone());
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                self.event(
                    Speaker::Human,
                    "pointSubmitted",
                    Some(step),
                    Some(point_id),
                    json!({"text":value}),
                );
            }
            Action::SetDiscussionDraft {
                point_id,
                text: value,
            } => {
                text(&value, true)?;
                self.point_mut(&point_id)?.discussion_draft = value;
            }
            Action::Discuss {
                point_id,
                text: value,
            } => {
                text(&value, false)?;
                let step = self.find_point(&point_id)?.0;
                if step == Step::Summary {
                    if self.summary.phase == SummaryPhase::Writing {
                        return Err("Check your summary before discussing it".into());
                    }
                    self.summary.phase = SummaryPhase::Discussion;
                    self.summary.view = SummaryView::Discussion;
                }
                let point = self.point_mut(&point_id)?;
                point.discussion_draft.clear();
                point.discussion.push(Message {
                    id: uuid::Uuid::new_v4().to_string(),
                    at: chrono::Utc::now().to_rfc3339(),
                    role: Speaker::Human,
                    text: value.clone(),
                });
                point.status = Status::Discussing;
                point.done = false;
                point.final_text = None;
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                self.event(
                    Speaker::Human,
                    "discussionAdded",
                    Some(step),
                    Some(point_id),
                    json!({"text":value}),
                );
            }
            Action::ResolvePoint {
                point_id,
                resolution,
                final_text,
            } => {
                let (step, point) = self.find_point(&point_id)?;
                if step == Step::Summary
                    && (self.summary.phase == SummaryPhase::Writing
                        || !point.checked_by_assistant())
                {
                    return Err("Check your summary before choosing its wording".into());
                }
                let point = self.point_mut(&point_id)?;
                let (status, selected) = match resolution {
                    Resolution::Accepted => {
                        let selected = final_text
                            .or_else(|| point.proposed_text.clone())
                            .ok_or("There is no proposed text to accept")?;
                        text(&selected, false)?;
                        (Status::Accepted, Some(selected))
                    }
                    Resolution::KeptOriginal => {
                        if point.proposed_by != Speaker::Human {
                            return Err(
                                "An AI proposal has no human original; accept or skip it".into()
                            );
                        }
                        if final_text.is_some() {
                            return Err("Keep Original must preserve the original text".into());
                        }
                        (Status::KeptOriginal, Some(point.original_text.clone()))
                    }
                    Resolution::Skipped => {
                        if final_text.is_some() {
                            return Err("Excluded points cannot have final text".into());
                        }
                        if step == Step::Summary {
                            return Err("The summary cannot be skipped".into());
                        }
                        (Status::Skipped, None)
                    }
                };
                point.status = status;
                point.done = false;
                point.final_text = selected.clone();
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                if status == Status::Skipped && self.viewing_point_id.as_ref() == Some(&point_id) {
                    self.viewing_point_id = None;
                }
                self.event(
                    Speaker::Human,
                    "pointResolved",
                    Some(step),
                    Some(point_id),
                    json!({"resolution":status,"finalText":selected}),
                );
            }
            Action::RecordAgentResult {
                point_id,
                point_revision,
                response,
                proposed_text,
                verdict,
            } => {
                text(&response, false)?;
                if let Some(value) = &proposed_text {
                    text(value, false)?;
                }
                let (step, current) = self.find_point(&point_id)?;
                if current.revision != point_revision {
                    return Err("The point changed while the assistant was responding; its result was not applied".into());
                }
                if matches!(verdict, Verdict::NoChanges)
                    && (proposed_text.is_some()
                        || current.proposed_by != Speaker::Human)
                {
                    return Err(
                        "A noChanges result requires a human point and cannot include proposed edits or citations"
                            .into(),
                    );
                }
                let point = self.point_mut(&point_id)?;
                point.ai_response = response.clone();
                point.proposed_text = proposed_text.clone();
                point.discussion.push(Message {
                    id: uuid::Uuid::new_v4().to_string(),
                    at: chrono::Utc::now().to_rfc3339(),
                    role: Speaker::Assistant,
                    text: response.clone(),
                });
                point.status = Status::AiResponded;
                point.done = false;
                point.final_text = None;
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                self.event(Speaker::Assistant, "agentResult", Some(step), Some(point_id),
                    json!({"response":response,"proposedText":proposed_text,"verdict":verdict}));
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
                    None,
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
                    None,
                    json!({"scores":self.assessment}),
                );
            }
            Action::SetAssessmentDone { done } => {
                self.reachable(Step::Assessment)?;
                if !self.completed(Step::Assessment)? {
                    return Err("Score every dimension before setting the assessment status".into());
                }
                self.assessment_done = done;
                self.event(
                    Speaker::Human,
                    "stageDoneChanged",
                    Some(Step::Assessment),
                    None,
                    json!({"done":done}),
                );
            }
            Action::GenerateOutputs { replace_edited } => {
                self.reachable(Step::Review)?;
                self.require_generation_ready()?;
                if self.outputs.as_ref().is_some_and(|o| o.edited) && !replace_edited {
                    return Err("The review has manual edits; explicitly choose to replace them before regenerating".into());
                }
                self.event(
                    Speaker::Human,
                    "outputsGenerated",
                    Some(Step::Review),
                    None,
                    json!({"replacesEdited":replace_edited}),
                );
                let review = self.render_review()?;
                text(&review, false)?;
                self.outputs = Some(Outputs {
                    review,
                    trace: self.render_trace(),
                    source_revision: self
                        .revision
                        .checked_add(1)
                        .ok_or("Workflow revision overflow")?,
                    stale: false,
                    edited: false,
                });
            }
            Action::EditOutputs { review, trace } => {
                self.reachable(Step::Review)?;
                text(&review, true)?;
                // Generated traces can be large; preserve them while editing the draft.
                if trace.len() > 10_000_000 || trace.contains('\0') {
                    return Err("Deliberation trace is too long or invalid".into());
                }
                let output = self
                    .outputs
                    .as_mut()
                    .ok_or("Generate the review before editing it")?;
                output.review = review;
                output.trace = trace;
                output.edited = true;
                self.event(
                    Speaker::Human,
                    "outputsEdited",
                    Some(Step::Review),
                    None,
                    json!({}),
                );
            }
        }
        if changes_material {
            if let Some(output) = &mut self.outputs {
                output.stale = true;
            }
        }
        Ok(())
    }

    fn render_review(&self) -> Result<String, String> {
        let mut sections = Vec::new();
        for step in Step::ALL.into_iter().take_while(|s| *s < Step::Assessment) {
            let content = self
                .step(step)?
                .points
                .iter()
                .filter(|point| point.status.included())
                .find_map(|point| point.final_text.as_deref())
                .unwrap_or("None provided.");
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
                let index = ((score.value? - dimension.min) / dimension.step).round();
                let value = dimension.value_at(index);
                let highest = dimension.value_at(dimension.last_index());
                Some(format!(
                    "- {}: {value} / {highest}{}",
                    dimension.label,
                    if score.rationale.is_empty() {
                        String::new()
                    } else {
                        format!(" — {}", score.rationale.replace('\n', "\n  "))
                    }
                ))
            })
            .collect::<Vec<_>>()
            .join("\n");
        format!("## {}\n\n{scores}", Step::Assessment.label())
    }

    fn render_trace(&self) -> String {
        // Synthesis is deterministic: no agent may invent a concession, change
        // a retained disagreement, or add unrecorded decision provenance.
        let mut out = format!(
            "# Deliberation trace\n\nReview: {}\n\nPaper: {}\n",
            self.review_id, self.main_pdf
        );
        for data in self.steps.iter().filter(|s| s.id < Step::Assessment) {
            out.push_str(&format!("\n## {}\n", data.id.label()));
            for (i, point) in data.points.iter().enumerate() {
                out.push_str(&format!(
                    "\n### Point {}\n\nOrigin: {:?}\n\nResolution: {:?}\n",
                    i + 1,
                    point.proposed_by,
                    point.status
                ));
                if !point.original_text.is_empty() {
                    out.push_str(&format!(
                        "\nHuman original:\n\n{}\n",
                        quote(&point.original_text)
                    ));
                }
                if let Some(proposed) = &point.proposed_text {
                    out.push_str(&format!("\nProposed text:\n\n{}\n", quote(proposed)));
                }
                for message in &point.discussion {
                    out.push_str(&format!(
                        "\n{:?} ({}):\n\n{}\n",
                        message.role,
                        message.at,
                        quote(&message.text)
                    ));

                }
                if let Some(final_text) = &point.final_text {
                    out.push_str(&format!("\nFinal text:\n\n{}\n", quote(final_text)));
                }
            }
        }
        out.push_str(&format!("\n{}\n\n## Recorded events\n", self.render_assessment()));
        for event in &self.events {
            let detail = match event.detail.as_object() {
                Some(fields) => {
                    let visible = fields
                        .iter()
                        .filter(|(key, _)| !matches!(key.as_str(), "system" | "context" | "sources" | "sourceOrigin"))
                        .collect::<std::collections::BTreeMap<_, _>>();
                    serde_json::to_string(&visible).expect("event detail contains JSON values")
                }
                None => event.detail.to_string(),
            };
            out.push_str(&format!(
                "\n- {} · {:?} · {}{}\n\n{}\n",
                event.at,
                event.actor,
                event.kind,
                event
                    .point_id
                    .as_ref()
                    .map(|id| format!(" · {id}"))
                    .unwrap_or_default(),
                quote(&detail)
            ));
        }
        let mut seen = HashSet::new();
        let mut heading = false;
        for event in self.events.iter().filter(|event| event.kind == "agentExchange") {
            let Ok(sources) = serde_json::from_value::<Vec<ExchangeSource>>(event.detail["sources"].clone()) else {
                continue;
            };
            for source in sources {
                if !seen.insert((source.file.clone(), source.page, source.quote.split_whitespace().collect::<Vec<_>>().join(" "), source.document_revision.clone())) {
                    continue;
                }
                if !heading {
                    out.push_str("\n## PDF evidence\n");
                    heading = true;
                }
                out.push_str(&format!(
                    "\n### {}\n\nFile: {} · Page: {}\n\nDocument SHA1: {}\n\nOrigin: Assistant\n\n{}\n",
                    source.id, source.file, source.page, source.document_revision, quote(&source.quote)
                ));
            }
        }
        out
    }
}

fn quote(value: &str) -> String {
    value
        .lines()
        .map(|line| format!("> {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn fixture() -> (tempfile::TempDir, ServiceContext) {
        let temp = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let root = temp.path().join("reviewer").join("reviews").join(&id);
        fs::create_dir_all(&root).unwrap();
        fs::write(
            root.join("review.json"),
            serde_json::to_vec(&json!({
                "version":1,"id":id,"reviewerProjectId":uuid::Uuid::new_v4().to_string(),
                "revision":1,"mainPdf":"paper.pdf"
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

    #[test]
    fn trace_omits_the_saved_system_and_paper_from_legacy_exchanges() {
        let (_temp, app) = fixture();
        let (path, mut workflow) = load_saved(&app).unwrap();
        workflow.event(
            Speaker::Assistant,
            "agentExchange",
            Some(Step::Summary),
            None,
            json!({"task":"A recorded question", "response":"A recorded response",
                "system":"OLD SYSTEM INSTRUCTIONS", "context":{"paperPages":["OLD PAPER COPY"]}}),
        );
        save(&path, &workflow).unwrap();
        let workflow = load(&app).unwrap();
        let trace = workflow.render_trace();
        assert!(trace.contains("A recorded question"));
        assert!(trace.contains("A recorded response"));
        for private in [
            "\"system\"",
            "\"context\"",
            "OLD SYSTEM INSTRUCTIONS",
            "OLD PAPER COPY",
        ] {
            assert!(!trace.contains(private));
        }
        assert_eq!(
            workflow.events.last().unwrap().detail["context"]["paperPages"][0],
            "OLD PAPER COPY"
        );
    }

    fn add(app: &ServiceContext, state: &mut Workflow, step: Step, value: &str) -> String {
        apply(
            app,
            state,
            Action::AddPoint {
                step,
                text: value.into(),
            },
        );
        state.viewing_point_id.clone().unwrap()
    }

    fn keep(app: &ServiceContext, state: &mut Workflow, id: &str) {
        let (step, point) = state.find_point(id).unwrap();
        if step == Step::Summary {
            let checked = point.checked_by_assistant();
            apply(
                app,
                state,
                Action::SubmitPoint {
                    point_id: id.into(),
                },
            );
            if !checked {
                let action = result_action(
                    state,
                    id,
                    "The summary captures the goal.",
                    None,
                    Verdict::Answer,
                );
                apply(app, state, action);
            }
        }
        apply(
            app,
            state,
            Action::ResolvePoint {
                point_id: id.into(),
                resolution: Resolution::KeptOriginal,
                final_text: None,
            },
        );
        apply(
            app,
            state,
            Action::SetStageDone {
                point_id: id.into(),
                done: true,
            },
        );
    }

    #[test]
    fn strong_points_accepts_only_one_listed_point() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let summary = add(&app, &mut state, Step::Summary, "Summary.");
        keep(&app, &mut state, &summary);
        let first = add(&app, &mut state, Step::StrongPoints, "First strength.");
        assert!(update(
            &app,
            state.revision,
            Action::AddPoint {
                step: Step::StrongPoints,
                text: "Second strength.".into()
            },
        )
        .unwrap_err()
        .contains("cannot accept another point"));
        let loaded = load(&app).unwrap();
        assert_eq!(loaded.step(Step::StrongPoints).unwrap().points.len(), 1);
        assert_eq!(loaded.viewing_point_id.as_deref(), Some(first.as_str()));
    }

    #[test]
    fn conversations_preserve_decisions_and_isolate_stage_selection_and_drafts() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let point_id = add(&app, &mut state, Step::Summary, "Durable summary.");
        keep(&app, &mut state, &point_id);
        let before = serde_json::to_value(state.find_point(&point_id).unwrap().1).unwrap();
        let first = state.steps[0].selected_conversation_id.clone().unwrap();
        apply(
            &app,
            &mut state,
            Action::SetConversationDraft {
                step: Step::Summary,
                conversation_id: first.clone(),
                text: "Draft in first chat".into(),
            },
        );
        apply(
            &app,
            &mut state,
            Action::NewConversation {
                step: Step::Summary,
            },
        );
        let second = state.steps[0].selected_conversation_id.clone().unwrap();
        assert_ne!(first, second);
        assert!(state
            .conversation(Step::Summary, &second)
            .unwrap()
            .draft
            .is_empty());
        assert_eq!(
            serde_json::to_value(state.find_point(&point_id).unwrap().1).unwrap(),
            before
        );
        apply(
            &app,
            &mut state,
            Action::SelectConversation {
                step: Step::Summary,
                conversation_id: first.clone(),
            },
        );
        assert_eq!(
            load(&app)
                .unwrap()
                .conversation(Step::Summary, &first)
                .unwrap()
                .draft,
            "Draft in first chat"
        );
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::StrongPoints,
            },
        );
        let strong = state
            .step(Step::StrongPoints)
            .unwrap()
            .selected_conversation_id
            .clone()
            .unwrap();
        assert_ne!(first, strong);
        assert!(update(
            &app,
            state.revision,
            Action::SelectConversation {
                step: Step::StrongPoints,
                conversation_id: first.clone()
            }
        )
        .is_err());
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::Summary,
            },
        );
        assert_eq!(
            state.steps[0].selected_conversation_id.as_deref(),
            Some(first.as_str())
        );
        assert_eq!(
            serde_json::to_value(state.find_point(&point_id).unwrap().1).unwrap(),
            before
        );
    }

    #[test]
    fn legacy_chats_are_preserved_once_on_reload() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let point_id = add(&app, &mut state, Step::Summary, "Existing summary.");
        keep(&app, &mut state, &point_id);
        state.steps[0].conversations.clear();
        state.steps[0].selected_conversation_id = None;
        state.steps[0].points[0].discussion_draft = "Unsent legacy draft".into();
        let before = serde_json::to_value(&state.steps[0].points).unwrap();
        let (path, _) = storage(&app).unwrap();
        save(&path, &state).unwrap();
        let restored = load(&app).unwrap();
        assert_eq!(restored.steps[0].conversations.len(), 1);
        assert_eq!(
            restored.steps[0].conversations[0].draft,
            "Unsent legacy draft"
        );
        assert_eq!(
            serde_json::to_value(&restored.steps[0].points).unwrap(),
            before
        );
        assert_eq!(
            serde_json::to_value(load(&app).unwrap()).unwrap(),
            serde_json::to_value(restored).unwrap()
        );
    }

    #[test]
    fn summary_unlocks_every_stage_when_marked_done_and_preserves_access_when_reopened() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        assert_eq!(state.summary.phase, SummaryPhase::Writing);
        assert_eq!(state.unlocked_steps, [Step::Summary]);
        for step in Step::ALL.into_iter().skip(1) {
            apply(&app, &mut state, Action::View { step });
            assert_eq!(load(&app).unwrap().viewing_step, step);
            assert_eq!(state.viewing_point_id, None);
            assert!(state.step(step).unwrap().conversations.is_empty());
            assert!(update(
                &app,
                state.revision,
                Action::AddPoint {
                    step,
                    text: "Locked".into()
                }
            )
            .is_err());
            assert!(update(&app, state.revision, Action::NewConversation { step }).is_err());
        }
        assert!(update(
            &app,
            state.revision,
            Action::ViewSummary {
                view: SummaryView::Discussion
            }
        )
        .is_err());
        let id = add(&app, &mut state, Step::Summary, "Human summary.");
        assert_eq!(state.summary.phase, SummaryPhase::Writing);
        apply(
            &app,
            &mut state,
            Action::SubmitPoint {
                point_id: id.clone(),
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Discussion);
        assert!(update(
            &app,
            state.revision,
            Action::ResolvePoint {
                point_id: id.clone(),
                resolution: Resolution::KeptOriginal,
                final_text: None,
            }
        )
        .is_err());
        let revision = state.find_point(&id).unwrap().1.revision;
        apply(
            &app,
            &mut state,
            Action::RecordAgentResult {
                point_id: id.clone(),
                point_revision: revision,
                response: "Clarify the contribution.".into(),
                proposed_text: Some("Refined summary.".into()),
                verdict: Verdict::ChangesSuggested,
            },
        );
        assert_eq!(state.unlocked_steps, [Step::Summary]);
        apply(
            &app,
            &mut state,
            Action::ResolvePoint {
                point_id: id.clone(),
                resolution: Resolution::Accepted,
                final_text: None,
            },
        );
        assert!(!state.find_point(&id).unwrap().1.done);
        assert_eq!(state.unlocked_steps, [Step::Summary]);
        apply(
            &app,
            &mut state,
            Action::SetStageDone {
                point_id: id.clone(),
                done: true,
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert_eq!(state.unlocked_steps, Step::ALL);
        assert_eq!(state.viewing_step, Step::Summary);
        assert_eq!(state.viewing_point_id.as_deref(), Some(id.as_str()));
        apply(
            &app,
            &mut state,
            Action::ViewSummary {
                view: SummaryView::Writing,
            },
        );
        state = load(&app).unwrap();
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert_eq!(state.summary.view, SummaryView::Writing);
        assert_eq!(
            state.find_point(&id).unwrap().1.final_text.as_deref(),
            Some("Refined summary.")
        );
        let (path, _) = storage(&app).unwrap();
        let disk: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(disk["summary"]["phase"], "completed");
        apply(
            &app,
            &mut state,
            Action::ViewSummary {
                view: SummaryView::Writing,
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id.clone(),
                text: "A later correction.".into(),
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Discussion);
        assert!(state.require_generation_ready().is_err());
        state = load(&app).unwrap();
        assert_eq!(state.unlocked_steps, Step::ALL);
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::WeakPoints,
            },
        );
        assert_eq!(state.viewing_step, Step::WeakPoints);
        keep(&app, &mut state, &id);
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert_eq!(state.viewing_step, Step::WeakPoints);
    }

    #[test]
    fn summary_can_be_marked_done_without_assistance_reopened_and_cleared() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Human summary.");
        let mark = |done| Action::SetStageDone {
            point_id: id.clone(),
            done,
        };
        apply(&app, &mut state, mark(true));
        assert_eq!(state.unlocked_steps, Step::ALL);
        let done = load(&app).unwrap();
        let point = done.find_point(&id).unwrap().1;
        assert!(point.done);
        assert!(!point.checked_by_assistant());
        assert!(!done.steps[0].conversations[0].id.starts_with("legacy-"));
        apply(&app, &mut state, mark(false));
        let point = state.find_point(&id).unwrap().1;
        assert!(!point.done);
        assert_eq!(point.final_text.as_deref(), Some("Human summary."));
        apply(&app, &mut state, mark(true));
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id.clone(),
                text: String::new(),
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Writing);
        assert_eq!(state.viewing_point_id, None);
        assert_eq!(state.unlocked_steps, Step::ALL);
        let point = state.find_point(&id).unwrap().1;
        assert!(!point.done);
        assert_eq!(point.status, Status::Discarded);
        let replacement = add(&app, &mut state, Step::Summary, "Replacement.");
        apply(
            &app,
            &mut state,
            Action::SetStageDone {
                point_id: replacement,
                done: true,
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
    }

    #[test]
    fn explicit_submission_preserves_history_and_deduplicates_retries() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Unsent draft.");
        assert!(state.find_point(&id).unwrap().1.discussion.is_empty());
        assert!(state.find_point(&id).unwrap().1.submitted_text.is_none());
        apply(
            &app,
            &mut state,
            Action::SubmitPoint {
                point_id: id.clone(),
            },
        );
        let revision = state.find_point(&id).unwrap().1.revision;
        apply(
            &app,
            &mut state,
            Action::SubmitPoint {
                point_id: id.clone(),
            },
        );
        assert_eq!(state.find_point(&id).unwrap().1.revision, revision);
        assert_eq!(state.find_point(&id).unwrap().1.discussion.len(), 1);
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id.clone(),
                text: "Revised position.".into(),
            },
        );
        let point = state.find_point(&id).unwrap().1;
        assert_eq!(point.submitted_text.as_deref(), Some("Unsent draft."));
        assert_eq!(point.discussion[0].text, "Unsent draft.");
        apply(
            &app,
            &mut state,
            Action::SubmitPoint {
                point_id: id.clone(),
            },
        );
        let reopened = load(&app).unwrap();
        let point = reopened.find_point(&id).unwrap().1;
        assert_eq!(point.submitted_text.as_deref(), Some("Revised position."));
        assert_eq!(
            point
                .discussion
                .iter()
                .map(|message| message.text.as_str())
                .collect::<Vec<_>>(),
            vec!["Unsent draft.", "Revised position."]
        );
    }

    #[test]
    fn editing_legacy_point_preserves_its_initial_human_message() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Legacy original.");
        let action = result_action(
            &state,
            &id,
            "A qualification.",
            Some("Qualified text."),
            Verdict::ChangesSuggested,
        );
        apply(&app, &mut state, action);
        let (path, _) = storage(&app).unwrap();
        let mut json: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        json["steps"][0]["points"][0]
            .as_object_mut()
            .unwrap()
            .remove("submittedText");
        fs::write(&path, serde_json::to_vec(&json).unwrap()).unwrap();
        state = load(&app).unwrap();
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id.clone(),
                text: "New draft.".into(),
            },
        );
        let point = state.find_point(&id).unwrap().1;
        assert_eq!(point.submitted_text.as_deref(), Some("Legacy original."));
        assert_eq!(point.discussion[0].role, Speaker::Human);
        assert_eq!(point.discussion[0].text, "Legacy original.");
        assert_eq!(point.discussion[1].text, "A qualification.");
        assert_eq!(point.discussion.len(), 2);
    }

    fn result_action(
        state: &Workflow,
        id: &str,
        response: &str,
        proposed: Option<&str>,
        verdict: Verdict,
    ) -> Action {
        Action::RecordAgentResult {
            point_id: id.into(),
            point_revision: state.find_point(id).unwrap().1.revision,
            response: response.into(),
            proposed_text: proposed.map(String::from),
            verdict,
        }
    }

    fn assessment_stage(app: &ServiceContext) -> Workflow {
        let mut state = load(app).unwrap();
        let id = add(app, &mut state, Step::Summary, "Original human summary.");
        keep(app, &mut state, &id);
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
        assert_eq!(first.unlocked_steps, [Step::Summary]);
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
    fn legacy_navigation_keeps_reached_stages_and_ignores_skipped_flags() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Checked summary.");
        keep(&app, &mut state, &id);
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id,
                text: "Open again.".into(),
            },
        );
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::WeakPoints,
            },
        );

        let (path, _) = storage(&app).unwrap();
        let mut disk: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        disk.as_object_mut().unwrap().remove("unlockedSteps");
        disk["currentStep"] = json!("weakPoints");
        for step in disk["steps"].as_array_mut().unwrap() {
            step["skipped"] = json!(step["id"] == "strongPoints");
        }
        fs::write(&path, serde_json::to_vec(&disk).unwrap()).unwrap();

        let restored = load(&app).unwrap();
        assert_eq!(restored.summary.phase, SummaryPhase::Discussion);
        assert_eq!(restored.unlocked_steps, Step::ALL[..3]);
        assert_eq!(restored.viewing_step, Step::WeakPoints);
        assert!(restored.step(Step::StrongPoints).unwrap().points.is_empty());
        assert_eq!(restored.revision, state.revision);
        let rewritten: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert!(rewritten.get("currentStep").is_none());
        assert_eq!(rewritten["unlockedSteps"], json!(Step::ALL[..3]));
        assert!(rewritten["steps"][1].get("skipped").is_none());
    }

    #[test]
    fn generation_allows_empty_optional_stages_and_blocks_unresolved_points() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let generate = || Action::GenerateOutputs {
            replace_edited: false,
        };
        apply(&app, &mut state, generate());
        let output = state.outputs.as_ref().unwrap();
        assert_eq!(output.review.matches("None provided.").count(), 4);
        assert!(!output.trace.contains("skipped this step"));

        let id = add(&app, &mut state, Step::WeakPoints, "Unresolved concern.");
        assert!(update(&app, state.revision, generate())
            .unwrap_err()
            .contains(Step::WeakPoints.label()));
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id,
                text: String::new(),
            },
        );
        apply(&app, &mut state, generate());
        assert_eq!(
            state
                .outputs
                .unwrap()
                .review
                .matches("None provided.")
                .count(),
            4
        );
    }

    #[test]
    fn decisions_determine_outputs_and_trace_retains_disagreement() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let summary = add(&app, &mut state, Step::Summary, "The original summary.");
        let action = result_action(
            &state,
            &summary,
            "I suggest a more expansive claim.",
            Some("An unwanted claim."),
            Verdict::ChangesSuggested,
        );
        apply(&app, &mut state, action);
        keep(&app, &mut state, &summary);

        let strength = add(
            &app,
            &mut state,
            Step::StrongPoints,
            "- A useful method.\n- Clear presentation.",
        );
        let action = result_action(
            &state,
            &strength,
            "Add the supported comparison.",
            Some("A useful method with a supported comparison."),
            Verdict::ChangesSuggested,
        );
        apply(&app, &mut state, action);
        apply(
            &app,
            &mut state,
            Action::Discuss {
                point_id: strength.clone(),
                text: "Keep the claim narrow.".into(),
            },
        );
        apply(
            &app,
            &mut state,
            Action::ResolvePoint {
                point_id: strength,
                resolution: Resolution::Accepted,
                final_text: Some(
                    "- The useful method improves this measured case.\n- Clear presentation."
                        .into(),
                ),
            },
        );
        let excluded = add(&app, &mut state, Step::Questions, "An unaccepted question.");
        apply(
            &app,
            &mut state,
            Action::ResolvePoint {
                point_id: excluded,
                resolution: Resolution::Skipped,
                final_text: None,
            },
        );

        let weak = add(&app, &mut state, Step::WeakPoints, "A discarded concern.");
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: weak,
                text: String::new(),
            },
        );
        apply(
            &app,
            &mut state,
            Action::ConfigureAssessment {
                dimensions: vec![Dimension {
                    id: "confidence".into(),
                    label: "Confidence".into(),
                    min: 1.0,
                    max: 5.0,
                    step: 0.5,
                }],
            },
        );
        apply(
            &app,
            &mut state,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "confidence".into(),
                    value: Some(3.5),
                    rationale: "I checked the experiments.".into(),
                }],
            },
        );
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: false,
            },
        );
        let output = state.outputs.as_ref().unwrap();
        assert!(output.review.contains("The original summary."));
        assert!(output
            .review
            .contains("## Strong Points\n\n- The useful method improves this measured case.\n- Clear presentation.\n\n## Weak Points"));
        assert!(output.review.contains("Confidence: 3.5 / 5"));
        assert!(output.trace.contains("Confidence: 3.5 / 5"));
        for excluded in [
            "An unwanted claim.",
            "An unaccepted question.",
            "A discarded concern.",
        ] {
            assert!(!output.review.contains(excluded));
            assert!(output.trace.contains(excluded));
        }
        assert!(output.trace.contains("KeptOriginal"));
        assert!(output.trace.contains("Keep the claim narrow."));
        assert_eq!(output.source_revision, state.revision);
        assert!(!output.stale);
        assert_eq!(load(&app).unwrap().outputs.unwrap().review, output.review);
    }

    #[test]
    fn revisiting_and_editing_preserves_later_work_but_invalidates_output() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: false,
            },
        );
        let original_output = state.outputs.as_ref().unwrap().review.clone();
        let summary = state.step(Step::Summary).unwrap().points[0].id.clone();
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::Summary,
            },
        );
        assert_eq!(state.unlocked_steps, Step::ALL);
        assert!(!state.outputs.as_ref().unwrap().stale);
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: summary.clone(),
                text: "A corrected summary.".into(),
            },
        );
        assert_eq!(state.unlocked_steps, Step::ALL);
        assert_eq!(state.assessment[0].value, Some(6.0));
        assert!(state.outputs.as_ref().unwrap().stale);
        assert_eq!(state.outputs.as_ref().unwrap().review, original_output);
        assert!(update(
            &app,
            state.revision,
            Action::GenerateOutputs {
                replace_edited: false
            }
        )
        .unwrap_err()
        .contains("Resolve Summary"));
        keep(&app, &mut state, &summary);
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: false,
            },
        );
        assert!(state
            .outputs
            .as_ref()
            .unwrap()
            .review
            .contains("A corrected summary."));
        assert!(state
            .outputs
            .as_ref()
            .unwrap()
            .trace
            .contains("Original human summary."));
        assert!(!state.outputs.as_ref().unwrap().stale);
    }

    #[test]
    fn stale_mutations_and_provider_results_never_replace_newer_work() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Before.");
        let stale_revision = state.revision;
        let late_result = result_action(
            &state,
            &id,
            "Propose old text.",
            Some("Wrong now."),
            Verdict::ChangesSuggested,
        );
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: id.clone(),
                text: "After.".into(),
            },
        );
        let expected = fs::read(storage(&app).unwrap().0).unwrap();
        assert!(update(
            &app,
            stale_revision,
            Action::View {
                step: Step::Summary
            }
        )
        .unwrap_err()
        .contains("reload"));
        assert!(update(&app, state.revision, late_result)
            .unwrap_err()
            .contains("point changed"));
        assert_eq!(fs::read(storage(&app).unwrap().0).unwrap(), expected);
        assert_eq!(
            load(&app).unwrap().find_point(&id).unwrap().1.original_text,
            "After."
        );
    }

    #[test]
    fn no_changes_after_navigation_leaves_summary_open_until_the_human_resolves_it() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(
            &app,
            &mut state,
            Step::Summary,
            "Exact original\nwith newlines.",
        );
        apply(
            &app,
            &mut state,
            Action::SubmitPoint {
                point_id: id.clone(),
            },
        );
        let result = result_action(
            &state,
            &id,
            "This accurately reflects the paper; I have no changes to suggest.",
            None,
            Verdict::NoChanges,
        );
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::Summary,
            },
        );
        apply(&app, &mut state, result);
        assert_eq!(state.summary.phase, SummaryPhase::Discussion);
        assert!(!state.completed(Step::Summary).unwrap());
        assert_eq!(state.unlocked_steps, [Step::Summary]);
        assert_eq!(state.viewing_step, Step::Summary);
        let point = state.find_point(&id).unwrap().1;
        assert_eq!(point.status, Status::AiResponded);
        assert!(!point.status.resolved());
        assert!(point.final_text.is_none());

        apply(
            &app,
            &mut state,
            Action::SetStageDone {
                point_id: id.clone(),
                done: true,
            },
        );
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert_eq!(state.unlocked_steps, Step::ALL);
        let point = state.find_point(&id).unwrap().1;
        assert_eq!(point.status, Status::KeptOriginal);
        assert_eq!(
            point.final_text.as_deref(),
            Some("Exact original\nwith newlines.")
        );
    }

    #[test]
    fn saved_auto_approved_summary_still_loads_as_done() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "An earlier summary.");
        keep(&app, &mut state, &id);

        let (path, _) = storage(&app).unwrap();
        let mut disk: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        disk["steps"][0]["points"][0]["status"] = json!("autoApproved");
        fs::write(&path, serde_json::to_vec(&disk).unwrap()).unwrap();

        let restored = load(&app).unwrap();
        let point = restored.find_point(&id).unwrap().1;
        assert_eq!(point.status, Status::AutoApproved);
        assert!(point.status.resolved());
        assert_eq!(point.final_text.as_deref(), Some("An earlier summary."));
        assert!(restored.completed(Step::Summary).unwrap());
        assert_eq!(restored.unlocked_steps, Step::ALL);
    }

    #[test]
    fn no_changes_requires_nonempty_response_without_proposed_text_or_citations() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Original.");
        for (response, proposed_text) in [
            ("", None),
            ("No changes needed.", Some("Proposed text".into())),
        ] {
            let action = Action::RecordAgentResult {
                point_id: id.clone(),
                point_revision: state.find_point(&id).unwrap().1.revision,
                response: response.into(),
                proposed_text,
                verdict: Verdict::NoChanges,
            };
            assert!(update(&app, state.revision, action).is_err());
        }
        assert_eq!(
            load(&app).unwrap().find_point(&id).unwrap().1.status,
            Status::Drafting
        );
    }

    #[test]
    fn invalid_progress_and_resolution_cannot_skip_human_decisions() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        apply(
            &app,
            &mut state,
            Action::View {
                step: Step::Assessment,
            },
        );
        assert!(update(
            &app,
            state.revision,
            Action::ConfigureAssessment {
                dimensions: default_dimensions()
            }
        )
        .is_err());
        let id = add(&app, &mut state, Step::Summary, "Original.");
        assert!(update(
            &app,
            state.revision,
            Action::ResolvePoint {
                point_id: id.clone(),
                resolution: Resolution::Accepted,
                final_text: None
            }
        )
        .is_err());
        assert!(update(
            &app,
            state.revision,
            Action::ResolvePoint {
                point_id: id.clone(),
                resolution: Resolution::KeptOriginal,
                final_text: Some("replacement".into())
            }
        )
        .is_err());
        keep(&app, &mut state, &id);
        add(
            &app,
            &mut state,
            Step::StrongPoints,
            "An unfinished strength.",
        );
        assert!(update(
            &app,
            state.revision,
            Action::GenerateOutputs {
                replace_edited: false
            }
        )
        .unwrap_err()
        .contains(Step::StrongPoints.label()));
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
        assert!(!restored.completed(Step::Assessment).unwrap());
        assert!(update(
            &app,
            state.revision,
            Action::GenerateOutputs {
                replace_edited: false
            }
        )
        .is_err());
        // Provider results cannot smuggle assessment writes into their schema.
        assert!(serde_json::from_value::<Action>(json!({"type":"recordAgentResult","pointId":"x","pointRevision":0,
            "response":"LGTM","verdict":"noChanges","scores":[{"dimensionId":"overall","value":10}]})).is_err());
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
    fn every_configured_dimension_requires_a_human_score_before_review_generation() {
        let (_temp, app) = fixture();
        let mut state = assessment_stage(&app);
        apply(
            &app,
            &mut state,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "overall".into(),
                    value: Some(7.0),
                    rationale: String::new(),
                }],
            },
        );
        assert!(update(
            &app,
            state.revision,
            Action::GenerateOutputs {
                replace_edited: false
            }
        )
        .unwrap_err()
        .contains("every configured"));
        assert_eq!(load(&app).unwrap().viewing_step, Step::Assessment);
        let scores = state
            .dimensions
            .iter()
            .map(|dimension| Score {
                dimension_id: dimension.id.clone(),
                value: Some(dimension.min),
                rationale: String::new(),
            })
            .collect();
        apply(&app, &mut state, Action::SetAssessment { scores });
        assert!(!state.assessment_done);
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: false,
            },
        );
        apply(&app, &mut state, Action::SetAssessmentDone { done: true });
        assert!(!state.outputs.as_ref().unwrap().stale);
        // Adding a new configured dimension after reaching Review invalidates
        // generation until the human explicitly supplies its value too.
        let mut dimensions = state.dimensions.clone();
        dimensions.push(Dimension {
            id: "reproducibility".into(),
            label: "Reproducibility".into(),
            min: 1.0,
            max: 5.0,
            step: 1.0,
        });
        apply(&app, &mut state, Action::ConfigureAssessment { dimensions });
        assert!(update(
            &app,
            state.revision,
            Action::GenerateOutputs {
                replace_edited: false
            }
        )
        .unwrap_err()
        .contains("every configured"));
    }

    #[test]
    fn manual_output_edits_are_durable_and_regeneration_requires_explicit_replacement() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: false,
            },
        );
        let trace = state.outputs.as_ref().unwrap().trace.clone();
        apply(
            &app,
            &mut state,
            Action::EditOutputs {
                review: "My final edited review.".into(),
                trace,
            },
        );
        assert_eq!(
            load(&app).unwrap().outputs.unwrap().review,
            "My final edited review."
        );
        assert!(update(
            &app,
            state.revision,
            Action::GenerateOutputs {
                replace_edited: false
            }
        )
        .unwrap_err()
        .contains("manual edits"));
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: true,
            },
        );
        assert!(!state.outputs.as_ref().unwrap().edited);
        assert!(state
            .outputs
            .as_ref()
            .unwrap()
            .review
            .contains("Original human summary."));
    }

    #[test]
    fn unsent_discussion_drafts_survive_restart_without_becoming_decisions() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        apply(
            &app,
            &mut state,
            Action::GenerateOutputs {
                replace_edited: false,
            },
        );
        let summary = state.step(Step::Summary).unwrap().points[0].id.clone();
        let point_revision = state.find_point(&summary).unwrap().1.revision;
        let events = state.events.len();
        apply(
            &app,
            &mut state,
            Action::SetDiscussionDraft {
                point_id: summary.clone(),
                text: "An unfinished thought".into(),
            },
        );
        let restored = load(&app).unwrap();
        assert_eq!(
            restored.find_point(&summary).unwrap().1.discussion_draft,
            "An unfinished thought"
        );
        assert_eq!(
            restored.find_point(&summary).unwrap().1.revision,
            point_revision
        );
        assert_eq!(restored.events.len(), events);
        assert!(!restored.outputs.as_ref().unwrap().stale);
        assert!(!restored
            .outputs
            .as_ref()
            .unwrap()
            .trace
            .contains("An unfinished thought"));
        apply(
            &app,
            &mut state,
            Action::Discuss {
                point_id: summary.clone(),
                text: "The message I actually sent".into(),
            },
        );
        let point = state.find_point(&summary).unwrap().1;
        assert!(point.discussion_draft.is_empty());
        assert_eq!(
            point.discussion.last().unwrap().text,
            "The message I actually sent"
        );
        assert!(state.outputs.as_ref().unwrap().stale);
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
                Action::AddPoint {
                    step: Step::Summary,
                    text: "replacement".into()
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
        let binding = app.data_dir.parent().unwrap().join("review.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&binding).unwrap()).unwrap();
        value["mainPdf"] = Value::Null;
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
    fn workflow_follows_the_review_when_its_main_paper_changes() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let point = add(&app, &mut state, Step::Summary, "Saved summary");
        let root = app.data_dir.parent().unwrap();
        let binding = root.join("review.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&binding).unwrap()).unwrap();
        value["mainPdf"] = json!("appendix.pdf");
        value["files"] = json!(["appendix.pdf", "paper.pdf"]);
        fs::write(&binding, serde_json::to_vec(&value).unwrap()).unwrap();
        let reloaded = load(&app).unwrap();
        assert_eq!(reloaded.main_pdf, "appendix.pdf");
        // Earlier work is kept, and following the review is not an edit.
        assert_eq!(reloaded.revision, state.revision);
        assert_eq!(reloaded.find_point(&point).unwrap().1.id, point);
        let saved: Value =
            serde_json::from_slice(&fs::read(root.join("workflow.json")).unwrap()).unwrap();
        assert_eq!(saved["mainPdf"], "appendix.pdf");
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
                        Action::AddPoint {
                            step: Step::Summary,
                            text: value.into(),
                        },
                    )
                })
            })
            .collect();
        let outcomes: Vec<_> = workers.into_iter().map(|w| w.join().unwrap()).collect();
        assert_eq!(outcomes.iter().filter(|r| r.is_ok()).count(), 1);
        let final_state = load(&app).unwrap();
        assert_eq!(final_state.revision, 1);
        assert_eq!(final_state.step(Step::Summary).unwrap().points.len(), 1);
        assert_eq!(final_state.events.len(), 1);
    }
}
