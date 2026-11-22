//! Durable, human-led review decisions. Provider responses propose text; only
//! explicit human resolutions select the material used in the final review.
use crate::host::ServiceContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, fs, io::ErrorKind, path::PathBuf, sync::Mutex};

mod documents;

const VERSION: u32 = 1;
const MAX_TEXT: usize = 200_000;
const MAX_POINTS: usize = 200;
// Evidence writes share this lock so attaching a citation and removing an
// annotation cannot race and leave a dangling deliberation reference.
pub(crate) static WORKFLOW_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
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
        match self {
            Self::Summary => "Summary",
            Self::StrongPoints => "Strong Points",
            Self::WeakPoints => "Weak Points",
            Self::Questions => "Questions for Authors",
            Self::Feedback => "Additional Feedback",
            Self::Assessment => "Assessment",
            Self::Review => "Review",
        }
    }

    fn is_multi(self) -> bool {
        matches!(
            self,
            Self::StrongPoints | Self::WeakPoints | Self::Questions
        )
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
    pub evidence_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Point {
    pub id: String,
    pub revision: u64,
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
    pub evidence_ids: Vec<String>,
}

impl Point {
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
                evidence_ids: vec![],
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
    pub skipped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Dimension {
    pub id: String,
    pub label: String,
    pub min: i32,
    pub max: i32,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Score {
    pub dimension_id: String,
    pub value: Option<i32>,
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
    pub current_step: Step,
    pub viewing_step: Step,
    pub viewing_point_id: Option<String>,
    pub summary: SummaryProgress,
    pub steps: Vec<StepData>,
    pub dimensions: Vec<Dimension>,
    pub assessment: Vec<Score>,
    pub events: Vec<Event>,
    pub outputs: Option<Outputs>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Resolution {
    Accepted,
    KeptOriginal,
    Skipped,
    Discarded,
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
    RecordExchange {
        step: Step,
        point_id: Option<String>,
        detail: Value,
    },
    ViewSummary {
        view: SummaryView,
    },
    CompleteSummary,
    View {
        step: Step,
        #[serde(default)]
        point_id: Option<String>,
    },
    AddPoint {
        step: Step,
        text: String,
    },
    AddPoints {
        step: Step,
        texts: Vec<String>,
    },
    DeletePoint {
        point_id: String,
    },
    EditPoint {
        point_id: String,
        text: String,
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
        #[serde(default)]
        evidence_ids: Vec<String>,
    },
    ProposePoints {
        step: Step,
        texts: Vec<String>,
    },
    AttachEvidence {
        point_id: String,
        evidence_ids: Vec<String>,
    },
    SkipStep {
        step: Step,
    },
    Advance,
    ConfigureAssessment {
        dimensions: Vec<Dimension>,
    },
    SetAssessment {
        scores: Vec<Score>,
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
}

fn storage(app: &ServiceContext) -> Result<(PathBuf, Binding), String> {
    // The service dispatcher admits these commands only for a host-registered
    // reviewer context. No path from a renderer is used to select this scope.
    if app.data_dir.file_name().and_then(|v| v.to_str()) != Some("runtime-data") {
        return Err("Reviewer workflow requires a registered reviewer context".into());
    }
    let root = app.data_dir.parent().ok_or("Missing review storage")?;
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
        min: 1,
        max,
        description: String::new(),
    })
    .collect()
}

fn load_saved(app: &ServiceContext) -> Result<(PathBuf, Workflow), String> {
    let (path, binding) = storage(app)?;
    documents::recover(&path, &binding)?;
    let mut workflow = match fs::read(&path) {
        Ok(_) => documents::read(&path)?,
        Err(e) if e.kind() == ErrorKind::NotFound => Workflow {
            version: VERSION,
            review_id: binding.id.clone(),
            reviewer_project_id: binding.reviewer_project_id.clone(),
            main_pdf: binding.main_pdf.clone().ok_or("Missing main PDF")?,
            revision: 0,
            current_step: Step::Summary,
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
                    skipped: false,
                })
                .collect(),
            dimensions: default_dimensions(),
            assessment: vec![],
            events: vec![],
            outputs: None,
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
    // The review owns its files. When their order changes the main paper, the
    // workflow follows; earlier citations keep the file they were made on.
    let main_pdf = binding.main_pdf.clone().ok_or("Missing main PDF")?;
    let rebound = workflow.main_pdf != main_pdf;
    workflow.main_pdf = main_pdf;
    let upgraded = workflow.restore_conversations();
    workflow.validate()?;
    if upgraded || rebound {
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

/// Only evidence persistence calls this while holding WORKFLOW_LOCK.
pub(crate) fn read_for_evidence(app: &ServiceContext) -> Result<Workflow, String> {
    load_saved(app).map(|(_, workflow)| workflow)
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
    match &action {
        Action::RecordAgentResult {
            point_id,
            evidence_ids,
            ..
        }
        | Action::AttachEvidence {
            point_id,
            evidence_ids,
        } => {
            if !evidence_ids.is_empty() {
                crate::reviewer_evidence::validate_references(app, point_id, evidence_ids)?;
            }
        }
        _ => {}
    }
    let generating = matches!(&action, Action::GenerateOutputs { .. });
    workflow.apply(action)?;
    if generating {
        let mut evidence_ids = Vec::new();
        for point in workflow.steps.iter().flat_map(|step| &step.points) {
            for id in point.evidence_ids.iter().chain(
                point
                    .discussion
                    .iter()
                    .flat_map(|message| &message.evidence_ids),
            ) {
                if !evidence_ids.contains(id) {
                    evidence_ids.push(id.clone());
                }
            }
        }
        if !evidence_ids.is_empty() {
            let evidence_trace = crate::reviewer_evidence::trace_entries(app, &evidence_ids)?;
            if let Some(output) = &mut workflow.outputs {
                output.trace.push_str(&evidence_trace);
            }
        }
    }
    workflow.revision = workflow
        .revision
        .checked_add(1)
        .ok_or("Workflow revision overflow")?;
    workflow.validate()?;
    save(&path, &workflow)?;
    Ok(workflow)
}

fn text(value: &str, allow_empty: bool) -> Result<(), String> {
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

fn ids(values: &[String]) -> Result<(), String> {
    if values.len() > 100 || values.iter().any(|v| v.is_empty() || v.len() > 200) {
        return Err("Invalid evidence references".into());
    }
    let unique: HashSet<_> = values.iter().collect();
    if unique.len() != values.len() {
        return Err("Duplicate evidence references".into());
    }
    Ok(())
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
            || dim.min >= dim.max
            || dim.min < -1000
            || dim.max > 1000
        {
            return Err("Invalid assessment dimension".into());
        }
        text(&dim.label, false)?;
        text(&dim.description, true)?;
    }
    Ok(())
}

impl Workflow {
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
        self.steps
            .iter_mut()
            .flat_map(|s| &mut s.points)
            .find(|p| p.id == id)
            .ok_or_else(|| "Review point was not found".into())
    }

    fn reachable(&self, step: Step) -> Result<(), String> {
        if step > self.current_step {
            return Err("Complete the current step before opening a later step".into());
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
                    .is_some_and(|value| value < dim.min || value > dim.max)
            {
                return Err(format!(
                    "{} must be between {} and {}",
                    dim.label, dim.min, dim.max
                ));
            }
            text(&score.rationale, true)?;
        }
        Ok(())
    }

    fn validate(&self) -> Result<(), String> {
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

        let summary = self.step(Step::Summary)?.points.first();
        if (self.summary.phase == SummaryPhase::Writing
            && (self.summary.view != SummaryView::Writing || self.current_step != Step::Summary))
            || (self.summary.phase != SummaryPhase::Writing
                && summary
                    .and_then(|point| point.submitted_text.as_ref())
                    .is_none())
            || (self.summary.phase == SummaryPhase::Completed
                && !summary.is_some_and(|point| point.status.resolved()))
        {
            return Err("Invalid saved summary progress".into());
        }
        if self.steps.iter().map(|s| s.id).collect::<Vec<_>>() != Step::ALL {
            return Err("Invalid saved review steps".into());
        }
        if self.viewing_step > self.current_step {
            return Err("Saved view points to an unreached review step".into());
        }
        dimensions_valid(&self.dimensions)?;
        self.scores_valid(&self.assessment)?;
        let mut unique = HashSet::new();
        for step in &self.steps {
            if step.points.len() > MAX_POINTS
                || (!step.id.is_multi() && step.points.len() > 1)
                || (step.id >= Step::Assessment && (!step.points.is_empty() || step.skipped))
                || (step.id == Step::Summary && step.skipped)
                || (step.skipped && !step.points.is_empty())
                || (step.id > self.current_step && (!step.points.is_empty() || step.skipped))
            {
                return Err("Invalid saved step state".into());
            }
            for point in &step.points {
                uuid::Uuid::parse_str(&point.id).map_err(|_| "Invalid point ID")?;
                if !unique.insert(&point.id) || point.proposed_by == Speaker::System {
                    return Err("Invalid saved point identity".into());
                }
                text(
                    &point.original_text,
                    point.proposed_by == Speaker::Assistant,
                )?;
                text(&point.ai_response, true)?;
                text(&point.discussion_draft, true)?;
                if let Some(value) = &point.submitted_text {
                    text(value, false)?;
                }
                if let Some(value) = &point.proposed_text {
                    text(value, false)?;
                }
                if let Some(value) = &point.final_text {
                    text(value, false)?;
                }
                if point.status.included() != point.final_text.is_some() {
                    return Err("Saved point resolution is missing its final text".into());
                }
                if matches!(point.status, Status::KeptOriginal | Status::AutoApproved)
                    && (point.proposed_by != Speaker::Human
                        || point.final_text.as_deref() != Some(point.original_text.as_str()))
                {
                    return Err("Saved original resolution does not preserve the human text".into());
                }
                ids(&point.evidence_ids)?;
                for message in &point.discussion {
                    text(&message.text, false)?;
                    ids(&message.evidence_ids)?;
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

    fn complete_summary(&mut self) -> Result<(), String> {
        if self.viewing_step != Step::Summary || self.summary.phase == SummaryPhase::Writing {
            return Err("Check and discuss Summary before continuing".into());
        }
        if !self
            .step(Step::Summary)?
            .points
            .first()
            .is_some_and(|point| point.status.resolved())
        {
            return Err("Resolve Summary before continuing".into());
        }
        self.summary.phase = SummaryPhase::Completed;
        self.summary.view = SummaryView::Discussion;
        self.current_step = self.current_step.max(Step::StrongPoints);
        self.viewing_step = Step::StrongPoints;
        if self.step(Step::StrongPoints)?.conversations.is_empty() {
            self.new_conversation(Step::StrongPoints)?;
        }
        self.viewing_point_id = self
            .step(Step::StrongPoints)?
            .points
            .first()
            .map(|point| point.id.clone());
        self.event(
            Speaker::Human,
            "summaryCompleted",
            Some(Step::Summary),
            None,
            json!({}),
        );
        Ok(())
    }

    fn completed(&self, step: Step) -> Result<bool, String> {
        if step == Step::Summary && self.summary.phase != SummaryPhase::Completed {
            return Ok(false);
        }
        if step == Step::Assessment {
            return Ok(self.dimensions.iter().all(|dimension| {
                self.assessment
                    .iter()
                    .any(|score| score.dimension_id == dimension.id && score.value.is_some())
            }));
        }
        if step == Step::Review {
            return Ok(false);
        }
        let data = self.step(step)?;
        Ok(data.skipped
            || (!data.points.is_empty() && data.points.iter().all(|p| p.status.resolved())))
    }

    fn require_complete(&self, through: Step) -> Result<(), String> {
        for step in Step::ALL
            .into_iter()
            .take_while(|s| *s <= through && *s < Step::Review)
        {
            if !self.completed(step)? {
                if step == Step::Assessment {
                    return Err("Enter a human score for every configured assessment dimension before continuing".into());
                }
                return Err(format!("Resolve {} before continuing", step.label()));
            }
        }
        Ok(())
    }

    fn add_points(
        &mut self,
        step: Step,
        texts: Vec<String>,
        proposed_by: Speaker,
    ) -> Result<(), String> {
        self.reachable(step)?;
        if step >= Step::Assessment || (proposed_by == Speaker::Assistant && !step.is_multi()) {
            return Err("This step does not accept additional points".into());
        }
        let data = self.step(step)?;
        if texts.is_empty()
            || data.points.len() + texts.len() > MAX_POINTS
            || (!step.is_multi() && data.points.len() + texts.len() > 1)
        {
            return Err("This step cannot accept that many points".into());
        }
        for value in &texts {
            text(value, false)?;
        }
        self.step_mut(step)?.skipped = false;
        let first = self.step(step)?.points.len();
        for value in texts {
            let id = uuid::Uuid::new_v4().to_string();
            let assistant = proposed_by == Speaker::Assistant;
            self.step_mut(step)?.points.push(Point {
                id: id.clone(),
                revision: 0,
                original_text: if assistant {
                    String::new()
                } else {
                    value.clone()
                },
                submitted_text: None,
                proposed_by,
                status: if assistant {
                    Status::AiProposed
                } else {
                    Status::Drafting
                },
                ai_response: String::new(),
                proposed_text: assistant.then(|| value.clone()),
                final_text: None,
                discussion: vec![],
                discussion_draft: String::new(),
                evidence_ids: vec![],
            });
            self.event(
                proposed_by,
                if assistant {
                    "pointProposed"
                } else {
                    "pointAdded"
                },
                Some(step),
                Some(id),
                json!({"text":value}),
            );
        }
        self.viewing_step = step;
        self.viewing_point_id = self.step(step)?.points.get(first).map(|p| p.id.clone());
        Ok(())
    }

    fn apply(&mut self, action: Action) -> Result<(), String> {
        let changes_material = !matches!(
            &action,
            Action::NewConversation { .. }
                | Action::SelectConversation { .. }
                | Action::SetConversationDraft { .. }
                | Action::View { .. }
                | Action::ViewSummary { .. }
                | Action::CompleteSummary
                | Action::SetDiscussionDraft { .. }
                | Action::Advance
                | Action::GenerateOutputs { .. }
                | Action::EditOutputs { .. }
        );
        match action {
            Action::DeletePoint { point_id } => {
                let step = self.find_point(&point_id)?.0;
                if !step.is_multi() {
                    return Err(
                        "Only strong points, weak points, and questions can be deleted".into(),
                    );
                }
                let data = self.step_mut(step)?;
                let index = data
                    .points
                    .iter()
                    .position(|point| point.id == point_id)
                    .unwrap();
                let removed = data.points.remove(index);
                let next = data
                    .points
                    .get(index)
                    .or_else(|| data.points.last())
                    .map(|point| point.id.clone());
                if self.viewing_point_id.as_deref() == Some(&point_id) {
                    self.viewing_point_id = next;
                }
                self.event(
                    Speaker::Human,
                    "pointDeleted",
                    Some(step),
                    Some(point_id),
                    json!({"point": removed}),
                );
            }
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
                detail["conversationId"] = json!(id);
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
                    .points
                    .first()
                    .map(|point| point.id.clone());
            }
            Action::CompleteSummary => self.complete_summary()?,
            Action::View { step, point_id } => {
                self.reachable(step)?;
                if let Some(id) = &point_id {
                    if self.find_point(id)?.0 != step {
                        return Err("Point does not belong to this step".into());
                    }
                }
                if step != Step::Summary && self.step(step)?.conversations.is_empty() {
                    self.new_conversation(step)?;
                }
                self.viewing_step = step;
                self.viewing_point_id =
                    point_id.or_else(|| self.step(step).ok()?.points.first().map(|p| p.id.clone()));
            }
            Action::AddPoint { step, text } => self.add_points(step, vec![text], Speaker::Human)?,
            Action::AddPoints { step, texts } => self.add_points(step, texts, Speaker::Human)?,
            Action::ProposePoints { step, texts } => {
                self.add_points(step, texts, Speaker::Assistant)?
            }
            Action::AttachEvidence {
                point_id,
                evidence_ids,
            } => {
                ids(&evidence_ids)?;
                let step = self.find_point(&point_id)?.0;
                let point = self.point_mut(&point_id)?;
                for id in &evidence_ids {
                    if !point.evidence_ids.contains(id) {
                        point.evidence_ids.push(id.clone());
                    }
                }
                ids(&point.evidence_ids)?;
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                self.event(
                    Speaker::Human,
                    "evidenceAttached",
                    Some(step),
                    Some(point_id),
                    json!({"evidenceIds":evidence_ids}),
                );
            }
            Action::EditPoint {
                point_id,
                text: value,
            } => {
                text(&value, false)?;
                let step = self.find_point(&point_id)?.0;
                if step == Step::Summary && self.summary.phase == SummaryPhase::Completed {
                    self.summary.phase = SummaryPhase::Discussion;
                }
                let point = self.point_mut(&point_id)?;
                point.preserve_legacy_submission();
                // Editing an AI proposal is a human-authored position from this moment.
                let previous = point.original_text.clone();
                point.original_text = value.clone();
                point.proposed_by = Speaker::Human;
                point.status = Status::Drafting;
                point.final_text = None;
                point.proposed_text = None;
                point.ai_response.clear();
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                self.event(
                    Speaker::Human,
                    "pointEdited",
                    Some(step),
                    Some(point_id),
                    json!({"before":previous,"after":value}),
                );
            }
            Action::SubmitPoint { point_id } => {
                let step = self.find_point(&point_id)?.0;
                if step == Step::Summary {
                    self.summary.phase = SummaryPhase::Discussion;
                    self.summary.view = SummaryView::Discussion;
                }
                let point = self.point_mut(&point_id)?;
                if point.proposed_by != Speaker::Human {
                    return Err("Only a human-authored point can be submitted".into());
                }
                text(&point.original_text, false)?;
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
                    evidence_ids: vec![],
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
                    evidence_ids: vec![],
                });
                point.status = Status::Discussing;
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
                if self.find_point(&point_id)?.0 == Step::Summary
                    && self.summary.phase == SummaryPhase::Writing
                {
                    return Err("Check your summary before choosing its wording".into());
                }
                let step = self.find_point(&point_id)?.0;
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
                    Resolution::Skipped | Resolution::Discarded => {
                        if final_text.is_some() {
                            return Err("Excluded points cannot have final text".into());
                        }
                        if step == Step::Summary {
                            return Err("The summary cannot be skipped or discarded".into());
                        }
                        (
                            if matches!(resolution, Resolution::Skipped) {
                                Status::Skipped
                            } else {
                                Status::Discarded
                            },
                            None,
                        )
                    }
                };
                point.status = status;
                point.final_text = selected.clone();
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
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
                evidence_ids,
            } => {
                text(&response, false)?;
                if let Some(value) = &proposed_text {
                    text(value, false)?;
                }
                ids(&evidence_ids)?;
                let (step, current) = self.find_point(&point_id)?;
                if current.revision != point_revision {
                    return Err("The point changed while the assistant was responding; its result was not applied".into());
                }
                if matches!(verdict, Verdict::NoChanges)
                    && (proposed_text.is_some()
                        || !evidence_ids.is_empty()
                        || current.proposed_by != Speaker::Human)
                {
                    return Err(
                        "Auto-approval requires a noChanges result without proposed edits or citations for a human point"
                            .into(),
                    );
                }
                if matches!(verdict, Verdict::ChangesSuggested) && proposed_text.is_none() {
                    return Err("A suggested change must include proposed review text".into());
                }
                let point = self.point_mut(&point_id)?;
                point.ai_response = response.clone();
                point.proposed_text = proposed_text.clone();
                for id in &evidence_ids {
                    if !point.evidence_ids.contains(id) {
                        point.evidence_ids.push(id.clone());
                    }
                }
                ids(&point.evidence_ids)?;
                point.discussion.push(Message {
                    id: uuid::Uuid::new_v4().to_string(),
                    at: chrono::Utc::now().to_rfc3339(),
                    role: Speaker::Assistant,
                    text: response.clone(),
                    evidence_ids: evidence_ids.clone(),
                });
                if matches!(verdict, Verdict::NoChanges) {
                    point.status = Status::AutoApproved;
                    point.final_text = Some(point.original_text.clone());
                } else {
                    point.status = Status::AiResponded;
                    point.final_text = None;
                }
                point.revision = point
                    .revision
                    .checked_add(1)
                    .ok_or("Point revision overflow")?;
                self.event(Speaker::Assistant, "agentResult", Some(step), Some(point_id),
                    json!({"response":response,"proposedText":proposed_text,"verdict":verdict,"evidenceIds":evidence_ids}));
            }
            Action::SkipStep { step } => {
                self.reachable(step)?;
                if step == Step::Summary
                    || step >= Step::Assessment
                    || !self.step(step)?.points.is_empty()
                {
                    return Err("Only an empty optional step can be skipped; resolve its points individually".into());
                }
                self.step_mut(step)?.skipped = true;
                self.event(Speaker::Human, "stepSkipped", Some(step), None, json!({}));
            }
            Action::Advance => {
                if self.viewing_step == Step::Summary {
                    return self.complete_summary();
                }
                if self.viewing_step != self.current_step {
                    return Err("Return to the current step before continuing".into());
                }
                if self.current_step == Step::Review {
                    return Err("The review is already at its final step".into());
                }
                self.require_complete(self.current_step)?;
                let next = Step::ALL
                    .into_iter()
                    .find(|s| *s > self.current_step)
                    .ok_or("No next step")?;
                self.current_step = next;
                self.viewing_step = next;
                if self.step(next)?.conversations.is_empty() {
                    self.new_conversation(next)?;
                }
                self.viewing_point_id = self.step(next)?.points.first().map(|p| p.id.clone());
                self.event(Speaker::Human, "stepAdvanced", Some(next), None, json!({}));
            }
            Action::ConfigureAssessment { dimensions } => {
                dimensions_valid(&dimensions)?;
                let previous = self.dimensions.clone();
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
                        if score
                            .value
                            .is_some_and(|value| value < dim.min || value > dim.max)
                        {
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
                self.assessment = scores;
                self.event(
                    Speaker::Human,
                    "assessmentEntered",
                    Some(Step::Assessment),
                    None,
                    json!({"scores":self.assessment}),
                );
            }
            Action::GenerateOutputs { replace_edited } => {
                self.reachable(Step::Review)?;
                self.require_complete(Step::Assessment)?;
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
            let data = self.step(step)?;
            let included: Vec<_> = data
                .points
                .iter()
                .filter(|p| p.status.included())
                .filter_map(|p| p.final_text.as_deref())
                .collect();
            let content = if included.is_empty() {
                "None provided.".into()
            } else if step.is_multi() {
                included
                    .iter()
                    .enumerate()
                    .map(|(i, value)| format!("{}. {}", i + 1, value.replace('\n', "\n   ")))
                    .collect::<Vec<_>>()
                    .join("\n\n")
            } else {
                included.join("\n\n")
            };
            sections.push(format!("## {}\n\n{}", step.label(), content));
        }
        let scores = self
            .assessment
            .iter()
            .map(|score| {
                let label = self
                    .dimensions
                    .iter()
                    .find(|d| d.id == score.dimension_id)
                    .map(|d| d.label.as_str())
                    .unwrap_or(&score.dimension_id);
                format!(
                    "- {}: {}{}",
                    label,
                    score
                        .value
                        .map(|value| value.to_string())
                        .unwrap_or_else(|| "Unrated".into()),
                    if score.rationale.is_empty() {
                        String::new()
                    } else {
                        format!(" — {}", score.rationale.replace('\n', "\n  "))
                    }
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        sections.push(format!("## Assessment\n\n{scores}"));
        Ok(sections.join("\n\n"))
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
            if data.skipped {
                out.push_str("\nThe reviewer skipped this step.\n");
            }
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
                    if !message.evidence_ids.is_empty() {
                        out.push_str(&format!(
                            "\nEvidence: {}\n",
                            message.evidence_ids.join(", ")
                        ));
                    }
                }
                if let Some(final_text) = &point.final_text {
                    out.push_str(&format!("\nFinal text:\n\n{}\n", quote(final_text)));
                }
                if !point.evidence_ids.is_empty() {
                    out.push_str(&format!(
                        "\nPoint evidence: {}\n",
                        point.evidence_ids.join(", ")
                    ));
                }
            }
        }
        out.push_str("\n## Recorded events\n");
        for event in &self.events {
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
                quote(&event.detail.to_string())
            ));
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
        if state.find_point(id).unwrap().0 == Step::Summary
            && state.summary.phase == SummaryPhase::Writing
        {
            apply(
                app,
                state,
                Action::SubmitPoint {
                    point_id: id.into(),
                },
            );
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
    }

    #[test]
    fn deleting_points_preserves_history_and_restores_valid_selection() {
        for target in [Step::StrongPoints, Step::WeakPoints, Step::Questions] {
            let (_temp, app) = fixture();
            let mut state = load(&app).unwrap();
            let summary = add(&app, &mut state, Step::Summary, "Summary.");
            keep(&app, &mut state, &summary);
            apply(&app, &mut state, Action::CompleteSummary);
            for previous in [Step::StrongPoints, Step::WeakPoints] {
                if previous >= target {
                    break;
                }
                let id = add(&app, &mut state, previous, "Resolved preceding point.");
                keep(&app, &mut state, &id);
                apply(&app, &mut state, Action::Advance);
            }
            let first = add(&app, &mut state, target, "First strength.");
            let second = add(&app, &mut state, target, "Second strength.");
            let third = add(&app, &mut state, target, "Third strength.");
            let chat = state.step(target).unwrap().selected_conversation_id.clone();
            assert!(update(
                &app,
                state.revision,
                Action::DeletePoint { point_id: summary }
            )
            .is_err());
            apply(
                &app,
                &mut state,
                Action::DeletePoint {
                    point_id: first.clone(),
                },
            );
            assert_eq!(state.viewing_point_id.as_ref(), Some(&third));
            apply(&app, &mut state, Action::DeletePoint { point_id: third });
            assert_eq!(state.viewing_point_id.as_ref(), Some(&second));
            let reloaded = load(&app).unwrap();
            assert_eq!(reloaded.step(target).unwrap().points.len(), 1);
            assert_eq!(
                reloaded.step(target).unwrap().selected_conversation_id,
                chat
            );
            assert!(reloaded
                .events
                .iter()
                .any(|event| event.kind == "pointDeleted"
                    && event.detail["point"]["originalText"] == "First strength."));
            assert!(update(
                &app,
                state.revision,
                Action::DeletePoint { point_id: first }
            )
            .is_err());
            apply(&app, &mut state, Action::DeletePoint { point_id: second });
            assert!(load(&app).unwrap().viewing_point_id.is_none());
            assert!(state.step(target).unwrap().points.is_empty());
            assert_eq!(state.step(target).unwrap().selected_conversation_id, chat);
        }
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
        apply(&app, &mut state, Action::CompleteSummary);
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
                point_id: None,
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
    fn summary_progress_persists_separately_from_wording_decisions_and_browsing() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        assert_eq!(state.summary.phase, SummaryPhase::Writing);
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
        assert!(update(&app, state.revision, Action::CompleteSummary).is_err());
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
                evidence_ids: vec![],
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
        assert_eq!(state.summary.phase, SummaryPhase::Discussion);
        assert!(!state.completed(Step::Summary).unwrap());
        apply(
            &app,
            &mut state,
            Action::ViewSummary {
                view: SummaryView::Writing,
            },
        );
        state = load(&app).unwrap();
        assert_eq!(state.summary.phase, SummaryPhase::Discussion);
        assert_eq!(state.summary.view, SummaryView::Writing);
        assert_eq!(
            state.find_point(&id).unwrap().1.final_text.as_deref(),
            Some("Refined summary.")
        );
        apply(&app, &mut state, Action::CompleteSummary);
        state = load(&app).unwrap();
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert_eq!(state.current_step, Step::StrongPoints);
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
        assert!(state.require_complete(Step::Summary).is_err());
        keep(&app, &mut state, &id);
        apply(&app, &mut state, Action::CompleteSummary);
        assert_eq!(state.summary.phase, SummaryPhase::Completed);
        assert_eq!(state.current_step, Step::StrongPoints);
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

    fn advance(app: &ServiceContext, state: &mut Workflow) {
        apply(app, state, Action::Advance);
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
            evidence_ids: vec![],
        }
    }

    fn assessment_stage(app: &ServiceContext) -> Workflow {
        let mut state = load(app).unwrap();
        let id = add(app, &mut state, Step::Summary, "Original human summary.");
        keep(app, &mut state, &id);
        advance(app, &mut state);
        for step in [
            Step::StrongPoints,
            Step::WeakPoints,
            Step::Questions,
            Step::Feedback,
        ] {
            apply(app, &mut state, Action::SkipStep { step });
            advance(app, &mut state);
        }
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
                    min: 1,
                    max: 10,
                    description: String::new(),
                }],
            },
        );
        apply(
            app,
            &mut state,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "overall".into(),
                    value: Some(6),
                    rationale: "Human judgment.".into(),
                }],
            },
        );
        advance(app, &mut state);
        state
    }

    #[test]
    fn initializes_one_stable_workflow_without_touching_other_data() {
        let (temp, app) = fixture();
        let author = temp.path().join("author-comments.json");
        fs::write(&author, b"author-only").unwrap();
        let first = load(&app).unwrap();
        assert_eq!(first.current_step, Step::Summary);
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
        advance(&app, &mut state);

        let strength = add(&app, &mut state, Step::StrongPoints, "A useful method.");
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
                final_text: Some("The useful method improves this measured case.".into()),
            },
        );
        apply(
            &app,
            &mut state,
            Action::ProposePoints {
                step: Step::StrongPoints,
                texts: vec!["An unaccepted suggestion.".into()],
            },
        );
        let excluded = state.viewing_point_id.clone().unwrap();
        apply(
            &app,
            &mut state,
            Action::ResolvePoint {
                point_id: excluded,
                resolution: Resolution::Skipped,
                final_text: None,
            },
        );
        advance(&app, &mut state);

        let weak = add(&app, &mut state, Step::WeakPoints, "A discarded concern.");
        apply(
            &app,
            &mut state,
            Action::ResolvePoint {
                point_id: weak,
                resolution: Resolution::Discarded,
                final_text: None,
            },
        );
        advance(&app, &mut state);
        apply(
            &app,
            &mut state,
            Action::SkipStep {
                step: Step::Questions,
            },
        );
        advance(&app, &mut state);
        apply(
            &app,
            &mut state,
            Action::SkipStep {
                step: Step::Feedback,
            },
        );
        advance(&app, &mut state);
        apply(
            &app,
            &mut state,
            Action::ConfigureAssessment {
                dimensions: vec![Dimension {
                    id: "confidence".into(),
                    label: "Confidence".into(),
                    min: 1,
                    max: 5,
                    description: String::new(),
                }],
            },
        );
        apply(
            &app,
            &mut state,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "confidence".into(),
                    value: Some(4),
                    rationale: "I checked the experiments.".into(),
                }],
            },
        );
        advance(&app, &mut state);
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
            .contains("The useful method improves this measured case."));
        assert!(output.review.contains("Confidence: 4"));
        for excluded in [
            "An unwanted claim.",
            "An unaccepted suggestion.",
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
                point_id: Some(summary.clone()),
            },
        );
        assert_eq!(state.current_step, Step::Review);
        assert!(!state.outputs.as_ref().unwrap().stale);
        apply(
            &app,
            &mut state,
            Action::EditPoint {
                point_id: summary.clone(),
                text: "A corrected summary.".into(),
            },
        );
        assert_eq!(state.current_step, Step::Review);
        assert_eq!(state.assessment[0].value, Some(6));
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
        assert_eq!(state.summary.phase, SummaryPhase::Discussion);
        apply(&app, &mut state, Action::CompleteSummary);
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
                step: Step::Summary,
                point_id: None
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
    fn navigation_during_provider_request_does_not_invalidate_point_result() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(
            &app,
            &mut state,
            Step::Summary,
            "Exact original\nwith newlines.",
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
                point_id: None,
            },
        );
        apply(&app, &mut state, result);
        let point = state.find_point(&id).unwrap().1;
        assert_eq!(point.status, Status::AutoApproved);
        assert_eq!(
            point.final_text.as_deref(),
            Some("Exact original\nwith newlines.")
        );
    }

    #[test]
    fn empty_agreement_or_proposed_edit_cannot_autoapprove() {
        let (_temp, app) = fixture();
        let mut state = load(&app).unwrap();
        let id = add(&app, &mut state, Step::Summary, "Original.");
        for (response, proposal) in [
            ("", None),
            ("This looks good to me.", Some("A different claim.")),
        ] {
            let action = result_action(&state, &id, response, proposal, Verdict::NoChanges);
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
        assert!(update(&app, 0, Action::Advance).is_err());
        assert!(update(
            &app,
            0,
            Action::View {
                step: Step::Assessment,
                point_id: None
            }
        )
        .is_err());
        assert!(update(
            &app,
            0,
            Action::SkipStep {
                step: Step::Summary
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
        advance(&app, &mut state);
        apply(
            &app,
            &mut state,
            Action::ProposePoints {
                step: Step::StrongPoints,
                texts: vec!["Proposed strength".into()],
            },
        );
        let ai_point = state.viewing_point_id.clone().unwrap();
        assert!(update(
            &app,
            state.revision,
            Action::ResolvePoint {
                point_id: ai_point,
                resolution: Resolution::KeptOriginal,
                final_text: None
            }
        )
        .is_err());
        assert!(update(&app, state.revision, Action::Advance).is_err());
    }

    #[test]
    fn scores_are_human_entered_validated_and_survive_restart() {
        let (_temp, app) = fixture();
        let mut state = minimal_review(&app);
        let dimensions = vec![Dimension {
            id: "overall".into(),
            label: "Recommendation".into(),
            min: 1,
            max: 7,
            description: "Conference scale".into(),
        }];
        apply(&app, &mut state, Action::ConfigureAssessment { dimensions });
        assert!(update(
            &app,
            state.revision,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "overall".into(),
                    value: Some(9),
                    rationale: String::new()
                }]
            }
        )
        .is_err());
        let small_scale = vec![Dimension {
            id: "overall".into(),
            label: "Recommendation".into(),
            min: 1,
            max: 3,
            description: String::new(),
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
        assert_eq!(restored.dimensions[0].max, 3);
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
    fn every_configured_dimension_requires_a_human_score_before_review_generation() {
        let (_temp, app) = fixture();
        let mut state = assessment_stage(&app);
        apply(
            &app,
            &mut state,
            Action::SetAssessment {
                scores: vec![Score {
                    dimension_id: "overall".into(),
                    value: Some(7),
                    rationale: String::new(),
                }],
            },
        );
        assert!(update(&app, state.revision, Action::Advance)
            .unwrap_err()
            .contains("every configured"));
        assert_eq!(load(&app).unwrap().current_step, Step::Assessment);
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
        advance(&app, &mut state);
        // Adding a new configured dimension after reaching Review invalidates
        // generation until the human explicitly supplies its value too.
        let mut dimensions = state.dimensions.clone();
        dimensions.push(Dimension {
            id: "reproducibility".into(),
            label: "Reproducibility".into(),
            min: 1,
            max: 5,
            description: String::new(),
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
        assert!(load(&app).unwrap_err().contains("Choose the files to review"));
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
