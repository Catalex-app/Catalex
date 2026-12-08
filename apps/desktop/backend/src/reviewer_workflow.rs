//! Durable, human-led review decisions. Provider responses propose text; only
//! explicit human resolutions select the material used in the final review.
use crate::host::ServiceContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::ErrorKind, path::{Path, PathBuf}, sync::Mutex};

mod documents;
mod guidance;
pub(crate) mod project_mirror;
mod trace;

const VERSION: u32 = 1;
const MAX_TEXT: usize = 200_000;
const MAX_POINTS: usize = 200;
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

    pub(crate) fn is_text(self) -> bool {
        matches!(
            self,
            Self::Summary
                | Self::StrongPoints
                | Self::WeakPoints
                | Self::Questions
                | Self::Feedback
                | Self::OtherComments
        )
    }

    fn starts_unlocked(self) -> bool {
        matches!(self, Self::Summary | Self::FreeDiscussion)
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
    fn reviewer_text(&self) -> Option<&str> {
        let original = (self.proposed_by == Speaker::Human).then_some(self.original_text.as_str());
        self.status.listed().then(|| self.final_text.as_deref().or(original)).flatten().filter(|text| !text.trim().is_empty())
    }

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
    fn reviewer_text(&self) -> impl Iterator<Item = &str> {
        self.points.iter().filter_map(Point::reviewer_text)
    }

    fn active_point(&self) -> Option<&Point> {
        self.points.iter().find(|point| point.status.listed() &&
            [Some(point.original_text.as_str()), point.proposed_text.as_deref(), point.final_text.as_deref()]
                .into_iter().flatten().any(|text| !text.trim().is_empty()))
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
    pub viewing_step: Step,
    pub viewing_point_id: Option<String>,
    pub summary: SummaryProgress,
    pub steps: Vec<StepData>,
    pub dimensions: Vec<Dimension>,
    pub assessment: Vec<Score>,
    pub assessment_done: bool,
    pub events: Vec<Event>,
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
        #[serde(default)]
        open_stage: bool,
    },
    SelectConversation {
        step: Step,
        conversation_id: String,
        #[serde(default)]
        open_stage: bool,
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
        #[serde(default)]
        offer_id: Option<String>,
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
    storage_at(root)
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
    binding.main_pdf = binding.files.first().cloned()
        .ok_or("Choose the files to review before starting the review")?;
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
    Step::ALL.into_iter().filter_map(documents::stage_file).any(|name| name == path)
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
        Ok(_) => documents::read(&path, &binding)?,
        Err(e) if e.kind() == ErrorKind::NotFound => (
            Workflow {
                version: VERSION,
                review_id: binding.id.clone(),
                reviewer_project_id: binding.reviewer_project_id.clone(),
                main_pdf: binding.main_pdf.clone(),
                revision: 0,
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
    let upgraded = workflow.restore_conversations();
    let merged = workflow.merge_stage_points();
    workflow.validate(false)?;
    if upgraded || legacy_navigation || merged {
        save(&path, &workflow)?;
    }
    Ok((path, workflow))
}

fn save(path: &std::path::Path, workflow: &Workflow) -> Result<(), String> {
    documents::save(path, workflow)?;
    // The project folder mirrors what was saved, never an unsaved state.
    let round = path.parent().ok_or("Missing review directory")?;
    project_mirror::write_stages(&round.join("project"), workflow)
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
            // Optional stages do not count toward progress.
            self.reachable(step).is_ok() && !guidance::stage(step).optional && match step {
                Step::Assessment => self.assessment_done,
                _ => self.step(step).ok().and_then(StepData::active_point).is_some_and(|p| p.done),
            }
        }).count()
    }

    // Older workflows kept chats on points. Preserve those as each stage's
    // first conversation without changing any point or accepted decision.
    fn restore_conversations(&mut self) -> bool {
        let mut changed = false;
        for (index, data) in self.steps.iter_mut().enumerate().filter(|(_, data)| data.id != Step::FreeDiscussion) {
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
        if step == Step::FreeDiscussion {
            return Err("Free Discussion uses saved chats".into());
        }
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
        if !step.starts_unlocked() && self.step(Step::Summary)?.reviewer_text().next().is_none() {
            return Err("Start Summary first".into());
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
                changed = true;
            }
        }
        changed
    }

    fn validate(&self, allow_legacy_points: bool) -> Result<(), String> {
        let mut conversation_ids = HashSet::new();
        for data in &self.steps {
            if data.id == Step::FreeDiscussion
                && (!data.conversations.is_empty() || data.selected_conversation_id.is_some())
            {
                return Err("Unexpected workflow conversation for Free Discussion".into());
            }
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
                || (!step.id.is_text() && !step.points.is_empty())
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
        Ok(())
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
            .filter(|step| {
                step.id.is_text()
                    && !guidance::stage(step.id).optional
                    && step.reviewer_text().next().is_none()
            })
            .map(|step| step.id)
    }

    pub(crate) fn missing(&self) -> Option<String> {
        (!self.assessment_has_scores() || self.empty_text_steps().next().is_some())
            .then(|| "Available when every section has content.".into())
    }

    fn serialized_state(&self) -> Result<Value, String> {
        let mut state = serde_json::to_value(self).map_err(|error| error.to_string())?;
        for (index, step) in self.steps.iter().enumerate() {
            if step.id == Step::FreeDiscussion {
                let data = state["steps"][index].as_object_mut().ok_or("Invalid Free Discussion stage")?;
                data.remove("conversations");
                data.remove("selectedConversationId");
            }
        }
        Ok(state)
    }

    pub(crate) fn view(&self, round: &Path) -> Result<Value, String> {
        let mut view = self.serialized_state()?;
        view["emptyTextSteps"] = json!(self.empty_text_steps().collect::<Vec<_>>());
        if matches!(self.viewing_step, Step::Review | Step::Trace) && self.reachable(self.viewing_step).is_ok() {
            let chats = crate::shared_sessions::load_review_stage_sessions(round, Step::FreeDiscussion)?;
            view["outputs"] = json!({"review": self.render_review()?, "trace": self.trace_disclosure(&chats)});
        }
        Ok(view)
    }

    fn add_point(&mut self, step: Step, value: String) -> Result<(), String> {
        self.reachable(step)?;
        if !step.is_text() {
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

    fn view_stage(&mut self, step: Step) -> Result<(), String> {
        if !matches!(step, Step::Summary | Step::FreeDiscussion | Step::Review | Step::Trace)
            && self.reachable(step).is_ok()
            && self.step(step)?.conversations.is_empty()
        {
            self.new_conversation(step)?;
        }
        self.viewing_step = step;
        self.viewing_point_id = self
            .step(step)
            .ok()
            .and_then(StepData::active_point)
            .map(|point| point.id.clone());
        Ok(())
    }

    fn apply(&mut self, action: Action) -> Result<(), String> {
        match action {
            Action::NewConversation { step, open_stage } => {
                self.new_conversation(step)?;
                if open_stage && self.viewing_step != step {
                    self.view_stage(step)?;
                }
            }
            Action::SelectConversation {
                step,
                conversation_id,
                open_stage,
            } => {
                self.reachable(step)?;
                self.conversation(step, &conversation_id)?;
                self.step_mut(step)?.selected_conversation_id = Some(conversation_id);
                if open_stage && self.viewing_step != step {
                    self.view_stage(step)?;
                }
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
            Action::View { step } => self.view_stage(step)?,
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
                if done && !resolved {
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
                let offer = self.events.iter().rev().find(|event| event.point_id.as_deref() == Some(&point_id)
                    && matches!(event.kind.as_str(), "agentResult" | "pointEdited" | "pointResolved"))
                    .and_then(|event| event.detail["offerId"].as_str().filter(|_| event.kind == "agentResult")).map(str::to_owned);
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
                let before = point.original_text.clone();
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
                    json!({"resolution":status,"finalText":selected,"offerId":offer,"beforeText":before}),
                );
            }
            Action::RecordAgentResult {
                offer_id,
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
                    json!({"response":response,"proposedText":proposed_text,"verdict":verdict,"offerId":offer_id}));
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
                if !self.assessment_has_scores() {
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
        }
        Ok(())
    }

    pub(crate) fn render_review(&self) -> Result<String, String> {
        let mut sections = Vec::new();
        for step in Step::ALL.into_iter().filter(|step| step.is_text()) {
            let content = self.step(step)?.reviewer_text().collect::<Vec<_>>().join("\n\n");
            if content.is_empty() && guidance::stage(step).optional {
                continue;
            }
            let content = if content.is_empty() { "None provided." } else { &content };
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
        fs::create_dir_all(&root).unwrap();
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
        let trace = workflow.render_trace(app.data_dir.parent().unwrap()).unwrap();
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

    #[test]
    fn stage_mirror_follows_saved_wording_and_preserves_round_documents() {
        let (_temp, app) = fixture();
        let (path, _) = storage(&app).unwrap();
        let root = path.parent().unwrap();
        let mirror = root.join("project");
        let baseline = tempfile::tempdir().unwrap();
        let filenames = [
            "summary.md",
            "strong-points.md",
            "weak-points.md",
            "questions.md",
            "feedback.md",
            "other-comments.md",
        ];
        let check = |state: &Workflow, summary: &str| {
            for filename in filenames {
                let expected = if filename == "summary.md" {
                    summary
                } else {
                    ""
                };
                assert_eq!(
                    fs::read_to_string(mirror.join(filename)).unwrap(),
                    expected,
                    "{filename}"
                );
            }
            // The previous save path called documents::save directly. Write the
            // same snapshot so event timestamps and IDs are identical in both.
            documents::save(&baseline.path().join("workflow.json"), state).unwrap();
            for filename in filenames.into_iter().chain(["assessment.json", "workflow.json"]) {
                assert_eq!(
                    fs::read(root.join(filename)).unwrap(),
                    fs::read(baseline.path().join(filename)).unwrap(),
                    "{filename}"
                );
            }
        };

        let mut state = load(&app).unwrap();
        check(&state, "");
        let point_id = add(&app, &mut state, Step::Summary, "First draft.");
        check(&state, "First draft.");
        let edited = "Edited draft.\n\nSecond paragraph.";
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: point_id.clone(),
                text: edited.into(),
            },
        );
        let point = state.find_point(&point_id).unwrap().1;
        assert_eq!(point.status, Status::Drafting);
        assert!(point.submitted_text.is_none());
        check(&state, edited);

        apply(
            &app,
            &mut state,
            Action::SubmitPoint {
                point_id: point_id.clone(),
            },
        );
        let response = result_action(
            &state,
            &point_id,
            "Clarify the contribution.",
            Some("Proposed wording."),
            Verdict::ChangesSuggested,
        );
        apply(&app, &mut state, response);
        check(&state, edited);
        apply(
            &app,
            &mut state,
            Action::ResolvePoint {
                point_id,
                resolution: Resolution::Accepted,
                final_text: Some("Accepted wording.".into()),
            },
        );
        check(&state, "Accepted wording.");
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
        let first = state.step(Step::Summary).unwrap().selected_conversation_id.clone().unwrap();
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
                open_stage: false,
            },
        );
        let second = state.step(Step::Summary).unwrap().selected_conversation_id.clone().unwrap();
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
                open_stage: false,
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
                conversation_id: first.clone(),
                open_stage: false,
            },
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
            state.step(Step::Summary).unwrap().selected_conversation_id.as_deref(),
            Some(first.as_str())
        );
        assert_eq!(
            serde_json::to_value(state.find_point(&point_id).unwrap().1).unwrap(),
            before
        );
    }

    #[test]
    fn free_discussion_does_not_create_workflow_conversations() {
        let (_temp, app) = fixture();
        let initial = load(&app).unwrap();
        let step = Step::FreeDiscussion;
        let viewed = update(&app, initial.revision, Action::View { step }).unwrap();
        assert_eq!(viewed.viewing_step, step);
        assert_eq!(viewed.viewing_point_id, None);
        assert!(viewed.step(step).unwrap().conversations.is_empty());
        let view = viewed.view(app.data_dir.parent().unwrap()).unwrap();
        let saved: Value = serde_json::from_slice(&fs::read(storage(&app).unwrap().0).unwrap()).unwrap();
        for data in [view, saved] {
            let stage = data["steps"].as_array().unwrap().iter()
                .find(|stage| stage["id"] == "freeDiscussion").unwrap();
            assert!(stage.get("conversations").is_none());
            assert!(stage.get("selectedConversationId").is_none());
        }
        assert!(update(&app, viewed.revision, Action::NewConversation { step, open_stage: false }).is_err());
        assert!(update(&app, viewed.revision, Action::RecordExchange {
            step, point_id: None, detail: json!({"task":"A question"}),
        }).is_err());
    }

    #[test]
    fn legacy_chats_are_preserved_once_on_reload() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let point_id = add(&app, &mut state, Step::Summary, "Existing summary.");
        keep(&app, &mut state, &point_id);
        state.step_mut(Step::Summary).unwrap().conversations.clear();
        state.step_mut(Step::Summary).unwrap().selected_conversation_id = None;
        state.step_mut(Step::Summary).unwrap().points[0].discussion_draft = "Unsent legacy draft".into();
        let before = serde_json::to_value(&state.step(Step::Summary).unwrap().points).unwrap();
        let (path, _) = storage(&app).unwrap();
        save(&path, &state).unwrap();
        let restored = load(&app).unwrap();
        assert_eq!(restored.step(Step::Summary).unwrap().conversations.len(), 1);
        assert_eq!(
            restored.step(Step::Summary).unwrap().conversations[0].draft,
            "Unsent legacy draft"
        );
        assert_eq!(
            serde_json::to_value(&restored.step(Step::Summary).unwrap().points).unwrap(),
            before
        );
        assert_eq!(
            serde_json::to_value(load(&app).unwrap()).unwrap(),
            serde_json::to_value(restored).unwrap()
        );
    }

    #[test]
    fn summary_unlocks_later_stages_while_in_progress_and_done() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        assert_eq!(state.summary.phase, SummaryPhase::Writing);
        for step in Step::ALL.into_iter().filter(|step| !step.starts_unlocked()) {
            assert_eq!(state.reachable(step).unwrap_err(), "Start Summary first");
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
            assert!(update(&app, state.revision, Action::NewConversation { step, open_stage: false }).is_err());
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
        for step in Step::ALL {
            assert!(state.reachable(step).is_ok());
        }
        assert_eq!(state.done_count(), 0);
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
                offer_id: None,
                point_id: id.clone(),
                point_revision: revision,
                response: "Clarify the contribution.".into(),
                proposed_text: Some("Refined summary.".into()),
                verdict: Verdict::ChangesSuggested,
            },
        );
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
        apply(
            &app,
            &mut state,
            Action::SetStageDone {
                point_id: id.clone(),
                done: true,
            },
        );
        for step in Step::ALL {
            assert!(state.reachable(step).is_ok());
        }
        assert_eq!(state.done_count(), 1);
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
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
        assert!(state.missing().is_some());
        state = load(&app).unwrap();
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
        let done = load(&app).unwrap();
        let point = done.find_point(&id).unwrap().1;
        assert!(point.done);
        assert!(!point.checked_by_assistant());
        assert!(!done.step(Step::Summary).unwrap().conversations[0].id.starts_with("legacy-"));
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
        json["steps"].as_array_mut().unwrap().iter_mut().find(|step| step["id"] == "summary").unwrap()["points"][0]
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
            offer_id: None,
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
    fn legacy_navigation_keeps_selected_stage_and_ignores_skipped_flags() {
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
        disk["currentStep"] = json!("weakPoints");
        for step in disk["steps"].as_array_mut().unwrap() {
            step["skipped"] = json!(step["id"] == "strongPoints");
        }
        fs::write(&path, serde_json::to_vec(&disk).unwrap()).unwrap();

        let restored = load(&app).unwrap();
        assert_eq!(restored.summary.phase, SummaryPhase::Discussion);
        assert_eq!(restored.viewing_step, Step::WeakPoints);
        assert!(restored.step(Step::StrongPoints).unwrap().points.is_empty());
        assert_eq!(restored.revision, state.revision);
        let rewritten: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert!(rewritten.get("currentStep").is_none());
        assert!(rewritten["steps"].as_array().unwrap().iter().find(|step| step["id"] == "strongPoints").unwrap().get("skipped").is_none());
    }

    #[test]
    fn clearing_summary_locks_records_and_later_stages_without_discarding_work() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let summary = add(&app, &mut state, Step::Summary, "A draft.");
        let strength = add(&app, &mut state, Step::StrongPoints, "A useful result.");
        let records = [Step::Review, Step::Trace];
        for step in records {
            apply(&app, &mut state, Action::View { step });
            let open = state.view(app.data_dir.parent().unwrap()).unwrap();
            assert!(open["outputs"].is_object());
            assert!(open.get("reviewDone").is_none());
        }
        apply(
            &app,
            &mut state,
            Action::EditPoint { point_id: summary, text: String::new() },
        );
        for step in Step::ALL.into_iter().filter(|step| !step.starts_unlocked()).chain(records) {
            apply(&app, &mut state, Action::View { step });
            assert_eq!(state.viewing_step, step);
            assert_eq!(state.reachable(step).unwrap_err(), "Start Summary first");
            assert!(state.view(app.data_dir.parent().unwrap()).unwrap().get("outputs").is_none());
        }
        assert!(update(&app, state.revision, Action::EditPoint {
            point_id: strength.clone(),
            text: "Should not save".into(),
        }).is_err());
        add(&app, &mut state, Step::Summary, "A replacement.");
        assert_eq!(state.find_point(&strength).unwrap().1.original_text, "A useful result.");
    }

    #[test]
    fn export_requires_every_required_text_section_and_score_without_requiring_done() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let sections = Step::ALL.into_iter().filter(|step| {
            step.is_text() && *step != Step::Summary && !guidance::stage(*step).optional
        });
        let summary = add(&app, &mut state, Step::Summary, "Summary draft.");
        assert!(state.missing().is_some());
        for step in sections {
            add(&app, &mut state, step, "Unresolved draft.");
        }
        assert!(state.missing().is_some());
        let scores = state.dimensions.iter().map(|dimension| Score {
            dimension_id: dimension.id.clone(),
            value: Some(dimension.min),
            rationale: String::new(),
        }).collect();
        apply(&app, &mut state, Action::SetAssessment { scores });
        assert_eq!(state.done_count(), 0);
        assert!(state.missing().is_none());
        assert_eq!(state.view(app.data_dir.parent().unwrap()).unwrap()["emptyTextSteps"], json!([]));
        let review = state.render_review().unwrap();
        assert!(!review.contains("## Other Comments"));
        assert!(review.contains("## Additional Feedback\n\nUnresolved draft.\n\n## Assessment"));
        add(&app, &mut state, Step::OtherComments, "A comment for the form.");
        assert!(state.render_review().unwrap().contains(concat!(
            "## Additional Feedback\n\nUnresolved draft.\n\n",
            "## Other Comments\n\nA comment for the form.\n\n## Assessment"
        )));
        apply(&app, &mut state, Action::EditPoint { point_id: summary, text: "  ".into() });
        assert!(state.missing().is_some());
    }

    #[test]
    fn export_status_matches_rendered_text_sections() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        for step in Step::ALL.into_iter().filter(|step| step.is_text() && *step != Step::Summary) {
            add(&app, &mut state, step, "Current wording.");
        }
        let human = state.step(Step::WeakPoints).unwrap().points[0].clone();
        let pending = Point {
            status: Status::Discussing,
            original_text: "Current revision.".into(),
            submitted_text: Some("Earlier submission.".into()),
            proposed_text: Some("Unaccepted assistant revision.".into()),
            ..human.clone()
        };
        let proposed = Point {
            proposed_by: Speaker::Assistant,
            status: Status::AiProposed,
            proposed_text: Some("Unaccepted new point.".into()),
            ..human.clone()
        };
        let accepted = Point {
            status: Status::Accepted,
            final_text: Some("Accepted wording.".into()),
            ..proposed.clone()
        };
        for (points, expected) in [
            (vec![], "None provided."),
            (vec![Point { original_text: " \n ".into(), ..human.clone() }], "None provided."),
            (vec![Point { status: Status::Skipped, ..human.clone() }], "None provided."),
            (vec![Point { status: Status::Discarded, ..human.clone() }], "None provided."),
            (vec![proposed], "None provided."),
            (vec![human], "Current wording."),
            (vec![pending.clone()], "Current revision."),
            (vec![accepted.clone()], "Accepted wording."),
            (vec![pending, accepted], "Current revision.\n\nAccepted wording."),
        ] {
            state.step_mut(Step::WeakPoints).unwrap().points = points;
            let review = state.render_review().unwrap();
            let (_, remainder) = review.split_once("## Weak Points\n\n").unwrap();
            let (section, _) = remainder.split_once("\n\n## Questions").unwrap();
            assert_eq!(section, expected);
            let has_content = section != "None provided.";
            assert_eq!(state.missing().is_none(), has_content);
            assert_eq!(state.view(app.data_dir.parent().unwrap()).unwrap()["emptyTextSteps"],
                if has_content { json!([]) } else { json!(["weakPoints"]) });
        }
    }

    #[test]
    fn live_documents_render_complete_and_incomplete_reviews() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let output = state.view(app.data_dir.parent().unwrap()).unwrap();
        let review = output["outputs"]["review"].as_str().unwrap();
        assert_eq!(review.matches("None provided.").count(), 4);
        assert_eq!(state.render_review().unwrap(), review);
        assert_eq!(output["outputs"]["trace"], json!(state.trace_disclosure(&[])));

        add(&app, &mut state, Step::WeakPoints, "Unresolved concern.");
        apply(&app, &mut state, Action::SetAssessment { scores: vec![] });
        apply(&app, &mut state, Action::View { step: Step::Review });
        let output = state.view(app.data_dir.parent().unwrap()).unwrap();
        assert!(output["outputs"]["review"].as_str().unwrap().contains("Overall Assessment: Not scored"));
        assert_eq!(output["outputs"]["trace"]["stages"][2]["first"], "Reviewer");
        assert!(state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains("No scores entered yet."));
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
        let review = state.render_review().unwrap();
        let trace = state.render_trace(app.data_dir.parent().unwrap()).unwrap();
        assert!(review.contains("The original summary."));
        assert!(review
            .contains("## Strong Points\n\n- The useful method improves this measured case.\n- Clear presentation.\n\n## Weak Points"));
        assert!(review.contains("Confidence: 3.5 / 5"));
        assert!(trace.contains("Set by the reviewer."));
        for excluded in [
            "An unwanted claim.",
            "An unaccepted question.",
            "A discarded concern.",
        ] {
            assert!(!review.contains(excluded));
            assert!(!trace.contains(excluded));
        }
        assert!(!trace.contains("KeptOriginal"));
        assert!(trace.contains("I had no recorded assistant consultations"));
        assert_eq!(load(&app).unwrap().render_review().unwrap(), review);
    }

    #[test]
    fn trace_omits_optional_text_sections_without_current_text_or_assistant_use() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        add(&app, &mut state, Step::Summary, "Summary draft.");
        let heading = "## Other (Optional)";
        let trace = state.render_trace(app.data_dir.parent().unwrap()).unwrap();
        assert!(!trace.contains(heading));
        assert!(trace.contains("I wrote the first draft of 1 of 5 sections."));
        let point_id = add(&app, &mut state, Step::OtherComments, "A comment.");
        assert!(state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains(heading));
        apply(
            &app,
            &mut state,
            Action::EditPoint { point_id, text: String::new() },
        );
        assert!(!state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains(heading));
        apply(
            &app,
            &mut state,
            Action::RecordExchange {
                step: Step::OtherComments,
                point_id: None,
                detail: json!({"task":"Could you check this?", "error":"Cancelled"}),
            },
        );
        let trace = state.render_trace(app.data_dir.parent().unwrap()).unwrap();
        assert!(trace.contains(heading));
        assert!(trace.contains("I wrote the first draft of 2 of 6 sections."));
        assert!(trace.contains("Cancelled"));
    }

    #[test]
    fn reviewer_trace_counts_only_linked_successful_offers_and_retains_wording_after_edits() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let point = add(&app, &mut state, Step::Summary, "The method works.");
        apply(&app, &mut state, Action::SubmitPoint { point_id: point.clone() });
        for (id, proposal, error) in [
            ("accepted", "The useful method works reliably.", None),
            ("previous", "The method generalizes.", None),
            ("declined", "The method always generalizes.", None),
            ("canceled", "Unread proposal", Some("Cancelled")),
        ] {
            let action = Action::RecordAgentResult {
                offer_id: Some(id.into()), point_id: point.clone(),
                point_revision: state.find_point(&point).unwrap().1.revision,
                response: "A response.".into(), proposed_text: Some(proposal.into()), verdict: Verdict::ChangesSuggested,
            };
            apply(&app, &mut state, action);
            apply(&app, &mut state, Action::RecordExchange { step: Step::Summary, point_id: Some(point.clone()), detail: json!({
                "requestId":id,"requestKind":"rewrite","presetId":"reviewer.rewrite","provider":"codex",
                "selectedModel": match id { "accepted" => Some("sample-model"), "previous" => Some("fallback-model"), _ => None },
                "selectedModelLabel": (id == "accepted").then_some("Sample Model"),
                "task":"Suggest wording | please", "response":"A response.","proposedText":proposal,"error":error,
                "sources":[{"file":"paper.pdf","page":2,"quote":"Exact first line.\nExact second line."}]
            }) });
            if id == "accepted" {
                apply(&app, &mut state, Action::ResolvePoint { point_id: point.clone(), resolution: Resolution::Accepted,
                    final_text: Some("The useful method works.".into()) });
                apply(&app, &mut state, Action::EditPoint { point_id: point.clone(), text: "The useful method works.".into() });
            } else if id == "declined" {
                apply(&app, &mut state, Action::ResolvePoint { point_id: point.clone(), resolution: Resolution::KeptOriginal, final_text: None });
            }
        }
        apply(&app, &mut state, Action::RecordExchange { step: Step::Summary, point_id: Some(point.clone()), detail: json!({
            "task":"Earlier question", "response":"Earlier reply", "proposedText":"No linked decision"
        }) });
        apply(&app, &mut state, Action::View { step: Step::Trace });
        let view = state.view(app.data_dir.parent().unwrap()).unwrap();
        let trace = &view["outputs"]["trace"];
        assert_eq!(trace["overview"], json!(["1 of 5", "3", "1 of 3", "25%"]));
        assert_eq!(trace["word_count"], "1 of 4 words");
        let summary = &trace["stages"][0];
        assert_eq!(summary["pending"], 1);
        assert_eq!(summary["word_count"], "1 of 4 words");
        assert_eq!(summary["accepted"][0]["rewritten"], false);
        assert_eq!(summary["accepted"][0]["before"], "The method works.");
        assert!(summary["accepted"][0]["after"].as_array().unwrap().contains(&json!(["useful ", true])));
        assert_eq!(summary["declined"][0]["before"], "The method always generalizes.");
        assert_eq!(summary["requests"], json!([["Check my draft", 0], ["Suggest wording", 3], ["Typed question", 0]]));
        assert_eq!(trace["record"].as_array().unwrap().len(), 5);
        assert!(trace["earlier"].is_string());
        let statement = trace["statement"].as_str().unwrap();
        assert!(statement.contains("I consulted an AI assistant (Sample Model, fallback-model, Codex) 3 times."));
        let wording = "1 of 4 words in the current text come from accepted suggestions (about 25%).";
        assert!(statement.contains(wording));
        let markdown = state.render_trace(app.data_dir.parent().unwrap()).unwrap();
        assert_eq!(load(&app).unwrap().render_trace(app.data_dir.parent().unwrap()).unwrap(), markdown);
        assert!(markdown.contains(statement));
        assert!(markdown.starts_with("# Trace\n\n**1 of 4 words** from accepted suggestions, still in the review.\n"));
        assert!(markdown.contains("## Summary\n\n- From accepted suggestions: 1 of 4 words\n- First draft: Reviewer\n- Consultations: 3\n- Suggestions accepted: 1 of 3"));
        assert!(markdown.contains("### Suggest wording · accepted\n"));
        assert!(markdown.contains("### Suggest wording · declined\n\nReviewer kept"));
        assert!(markdown.contains("### Suggest wording · pending\n"));
        assert!(markdown.contains("> Exact first line.\n> Exact second line."));
        assert!(markdown.contains("Cancelled"));
        assert!(markdown.find("## Statement").unwrap() < markdown.find("## Full record").unwrap());
        apply(&app, &mut state, Action::EditPoint { point_id: point.clone(), text: "The approach holds.".into() });
        let rewritten = json!(load(&app).unwrap().trace_disclosure(&[]));
        assert_eq!(rewritten["overview"], json!(["1 of 5", "3", "1 of 3", "0%"]));
        assert_eq!(rewritten["word_count"], "0 of 3 words");
        assert_eq!(rewritten["stages"][0]["accepted"][0]["rewritten"], true);
        let markdown = state.render_trace(app.data_dir.parent().unwrap()).unwrap();
        assert!(markdown.contains("### Suggest wording · accepted, later rewritten\n"));
        assert!(markdown.contains("Accepted wording no longer in the text\n"));

        apply(&app, &mut state, Action::EditPoint { point_id: point.clone(), text: String::new() });
        state = load(&app).unwrap();
        assert_eq!(json!(state.trace_disclosure(&[]))["word_count"], "0 of 0 words");
        let replacement = add(&app, &mut state, Step::Summary, "The useful method works.");
        assert_ne!(replacement, point);
        let retyped = json!(load(&app).unwrap().trace_disclosure(&[]));
        assert_eq!(retyped["word_count"], "1 of 4 words");
        assert_eq!(retyped["stages"][0]["accepted"][0]["rewritten"], false);
    }

    #[test]
    fn revisiting_and_editing_summary_preserves_later_work() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let done_count = state.done_count();
        let summary = state.step(Step::Summary).unwrap().points[0].id.clone();
        apply(&app, &mut state, Action::View { step: Step::Summary });
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: summary.clone(),
                text: "A corrected summary.".into(),
            },
        );
        assert_eq!(state.assessment[0].value, Some(6.0));
        assert!(state.done_count() < done_count);
        let review = state.render_review().unwrap();
        assert!(!review.contains("Original human summary."));
        assert!(review.contains("A corrected summary."));
        keep(&app, &mut state, &summary);
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert!(state.render_review().unwrap().contains("A corrected summary."));
        assert!(state.render_trace(app.data_dir.parent().unwrap()).unwrap().contains("I wrote the first draft of"));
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
        assert!(!state.find_point(&id).unwrap().1.done);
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
        disk["steps"].as_array_mut().unwrap().iter_mut().find(|step| step["id"] == "summary").unwrap()["points"][0]["status"] = json!("autoApproved");
        fs::write(&path, serde_json::to_vec(&disk).unwrap()).unwrap();

        let restored = load(&app).unwrap();
        let point = restored.find_point(&id).unwrap().1;
        assert_eq!(point.status, Status::AutoApproved);
        assert!(point.status.resolved());
        assert_eq!(point.final_text.as_deref(), Some("An earlier summary."));
        assert!(point.done);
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
                offer_id: None,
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
        assert!(restored.missing().is_some());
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
    fn unsent_discussion_drafts_survive_restart_without_becoming_decisions() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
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
        assert!(!restored.render_trace(app.data_dir.parent().unwrap()).unwrap().contains("An unfinished thought"));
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
        let point = add(&app, &mut state, Step::Summary, "Saved summary");
        let root = app.data_dir.parent().unwrap();
        let binding = app.data_dir.ancestors().nth(3).unwrap().join("reviewer.json");
        let mut value: Value = serde_json::from_slice(&fs::read(&binding).unwrap()).unwrap();
        value["reviewFiles"]["paths"] = json!(["appendix.pdf", "paper.pdf"]);
        fs::write(&binding, serde_json::to_vec(&value).unwrap()).unwrap();
        let reloaded = load(&app).unwrap();
        assert_eq!(reloaded.main_pdf, "appendix.pdf");
        // Earlier work is kept, and following the review is not an edit.
        assert_eq!(reloaded.revision, state.revision);
        assert_eq!(reloaded.find_point(&point).unwrap().1.id, point);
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
