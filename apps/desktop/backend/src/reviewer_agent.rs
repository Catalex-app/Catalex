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
    paused: Arc<std::sync::atomic::AtomicBool>,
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
        if self.paused.load(std::sync::atomic::Ordering::Relaxed) {
            return Err("The review round is switching".into());
        }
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

    pub(crate) fn pause_for_switch(&self, window_id: &str) {
        self.paused.store(true, std::sync::atomic::Ordering::Relaxed);
        self.close_window(window_id);
    }

    pub(crate) fn resume_after_failed_switch(&self) {
        self.paused.store(false, std::sync::atomic::Ordering::Relaxed);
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
    #[serde(default)]
    pub request_kind: Option<String>,
    #[serde(default)]
    pub preset_id: Option<String>,
    pub model: Option<String>,
    pub model_label: Option<String>,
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
pub(crate) struct AgentResponse {
    pub response: String,
    pub verdict: Verdict,
    pub proposed_text: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnResult {
    pub request_id: String,
    pub operation: Operation,
    pub document_revision: String,
    pub result: AgentResponse,
    pub sources: Vec<reviewer_workflow::ExchangeSource>,
    pub workflow: Option<Value>,
}

pub(crate) const GUIDED_ADDITION: &str = r#"You have no tools. Use only the supplied pages and copy passages and file paths exactly.
Check the point, or the reviewer's message, against the paper: is it accurate, complete, overstated, or contradicted by evidence the reviewer has not addressed?
Reply with one JSON object and nothing else:
{"response":"…","verdict":"changesSuggested|noChanges|answer","proposedText":null}
- response: your feedback. References go only here.
- verdict: changesSuggested when you raise a concern or propose wording. noChanges when you checked and it holds: say in one or two sentences what you checked, with no references. answer for anything else.
- proposedText: null unless the reviewer asks for wording. Then the complete replacement for that point, in their voice and position, with no commentary."#;

fn system_prompt(request: &Request, step: Step) -> String {
    let addition = if step == Step::FreeDiscussion {
        r#"You have no tools. Base statements about the paper on the supplied pages and copy passages and file paths exactly. Reply only with JSON: {"response":"…","verdict":"answer","proposedText":null}"#
    } else {
        GUIDED_ADDITION
    };
    [
        crate::agent_prompt::reviewer_shared_instructions(),
        request.reviewer_prompt.trim(),
        step.instructions(),
        addition,
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join("\n\n")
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
    };
    workflow.reachable(step)?;
    if !step.is_text() && step != Step::FreeDiscussion {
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
        if step == Step::FreeDiscussion {
            if let Some(id) = &request.preset_id {
                if step.preset_needs_selection(id).ok_or("Unknown Free Discussion preset")?
                    && request.contexts.is_empty()
                {
                    return Err("Attach a passage from a file selected for this review".into());
                }
            }
        } else if conversation_exchanges(workflow, step, id).next().is_none() && !id.starts_with("legacy-") {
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

fn verify_selected_files(app: &ServiceContext, papers: &[PaperFile]) -> Result<(), String> {
    let files = reviewer_workflow::bound_review_files(app)?;
    if !papers.iter().map(|paper| &paper.file).eq(&files) {
        return Err("Use the files selected for this review".into());
    }
    Ok(())
}

fn verify_discussion_contexts(request: &Request) -> Result<(), String> {
    if request.contexts.iter().any(|context| {
        context.kind != ContextKind::PaperSelection
            || !request.paper_files.iter().any(|paper| {
                context.file.as_ref() == Some(&paper.file)
                    && paper.pages.iter().any(|page| Some(page.page) == context.page)
            })
    }) {
        return Err("Attach a passage from a file selected for this review".into());
    }
    Ok(())
}

fn before_summary_draft(workflow: &Workflow) -> bool {
    !workflow.events.iter().any(|event| {
        event.step == Some(Step::Summary)
            && event.actor == Speaker::Human
            && event.kind == "pointAdded"
            && event.detail["text"].as_str().is_some_and(|text| !text.trim().is_empty())
    })
}

fn verify_paper(source: &Path, papers: &[PaperFile]) -> Result<(), String> {
    for paper in papers {
        let current = crate::reviewer_pdf::document_revision(source, &paper.file)?;
        if current != paper.document_revision {
            return Err(format!(
                "{} changed; reopen it and refresh its evidence before continuing",
                paper.file
            ));
        }
    }
    Ok(())
}

pub(crate) fn sync_project_papers(app: &ServiceContext, source: &Path, papers: &[PaperFile]) -> Result<(), String> {
    let workflow = reviewer_workflow::load(app)?;
    validate_paper_files(papers, &workflow.main_pdf)?;
    verify_selected_files(app, papers)?;
    verify_paper(source, papers)?;
    reviewer_workflow::project_mirror::sync_papers(app, source, papers)
}

fn save_response(
    app: &ServiceContext,
    request: &Request,
    response: &AgentResponse,
) -> Result<Option<Workflow>, String> {
    let current = reviewer_workflow::load(app)?;
    let saved = request.point_id.as_ref()
        .map(|id| {
            let (_, point) = current.find_point(id)?;
            if Some(point.revision) != request.point_revision {
                return Err("The point changed during assistance; no response or citations were saved".into());
            }
            let mut proposed_text = response.proposed_text.clone();
            if proposed_text.is_none()
                && request.operation == Operation::Discuss
                && point.proposed_by == Speaker::Assistant
            {
                proposed_text.clone_from(&point.proposed_text);
            }
            reviewer_workflow::update(app, current.revision, Action::RecordAgentResult {
                offer_id: response.proposed_text.as_ref().map(|_| request.request_id.clone()),
                point_id: id.clone(),
                point_revision: point.revision,
                response: response.response.clone(),
                proposed_text,
                verdict: response.verdict,
            })
        }).transpose()?;
    Ok(saved)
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
    let conversation = request
        .conversation_id
        .as_deref()
        .into_iter()
        .flat_map(|id| conversation_exchanges(workflow, step, id))
        .map(|event| {
            let detail = &event.detail;
            let mut turn = json!({
                "task": detail["task"],
                "response": detail["response"],
                "proposedText": detail["proposedText"],
                "error": detail["error"],
            });
            if let Some(contexts) = detail["contexts"].as_array() {
                let selections = contexts
                    .iter()
                    .filter(|context| {
                        matches!(
                            context["kind"].as_str(),
                            Some("reviewSelection" | "paperSelection")
                        )
                    })
                    .collect::<Vec<_>>();
                if !selections.is_empty() {
                    turn["reviewerContexts"] = json!(selections);
                }
            }
            turn
        })
        .collect::<Vec<_>>();
    let paper_files: Vec<_> = request
        .paper_files
        .iter()
        .map(|paper| json!({"file": paper.file, "pages": paper.pages}))
        .collect();
    let contexts = request
        .contexts
        .iter()
        .map(|context| {
            if context.kind == ContextKind::ReviewText {
                json!({"kind": context.kind})
            } else {
                json!(context)
            }
        })
        .collect::<Vec<_>>();
    let mut prompt = json!({
        "conversation": conversation,
        "operation": request.operation,
        "step": step,
        "stepLabel": step.label(),
        "task": task_message(request, workflow, step)?,
        "paperFiles": paper_files,
        "reviewerContexts": contexts,
    });
    if request.operation == Operation::Discuss && request.point_id.is_none() {
        prompt["responseInstructions"] = json!("Answer the reviewer at the stage level. Use verdict answer and proposedText null. Cite the paper when relevant.");
    }
    if request
        .contexts
        .iter()
        .any(|context| context.kind != ContextKind::ReviewText)
    {
        prompt["contextInstructions"] = json!("The reviewer attached selections. A reviewSelection narrows the discussion to that part of their text. A paperSelection is evidence the reviewer is pointing to in the material; engage with it directly.");
    }
    if step.is_text() {
        let point = request
            .point_id
            .as_deref()
            .map(|id| workflow.find_point(id).map(|(_, point)| point))
            .transpose()?;
        // Include committed deliberation only, never persisted unsent drafts.
        let point_context = |point: &crate::reviewer_workflow::Point, text: &str| {
            let discussion = if request.conversation_id.is_none() {
                serde_json::to_value(&point.discussion).unwrap_or_default()
            } else {
                json!([])
            };
            json!({
                "id": point.id,
                "originalText": text,
                "proposedBy": point.proposed_by,
                "status": point.status,
                "finalText": point.final_text,
                "discussion": discussion,
            })
        };
        let current = point
            .map(|point| {
                // Critique explicitly submits the currently selected wording. Other
                // points and discussion context use only already submitted positions.
                let text = if request.operation == Operation::Critique {
                    &point.original_text
                } else {
                    committed_point_text(point)
                        .ok_or("Submit the review point before discussing it")?
                };
                Ok::<Value, String>(point_context(point, text))
            })
            .transpose()?;
        let committed = workflow
            .step(step)?
            .points
            .iter()
            .filter_map(|point| committed_point_text(point).map(|text| point_context(point, text)))
            .collect::<Vec<_>>();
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
        prompt["currentPoint"] = json!(current);
        prompt["existingPoints"] = json!(committed);
        prompt["acceptedContent"] = json!(accepted_content);
    }
    serde_json::to_string(&prompt).map_err(|e| e.to_string())
}
// Keep line-end hyphens available for literal matches, but allow the join
// without the hyphen or without the line break. Try starts in page order.
fn first_passage(page: &str, target: &str) -> Option<usize> {
    let mut text: Vec<char> = Vec::new();
    let mut joins = HashSet::new();
    let mut previous_line = false;
    for line in page.split('\n') {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut chars = line.chars();
        let Some(first) = chars.next() else {
            previous_line = false;
            continue;
        };
        if let [.., before, '-'] = text.as_slice() {
            if previous_line && before.is_alphabetic() && first.is_alphabetic() {
                joins.insert(text.len() - 1);
            }
        }
        if !text.is_empty() {
            text.push(' ');
        }
        text.push(first);
        text.extend(chars);
        previous_line = true;
    }

    let target: Vec<_> = target.chars().collect();
    let first = *target.first()?;
    text.iter().enumerate().find_map(|(start, &character)| {
        if character != first {
            return None;
        }
        let (mut source, mut matched) = (start, 0);
        while matched < target.len() && source < text.len() {
            if joins.contains(&source) {
                if target[matched] == '-' {
                    matched += 1;
                    if target.get(matched) == Some(&' ') {
                        matched += 1;
                    }
                }
                source += 2;
            } else if text[source] == target[matched] {
                source += 1;
                matched += 1;
            } else {
                return None;
            }
        }
        (matched == target.len()).then_some(start)
    })
}

fn reference_parts(tag: &str) -> Option<(&str, u32, &str)> {
    let (file, rest) = tag.strip_prefix(r#"<ref file=""#)?.split_once('"')?;
    let (page, quote) = rest.strip_prefix(r#" page=""#)?.split_once(r#"">"#)?;
    if file.is_empty() || !page.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    Some((file, page.parse().ok()?, quote.strip_suffix("</ref>")?))
}

fn extract_references(
    response: &str,
    request: &Request,
) -> Result<(String, Vec<reviewer_workflow::ExchangeSource>, usize), String> {
    let mut clean = String::with_capacity(response.len());
    let mut sources = Vec::new();
    let mut seen = HashSet::new();
    let mut dropped = 0;
    let mut count = 0;
    let mut remaining = response;
    while let Some(start) = remaining.find("<ref") {
        clean.push_str(&remaining[..start]);
        remaining = &remaining[start..];
        if remaining[4..].starts_with(|c: char| !c.is_whitespace() && c != '>') {
            clean.push_str("<ref");
            remaining = &remaining[4..];
            continue;
        }
        count += 1;
        if count > 50 {
            return Err("Provider returned too many review references".into());
        }
        let Some(end) = remaining.find("</ref>") else {
            dropped += 1;
            remaining = "";
            break;
        };
        let (tag, rest) = remaining.split_at(end + "</ref>".len());
        remaining = rest;
        let valid = reference_parts(tag).and_then(|(file, page, quote)| {
            let normalized = quote.split_whitespace().collect::<Vec<_>>().join(" ");
            if normalized.chars().count() < 12 || normalized.len() > 10_000 {
                return None;
            }
            let paper = request.paper_files.iter().find(|paper| paper.file == file)?;
            let cited = paper.pages.iter().find(|entry| entry.page == page)?;
            first_passage(&cited.text, &normalized)?;
            Some((paper, page, quote))
        });
        if let Some((paper, page, quote)) = valid {
            clean.push_str(tag);
            if seen.insert((&paper.file, page, quote)) {
                sources.push(reviewer_workflow::ExchangeSource {
                    id: uuid::Uuid::new_v4().to_string(),
                    file: paper.file.clone(),
                    page: page as usize,
                    quote: quote.to_string(),
                    document_revision: paper.document_revision.clone(),
                });
            }
        } else {
            dropped += 1;
        }
    }
    clean.push_str(remaining);
    Ok((clean, sources, dropped))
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

fn parse_response(
    text: &str,
    request: &Request,
) -> Result<(AgentResponse, Vec<reviewer_workflow::ExchangeSource>, usize), String> {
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
    {
        return Err("Provider returned invalid review text".into());
    }
    let (clean, sources, dropped) = extract_references(&response.response, request)?;
    if clean.trim().is_empty() {
        return Err("Provider returned invalid review text".into());
    }
    if matches!(response.verdict, Verdict::NoChanges)
        && (response.proposed_text.is_some()
            || clean != response.response
            || !sources.is_empty())
    {
        return Err(
            "Provider claimed no changes while returning substantive feedback; retry the point"
                .into(),
        );
    }
    match request.operation {
        Operation::Discuss
            if request.point_id.is_none() && response.proposed_text.is_some() =>
        {
            return Err("Provider returned a proposal during stage discussion".into())
        }
        _ => {}
    }
    response.response = clean;
    Ok((response, sources, dropped))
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
    verify_selected_files(&window.service, &request.paper_files)?;
    verify_paper(Path::new(&request.project_root), &request.paper_files)?;
    let free_discussion = step == Step::FreeDiscussion;
    let turn = window
        .service
        .reviewer_agent
        .begin(&window.id, &request.request_id)?;
    let workflow = if free_discussion {
        verify_discussion_contexts(&request)?;
        request.request_kind = Some(if request.preset_id.is_some() { "ask" } else { "typed" }.into());
        // Snapshot persisted Summary and the conversation at admission.
        reviewer_workflow::load(&window.service)?
    } else {
        workflow
    };
    let before_summary = free_discussion && before_summary_draft(&workflow);
    let prompt = build_prompt(&request, &workflow, step)?;
    let task = task_message(&request, &workflow, step)?;
    reviewer_workflow::project_mirror::sync_papers(
        &window.service,
        Path::new(&request.project_root),
        &request.paper_files,
    )?;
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
    let outcome: Result<(AgentResponse, Vec<reviewer_workflow::ExchangeSource>, usize), String> = (|| {
        let response = provider_result.as_ref().map_err(Clone::clone)?;
        if turn.cancellation.is_cancelled() {
            return Err("Review assistance cancelled".into());
        }
        verify_paper(Path::new(&request.project_root), &request.paper_files)?;
        verify_selected_files(&window.service, &request.paper_files)?;
        let (response, sources, dropped_evidence) = parse_response(response, &request)?;
        if !free_discussion {
            save_response(&window.service, &request, &response)?;
        }
        Ok((response, sources, dropped_evidence))
    })();
    let (text, error, sources) = match &outcome {
        Ok((response, ids, _)) => (response.response.clone(), None, ids.clone()),
        Err(error) => (
            response_preview(raw).unwrap_or_else(|| raw.to_string()),
            Some(error.clone()),
            vec![],
        ),
    };
    let mut detail = json!({
        "conversationId": request.conversation_id, "requestId": request.request_id, "task": task,
        "response": text, "error": error, "sources": sources,
        "requestKind": request.request_kind, "presetId": request.preset_id,
        "provider": request.provider, "selectedModel": request.model, "selectedModelLabel": request.model_label,
        "contexts": contexts,
        "proposedText": outcome.as_ref().ok().and_then(|(response, _, _)| response.proposed_text.clone()),
    });
    if before_summary {
        detail["beforeSummary"] = json!(true);
    }
    if let Ok((_, _, dropped)) = &outcome {
        if *dropped > 0 {
            detail["droppedEvidence"] = json!(dropped);
        }
    }
    let saved = if free_discussion {
        reviewer_workflow::record_free_discussion(&window.service, detail)?
    } else {
        let current = reviewer_workflow::load(&window.service)?;
        reviewer_workflow::update(
            &window.service,
            current.revision,
            Action::RecordExchange { step, point_id: request.point_id.clone(), detail },
        )?
    };
    let (response, sources, _) = outcome?;
    Ok(TurnResult {
        request_id: request.request_id,
        operation: request.operation,
        document_revision: request.paper_files[0].document_revision.clone(),
        result: response,
        sources,
        workflow: Some(saved.view()?),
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
        fixture_with_summary(true)
    }

    fn fixture_with_summary(summary: bool) -> (tempfile::TempDir, WindowContext, Request, Workflow) {
        let dir = tempfile::tempdir().unwrap();
        let review_id = uuid::Uuid::new_v4().to_string();
        let project_id = uuid::Uuid::new_v4().to_string();
        let project = dir.path().join("reviewer");
        let root = project.join("reviews").join(&review_id);
        std::fs::create_dir_all(root.join("runtime-data")).unwrap();
        std::fs::write(project.join("reviewer.json"), serde_json::to_vec(&json!({
            "version":1,"id":project_id,"currentReviewId":review_id,"reviewIds":[review_id],
            "reviewFiles":{"revision":1,"paths":["paper.pdf"]}
        })).unwrap()).unwrap();
        let source = dir.path().join("source");
        std::fs::create_dir_all(&source).unwrap();
        let bytes = b"%PDF-1.7 fixture main paper";
        std::fs::write(source.join("paper.pdf"), bytes).unwrap();
        std::fs::write(root.join("review.json"), serde_json::to_vec(&json!({
            "version":1,"id":review_id,"reviewerProjectId":project_id,
            "name":"Review","createdAt":"2026-12-02T02:30:00Z"
        })).unwrap()).unwrap();
        let service = ServiceState::with_storage(
            root.join("runtime-data"),
            dir.path().join("cache"),
            dir.path().join("resources"),
        );
        let workflow = reviewer_workflow::load(&service).unwrap();
        let workflow = if summary {
            reviewer_workflow::update(
                &service,
                workflow.revision,
                Action::AddPoint {
                    step: Step::Summary,
                    text: "The paper proposes a method.".into(),
                },
            ).unwrap()
        } else {
            workflow
        };
        let point = workflow.step(Step::Summary).unwrap().points.first();
        let request = Request {
            conversation_id: None,
            request_id: uuid::Uuid::new_v4().to_string(),
            reviewer_prompt: "Review only the submitted point using the supplied paper.".into(),
            project_root: source.to_string_lossy().into_owned(),
            request_kind: Some("feedback".into()),
            preset_id: Some("reviewer.feedback".into()),
            provider: Provider::Codex,
            operation: Operation::Critique,
            model: None,
            model_label: None,
            reasoning_effort: None,
            fast_mode: false,
            pi_config: None,
            point_id: point.map(|point| point.id.clone()),
            point_revision: point.map(|point| point.revision),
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

    const EVALUATION: &str = "The evaluation uses three independent datasets.";

    fn citation(file: &str, page: u32, quote: &str) -> String {
        format!(r#"<ref file="{file}" page="{page}">{quote}</ref>"#)
    }

    fn response() -> Value {
        json!({"response":format!("Mention the evaluation scope. {}", citation("paper.pdf", 1, EVALUATION)),
            "verdict":"changesSuggested",
            "proposedText":"The paper proposes and evaluates a method on three datasets."})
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

    #[tokio::test]
    async fn request_syncs_selected_papers_before_running_the_provider() {
        use std::fs;

        let (dir, window, mut request, _) = fixture();
        let mirror = window.service.data_dir.parent().unwrap().join("project");
        // Simulate a round saved before the project folder existed.
        fs::remove_dir_all(&mirror).unwrap();
        let runtime = window.service.data_dir.join("review-assistance");
        fs::write(&runtime, b"Block provider startup").unwrap();
        let blocked = fs::create_dir_all(&runtime).unwrap_err().to_string();

        let manifest_path = dir.path().join("reviewer/reviewer.json");
        let set_selected = |revision, paths: &[&str]| {
            let mut manifest: Value =
                serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
            manifest["reviewFiles"] = json!({ "revision": revision, "paths": paths });
            fs::write(&manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();
        };
        add_supporting_paper(&mut request);
        set_selected(2, &["paper.pdf", "appendix/study.pdf"]);
        request.paper_files[0].pages.insert(
            0,
            PaperPage {
                page: 3,
                text: "The third page.\nA second line.".into(),
            },
        );
        let source = Path::new(&request.project_root);
        let main = mirror.join("paper.pdf");
        let main_text = mirror.join("paper.pdf.txt");
        let nested = mirror.join("appendix/study.pdf");
        let nested_text = mirror.join("appendix/study.pdf.txt");
        let summary = mirror.join("summary.md");
        let summary_text = b"The paper proposes a method.";
        let original = fs::read(source.join("paper.pdf")).unwrap();
        let initial_text =
            format!("[Page 1]\n{EVALUATION}\n\n[Page 3]\nThe third page.\nA second line.\n\n");

        assert_eq!(
            start(window.clone(), request.clone()).await.err(),
            Some(blocked.clone())
        );
        assert_eq!(fs::read(&main).unwrap(), original);
        assert_eq!(fs::read_to_string(&main_text).unwrap(), initial_text);
        assert_eq!(
            fs::read(&nested).unwrap(),
            fs::read(source.join("appendix/study.pdf")).unwrap()
        );
        assert_eq!(
            fs::read_to_string(&nested_text).unwrap(),
            "[Page 1]\nThe appendix lists the independent datasets.\n\n"
        );
        assert_eq!(fs::read(&summary).unwrap(), summary_text);

        let changed = b"%PDF-1.7 changed paper";
        fs::write(source.join("paper.pdf"), changed).unwrap();
        let stale_error = start(window.clone(), request.clone()).await.err().unwrap();
        assert!(stale_error.contains("paper.pdf changed"), "{stale_error}");
        assert_eq!(fs::read(&main).unwrap(), original);
        assert_eq!(fs::read_to_string(&main_text).unwrap(), initial_text);

        request.paper_files[0].document_revision = format!("{:x}", Sha1::digest(changed));
        request.paper_files[0].pages = vec![PaperPage {
            page: 1,
            text: "Text from the changed PDF.".into(),
        }];
        assert_eq!(
            start(window.clone(), request.clone()).await.err(),
            Some(blocked.clone())
        );
        assert_eq!(fs::read(&main).unwrap(), changed);
        assert_eq!(
            fs::read_to_string(&main_text).unwrap(),
            "[Page 1]\nText from the changed PDF.\n\n"
        );
        assert!(nested.is_file());

        let other = mirror.join("notes.txt");
        fs::write(&other, b"Keep other files").unwrap();
        set_selected(3, &["paper.pdf"]);
        request.paper_files.pop();
        assert_eq!(start(window, request).await.err(), Some(blocked));
        assert!(!nested.exists());
        assert!(!nested_text.exists());
        assert!(!mirror.join("appendix").exists());
        assert_eq!(fs::read(&main).unwrap(), changed);
        assert_eq!(fs::read(&summary).unwrap(), summary_text);
        assert_eq!(fs::read(other).unwrap(), b"Keep other files");
    }

    #[test]
    fn reviewer_free_discussion_admits_a_first_typed_turn_and_preserves_its_summary_timing() {
        let (_dir, window, mut request, initial) = fixture_with_summary(false);
        let app = &window.service;
        let step = Step::FreeDiscussion;
        assert_eq!(initial.viewing_step, Step::Summary);
        assert!(initial.reachable(step).is_ok());
        assert!(initial.reachable(Step::Trace).is_err());
        assert!(reviewer_workflow::update(app, initial.revision, Action::AddPoint {
            step, text: "This is a chat.".into(),
        }).is_err());
        let admission = reviewer_workflow::update(app, initial.revision, Action::View { step }).unwrap();
        request.operation = Operation::Discuss;
        request.step = Some(step);
        request.text = Some("How was the method evaluated?".into());
        request.request_kind = Some("typed".into());
        request.preset_id = None;
        assert!(validate_request(&request, &admission).is_err());
        request.conversation_id = admission.step(step).unwrap().selected_conversation_id.clone();
        assert_eq!(admission.step(step).unwrap().conversations[0].title, "Free Discussion chat 1");
        assert_eq!(validate_request(&request, &admission).unwrap(), step);
        request.contexts = serde_json::from_value(json!([{
            "kind":"paperSelection","label":"PDF p.1","file":"paper.pdf","page":1,"text":EVALUATION
        }])).unwrap();
        verify_selected_files(app, &request.paper_files).unwrap();
        verify_discussion_contexts(&request).unwrap();
        request.contexts[0].kind = ContextKind::ReviewSelection;
        assert!(verify_discussion_contexts(&request).is_err());
        request.contexts[0].kind = ContextKind::PaperSelection;
        add_supporting_paper(&mut request);
        assert!(verify_selected_files(app, &request.paper_files).is_err());
        request.paper_files.pop();

        let before = before_summary_draft(&admission);
        assert!(before);
        let with_summary = reviewer_workflow::update(app, admission.revision, Action::AddPoint {
            step: Step::Summary, text: "Private review wording.".into(),
        }).unwrap();
        let mut with_summary = with_summary;
        let summary_point = &mut with_summary.step_mut(Step::Summary).unwrap().points[0];
        summary_point.final_text = Some("Private accepted wording.".into());
        let prompt = build_prompt(&request, &with_summary, step).unwrap();
        assert!(!prompt.contains("Private"));
        assert!(prompt.contains(EVALUATION));
        let payload: Value = serde_json::from_str(&prompt).unwrap();
        let mut fields: Vec<_> = payload
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        fields.sort_unstable();
        // A review-only field added later must stay on the text-stage side of this boundary.
        assert_eq!(
            fields,
            [
                "contextInstructions",
                "conversation",
                "operation",
                "paperFiles",
                "responseInstructions",
                "reviewerContexts",
                "step",
                "stepLabel",
                "task",
            ]
        );
        assert!(!before_summary_draft(&with_summary));
        assert!(parse_response(&response().to_string(), &request).is_err());
        assert!(parse_response(r#"{"response":"It uses three datasets.","verdict":"answer","proposedText":null}"#, &request).is_ok());

        let exchange = json!({
            "conversationId":request.conversation_id,"requestId":request.request_id,
            "requestKind":"typed","provider":"codex","selectedModel":null,
            "task":request.text,"response":"It uses three datasets.","beforeSummary":before
        });
        reviewer_workflow::record_free_discussion(app, exchange.clone()).unwrap();
        reviewer_workflow::record_free_discussion(app, exchange).unwrap();
        let saved = reviewer_workflow::record_free_discussion(app, json!({
            "conversationId":request.conversation_id,"requestId":"failed","requestKind":"typed",
            "provider":"codex","selectedModel":null,"beforeSummary":true,"error":"Unavailable",
            "response":"Partial reply"
        })).unwrap();
        let viewed = reviewer_workflow::update(app, saved.revision, Action::View { step: Step::Trace }).unwrap();
        let view = viewed.view().unwrap();
        let trace = &view["outputs"]["trace"];
        assert_eq!(trace["overview"][1], "1");
        assert_eq!(trace["stages"].as_array().unwrap().len(), 5);
        assert_eq!(trace["requests"][2], json!(["Typed question", 1]));
        assert_eq!(trace["record"].as_array().unwrap().len(), 3);
        assert!(trace["record"][2][0].as_str().unwrap().contains("Before the first Summary draft"));
        assert_eq!(trace["record"][2][2], "Failed\nUnavailable");
        let line = "Free Discussion: 1 exchange · 1 before the first Summary draft";
        assert_eq!(trace["free_discussion"], line);
        assert!(viewed.render_trace().contains(line));
        assert!(!view["outputs"]["review"].as_str().unwrap().contains("Free Discussion"));
        assert!(saved.step(step).unwrap().points.is_empty());
        assert_eq!(saved.done_count(), 0);
        let review_root = app.data_dir.parent().unwrap();
        assert!(!review_root.join("free-discussion.md").exists());
        let cleared = reviewer_workflow::update(app, viewed.revision, Action::EditPoint {
            point_id: viewed.step(Step::Summary).unwrap().points[0].id.clone(), text: " ".into(),
        }).unwrap();
        assert!(cleared.reachable(step).is_ok());
        assert!(cleared.reachable(Step::Trace).is_err());
        assert!(!before_summary_draft(&cleared));
    }

    #[test]
    fn reviewer_free_discussion_admits_only_its_presets_and_names_them_in_trace() {
        let (_dir, window, mut request, initial) = fixture_with_summary(false);
        let app = &window.service;
        let step = Step::FreeDiscussion;
        let workflow = reviewer_workflow::update(app, initial.revision, Action::View { step }).unwrap();
        request.operation = Operation::Discuss;
        request.step = Some(step);
        request.conversation_id = workflow.step(step).unwrap().selected_conversation_id.clone();
        request.text = Some("Explain what the attached passage says in plain terms.".into());
        request.request_kind = Some("ask".into());
        request.preset_id = Some("explain-passage".into());
        assert!(validate_request(&request, &workflow).unwrap_err().contains("Attach a passage"));
        request.contexts = serde_json::from_value(json!([{
            "kind":"paperSelection","label":"PDF p.1","file":"paper.pdf","page":1,"text":EVALUATION
        }])).unwrap();
        for id in ["reviewer.feedback", "unknown", "explain-passage"] {
            request.preset_id = Some(id.into());
            assert_eq!(validate_request(&request, &workflow).is_ok(), id == "explain-passage");
        }
        verify_discussion_contexts(&request).unwrap();
        let saved = reviewer_workflow::record_free_discussion(app, json!({
            "conversationId": request.conversation_id, "requestId": request.request_id,
            "requestKind": request.request_kind, "presetId": request.preset_id,
            "provider": "codex", "selectedModel": null, "task": request.text,
            "response": "It uses three datasets.", "beforeSummary": before_summary_draft(&workflow),
        })).unwrap();
        let trace = saved.render_trace();
        assert!(trace.contains("Explain passage (1)"));
        assert!(trace.contains("### Free Discussion · Explain passage ·"));
        assert!(trace.contains("Free Discussion: 1 exchange · 1 before the first Summary draft"));
    }

    #[test]
    fn fresh_conversations_do_not_inherit_other_chat_history() {
        let (_dir, window, mut request, mut workflow) = fixture();
        workflow = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::NewConversation {
                step: Step::Summary,
                open_stage: false,
            },
        )
        .unwrap();
        let first = workflow.step(Step::Summary).unwrap().selected_conversation_id.clone().unwrap();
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
                open_stage: false,
            },
        )
        .unwrap();
        request.conversation_id = workflow.step(Step::Summary).unwrap().selected_conversation_id.clone();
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
                open_stage: false,
            },
        ] {
            workflow =
                reviewer_workflow::update(&window.service, workflow.revision, action).unwrap();
        }
        request.conversation_id = workflow.step(Step::Summary).unwrap().selected_conversation_id.clone();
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
        let (answer, ids, dropped) = parse_response(&answer.to_string(), &request).unwrap();
        assert_eq!(dropped, 0);
        let updated = save_response(&window.service, &request, &answer).unwrap();
        assert!(updated.is_none());
        assert_eq!(ids.len(), 1);

        let saved = reviewer_workflow::update(
            &window.service,
            workflow.revision,
            Action::RecordExchange {
                step,
                point_id: request.point_id.clone(),
                detail: json!({"conversationId":request.conversation_id, "task":message,
                    "response":answer.response, "sources":ids, "system":"omit", "context":"omit"}),
            },
        )
        .unwrap();
        let exchange = saved.events.last().unwrap();
        assert_eq!(exchange.point_id, None);
        assert_eq!(exchange.detail["task"], message);
        assert!(exchange.detail.get("system").is_none());
        assert!(exchange.detail.get("context").is_none());
        assert_eq!(
            saved.step(Step::Summary).unwrap().points[0].revision,
            workflow.step(Step::Summary).unwrap().points[0].revision
        );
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
        request.conversation_id = workflow.step(Step::Summary).unwrap().selected_conversation_id.clone();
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
        workflow.step_mut(Step::Summary).unwrap().points[0].submitted_text =
            Some(workflow.step(Step::Summary).unwrap().points[0].original_text.clone());
        for operation in [Operation::Critique, Operation::Discuss] {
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
        let detail = json!({"requestId": request.request_id, "response": "Complete explanation.\nSecond paragraph.", "error": "Invalid proposal"});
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
        assert!(reloaded.step(Step::Summary).unwrap().points[0].ai_response.is_empty());
    }

    #[test]
    fn saved_reviewer_instructions_are_combined_with_the_validated_stage_and_protocol() {
        let (_dir, _window, mut request, workflow) = fixture();
        request.reviewer_prompt = " Custom reviewer instructions A ".into();
        let step = validate_request(&request, &workflow).unwrap();
        assert_eq!(step, Step::Summary);
        assert!(!step.instructions().is_empty());
        let shared = crate::agent_prompt::reviewer_shared_instructions();
        assert_eq!(
            system_prompt(&request, step),
            format!(
                "{shared}\n\nCustom reviewer instructions A\n\n{}\n\n{GUIDED_ADDITION}",
                step.instructions()
            )
        );
        request.reviewer_prompt = "Custom reviewer instructions B".into();
        assert_eq!(
            system_prompt(&request, Step::Assessment),
            format!("{shared}\n\nCustom reviewer instructions B\n\n{GUIDED_ADDITION}")
        );
        request.reviewer_prompt = "x".repeat(200_001);
        assert!(validate_request(&request, &workflow)
            .unwrap_err()
            .contains("instructions"));
    }

    #[test]
    fn guided_instructions_and_reference_example_appear_once() {
        let reviewer_prompt = "Act as a second reader. Challenge claims with evidence.";
        let (_dir, _window, mut request, workflow) = fixture();
        request.reviewer_prompt = reviewer_prompt.into();
        let step = validate_request(&request, &workflow).unwrap();
        let prompt = system_prompt(&request, step);
        let shared = crate::agent_prompt::reviewer_shared_instructions();
        for instruction in [shared, reviewer_prompt, step.instructions()]
            .into_iter()
            .chain(GUIDED_ADDITION.lines())
        {
            assert_eq!(prompt.matches(instruction).count(), 1);
        }
        assert!(prompt.contains(
            "- verdict: changesSuggested when you raise a concern or propose wording."
        ));
        assert_eq!(prompt.matches("<ref file=").count(), 1);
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
        request.point_revision = Some(workflow.step(Step::Summary).unwrap().points[0].revision);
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
        verify_paper(Path::new(&request.project_root), &request.paper_files).unwrap();
        std::fs::write(
            Path::new(&request.project_root).join("paper.pdf"),
            b"%PDF-1.7 modified",
        )
        .unwrap();
        assert!(verify_paper(Path::new(&request.project_root), &request.paper_files).unwrap_err().contains("changed"));
        std::fs::write(dir.path().join("outside.pdf"), b"%PDF-1.7 outside").unwrap();
        request.paper_files[0].file = "../outside.pdf".into();
        assert!(verify_paper(Path::new(&request.project_root), &request.paper_files).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join("outside.pdf"),
                Path::new(&request.project_root).join("link.pdf"),
            )
            .unwrap();
            request.paper_files[0].file = "link.pdf".into();
            assert!(verify_paper(Path::new(&request.project_root), &request.paper_files).unwrap_err().contains("inside"));
        }
    }

    #[test]
    fn drops_unmatched_citations_and_keeps_the_reply() {
        let (_dir, window, mut request, _workflow) = fixture();
        add_supporting_paper(&mut request);
        let mut mixed = response();
        let original = mixed["response"].as_str().unwrap();
        mixed["response"] = json!(format!("{original}{}{}{}{}{}",
            citation("unknown.pdf", 1, EVALUATION),
            citation("appendix/study.pdf", 1, EVALUATION),
            citation("paper.pdf", 2, EVALUATION),
            citation("paper.pdf", 1, "short"),
            citation("paper.pdf", 1, &"a".repeat(10_001)),
        ));
        let (parsed, ids, dropped) = parse_response(&mixed.to_string(), &request).unwrap();
        assert_eq!(dropped, 5);
        assert_eq!(parsed.response, response()["response"]);
        assert!(parsed.proposed_text.is_none());
        assert_eq!(ids.len(), 1);
        let saved = save_response(&window.service, &request, &parsed).unwrap();
        assert_eq!(
            saved.unwrap().step(Step::Summary).unwrap().points[0].ai_response,
            parsed.response
        );
    }

    #[test]
    fn saves_supporting_file_citation_with_its_own_path_and_revision() {
        let (_dir, _window, mut request, workflow) = fixture();
        add_supporting_paper(&mut request);
        let appendix = &request.paper_files[1];
        assert_eq!(
            validate_request(&request, &workflow).unwrap(),
            Step::Summary
        );
        verify_paper(Path::new(&request.project_root), &request.paper_files).unwrap();
        let prompt: Value =
            serde_json::from_str(&build_prompt(&request, &workflow, Step::Summary).unwrap())
                .unwrap();
        assert_eq!(prompt["paperFiles"][0]["file"], "paper.pdf");
        assert_eq!(
            prompt["paperFiles"][1],
            json!({"file": appendix.file, "pages": appendix.pages})
        );
        let mut reply = response();
        let reference = citation(&appendix.file, 1, &appendix.pages[0].text);
        reply["response"] = json!(format!("Supporting evidence. {reference} {reference}"));
        let (parsed, ids, dropped) = parse_response(&reply.to_string(), &request).unwrap();
        assert_eq!(dropped, 0);
        assert_eq!(parsed.response, reply["response"]);
        assert_eq!(ids.len(), 1);
        assert_eq!(ids[0].file, appendix.file);
        assert_eq!(ids[0].document_revision, appendix.document_revision);
    }

    #[test]
    fn references_keep_literal_body_and_match_the_first_discretionary_hyphen() {
        let (_dir, _window, mut request, _workflow) = fixture();
        let page = "The \"x < y\" eval-\nuation uses independent bench-\nmarks. The \"x < y\" evaluation uses independent benchmarks.";
        request.paper_files[0].pages[0].text = page.into();
        for quote in [
            r#"The "x < y" evaluation uses independent benchmarks."#,
            r#"The "x < y" eval-uation uses independent benchmarks."#,
            r#"The "x < y" evaluation uses independent bench-marks."#,
        ] {
            assert_eq!(first_passage(page, quote), Some(0));
            let mut reply = response();
            reply["response"] = json!(format!("Grounded. {}", citation("paper.pdf", 1, quote)));
            let (answer, ids, dropped) = parse_response(&reply.to_string(), &request).unwrap();
            assert_eq!(answer.response, reply["response"]);
            assert_eq!(ids[0].quote, quote);
            assert_eq!(dropped, 0);
        }
        assert_eq!(first_passage("A hard-hyphen stays.", "hardhyphen"), None);
        assert_eq!(first_passage(page, "eval uation"), None);
        assert_eq!(first_passage("Prefix. Same passage. Same passage.", "Same passage."), Some(8));
    }

    #[test]
    fn detects_a_changed_supporting_file() {
        let (_dir, _window, mut request, _workflow) = fixture();
        add_supporting_paper(&mut request);
        verify_paper(Path::new(&request.project_root), &request.paper_files).unwrap();
        std::fs::write(
            Path::new(&request.project_root).join(&request.paper_files[1].file),
            b"%PDF-1.7 modified appendix",
        )
        .unwrap();
        assert!(verify_paper(Path::new(&request.project_root), &request.paper_files)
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
            let approved = json!({"response":agreement,"verdict":"noChanges","proposedText":null});
            assert!(parse_response(&approved.to_string(), &request).is_ok());
            for (key, value) in [
                ("proposedText", json!("A new draft.")),
                ("response", json!(format!("Agreed. {}", citation("paper.pdf", 1, EVALUATION)))),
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
        workflow.step_mut(Step::Summary).unwrap().points[0].discussion_draft = "UNSENT PRIVATE DRAFT".into();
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
        let point = &mut workflow.step_mut(Step::Summary).unwrap().points[0];
        point.submitted_text = Some("Previously submitted summary.".into());
        point.original_text = "UNSENT SUMMARY EDIT".into();
        point.discussion_draft = "UNSENT DISCUSSION".into();
        let mut unsubmitted = point.clone();
        unsubmitted.id = "never-submitted".into();
        unsubmitted.submitted_text = None;
        unsubmitted.original_text = "UNSENT OTHER POINT".into();
        workflow.step_mut(Step::Summary).unwrap().points.push(unsubmitted);

        request.operation = Operation::Discuss;
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(prompt.contains("Previously submitted summary."));
        assert!(!prompt.contains("UNSENT"));
        assert!(!prompt.contains("never-submitted"));

        request.operation = Operation::Critique;
        request.point_id = Some(workflow.step(Step::Summary).unwrap().points[0].id.clone());
        let prompt = build_prompt(&request, &workflow, Step::Summary).unwrap();
        assert!(prompt.contains("UNSENT SUMMARY EDIT")); // Explicitly requested current wording.
        assert!(!prompt.contains("UNSENT OTHER POINT"));

        let legacy = &mut workflow.step_mut(Step::Summary).unwrap().points[1];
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
            "{{\"response\":{},\"verdict\":\"answer\"}}",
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
        let complete = json!({"verdict":"answer","response":text}).to_string();
        assert_eq!(reordered.preview(&complete).unwrap(), text);
    }

    #[test]
    fn response_and_grounded_citation_survive_reload_without_invented_rectangles() {
        let (_dir, window, request, _workflow) = fixture();
        let (response, ids, _) = parse_response(&response().to_string(), &request).unwrap();
        assert!(matches!(response.verdict, Verdict::ChangesSuggested));
        assert!(response.proposed_text.is_none());
        let saved = save_response(&window.service, &request, &response).unwrap();
        assert_eq!(ids.len(), 1);
        let saved = saved.unwrap();
        let point = saved
            .find_point(request.point_id.as_deref().unwrap())
            .unwrap()
            .1;
        assert!(point.proposed_text.is_none());
        assert_eq!(ids[0].quote, EVALUATION);
        reviewer_workflow::update(&window.service, saved.revision, Action::RecordExchange {
            step: Step::Summary, point_id: request.point_id.clone(), detail: json!({"sources":ids}),
        }).unwrap();
        let reopened = reviewer_workflow::load(&window.service).unwrap();
        assert_eq!(reopened.events.last().unwrap().detail["sources"][0]["quote"], EVALUATION);
        assert_eq!(reopened.step(Step::Summary).unwrap().points[0].ai_response, response.response);
        assert!(reopened.step(Step::Summary).unwrap().points[0].proposed_text.is_none());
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

        let (response, _, _) = parse_response(&response().to_string(), &request).unwrap();
        let saved = save_response(&window.service, &request, &response).unwrap();
        let saved = saved.unwrap();
        let (_, point) = saved.find_point(&point_id).unwrap();
        assert_eq!(point.original_text, "The paper proposes a method.");
        assert_eq!(point.proposed_text, response.proposed_text);
        assert!(point.proposed_text.is_some());
        assert!(point.final_text.is_none());
    }

    #[test]
    fn stale_and_invalid_results_leave_no_new_citations_or_decisions() {
        let (_dir, window, request, workflow) = fixture();
        let (mut response, _, _) = parse_response(&response().to_string(), &request).unwrap();
        // A failure in final workflow validation rolls back the newly saved quote.
        response.response.clear();
        assert!(save_response(&window.service, &request, &response).is_err());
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
            save_response(&window.service, &request, &response)
                .unwrap_err()
                .contains("point changed")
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
        drop(next);
        let agent = &window.service.reviewer_agent;
        agent.pause_for_switch(&window.id);
        assert!(agent.begin(&window.id, "queued").is_err());
        agent.resume_after_failed_switch();
        assert!(agent.begin(&window.id, "after-failure").is_ok());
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
