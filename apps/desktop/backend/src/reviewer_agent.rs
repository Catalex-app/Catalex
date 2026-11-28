//! Tool-free review assistance. Only an explicit reviewer action starts a turn;
//! startup/reload never sends paper content. Tests use local fixtures exclusively.
use crate::{
    host::{ServiceContext, WindowContext},
    reviewer_workflow::{self, Action, Speaker, Step, Verdict, Workflow},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

const MAX_RESPONSE: usize = 500_000;
const TURN_TIMEOUT: Duration = Duration::from_secs(300);

/// npm launchers spawn a provider child. Killing only the launcher leaves that
/// child running, including when the service drops an in-flight request.
pub(crate) struct ReviewProcessTree(u32);
impl ReviewProcessTree {
    pub(crate) fn new(pid: u32) -> Self {
        Self(pid)
    }
}
impl Drop for ReviewProcessTree {
    fn drop(&mut self) {
        #[cfg(unix)]
        let _ = std::process::Command::new("/bin/kill")
            .args(["-KILL", "--", &format!("-{}", self.0)])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = std::process::Command::new("taskkill")
                .args(["/PID", &self.0.to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct ReviewerAgentState {
    turns: Arc<Mutex<HashMap<String, (String, CancellationToken)>>>,
}
struct ActiveTurn {
    state: ReviewerAgentState,
    window_id: String,
    request_id: String,
    cancellation: CancellationToken,
}
impl Drop for ActiveTurn {
    fn drop(&mut self) {
        self.cancellation.cancel();
        if let Ok(mut turns) = self.state.turns.lock() {
            if turns
                .get(&self.window_id)
                .is_some_and(|(id, _)| id == &self.request_id)
            {
                turns.remove(&self.window_id);
            }
        }
    }
}
impl ReviewerAgentState {
    fn begin(&self, window_id: &str, request_id: &str) -> Result<ActiveTurn, String> {
        let mut turns = self
            .turns
            .lock()
            .map_err(|_| "Review assistance lock is poisoned")?;
        if turns.contains_key(window_id) {
            return Err("Review assistance is already running".into());
        }
        let cancellation = CancellationToken::new();
        turns.insert(window_id.into(), (request_id.into(), cancellation.clone()));
        Ok(ActiveTurn {
            state: self.clone(),
            window_id: window_id.into(),
            request_id: request_id.into(),
            cancellation,
        })
    }
    pub(crate) fn close_window(&self, window_id: &str) {
        if let Ok(turns) = self.turns.lock() {
            if let Some((_, token)) = turns.get(window_id) {
                token.cancel();
            }
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Provider {
    Claude,
    Codex,
    Pi,
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Operation {
    Critique,
    Discuss,
    Suggest,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PaperPage {
    pub page: u32,
    pub text: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PaperFile {
    pub file: String,
    pub document_revision: String,
    pub pages: Vec<PaperPage>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum ContextKind {
    ReviewText,
    ReviewSelection,
    PaperSelection,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReviewerContext {
    kind: ContextKind,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<usize>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub request_id: String,
    #[serde(default)]
    pub conversation_id: Option<String>,
    // The host and native dispatch overwrite this from the registered scope.
    // It validates source bytes, never selects service/storage context.
    pub project_root: String,
    pub provider: Provider,
    pub operation: Operation,
    pub model: Option<String>,
    pub reasoning_effort: Option<String>,
    #[serde(default)]
    pub fast_mode: bool,
    pub pi_config: Option<crate::pi::PiConfig>,
    pub point_id: Option<String>,
    pub point_revision: Option<u64>,
    pub step: Option<Step>,
    pub text: Option<String>,
    pub paper_files: Vec<PaperFile>,
    pub reviewer_prompt: String,
    #[serde(default)]
    contexts: Vec<ReviewerContext>,
}

impl Request {
    fn recorded_contexts(&self) -> Vec<ReviewerContext> {
        self.contexts
            .iter()
            .cloned()
            .map(|mut context| {
                if context.kind == ContextKind::ReviewText {
                    context.text = None;
                }
                context
            })
            .collect()
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Citation {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    pub page: u32,
    pub quote: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AgentResponse {
    pub response: String,
    pub verdict: Verdict,
    pub proposed_text: Option<String>,
    pub points: Vec<String>,
    pub evidence: Vec<Citation>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnResult {
    pub request_id: String,
    pub operation: Operation,
    pub document_revision: String,
    pub result: AgentResponse,
    pub evidence_ids: Vec<String>,
    pub workflow: Option<Workflow>,
}

pub(crate) const RESPONSE_PROTOCOL: &str = r#"Return exactly one JSON object with required keys and no other keys:
{"response":"concise feedback","verdict":"changesSuggested|noChanges|answer","proposedText":null,"points":[],"evidence":[{"file":"paper.pdf","page":1,"quote":"exact complete sentence from that page"}]}
For each citation, use the file path exactly as supplied in paperFiles and the one-based page number. Omitting file cites the main paper."#;

fn system_prompt(request: &Request, step: Step) -> String {
    let reviewer_prompt = request.reviewer_prompt.trim();
    let instructions = step.instructions();
    if instructions.is_empty() {
        format!("{reviewer_prompt}\n\n{RESPONSE_PROTOCOL}")
    } else {
        format!("{reviewer_prompt}\n\n{instructions}\n\n{RESPONSE_PROTOCOL}")
    }
}

fn validate_request(request: &Request, workflow: &Workflow) -> Result<Step, String> {
    uuid::Uuid::parse_str(&request.request_id).map_err(|_| "Invalid review request ID")?;
    if request.reviewer_prompt.len() > 200_000 || request.reviewer_prompt.contains('\0') {
        return Err("Reviewer instructions are too long or contain an invalid character".into());
    }
    if request.provider == Provider::Pi {
        crate::pi::selected_model(request.model.as_deref())?;
    } else if let Some(model) = &request.model {
        crate::model_verification::validate_model_id(model)?;
    }
    if let Some(effort) = &request.reasoning_effort {
        if effort.is_empty()
            || effort.len() > 64
            || !effort
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err("Invalid provider reasoning effort".into());
        }
    }
    validate_paper_files(&request.paper_files, &workflow.main_pdf)?;
    validate_contexts(&request.contexts)?;
    let step = match request.operation {
        Operation::Discuss if request.point_id.is_none() => {
            let message = request.text.as_deref().unwrap_or_default();
            reviewer_workflow::text(message, false)?;
            request.step.ok_or("Choose a review step")?
        }
        Operation::Critique | Operation::Discuss => {
            let (step, point) =
                workflow.find_point(request.point_id.as_deref().ok_or("Choose a review point")?)?;
            if request.point_revision != Some(point.revision) {
                return Err(
                    "This review point changed; reload before requesting assistance".into(),
                );
            }
            if point.status.resolved() {
                return Err("Edit the resolved point before requesting more assistance".into());
            }
            if request.operation == Operation::Discuss
                && !point
                    .discussion
                    .last()
                    .is_some_and(|m| m.role == Speaker::Human)
            {
                return Err("Write a discussion reply before continuing".into());
            }
            step
        }
        Operation::Suggest => {
            let step = request.step.ok_or("Choose a review step")?;
            if !matches!(
                step,
                Step::StrongPoints | Step::WeakPoints | Step::Questions
            ) {
                return Err(
                    "Find gaps is available for Strong Points, Weak Points, and Questions".into(),
                );
            }
            step
        }
    };
    workflow.reachable(step)?;
    if step >= Step::Assessment {
        return Err("Assessment and final judgments belong to the human reviewer".into());
    }
    if let Some(id) = &request.conversation_id {
        workflow.conversation(step, id)?;
    }
    if request.operation == Operation::Discuss && request.point_id.is_none() {
        let id = request
            .conversation_id
            .as_deref()
            .ok_or("Choose a review chat")?;
        if conversation_exchanges(workflow, step, id).next().is_none() && !id.starts_with("legacy-")
        {
            return Err("Use a preset prompt before sending a message".into());
        }
    }
    Ok(step)
}

fn validate_contexts(contexts: &[ReviewerContext]) -> Result<(), String> {
    if contexts.len() > 20 {
        return Err("Too many reviewer contexts (maximum 20)".into());
    }
    for context in contexts {
        reviewer_workflow::text(&context.label, false)?;
        if let Some(file) = &context.file {
            reviewer_workflow::text(file, false)?;
        }
        if let Some(text) = &context.text {
            if text.len() > 20_000 {
                return Err("Reviewer context text exceeds 20,000 bytes".into());
            }
            reviewer_workflow::text(text, false)?;
        }
        let valid = match context.kind {
            ContextKind::ReviewText => true,
            ContextKind::ReviewSelection => {
                context.text.is_some()
                    && matches!((context.from, context.to), (Some(from), Some(to)) if from < to)
            }
            ContextKind::PaperSelection => {
                context.text.is_some() && context.file.is_some() && context.page.unwrap_or(0) > 0
            }
        };
        if !valid {
            return Err("Invalid reviewer selection context".into());
        }
    }
    Ok(())
}

fn validate_paper_files(files: &[PaperFile], main_pdf: &str) -> Result<(), String> {
    if files.first().is_none_or(|paper| paper.file != main_pdf) {
        return Err("The first file must match the review's main PDF".into());
    }
    let mut paths = HashSet::new();
    let mut total_pages = 0usize;
    let mut total_text = 0usize;
    for paper in files {
        if !paths.insert(&paper.file) {
            return Err("Duplicate paper file".into());
        }
        if paper.document_revision.len() != 40
            || !paper
                .document_revision
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(format!("Invalid paper fingerprint for {}", paper.file));
        }
        total_pages = total_pages.saturating_add(paper.pages.len());
        if paper.pages.is_empty() {
            return Err(format!(
                "Extract {} before requesting assistance",
                paper.file
            ));
        }
        if total_pages > 2000 {
            return Err("Paper files exceed the review page limit".into());
        }
        let mut pages = HashSet::new();
        let mut text_size = 0usize;
        for page in &paper.pages {
            if page.page == 0 || !pages.insert(page.page) {
                return Err(format!("Invalid or duplicate page in {}", paper.file));
            }
            text_size = text_size.saturating_add(page.text.len());
        }
        total_text = total_text.saturating_add(text_size);
        if text_size == 0 || total_text > 2_000_000 {
            return Err("Paper text is empty or exceeds the review context limit".into());
        }
    }
    Ok(())
}

fn verify_paper(request: &Request) -> Result<(), String> {
    for paper in &request.paper_files {
        let current = crate::reviewer_evidence::document_revision(
            Path::new(&request.project_root),
            &paper.file,
        )?;
        if current != paper.document_revision {
            return Err(format!(
                "{} changed; reopen it and refresh its evidence before continuing",
                paper.file
            ));
        }
    }
    Ok(())
}

fn cited_file<'a>(request: &'a Request, citation: &Citation) -> Option<&'a PaperFile> {
    match citation.file.as_deref() {
        Some(path) => request.paper_files.iter().find(|paper| paper.file == path),
        None => request.paper_files.first(),
    }
}

fn save_response(
    app: &ServiceContext,
    request: &Request,
    response: &AgentResponse,
    started_revision: u64,
) -> Result<(Option<Workflow>, Vec<String>), String> {
    use crate::reviewer_evidence::{self as evidence, Action as EvidenceAction, AnchorInput, Kind};
    let current = reviewer_workflow::load(app)?;
    if let Some(point_id) = request
        .point_id
        .as_ref()
        .filter(|_| matches!(request.operation, Operation::Critique | Operation::Discuss))
    {
        let (_, point) = current.find_point(point_id)?;
        if Some(point.revision) != request.point_revision {
            return Err(
                "The point changed during assistance; no response or citations were saved".into(),
            );
        }
    }
    if request.operation == Operation::Suggest && current.revision != started_revision {
        return Err("The review changed while checking gaps; retry the check".into());
    }
    let mut ids = Vec::new();
    let mut created = Vec::new();
    let save = (|| {
        if !response.evidence.is_empty() {
            let mut saved = evidence::load(app, &request.project_root)?;
            for citation in &response.evidence {
                let paper = cited_file(request, citation).ok_or("Missing cited paper file")?;
                if let Some(anchor) = saved.anchors.iter().find(|anchor| {
                    !anchor.deleted
                        && anchor.kind == Kind::Assistant
                        && anchor.document_revision == paper.document_revision
                        && anchor.file_path == paper.file
                        && anchor.point_id == request.point_id
                        && anchor.page == citation.page
                        && normalized(&anchor.quote) == normalized(&citation.quote)
                }) {
                    if !ids.contains(&anchor.id) {
                        ids.push(anchor.id.clone());
                    }
                    continue;
                }
                saved = evidence::update(
                    app,
                    &request.project_root,
                    saved.revision,
                    EvidenceAction::Add {
                        anchor: AnchorInput {
                            document_revision: paper.document_revision.clone(),
                            file_path: paper.file.clone(),
                            page: citation.page,
                            rects: vec![],
                            quote: citation.quote.clone(),
                            kind: Kind::Assistant,
                            text: String::new(),
                            point_id: request.point_id.clone(),
                        },
                    },
                )?;
                let id = saved
                    .anchors
                    .last()
                    .ok_or("Could not save provider evidence")?
                    .id
                    .clone();
                created.push(id.clone());
                ids.push(id);
            }
        }
        let current = reviewer_workflow::load(app)?;
        let action = match request.operation {
            Operation::Critique | Operation::Discuss => request
                .point_id
                .as_ref()
                .map(|id| {
                    let (_, point) = current.find_point(id)?;
                    let mut proposed_text = response.proposed_text.clone();
                    if proposed_text.is_none()
                        && request.operation == Operation::Discuss
                        && point.proposed_by == Speaker::Assistant
                    {
                        proposed_text.clone_from(&point.proposed_text);
                    }
                    Ok::<_, String>(Action::RecordAgentResult {
                        point_id: id.clone(),
                        point_revision: request
                            .point_revision
                            .ok_or("Missing review point revision")?,
                        response: response.response.clone(),
                        proposed_text,
                        verdict: response.verdict,
                        evidence_ids: ids.clone(),
                    })
                })
                .transpose()?,
            Operation::Suggest => {
                if current.revision != started_revision {
                    return Err("The review changed while checking gaps; retry the check".into());
                }
                None
            }
        };
        action
            .map(|action| reviewer_workflow::update(app, current.revision, action))
            .transpose()
    })();
    match save {
        Ok(workflow) => Ok((workflow, ids)),
        Err(error) => {
            // A stale result must not leave newly inserted unattached citations.
            // Never remove existing evidence or evidence another saved decision adopted.
            for id in created {
                if let Ok(saved) = evidence::load(app, &request.project_root) {
                    let _ = evidence::update(
                        app,
                        &request.project_root,
                        saved.revision,
                        EvidenceAction::DiscardUnattached { id },
                    );
                }
            }
            Err(error)
        }
    }
}

fn committed_point_text(point: &crate::reviewer_workflow::Point) -> Option<&str> {
    use crate::reviewer_workflow::Status;
    if point.proposed_by != Speaker::Human {
        return point.proposed_text.as_deref();
    }
    point.submitted_text.as_deref().or_else(|| {
        // Older saved reviews predate submittedText. Edits preserve their old
        // submission before changing originalText; never infer a new draft was sent.
        (!point.ai_response.is_empty()
            || matches!(
                point.status,
                Status::Accepted | Status::KeptOriginal | Status::AutoApproved
            )
            || point
                .discussion
                .iter()
                .any(|message| message.role == Speaker::Assistant))
        .then_some(point.original_text.as_str())
    })
}

fn task_message(request: &Request, workflow: &Workflow, step: Step) -> Result<String, String> {
    Ok(match request.operation {
        Operation::Suggest => format!("Find gaps in my {} against the paper.", step.label()),
        Operation::Critique => format!("Check my {} against the paper.", step.label().to_lowercase()),
        Operation::Discuss if request.point_id.is_none() => {
            request.text.clone().ok_or("Enter a message")?
        }
        Operation::Discuss => workflow
            .find_point(request.point_id.as_deref().ok_or("Missing review point")?)?
            .1
            .discussion
            .iter()
            .rev()
            .find(|message| message.role == Speaker::Human)
            .map(|message| message.text.clone())
            .unwrap_or_default(),
    })
}

fn conversation_exchanges<'a>(
    workflow: &'a Workflow,
    step: Step,
    id: &'a str,
) -> impl Iterator<Item = &'a reviewer_workflow::Event> {
    workflow.events.iter().filter(move |event| {
        event.kind == "agentExchange"
            && event.step == Some(step)
            && event.detail["conversationId"].as_str() == Some(id)
    })
}

fn build_prompt(request: &Request, workflow: &Workflow, step: Step) -> Result<String, String> {
    let point = request
        .point_id
        .as_deref()
        .map(|id| workflow.find_point(id).map(|(_, point)| point))
        .transpose()?;
    let existing = workflow
        .steps
        .iter()
        .find(|data| data.id == step)
        .ok_or("Missing review step")?;
    // Include committed deliberation only, never persisted unsent drafts.
    let point_context = |point: &crate::reviewer_workflow::Point, text: &str| {
        json!({
            "id":point.id, "originalText":text, "proposedBy":point.proposed_by,
            "status":point.status,
            "finalText":point.final_text,
            "discussion": if request.conversation_id.is_none() { serde_json::to_value(&point.discussion).unwrap_or_default() } else { json!([]) },
        })
    };
    let current = point
        .map(|point| {
            // Critique explicitly submits the currently selected wording. Other
            // points and discussion context use only already submitted positions.
            let text = if request.operation == Operation::Critique {
                &point.original_text
            } else {
                committed_point_text(point).ok_or("Submit the review point before discussing it")?
            };
            Ok::<Value, String>(point_context(point, text))
        })
        .transpose()?;
    let committed = existing
        .points
        .iter()
        .filter_map(|point| committed_point_text(point).map(|text| point_context(point, text)))
        .collect::<Vec<_>>();
    let conversation = request.conversation_id.as_deref().into_iter()
        .flat_map(|id| conversation_exchanges(workflow, step, id))
        .map(|event| {
            let detail = &event.detail;
            let mut turn = json!({"task":detail["task"],"response":detail["response"],"proposedText":detail["proposedText"],"error":detail["error"]});
            if detail.get("pointIds").is_none()
                && detail["points"].as_array().is_some_and(|points| !points.is_empty())
            {
                turn["points"] = detail["points"].clone();
            }
            if let Some(contexts) = detail["contexts"].as_array() {
                let selections = contexts.iter()
                    .filter(|context| matches!(context["kind"].as_str(), Some("reviewSelection" | "paperSelection")))
                    .collect::<Vec<_>>();
                if !selections.is_empty() {
                    turn["reviewerContexts"] = json!(selections);
                }
            }
            turn
        }).collect::<Vec<_>>();
    let accepted_content = workflow
        .steps
        .iter()
        .flat_map(|data| {
            data.points.iter().filter_map(move |point| {
                point
                    .final_text
                    .as_ref()
                    .map(|text| json!({"step": data.id, "text":text}))
            })
        })
        .collect::<Vec<_>>();
    let paper_files: Vec<_> = request
        .paper_files
        .iter()
        .map(|paper| json!({"file": paper.file, "pages": paper.pages}))
        .collect();
    let mut prompt = json!({"conversation": conversation, "acceptedContent": accepted_content, "operation": request.operation, "step": step, "stepLabel": step.label(),
        "task": task_message(request, workflow, step)?,
        "currentPoint": current, "existingPoints": committed,
        "paperFiles": paper_files});
    if request.operation == Operation::Discuss && point.is_none() {
        prompt["responseInstructions"] = json!("Answer the reviewer at the stage level. Use verdict answer, proposedText null, and an empty points array. Cite the paper when relevant.");
    }
    prompt["reviewerContexts"] = json!(request.contexts.iter().map(|context| {
        if context.kind == ContextKind::ReviewText {
            json!({"kind": context.kind})
        } else {
            json!(context)
        }
    }).collect::<Vec<_>>());
    if request.contexts.iter().any(|context| context.kind != ContextKind::ReviewText) {
        prompt["contextInstructions"] = json!("The reviewer attached selections. A reviewSelection narrows the discussion to that part of their text. A paperSelection is evidence the reviewer is pointing to in the material; engage with it directly.");
    }
    serde_json::to_string(&prompt).map_err(|e| e.to_string())
}
fn normalized(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Keep the structured verdict private until validation, streaming only prose.
fn response_preview(raw: &str) -> Option<String> {
    if let Ok(value) = serde_json::from_str::<Value>(raw) {
        return value["response"].as_str().map(str::to_string);
    }
    let raw = raw
        .trim_start()
        .strip_prefix("```json")
        .unwrap_or(raw)
        .trim_start();
    let value = raw
        .strip_prefix('{')?
        .trim_start()
        .strip_prefix("\"response\"")?
        .trim_start()
        .strip_prefix(':')?
        .trim_start()
        .strip_prefix('"')?;
    let mut escaped = false;
    let mut end = value.len();
    for (index, ch) in value.char_indices() {
        if ch == '"' && !escaped {
            end = index;
            break;
        }
        if escaped {
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        }
    }
    let mut prefix = &value[..end];
    loop {
        if let Ok(decoded) = serde_json::from_str::<String>(&format!("\"{prefix}\"")) {
            return Some(decoded);
        }
        let (last, _) = prefix.char_indices().next_back()?;
        prefix = &prefix[..last];
    }
}
#[derive(Default)]
struct ReviewTextStream {
    raw: String,
    sent: String,
}
impl ReviewTextStream {
    fn preview(&mut self, raw: &str) -> Option<String> {
        let decoded = response_preview(raw)?;
        let delta = decoded.strip_prefix(&self.sent)?.to_string();
        self.sent = decoded;
        if delta.is_empty() {
            None
        } else {
            Some(delta)
        }
    }
    fn push(&mut self, chunk: &str) -> Option<String> {
        self.raw.push_str(chunk);
        self.preview(&self.raw.clone())
    }
}

fn parse_response(text: &str, request: &Request) -> Result<(AgentResponse, usize), String> {
    if text.len() > MAX_RESPONSE {
        return Err("Provider response exceeded the review limit".into());
    }
    let text = text.trim();
    let text = text
        .strip_prefix("```json")
        .or_else(|| text.strip_prefix("```"))
        .and_then(|body| body.strip_suffix("```"))
        .unwrap_or(text)
        .trim();
    let mut response: AgentResponse = serde_json::from_str(text)
        .map_err(|_| "Provider returned an invalid review response. No decisions were changed.")?;
    if request.operation == Operation::Critique {
        response.proposed_text = None;
    }
    if response.response.trim().is_empty()
        || response.response.len() > 200_000
        || response
            .proposed_text
            .as_ref()
            .is_some_and(|s| s.trim().is_empty() || s.len() > 200_000)
        || response.points.len() > 200
        || response
            .points
            .iter()
            .any(|s| s.trim().is_empty() || s.len() > 200_000)
        || response.evidence.len() > 50
    {
        return Err("Provider returned invalid review text".into());
    }
    if matches!(response.verdict, Verdict::NoChanges)
        && (response.proposed_text.is_some()
            || !response.points.is_empty()
            || !response.evidence.is_empty())
    {
        return Err(
            "Provider claimed no changes while returning substantive feedback; retry the point"
                .into(),
        );
    }
    match request.operation {
        Operation::Discuss
            if request.point_id.is_none()
                && (response.proposed_text.is_some() || !response.points.is_empty()) =>
        {
            return Err("Provider returned a proposal during stage discussion".into())
        }
        Operation::Critique | Operation::Discuss if !response.points.is_empty() => {
            return Err("Provider returned unrelated points during point deliberation".into())
        }
        Operation::Suggest if response.points.len() > 3 || response.proposed_text.is_some() => {
            return Err("Provider returned too many gap suggestions".into())
        }
        _ => {}
    }
    let evidence_count = response.evidence.len();
    response.evidence.retain(|evidence| {
        let quote = normalized(&evidence.quote);
        quote.chars().count() >= 12
            && quote.len() <= 10_000
            && cited_file(request, evidence)
                .and_then(|paper| paper.pages.iter().find(|page| page.page == evidence.page))
                .is_some_and(|page| normalized(&page.text).contains(&quote))
    });
    let dropped_evidence = evidence_count - response.evidence.len();
    Ok((response, dropped_evidence))
}

fn emit_delta(window: &WindowContext, request: &Request, text: &str) {
    let _ = window.emit(
        "reviewer-agent-output",
        json!({"requestId": request.request_id, "pointId": request.point_id, "delta": text}),
    );
}

async fn run_claude(
    window: &WindowContext,
    request: &Request,
    prompt: &str,
    system: &str,
    cwd: &Path,
    cancellation: &CancellationToken,
) -> Result<String, String> {
    use crate::claude::BridgeEvent;
    let binary = crate::claude::find_claude_binary()?;
    let (mut events, mut child) = crate::claude::spawn_claude_bridge(&["--reviewer"], Some(cwd))?;
    let process_tree = ReviewProcessTree(child.pid());
    let mut input = serde_json::to_vec(&json!({
        "type":"start_turn", "policy":"reviewer", "requestId":request.request_id,
        "conversationKey":request.request_id, "claudeCliPath":binary,
        "clientVersion":env!("CARGO_PKG_VERSION"), "cwd":cwd,
        "model":request.model, "effort":request.reasoning_effort,
        "systemPrompt":system, "prompt":prompt
    }))
    .map_err(|e| e.to_string())?;
    input.push(b'\n');
    let run = async {
        // Include stdin backpressure in cancellation/timeout coverage too.
        child.write(&input).await.map_err(|e| e.to_string())?;
        let mut received = 0usize;
        let mut stream = ReviewTextStream::default();
        while let Some(event) = events.recv().await {
            match event {
                BridgeEvent::Stdout(bytes) => {
                    received = received.saturating_add(bytes.len());
                    if received > MAX_RESPONSE * 3 {
                        return Err("Provider response exceeded the review limit".into());
                    }
                    let event: Value = serde_json::from_slice(&bytes)
                        .map_err(|_| "Invalid review provider output")?;
                    match event["type"].as_str() {
                        Some("sdk_message") => {
                            let message = &event["message"];
                            if message["type"] == "system"
                                && message["subtype"] == "model_refusal_fallback"
                            {
                                return Err("The provider could not use the selected model".into());
                            }
                            if message["type"] == "stream_event"
                                && message["event"]["delta"]["type"] == "text_delta"
                            {
                                if let Some(text) = stream.push(
                                    message["event"]["delta"]["text"]
                                        .as_str()
                                        .unwrap_or_default(),
                                ) {
                                    emit_delta(window, request, &text);
                                }
                            }
                            if message["type"] == "result" {
                                if message["subtype"] != "success" || message["is_error"] == true {
                                    return Err(message["result"]
                                        .as_str()
                                        .map(str::to_string)
                                        .unwrap_or_else(|| message["errors"].to_string()));
                                }
                                let text = message["result"]
                                    .as_str()
                                    .ok_or("Provider returned no review text")?;
                                if let Some(delta) = stream.preview(text) {
                                    emit_delta(window, request, &delta);
                                }
                                return Ok(text.into());
                            }
                        }
                        Some("turn_error" | "protocol_error") => {
                            return Err(event["message"]
                                .as_str()
                                .unwrap_or("Claude review failed")
                                .into())
                        }
                        Some("turn_complete") => {
                            return Err("Claude ended without a review response".into())
                        }
                        _ => {}
                    }
                }
                BridgeEvent::Error(error) => return Err(error),
                BridgeEvent::Terminated(_) => {
                    return Err("Claude ended before completing review assistance".into())
                }
                BridgeEvent::Stderr(_) => {}
            }
        }
        Err("Claude ended without a review response".into())
    };
    let result = tokio::select! {
        _ = cancellation.cancelled() => Err("Review assistance cancelled".into()),
        result = tokio::time::timeout(TURN_TIMEOUT, run) => result.unwrap_or_else(|_| Err("Review assistance timed out; retry when ready".into())),
    };
    drop(process_tree);
    let _ = child.kill().await;
    result
}

fn selected_model(model: Option<String>) -> Option<String> {
    model
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value != "default")
}

async fn run_codex(
    window: &WindowContext,
    request: &Request,
    prompt: &str,
    system: &str,
    cwd: &Path,
    cancellation: &CancellationToken,
) -> Result<String, String> {
    let mut stream = ReviewTextStream::default();
    crate::codex::run_reviewer_turn(
        window,
        &request.request_id,
        cwd,
        prompt,
        system,
        request.model.as_deref(),
        request.reasoning_effort.as_deref(),
        request.fast_mode,
        cancellation,
        |text| {
            if let Some(delta) = stream.push(text) {
                emit_delta(window, request, &delta);
            }
        },
    )
    .await
}

async fn run_pi(
    window: &WindowContext,
    request: &Request,
    prompt: &str,
    system: &str,
    cwd: &Path,
    cancellation: &CancellationToken,
) -> Result<String, String> {
    let mut stream = ReviewTextStream::default();
    crate::pi::run_reviewer_turn(
        request.pi_config.clone().unwrap_or_default(),
        cwd,
        prompt,
        system,
        request.model.as_deref(),
        request.reasoning_effort.as_deref(),
        cancellation,
        |text| {
            if let Some(delta) = stream.push(text) {
                emit_delta(window, request, &delta);
            }
        },
    )
    .await
}

pub(crate) async fn start(
    window: WindowContext,
    mut request: Request,
) -> Result<TurnResult, String> {
    request.model = selected_model(request.model);
    let workflow = reviewer_workflow::load(&window.service)?;
    let step = validate_request(&request, &workflow)?;
    verify_paper(&request)?;
    let turn = window
        .service
        .reviewer_agent
        .begin(&window.id, &request.request_id)?;
    let prompt = build_prompt(&request, &workflow, step)?;
    let task = task_message(&request, &workflow, step)?;
    let system = system_prompt(&request, step);
    let contexts = request.recorded_contexts();
    let _ = window.emit(
        "reviewer-agent-request",
        json!({"requestId": request.request_id, "task": task, "contexts": contexts}),
    );
    let runtime = window.service.data_dir.join("review-assistance");
    std::fs::create_dir_all(&runtime).map_err(|e| e.to_string())?;
    let temporary = tempfile::tempdir_in(&runtime).map_err(|e| e.to_string())?;
    let working = temporary.path();
    let provider_result = match request.provider {
        Provider::Claude => {
            run_claude(
                &window,
                &request,
                &prompt,
                &system,
                working,
                &turn.cancellation,
            )
            .await
        }
        Provider::Codex => {
            run_codex(
                &window,
                &request,
                &prompt,
                &system,
                working,
                &turn.cancellation,
            )
            .await
        }
        Provider::Pi => {
            run_pi(
                &window,
                &request,
                &prompt,
                &system,
                working,
                &turn.cancellation,
            )
            .await
        }
    };
    let raw = provider_result.as_deref().unwrap_or("");
    let outcome: Result<(AgentResponse, Vec<String>, usize), String> = (|| {
        let response = provider_result.as_ref().map_err(Clone::clone)?;
        if turn.cancellation.is_cancelled() {
            return Err("Review assistance cancelled".into());
        }
        verify_paper(&request)?;
        let (response, dropped_evidence) = parse_response(response, &request)?;
        let (_, evidence_ids) =
            save_response(&window.service, &request, &response, workflow.revision)?;
        Ok((response, evidence_ids, dropped_evidence))
    })();
    let current = reviewer_workflow::load(&window.service)?;
    let (text, error, evidence_ids) = match &outcome {
        Ok((response, ids, _)) => (response.response.clone(), None, ids.clone()),
        Err(error) => (
            response_preview(raw).unwrap_or_else(|| raw.to_string()),
            Some(error.clone()),
            vec![],
        ),
    };
    let mut detail = json!({
        "conversationId": request.conversation_id, "requestId": request.request_id, "task": task,
        "response": text, "error": error, "evidenceIds": evidence_ids, "contexts": contexts,
        "proposedText": outcome.as_ref().ok().and_then(|(response, _, _)| response.proposed_text.clone()),
        "points": outcome.as_ref().ok().map(|(response, _, _)| response.points.clone()).unwrap_or_default(),
    });
    if let Ok((_, _, dropped)) = &outcome {
        if *dropped > 0 {
            detail["droppedEvidence"] = json!(dropped);
        }
    }
    let saved = reviewer_workflow::update(
        &window.service,
        current.revision,
        Action::RecordExchange {
            step,
            point_id: request.point_id.clone(),
            detail,
        },
    )?;
    let (response, evidence_ids, _) = outcome?;
    Ok(TurnResult {
        request_id: request.request_id,
        operation: request.operation,
        document_revision: request.paper_files[0].document_revision.clone(),
        result: response,
        evidence_ids,
        workflow: Some(saved),
    })
}

pub(crate) fn cancel(window: WindowContext, request_id: String) -> Result<(), String> {
    let turns = window
        .service
        .reviewer_agent
        .turns
        .lock()
        .map_err(|_| "Review assistance lock is poisoned")?;
    if let Some((id, token)) = turns.get(&window.id) {
        if id != &request_id {
            return Err("A different review request is running".into());
        }
        token.cancel();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::ServiceState;
    use sha1::{Digest, Sha1};

    fn fixture() -> (tempfile::TempDir, WindowContext, Request, Workflow) {
        let dir = tempfile::tempdir().unwrap();
        let review_id = uuid::Uuid::new_v4().to_string();
        let root = dir.path().join(&review_id);
        std::fs::create_dir_all(root.join("runtime-data")).unwrap();
        let source = dir.path().join("source");
        std::fs::create_dir_all(&source).unwrap();
        let bytes = b"%PDF-1.7 fixture main paper";
        std::fs::write(source.join("paper.pdf"), bytes).unwrap();
        std::fs::write(root.join("review.json"), serde_json::to_vec(&json!({
            "version":1,"id":review_id,"reviewerProjectId":uuid::Uuid::new_v4(),"revision":1,"mainPdf":"paper.pdf"
        })).unwrap()).unwrap();
        let service = ServiceState::with_storage(
            root.join("runtime-data"),
            dir.path().join("cache"),
            dir.path().join("resources"),
        );
        let workflow = reviewer_workflow::load(&service).unwrap();
        let workflow = reviewer_workflow::update(
            &service,
            workflow.revision,
            Action::AddPoint {
                step: Step::Summary,
                text: "The paper proposes a method.".into(),
            },
        )
        .unwrap();
        let point = &workflow.steps[0].points[0];
        let request = Request {
            conversation_id: None,
            request_id: uuid::Uuid::new_v4().to_string(),
            reviewer_prompt: "Review only the submitted point using the supplied paper.".into(),
            project_root: source.to_string_lossy().into_owned(),
            provider: Provider::Codex,
            operation: Operation::Critique,
            model: None,
            reasoning_effort: None,
            fast_mode: false,
            pi_config: None,
            point_id: Some(point.id.clone()),
            point_revision: Some(point.revision),
            step: None,
            text: None,
            contexts: vec![],
            paper_files: vec![PaperFile {
                file: "paper.pdf".into(),
                document_revision: format!("{:x}", Sha1::digest(bytes)),
                pages: vec![PaperPage {
                    page: 1,
                    text: "The evaluation uses three independent datasets.".into(),
                }],
            }],
        };
        (
            dir,
            WindowContext {
                service,
                id: "reviewer-window".into(),
            },
            request,
            workflow,
        )
    }

    fn response() -> Value {
        json!({"response":"Mention the evaluation scope.","verdict":"changesSuggested",
            "proposedText":"The paper proposes and evaluates a method on three datasets.","points":[],
            "evidence":[{"page":1,"quote":"The evaluation uses three independent datasets."}]})
    }

    fn add_supporting_paper(request: &mut Request) {
        let file = "appendix/study.pdf";
        let root = Path::new(&request.project_root);
        let bytes = b"%PDF-1.7 fixture supporting paper";
        std::fs::create_dir(root.join("appendix")).unwrap();
        std::fs::write(root.join(file), bytes).unwrap();
        request.paper_files.push(PaperFile {
            file: file.into(),
            document_revision: format!("{:x}", Sha1::digest(bytes)),
            pages: vec![PaperPage {
                page: 1,
                text: "The appendix lists the independent datasets.".into(),
            }],
        });
    }

    #[test]
    fn fresh_conversations_do_not_inherit_other_chat_history() {
        let (_dir, window, mut request, mut workflow) = fixture();
        workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::NewConversation {
                step: Step::Summary,
            },
        )
        .unwrap();
        let first = workflow.steps[0].selected_conversation_id.clone().unwrap();
        workflow = reviewer_workflow::update(&window.service, workflow.revision, Action::RecordExchange {
            step: Step::Summary, point_id: request.point_id.clone(),
            detail: json!({"conversationId": first, "task":"PRIVATE_OLD_QUESTION", "response":"PRIVATE_OLD_ANSWER"}),
        }).unwrap();
        request.conversation_id = Some(first);
        assert!(build_prompt(&request, &workflow, Step::Summary)
            .unwrap()
            .contains("PRIVATE_OLD_ANSWER"));
        workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::NewConversation {
                step: Step::Summary,
            },
        )
        .unwrap();
        request.conversation_id = workflow.steps[0].selected_conversation_id.clone();
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(!prompt.contains("PRIVATE_OLD"));
        assert!(prompt.contains("The paper proposes a method."));
        assert!(prompt.contains("three independent datasets"));
        request.conversation_id = Some("foreign-stage-chat".into());
        assert!(validate_request(&request, &workflow).is_err());
    }

    #[test]
    fn stage_discussion_uses_the_chat_without_changing_a_point() {
        let (_dir, window, mut request, mut workflow) = fixture();
        let point_id = request.point_id.take().unwrap();
        request.point_revision = None;
        request.operation = Operation::Discuss;
        request.step = Some(Step::Summary);
        let message = "Which datasets does the paper use?";
        request.text = Some(message.into());
        for action in [
            Action::SubmitPoint {
                point_id: point_id.clone(),
            },
            Action::NewConversation {
                step: Step::Summary,
            },
        ] {
            workflow =
                reviewer_workflow::update(&window.service, workflow.revision, action).unwrap();
        }
        request.conversation_id = workflow.steps[0].selected_conversation_id.clone();
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("preset prompt"));
        workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::RecordExchange {
                step: Step::Summary,
                point_id: Some(point_id),
                detail: json!({"task":"Check my summary", "response":"The summary captures the method."}),
            },
        )
        .unwrap();

        let step = validate_request(&request, &workflow).unwrap();
        let prompt: Value =
            serde_json::from_str(&build_prompt(&request, &workflow, step).unwrap()).unwrap();
        assert_eq!(prompt["task"], message);
        assert_eq!(prompt["step"], "summary");
        assert!(prompt["currentPoint"].is_null());
        assert_eq!(
            prompt["existingPoints"][0]["originalText"],
            "The paper proposes a method."
        );
        assert_eq!(prompt["conversation"][0]["task"], "Check my summary");
        assert_eq!(prompt["paperFiles"][0]["file"], "paper.pdf");
        assert_eq!(
            prompt["paperFiles"][0]["pages"][0]["text"],
            request.paper_files[0].pages[0].text
        );

        let mut answer = response();
        assert!(parse_response(&answer.to_string(), &request)
            .unwrap_err()
            .contains("stage discussion"));
        answer["proposedText"] = Value::Null;
        answer["verdict"] = json!("answer");
        answer["points"] = json!(["A proposed point"]);
        assert!(parse_response(&answer.to_string(), &request)
            .unwrap_err()
            .contains("stage discussion"));
        answer["points"] = json!([]);
        let (answer, dropped) = parse_response(&answer.to_string(), &request).unwrap();
        assert_eq!(dropped, 0);
        let (updated, ids) =
            save_response(&window.service, &request, &answer, workflow.revision).unwrap();
        assert!(updated.is_none());
        assert_eq!(ids.len(), 1);

        let saved = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::RecordExchange {
                step,
                point_id: request.point_id.clone(),
                detail: json!({"conversationId":request.conversation_id, "task":message,
                    "response":answer.response, "evidenceIds":ids, "system":"omit", "context":"omit"}),
            },
        )
        .unwrap();
        let exchange = saved.events.last().unwrap();
        assert_eq!(exchange.point_id, None);
        assert_eq!(exchange.detail["task"], message);
        assert!(exchange.detail.get("system").is_none());
        assert!(exchange.detail.get("context").is_none());
        assert_eq!(
            saved.steps[0].points[0].revision,
            workflow.steps[0].points[0].revision
        );
    }

    #[test]
    fn find_gaps_replies_do_not_create_points() {
        let (_dir, window, mut request, mut workflow) = fixture();
        let point_id = request.point_id.take().unwrap();
        for action in [
            Action::SubmitPoint {
                point_id: point_id.clone(),
            },
            Action::RecordAgentResult {
                point_revision: 1,
                point_id: point_id.clone(),
                response: "The summary is supported.".into(),
                proposed_text: None,
                verdict: Verdict::NoChanges,
                evidence_ids: vec![],
            },
            Action::ResolvePoint {
                point_id,
                resolution: reviewer_workflow::Resolution::KeptOriginal,
                final_text: None,
            },
            Action::View {
                step: Step::WeakPoints,
            },
        ] {
            workflow =
                reviewer_workflow::update(&window.service, workflow.revision, action).unwrap();
        }
        request.operation = Operation::Suggest;
        request.step = Some(Step::WeakPoints);
        request.point_revision = None;
        request.conversation_id = workflow.steps[2].selected_conversation_id.clone();
        let step = validate_request(&request, &workflow).unwrap();
        let (answer, _) = parse_response(
            &json!({
                "response":"Explain the effect of the datasets on generality.",
                "verdict":"changesSuggested",
                "proposedText":null,
                "points":["The evaluation uses only three datasets."],
                "evidence":[]
            })
            .to_string(),
            &request,
        )
        .unwrap();
        let (saved, _) =
            save_response(&window.service, &request, &answer, workflow.revision).unwrap();
        assert!(saved.is_none());
        let loaded = reviewer_workflow::load(&window.service).unwrap();
        assert!(loaded.steps[2].points.is_empty());
        assert_eq!(loaded.viewing_step, step);
        assert_eq!(loaded.revision, workflow.revision);
    }

    #[test]
    fn reviewer_contexts_keep_tasks_short_and_selections_in_the_transcript() {
        let (_dir, window, mut request, mut workflow) = fixture();
        request.contexts = serde_json::from_value(json!([
            {"kind":"reviewText","label":"@Summary","file":"summary","text":"The paper proposes a method."},
            {"kind":"reviewSelection","label":"@Summary:1:1-1:10","file":"summary","text":"The paper","from":0,"to":9},
            {"kind":"paperSelection","label":"PDF p.1 · @paper.pdf · “three datasets”","file":"paper.pdf","page":1,"text":"three datasets"}
        ])).unwrap();
        assert_eq!(validate_request(&request, &workflow).unwrap(), Step::Summary);
        let task = task_message(&request, &workflow, Step::Summary).unwrap();
        assert_eq!(task, "Check my summary against the paper.");
        let prompt: Value =
            serde_json::from_str(&build_prompt(&request, &workflow, Step::Summary).unwrap()).unwrap();
        assert_eq!(prompt["task"], task);
        assert_eq!(prompt["currentPoint"]["originalText"], "The paper proposes a method.");
        assert_eq!(prompt["reviewerContexts"][0], json!({"kind":"reviewText"}));
        assert_eq!(prompt["reviewerContexts"][1]["text"], "The paper");
        assert_eq!(prompt["reviewerContexts"][2]["text"], "three datasets");
        assert!(prompt["contextInstructions"].is_string());

        let contexts = request.recorded_contexts();
        workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::RecordExchange {
                step: Step::Summary,
                point_id: request.point_id.clone(),
                detail: json!({"task":task,"response":"Check the wording.","contexts":contexts}),
            },
        ).unwrap();
        let old_task = "Check my summary against the paper:\n\nAn older submission.";
        workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::RecordExchange {
                step: Step::Summary,
                point_id: request.point_id.clone(),
                detail: json!({"task":old_task,"response":"Old reply."}),
            },
        ).unwrap();
        let reloaded = reviewer_workflow::load(&window.service).unwrap();
        assert_eq!(reloaded.events[reloaded.events.len() - 2].detail["contexts"], json!(contexts));
        assert!(json!(contexts)[0].get("text").is_none());
        assert_eq!(reloaded.events.last().unwrap().detail["task"], old_task);
        assert!(reloaded.events.last().unwrap().detail.get("contexts").is_none());
        request.conversation_id = workflow.steps[0].selected_conversation_id.clone();
        request.contexts.clear();
        let prompt: Value =
            serde_json::from_str(&build_prompt(&request, &reloaded, Step::Summary).unwrap()).unwrap();
        assert_eq!(prompt["conversation"][0]["reviewerContexts"], json!(contexts[1..]));
        assert_eq!(prompt["conversation"][1]["task"], old_task);
        assert!(prompt["conversation"][1].get("reviewerContexts").is_none());
        assert!(prompt.get("contextInstructions").is_none());
    }

    #[test]
    fn reviewer_context_limits_and_selection_fields_are_validated() {
        let context: ReviewerContext = serde_json::from_value(json!({
            "kind":"paperSelection","label":"PDF p.1 · @paper.pdf","file":"paper.pdf","page":1,"text":"valid"
        })).unwrap();
        assert!(validate_contexts(&vec![context.clone(); 20]).is_ok());
        assert!(validate_contexts(&vec![context.clone(); 21]).is_err());
        let mut context = context;
        context.text = Some("é".repeat(10_000));
        assert!(validate_contexts(std::slice::from_ref(&context)).is_ok());
        context.text.as_mut().unwrap().push('x');
        assert!(validate_contexts(std::slice::from_ref(&context)).is_err());
        context.text = Some("valid".into());
        context.page = Some(0);
        assert!(validate_contexts(std::slice::from_ref(&context)).is_err());
        context.kind = ContextKind::ReviewSelection;
        context.from = Some(4);
        context.to = Some(3);
        assert!(validate_contexts(&[context]).is_err());
        assert!(serde_json::from_value::<ReviewerContext>(json!({
            "kind":"other","label":"unknown"
        })).is_err());
    }

    #[test]
    fn transcript_tasks_match_actual_request() {
        let (_dir, window, mut request, mut workflow) = fixture();
        workflow.steps[0].points[0].submitted_text =
            Some(workflow.steps[0].points[0].original_text.clone());
        for operation in [Operation::Critique, Operation::Suggest] {
            request.operation = operation;
            request.text = Some("First point. Second point.".into());
            let prompt: Value =
                serde_json::from_str(&build_prompt(&request, &workflow, Step::Summary).unwrap())
                    .unwrap();
            assert_eq!(
                prompt["task"],
                task_message(&request, &workflow, Step::Summary).unwrap()
            );
            assert_eq!(prompt["paperFiles"][0]["file"], "paper.pdf");
            assert_eq!(
                prompt["paperFiles"][0]["pages"][0]["text"],
                request.paper_files[0].pages[0].text
            );
        }
        let detail = json!({"requestId": request.request_id, "response": "Complete explanation.\nSecond paragraph.", "points": [], "error": "Invalid proposal"});
        reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::RecordExchange {
                step: Step::Summary,
                point_id: None,
                detail: detail.clone(),
            },
        )
        .unwrap();
        let reloaded = reviewer_workflow::load(&window.service).unwrap();
        let mut recorded = reloaded.events.last().unwrap().detail.clone();
        assert!(recorded
            .as_object_mut()
            .unwrap()
            .remove("conversationId")
            .is_some());
        assert_eq!(recorded, detail);
        assert!(reloaded.steps[0].points[0].ai_response.is_empty());
    }

    #[test]
    fn saved_reviewer_instructions_are_combined_with_the_validated_stage_and_protocol() {
        let (_dir, _window, mut request, workflow) = fixture();
        request.reviewer_prompt = " Custom reviewer instructions A ".into();
        let step = validate_request(&request, &workflow).unwrap();
        assert_eq!(step, Step::Summary);
        assert!(!step.instructions().is_empty());
        assert_eq!(
            system_prompt(&request, step),
            format!(
                "Custom reviewer instructions A\n\n{}\n\n{RESPONSE_PROTOCOL}",
                step.instructions()
            )
        );
        request.reviewer_prompt = "Custom reviewer instructions B".into();
        assert_eq!(
            system_prompt(&request, Step::Assessment),
            format!("Custom reviewer instructions B\n\n{RESPONSE_PROTOCOL}")
        );
        request.reviewer_prompt = "x".repeat(200_001);
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("instructions"));
    }

    #[test]
    fn validates_point_revision_main_binding_and_discussion_before_provider_start() {
        let (_dir, _window, mut request, workflow) = fixture();
        assert_eq!(
            validate_request(&request, &workflow).unwrap(),
            Step::Summary
        );
        request.point_revision = Some(400);
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("changed"));
        request.point_revision = Some(workflow.steps[0].points[0].revision);
        add_supporting_paper(&mut request);
        request.paper_files.swap(0, 1);
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("main PDF"));
        request.paper_files.swap(0, 1);
        request.operation = Operation::Discuss;
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("discussion reply"));
    }

    #[test]
    fn verifies_current_pdf_fingerprint_and_containment() {
        let (dir, _window, mut request, _workflow) = fixture();
        verify_paper(&request).unwrap();
        std::fs::write(
            Path::new(&request.project_root).join("paper.pdf"),
            b"%PDF-1.7 modified",
        )
        .unwrap();
        assert!(verify_paper(&request).unwrap_err().contains("changed"));
        std::fs::write(dir.path().join("outside.pdf"), b"%PDF-1.7 outside").unwrap();
        request.paper_files[0].file = "../outside.pdf".into();
        assert!(verify_paper(&request).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join("outside.pdf"),
                Path::new(&request.project_root).join("link.pdf"),
            )
            .unwrap();
            request.paper_files[0].file = "link.pdf".into();
            assert!(verify_paper(&request).unwrap_err().contains("inside"));
        }
    }

    #[test]
    fn drops_unmatched_citations_and_keeps_the_reply() {
        let (_dir, window, mut request, workflow) = fixture();
        add_supporting_paper(&mut request);
        let mut mixed = response();
        mixed["evidence"].as_array_mut().unwrap().extend([
            json!({"file":"unknown.pdf","page":1,"quote":"The evaluation uses three independent datasets."}),
            json!({"file":"appendix/study.pdf","page":1,"quote":"The evaluation uses three independent datasets."}),
            json!({"page":2,"quote":"The evaluation uses three independent datasets."}),
        ]);
        let (parsed, dropped) = parse_response(&mixed.to_string(), &request).unwrap();
        assert_eq!(dropped, 3);
        assert_eq!(parsed.response, mixed["response"]);
        assert!(parsed.proposed_text.is_none());
        assert_eq!(parsed.evidence.len(), 1);
        let (saved, ids) =
            save_response(&window.service, &request, &parsed, workflow.revision).unwrap();
        assert_eq!(ids.len(), 1);
        assert_eq!(
            saved.unwrap().steps[0].points[0].ai_response,
            parsed.response
        );
    }

    #[test]
    fn saves_supporting_file_citation_with_its_own_path_and_revision() {
        let (_dir, window, mut request, workflow) = fixture();
        add_supporting_paper(&mut request);
        let appendix = &request.paper_files[1];
        assert_eq!(
            validate_request(&request, &workflow).unwrap(),
            Step::Summary
        );
        verify_paper(&request).unwrap();
        let prompt: Value =
            serde_json::from_str(&build_prompt(&request, &workflow, Step::Summary).unwrap())
                .unwrap();
        assert_eq!(prompt["paperFiles"][0]["file"], "paper.pdf");
        assert_eq!(
            prompt["paperFiles"][1],
            json!({"file": appendix.file, "pages": appendix.pages})
        );
        let mut reply = response();
        reply["evidence"][0] = json!({
            "file": appendix.file, "page": 1, "quote": appendix.pages[0].text
        });
        let duplicate = reply["evidence"][0].clone();
        reply["evidence"].as_array_mut().unwrap().push(duplicate);
        let (parsed, dropped) = parse_response(&reply.to_string(), &request).unwrap();
        assert_eq!(dropped, 0);
        let (_, ids) =
            save_response(&window.service, &request, &parsed, workflow.revision).unwrap();
        assert_eq!(ids.len(), 1);
        let saved = crate::reviewer_evidence::load(&window.service, &request.project_root).unwrap();
        let anchor = saved
            .anchors
            .iter()
            .find(|anchor| anchor.id == ids[0])
            .unwrap();
        assert_eq!(anchor.file_path, appendix.file);
        assert_eq!(anchor.document_revision, appendix.document_revision);
    }

    #[test]
    fn detects_a_changed_supporting_file() {
        let (_dir, _window, mut request, _workflow) = fixture();
        add_supporting_paper(&mut request);
        verify_paper(&request).unwrap();
        std::fs::write(
            Path::new(&request.project_root).join(&request.paper_files[1].file),
            b"%PDF-1.7 modified appendix",
        )
        .unwrap();
        assert!(verify_paper(&request)
            .unwrap_err()
            .contains("appendix/study.pdf changed"));
    }

    #[test]
    fn applies_review_context_limits_across_files() {
        let (_dir, _window, mut request, workflow) = fixture();
        add_supporting_paper(&mut request);
        request.paper_files[1].pages = (1..=2000)
            .map(|page| PaperPage {
                page,
                text: "x".into(),
            })
            .collect();
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("page limit"));
        request.paper_files[1].pages.truncate(1);
        request.paper_files[0].pages[0].text = "x".repeat(1_000_000);
        request.paper_files[1].pages[0].text = "é".repeat(500_001);
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("context limit"));
    }

    #[test]
    fn requires_structured_noncontradictory_verdicts() {
        let (_dir, _window, mut request, _workflow) = fixture();
        request.operation = Operation::Discuss;
        let valid = response();
        assert!(parse_response(&valid.to_string(), &request).is_ok());
        let mut score = valid.clone();
        score["overallScore"] = json!(8);
        assert!(parse_response(&score.to_string(), &request).is_err());
        let mut contradiction = valid;
        contradiction["verdict"] = json!("noChanges");
        assert!(parse_response(&contradiction.to_string(), &request).is_err());
        for agreement in [
            "This is clear and consistent with the paper; I have no changes to suggest.",
            "This is a reasonable question that the paper does not answer.",
        ] {
            let approved = json!({"response":agreement,"verdict":"noChanges","proposedText":null,"points":[],"evidence":[]});
            assert!(parse_response(&approved.to_string(), &request).is_ok());
            for (key, value) in [
                ("proposedText", json!("A new draft.")),
                ("points", json!(["An additional point."])),
                ("evidence", json!([{"page":1,"quote":"A citation."}])),
            ] {
                let mut contradictory = approved.clone();
                contradictory[key] = value;
                assert!(parse_response(&contradictory.to_string(), &request).is_err());
            }
        }
        assert!(parse_response("ordinary prose is not a validated decision", &request).is_err());
    }

    #[test]
    fn default_model_uses_account_configuration_and_prompt_excludes_private_drafts() {
        assert_eq!(selected_model(Some("default".into())), None);
        assert_eq!(selected_model(Some("  ".into())), None);
        assert_eq!(
            selected_model(Some("custom-model".into())),
            Some("custom-model".into())
        );
        let (_dir, _window, request, mut workflow) = fixture();
        workflow.steps[0].points[0].discussion_draft = "UNSENT PRIVATE DRAFT".into();
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(!prompt.contains(&request.project_root));
        assert!(!prompt.contains("assessment"));
        assert!(prompt.contains("three independent datasets"));
        assert!(!prompt.contains("UNSENT PRIVATE DRAFT"));
        assert!(!prompt.contains("discussionDraft"));
    }

    #[test]
    fn provider_context_excludes_unsent_point_edits_and_never_submitted_points() {
        let (_dir, _window, mut request, mut workflow) = fixture();
        let point = &mut workflow.steps[0].points[0];
        point.submitted_text = Some("Previously submitted summary.".into());
        point.original_text = "UNSENT SUMMARY EDIT".into();
        point.discussion_draft = "UNSENT DISCUSSION".into();
        let mut unsubmitted = point.clone();
        unsubmitted.id = "never-submitted".into();
        unsubmitted.submitted_text = None;
        unsubmitted.original_text = "UNSENT OTHER POINT".into();
        workflow.steps[0].points.push(unsubmitted);

        request.operation = Operation::Discuss;
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(prompt.contains("Previously submitted summary."));
        assert!(!prompt.contains("UNSENT"));
        assert!(!prompt.contains("never-submitted"));

        request.operation = Operation::Suggest;
        request.point_id = None;
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(!prompt.contains("UNSENT"));

        request.operation = Operation::Critique;
        request.point_id = Some(workflow.steps[0].points[0].id.clone());
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(prompt.contains("UNSENT SUMMARY EDIT")); // Explicitly requested current wording.
        assert!(!prompt.contains("UNSENT OTHER POINT"));

        let legacy = &mut workflow.steps[0].points[1];
        legacy.original_text = "Legacy reviewed position.".into();
        legacy.ai_response = "Earlier assistant response.".into();
        assert_eq!(
            committed_point_text(legacy),
            Some("Legacy reviewed position.")
        );
    }

    #[test]
    fn readable_stream_decodes_partial_json_without_exposing_protocol_fields() {
        let text = "A quote: \"clear\".\nEvidence supports café 🧪.";
        let raw = format!(
            "{{\"response\":{},\"verdict\":\"answer\",\"points\":[]}}",
            serde_json::to_string(text).unwrap()
        );
        let mut stream = ReviewTextStream::default();
        let mut rendered = String::new();
        for ch in raw.chars() {
            if let Some(delta) = stream.push(&ch.to_string()) {
                rendered.push_str(&delta);
            }
        }
        assert_eq!(rendered, text);
        assert!(!rendered.contains("verdict"));
        let mut reordered = ReviewTextStream::default();
        let complete = json!({"points":[],"response":text,"verdict":"answer"}).to_string();
        assert_eq!(reordered.preview(&complete).unwrap(), text);
    }

    #[test]
    fn response_and_grounded_citation_survive_reload_without_invented_rectangles() {
        let (_dir, window, request, workflow) = fixture();
        let (response, _) = parse_response(&response().to_string(), &request).unwrap();
        assert!(matches!(response.verdict, Verdict::ChangesSuggested));
        assert!(response.proposed_text.is_none());
        let (saved, ids) =
            save_response(&window.service, &request, &response, workflow.revision).unwrap();
        assert_eq!(ids.len(), 1);
        let saved = saved.unwrap();
        let point = saved
            .find_point(request.point_id.as_deref().unwrap())
            .unwrap()
            .1;
        assert_eq!(point.evidence_ids, ids);
        assert_eq!(point.discussion.last().unwrap().evidence_ids, ids);
        assert!(point.proposed_text.is_none());
        let anchors =
            crate::reviewer_evidence::load(&window.service, &request.project_root).unwrap();
        assert_eq!(anchors.anchors[0].quote, response.evidence[0].quote);
        assert!(anchors.anchors[0].rects.is_empty());
        let reopened = reviewer_workflow::load(&window.service).unwrap();
        assert_eq!(reopened.steps[0].points[0].evidence_ids, ids);
        assert_eq!(reopened.steps[0].points[0].ai_response, response.response);
        assert!(reopened.steps[0].points[0].proposed_text.is_none());
    }

    #[test]
    fn discussion_records_wording_when_the_reviewer_asks_for_it() {
        let (_dir, window, mut request, workflow) = fixture();
        let point_id = request.point_id.clone().unwrap();
        let workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::SubmitPoint {
                point_id: point_id.clone(),
            },
        )
        .unwrap();
        let workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::Discuss {
                point_id: point_id.clone(),
                text: "Please reword this summary in my voice.".into(),
            },
        )
        .unwrap();
        request.operation = Operation::Discuss;
        request.point_revision = Some(workflow.find_point(&point_id).unwrap().1.revision);
        assert_eq!(
            validate_request(&request, &workflow).unwrap(),
            Step::Summary
        );

        let (response, _) = parse_response(&response().to_string(), &request).unwrap();
        let (saved, _) =
            save_response(&window.service, &request, &response, workflow.revision).unwrap();
        let saved = saved.unwrap();
        let (_, point) = saved.find_point(&point_id).unwrap();
        assert_eq!(point.original_text, "The paper proposes a method.");
        assert_eq!(point.proposed_text, response.proposed_text);
        assert!(point.proposed_text.is_some());
        assert!(point.final_text.is_none());
    }

    #[test]
    fn deleted_comment_is_not_reused_for_a_new_assistant_citation() {
        let (_dir, window, mut request, workflow) = fixture();
        let (response, _) = parse_response(&response().to_string(), &request).unwrap();
        let (saved, ids) =
            save_response(&window.service, &request, &response, workflow.revision).unwrap();
        let saved = saved.unwrap();
        let evidence =
            crate::reviewer_evidence::load(&window.service, &request.project_root).unwrap();
        crate::reviewer_evidence::update(
            &window.service,
            &request.project_root,
            evidence.revision,
            crate::reviewer_evidence::Action::Remove { id: ids[0].clone() },
        )
        .unwrap();
        request.point_revision = Some(
            saved
                .find_point(request.point_id.as_deref().unwrap())
                .unwrap()
                .1
                .revision,
        );
        let (_, new_ids) =
            save_response(&window.service, &request, &response, saved.revision).unwrap();
        assert_ne!(new_ids, ids);
        let evidence =
            crate::reviewer_evidence::load(&window.service, &request.project_root).unwrap();
        assert!(evidence.anchors[0].deleted);
        assert!(!evidence.anchors[1].deleted);
    }

    #[test]
    fn stale_and_invalid_results_leave_no_new_citations_or_decisions() {
        let (_dir, window, request, workflow) = fixture();
        let (mut response, _) = parse_response(&response().to_string(), &request).unwrap();
        // A failure in final workflow validation rolls back the newly saved quote.
        response.response.clear();
        assert!(save_response(&window.service, &request, &response, workflow.revision).is_err());
        assert!(
            crate::reviewer_evidence::load(&window.service, &request.project_root)
                .unwrap()
                .anchors
                .is_empty()
        );
        response.response = "Grounded response".into();
        let changed = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::EditPoint {
                point_id: request.point_id.clone().unwrap(),
                text: "Changed human position".into(),
            },
        )
        .unwrap();
        assert!(
            save_response(&window.service, &request, &response, workflow.revision)
                .unwrap_err()
                .contains("point changed")
        );
        assert!(
            crate::reviewer_evidence::load(&window.service, &request.project_root)
                .unwrap()
                .anchors
                .is_empty()
        );
        assert_eq!(
            reviewer_workflow::load(&window.service).unwrap().revision,
            changed.revision
        );
    }

    #[test]
    fn turns_are_isolated_cancellable_and_released_when_request_is_dropped() {
        let (_dir, window, request, _workflow) = fixture();
        let turn = window
            .service
            .reviewer_agent
            .begin(&window.id, &request.request_id)
            .unwrap();
        assert!(window
            .service
            .reviewer_agent
            .begin(&window.id, "other")
            .is_err());
        assert!(cancel(window.clone(), "wrong".into()).is_err());
        let other = window
            .service
            .reviewer_agent
            .begin("another-window", "second")
            .unwrap();
        cancel(window.clone(), request.request_id.clone()).unwrap();
        assert!(turn.cancellation.is_cancelled());
        assert!(!other.cancellation.is_cancelled());
        drop(turn);
        let next = window
            .service
            .reviewer_agent
            .begin(&window.id, "next")
            .unwrap();
        window.service.reviewer_agent.close_window(&window.id);
        assert!(next.cancellation.is_cancelled());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn dropping_request_stops_provider_launcher_descendants() {
        let directory = tempfile::tempdir().unwrap();
        let marker = directory.path().join("child.pid");
        let script = r#"import pathlib,subprocess,sys,time
child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])
pathlib.Path(sys.argv[1]).write_text(str(child.pid))
time.sleep(30)
"#;
        let mut command = tokio::process::Command::new("python3");
        command
            .args(["-c", script])
            .arg(&marker)
            .process_group(0)
            .kill_on_drop(true);
        let child = command.spawn().unwrap();
        let guard = ReviewProcessTree::new(child.id().unwrap());
        tokio::time::timeout(Duration::from_secs(5), async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        let pid = std::fs::read_to_string(marker).unwrap();
        drop(guard);
        drop(child);
        tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let alive = std::process::Command::new("/bin/kill")
                    .args(["-0", &pid])
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .status()
                    .unwrap()
                    .success();
                if !alive {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("provider descendant survived cancelled request");
    }
}
