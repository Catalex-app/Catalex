//! Review documents own wording; workflow.json owns navigation, decisions and
//! discussion history. The renderer/provider API still sees one hydrated model.
use super::{Binding, Step, Workflow};
use crate::project_files::replace_file;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::{collections::BTreeMap, fs, io::ErrorKind, path::Path};

const FORMAT: u64 = 2;
const PENDING: &str = ".workflow-write.json";
const FILES: [&str; 8] = [
    "summary.md",
    "strong-points.md",
    "weak-points.md",
    "questions.md",
    "feedback.md",
    "assessment.json",
    "review.md",
    "trace.md",
];

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Transaction {
    version: u32,
    base_revision: Option<u64>,
    workflow: Value,
    documents: BTreeMap<String, String>,
}

fn digest(text: &str) -> String {
    format!("{:x}", Sha1::digest(text.as_bytes()))
}

fn stage_file(step: Step) -> Option<&'static str> {
    match step {
        Step::Summary => Some("summary.md"),
        Step::StrongPoints => Some("strong-points.md"),
        Step::WeakPoints => Some("weak-points.md"),
        Step::Questions => Some("questions.md"),
        Step::Feedback => Some("feedback.md"),
        _ => None,
    }
}

// Byte ranges allow arbitrary Markdown, including headings and HTML comments,
// without reserving magic delimiters in user text. The manifest checksums prevent
// shifted ranges from being interpreted after an unsupported external edit.
fn append(document: &mut String, text: &str, filename: &str) -> Value {
    let start = document.len();
    document.push_str(text);
    let reference = json!({"document":filename,"start":start,"length":text.len()});
    document.push_str("\n\n");
    reference
}

fn encode(workflow: &Workflow) -> Result<(Value, BTreeMap<String, String>), String> {
    let mut metadata = serde_json::to_value(workflow).map_err(|e| e.to_string())?;
    metadata["version"] = json!(FORMAT);
    let mut documents: BTreeMap<String, String> = BTreeMap::new();
    for (index, step) in workflow.steps.iter().enumerate() {
        let Some(filename) = stage_file(step.id) else {
            continue;
        };
        let mut document = format!("# {}\n\n", step.id.label());
        for (point_index, point) in step.points.iter().enumerate() {
            document.push_str(&format!("## Point {}\n\n", point.id));
            let record = &mut metadata["steps"][index]["points"][point_index];
            for (field, heading, text) in [
                (
                    "originalText",
                    "Original",
                    Some(point.original_text.as_str()),
                ),
                ("proposedText", "Proposal", point.proposed_text.as_deref()),
                ("finalText", "Final", point.final_text.as_deref()),
            ] {
                if let Some(text) = text {
                    document.push_str(&format!("### {heading}\n\n"));
                    record[field] = append(&mut document, text, filename);
                }
            }
        }
        documents.insert(filename.into(), document);
    }
    documents.insert(
        "assessment.json".into(),
        serde_json::to_string_pretty(&json!({
            "version":1,"dimensions":workflow.dimensions,"scores":workflow.assessment,
            "done":workflow.assessment_done
        }))
        .map_err(|e| e.to_string())?,
    );
    let object = metadata
        .as_object_mut()
        .ok_or("Invalid workflow metadata")?;
    object.remove("dimensions");
    object.remove("assessment");
    object.remove("assessmentDone");
    for (filename, field) in [("review.md", "review"), ("trace.md", "trace")] {
        let content = workflow
            .outputs
            .as_ref()
            .map(|outputs| {
                if field == "review" {
                    outputs.review.clone()
                } else {
                    outputs.trace.clone()
                }
            })
            .unwrap_or_default();
        if workflow.outputs.is_some() {
            metadata["outputs"][field] =
                json!({"document":filename,"start":0,"length":content.len()});
        }
        documents.insert(filename.into(), content);
    }
    metadata["documents"] = json!(documents
        .iter()
        .map(|(name, text)| { (name.clone(), digest(text)) })
        .collect::<BTreeMap<_, _>>());
    Ok((metadata, documents))
}

fn resolve(
    reference: &Value,
    filename: &str,
    documents: &BTreeMap<String, String>,
) -> Result<Value, String> {
    if reference["document"].as_str() != Some(filename) {
        return Err("Review text references the wrong document".into());
    }
    let start = reference["start"]
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .ok_or("Invalid review document range")?;
    let length = reference["length"]
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .ok_or("Invalid review document range")?;
    let end = start
        .checked_add(length)
        .ok_or("Invalid review document range")?;
    let text = documents
        .get(filename)
        .and_then(|text| text.get(start..end))
        .ok_or("Review document range is outside its text")?;
    Ok(json!(text))
}

fn decode(
    mut metadata: Value,
    documents: &BTreeMap<String, String>,
) -> Result<(Workflow, bool), String> {
    if metadata["version"].as_u64() != Some(FORMAT) {
        return Err("Unsupported review document format".into());
    }
    let checksums = metadata["documents"]
        .as_object()
        .ok_or("Missing review document manifest")?;
    if checksums.len() != FILES.len() || documents.len() != FILES.len() {
        return Err("Incomplete review document manifest".into());
    }
    for filename in FILES {
        let content = documents
            .get(filename)
            .ok_or_else(|| format!("Missing review document: {filename}"))?;
        if checksums.get(filename).and_then(Value::as_str) != Some(digest(content).as_str()) {
            return Err(format!("Review document changed outside the workflow: {filename}; saved files were preserved"));
        }
    }
    let steps = metadata["steps"]
        .as_array_mut()
        .ok_or("Invalid review steps")?;
    for step in steps {
        if let Some(data) = step.as_object_mut() {
            data.remove("skipped");
        }
        let id: Step = serde_json::from_value(step["id"].clone()).map_err(|e| e.to_string())?;
        let Some(filename) = stage_file(id) else {
            continue;
        };
        for point in step["points"]
            .as_array_mut()
            .ok_or("Invalid review points")?
        {
            if let Some(record) = point.as_object_mut() {
                record.remove("evidenceIds");
                if let Some(messages) = record.get_mut("discussion").and_then(Value::as_array_mut) {
                    for message in messages.iter_mut().filter_map(Value::as_object_mut) {
                        message.remove("evidenceIds");
                    }
                }
            }
            for field in ["originalText", "proposedText", "finalText"] {
                if !point[field].is_null() {
                    point[field] = resolve(&point[field], filename, documents)?;
                }
            }
        }
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Assessment {
        version: u32,
        dimensions: Vec<super::Dimension>,
        scores: Vec<super::Score>,
        done: bool,
    }
    let assessment: Assessment = serde_json::from_str(&documents["assessment.json"])
        .map_err(|e| format!("Invalid assessment document: {e}"))?;
    if assessment.version != 1 {
        return Err("Unsupported assessment document version".into());
    }
    metadata["dimensions"] = json!(assessment.dimensions);
    metadata["assessment"] = json!(assessment.scores);
    metadata["assessmentDone"] = json!(assessment.done);
    if !metadata["outputs"].is_null() {
        for (filename, field) in [("review.md", "review"), ("trace.md", "trace")] {
            metadata["outputs"][field] = resolve(&metadata["outputs"][field], filename, documents)?;
        }
    }
    let object = metadata
        .as_object_mut()
        .ok_or("Invalid workflow metadata")?;
    object.remove("documents");
    let legacy_step = object.remove("currentStep");
    if let Some(step) = &legacy_step {
        let step: Step = serde_json::from_value(step.clone()).map_err(|e| e.to_string())?;
        object.insert(
            "unlockedSteps".into(),
            json!(Step::ALL
                .into_iter()
                .take_while(|id| *id <= step)
                .collect::<Vec<_>>()),
        );
    }
    metadata["version"] = json!(super::VERSION);
    let mut workflow: Workflow =
        serde_json::from_value(metadata).map_err(|e| format!("Invalid saved HAD workflow: {e}"))?;
    if legacy_step.is_some() {
        workflow.unlock_steps()?;
    }
    workflow.validate(true)?;
    Ok((workflow, legacy_step.is_some()))
}

fn check_binding(workflow: &Workflow, binding: &Binding) -> Result<(), String> {
    if workflow.review_id != binding.id
        || workflow.reviewer_project_id != binding.reviewer_project_id
    {
        return Err("Saved workflow belongs to a different review".into());
    }
    Ok(())
}

fn read_metadata(path: &Path) -> Result<Option<Value>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|e| {
            format!("Invalid saved HAD workflow; the original file was preserved: {e}")
        }),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Cannot read HAD workflow: {error}")),
    }
}

fn publish(path: &Path, transaction: &Transaction) -> Result<(), String> {
    let root = path.parent().ok_or("Missing review directory")?;
    for (filename, text) in &transaction.documents {
        let target = root.join(filename);
        if fs::read(&target).ok().as_deref() != Some(text.as_bytes()) {
            replace_file(&target, text.as_bytes())?;
        }
    }
    replace_file(
        path,
        &serde_json::to_vec_pretty(&transaction.workflow).map_err(|e| e.to_string())?,
    )?;
    fs::remove_file(root.join(PENDING)).map_err(|e| format!("Cannot finish review save: {e}"))
}

pub(super) fn recover(path: &Path, binding: &Binding) -> Result<(), String> {
    let pending = path
        .parent()
        .ok_or("Missing review directory")?
        .join(PENDING);
    let bytes = match fs::read(&pending) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("Cannot read pending review save: {error}")),
    };
    let transaction: Transaction = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid pending review save; files were preserved: {e}"))?;
    if transaction.version != 1 {
        return Err("Unsupported pending review save".into());
    }
    let (workflow, _) = decode(transaction.workflow.clone(), &transaction.documents)?;
    check_binding(&workflow, binding)?;
    let valid_revision = match transaction.base_revision {
        Some(base) => workflow.revision == base || base.checked_add(1) == Some(workflow.revision),
        None => workflow.revision == 0,
    };
    if !valid_revision {
        return Err("Invalid pending review revision; files were preserved".into());
    }
    let current = read_metadata(path)?;
    if let Some(current) = &current {
        if current["version"].as_u64() != Some(FORMAT) {
            return Err("Unsupported HAD workflow version; files were preserved".into());
        }
        if current["reviewId"].as_str() != Some(binding.id.as_str())
            || current["reviewerProjectId"].as_str() != Some(binding.reviewer_project_id.as_str())
        {
            return Err("Pending save does not match the saved review".into());
        }
    }
    let revision = current
        .as_ref()
        .and_then(|value| value["revision"].as_u64());
    if revision != transaction.base_revision && current.as_ref() != Some(&transaction.workflow) {
        return Err(
            "Pending review save conflicts with a newer workflow; files were preserved".into(),
        );
    }
    publish(path, &transaction)
}

pub(super) fn read(path: &Path) -> Result<(Workflow, bool), String> {
    let metadata = read_metadata(path)?.ok_or("Missing saved HAD workflow")?;
    if metadata["version"].as_u64() != Some(FORMAT) {
        return Err("Unsupported HAD workflow version; the original file was preserved".into());
    }
    let root = path.parent().ok_or("Missing review directory")?;
    let documents = FILES
        .into_iter()
        .map(|filename| {
            fs::read_to_string(root.join(filename))
                .map(|text| (filename.into(), text))
                .map_err(|e| {
                    format!("Cannot read review document {filename}; files were preserved: {e}")
                })
        })
        .collect::<Result<BTreeMap<_, _>, _>>()?;
    decode(metadata, &documents)
}

pub(super) fn save(path: &Path, workflow: &Workflow) -> Result<(), String> {
    workflow.validate(false)?;
    let root = path.parent().ok_or("Missing review directory")?;
    if root.join(PENDING).exists() {
        return Err("Recover the pending review save before writing".into());
    }
    let previous = read_metadata(path)?;
    let (metadata, documents) = encode(workflow)?;
    if previous
        .as_ref()
        .is_some_and(|value| value["version"].as_u64() != Some(FORMAT))
    {
        return Err("Unsupported HAD workflow version; the original file was preserved".into());
    }
    if previous.is_none() {
        for (filename, text) in &documents {
            match fs::read(root.join(filename)) {
                Ok(bytes) if bytes != text.as_bytes() => return Err(format!("Existing review document conflicts with creation: {filename}; files were preserved")),
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.to_string()),
                _ => {}
            }
        }
    }
    let transaction = Transaction {
        version: 1,
        base_revision: previous
            .as_ref()
            .and_then(|value| value["revision"].as_u64()),
        workflow: metadata,
        documents,
    };
    replace_file(
        &root.join(PENDING),
        &serde_json::to_vec(&transaction).map_err(|e| e.to_string())?,
    )?;
    publish(path, &transaction)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reviewer_workflow::{self as workflow, Action, Outputs, Score, Status};

    fn populated() -> (tempfile::TempDir, crate::host::ServiceContext, Workflow) {
        let (temp, app) = workflow::tests::fixture();
        let state = workflow::load(&app).unwrap();
        let mut state = workflow::update(
            &app,
            state.revision,
            Action::AddPoint {
                step: Step::Summary,
                text: "Human 原文\n\n## Literal heading\n<!-- had:point -->\n".into(),
            },
        )
        .unwrap();
        let point = &mut state.steps[0].points[0];
        point.proposed_text = Some("Proposed 🌊\n".into());
        point.final_text = Some("Final wording\n\n".into());
        point.status = Status::Accepted;
        point.done = true;
        point.submitted_text = Some(point.original_text.clone());
        let sample = point.clone();
        state.summary.phase = workflow::SummaryPhase::Completed;
        state.summary.view = workflow::SummaryView::Discussion;
        state.unlocked_steps = Step::ALL.to_vec();
        state.viewing_step = Step::Review;
        state.viewing_point_id = None;
        for step in &mut state.steps[1..5] {
            let mut point = sample.clone();
            point.id = uuid::Uuid::new_v4().to_string();
            step.points.push(point);
        }
        state.assessment.push(Score {
            dimension_id: "overall".into(),
            value: Some(7.0),
            rationale: "Human rationale".into(),
        });
        state.outputs = Some(Outputs {
            review: "# My review\n\nManual edit\n".into(),
            trace: "# My trace\n".into(),
            source_revision: state.revision,
            stale: false,
            edited: true,
        });
        state.validate(false).unwrap();
        (temp, app, state)
    }

    #[test]
    fn earlier_weak_points_merge_on_load_with_their_wording_and_resolution() {
        for done in [false, true] {
            let (_temp, app, mut state) = populated();
            let (path, _) = workflow::storage(&app).unwrap();
            let weak = &mut state.steps[2].points;
            let first = &mut weak[0];
            first.original_text.clear();
            first.proposed_by = workflow::Speaker::Assistant;
            first.final_text = Some("The adopted wording.".into());
            let first_id = first.id.clone();
            let mut second = first.clone();
            second.id = uuid::Uuid::new_v4().to_string();
            second.proposed_by = workflow::Speaker::Human;
            second.status = Status::KeptOriginal;
            second.original_text = "Second concern.\nMore detail.".into();
            second.final_text = Some(second.original_text.clone());
            let mut third = second.clone();
            third.id = uuid::Uuid::new_v4().to_string();
            third.original_text = "Third concern.".into();
            third.done = done;
            third.status = if done {
                Status::KeptOriginal
            } else {
                Status::Drafting
            };
            third.final_text = done.then(|| third.original_text.clone());
            state.viewing_step = Step::WeakPoints;
            state.viewing_point_id = Some(third.id.clone());
            let mut discarded = third.clone();
            discarded.id = uuid::Uuid::new_v4().to_string();
            discarded.status = Status::Discarded;
            discarded.done = false;
            discarded.final_text = None;
            let mut skipped = discarded.clone();
            skipped.id = uuid::Uuid::new_v4().to_string();
            skipped.status = Status::Skipped;
            let excluded = json!([discarded, skipped]);
            weak.extend([discarded, second, skipped, third]);
            let event = workflow::Event {
                id: uuid::Uuid::new_v4().to_string(),
                at: "2026-01-01T00:00:00Z".into(),
                actor: workflow::Speaker::Assistant,
                kind: "pointProposed".into(),
                step: Some(Step::WeakPoints),
                point_id: Some(first_id.clone()),
                detail: json!({"text":"Earlier proposal"}),
            };
            state.events.push(event);
            let (metadata, documents) = encode(&state).unwrap();
            for (filename, content) in documents {
                fs::write(path.parent().unwrap().join(filename), content).unwrap();
            }
            fs::write(&path, serde_json::to_vec(&metadata).unwrap()).unwrap();

            let loaded = workflow::load(&app).unwrap();
            let weak = &loaded.steps[2].points;
            assert_eq!(weak.len(), 3);
            assert_eq!(json!(&weak[1..]), excluded);
            let merged = &weak[0];
            let expected =
                "- The adopted wording.\n- Second concern.\n  More detail.\n- Third concern.";
            assert_eq!(merged.id, first_id);
            assert_eq!(merged.proposed_by, workflow::Speaker::Human);
            assert_eq!(merged.original_text, expected);
            assert_eq!(
                merged.status,
                if done {
                    Status::KeptOriginal
                } else {
                    Status::Drafting
                }
            );
            assert_eq!(merged.final_text.as_deref(), done.then_some(expected));
            assert_eq!(loaded.viewing_point_id.as_deref(), Some(first_id.as_str()));
            assert_eq!(json!(loaded.events), json!(state.events));
            assert_eq!(json!(workflow::load(&app).unwrap()), json!(loaded));
        }
    }

    #[test]
    fn documents_round_trip_all_stages_points_outputs_and_arbitrary_markdown() {
        let (_temp, app, state) = populated();
        let (path, _) = workflow::storage(&app).unwrap();
        save(&path, &state).unwrap();
        let root = path.parent().unwrap();
        let stored = read_metadata(&path).unwrap().unwrap();
        assert_eq!(stored["version"], 2);
        assert!(stored.get("assessment").is_none());
        assert!(stored["steps"][0]["points"][0]["originalText"].is_object());
        assert!(stored["outputs"]["review"].is_object());
        assert!(fs::read_to_string(root.join("summary.md"))
            .unwrap()
            .contains("Human 原文"));
        assert!(fs::read_to_string(root.join("strong-points.md"))
            .unwrap()
            .contains("### Final"));
        assert_eq!(
            fs::read_to_string(root.join("review.md")).unwrap(),
            state.outputs.as_ref().unwrap().review
        );
        assert_eq!(
            serde_json::to_value(workflow::load(&app).unwrap()).unwrap(),
            serde_json::to_value(&state).unwrap()
        );
        assert!(!root.join(PENDING).exists());
    }

    #[test]
    fn initial_creation_preserves_conflicting_documents() {
        let (_temp, app) = workflow::tests::fixture();
        let (path, _) = workflow::storage(&app).unwrap();
        let root = path.parent().unwrap();
        fs::write(root.join("summary.md"), "Existing text").unwrap();
        assert!(workflow::load(&app)
            .unwrap_err()
            .contains("conflicts with creation"));
        assert_eq!(
            fs::read_to_string(root.join("summary.md")).unwrap(),
            "Existing text"
        );
        assert!(!path.exists());
        assert!(!root.join(PENDING).exists());
    }

    #[test]
    fn interrupted_document_write_recovers_before_reading_or_accepting_updates() {
        let (_temp, app, mut next) = populated();
        let (path, _) = workflow::storage(&app).unwrap();
        let root = path.parent().unwrap();
        let base = read_metadata(&path).unwrap().unwrap()["revision"]
            .as_u64()
            .unwrap();
        next.revision = base + 1;
        let (metadata, documents) = encode(&next).unwrap();
        let pending = Transaction {
            version: 1,
            base_revision: Some(base),
            workflow: metadata,
            documents,
        };
        fs::write(root.join(PENDING), serde_json::to_vec(&pending).unwrap()).unwrap();
        // A crash between two document replacements leaves mixed revisions.
        fs::write(root.join("summary.md"), &pending.documents["summary.md"]).unwrap();
        assert_eq!(
            serde_json::to_value(workflow::load(&app).unwrap()).unwrap(),
            serde_json::to_value(&next).unwrap()
        );
        assert!(!root.join(PENDING).exists());
        // A crash after workflow.json publication but before journal removal.
        fs::write(root.join(PENDING), serde_json::to_vec(&pending).unwrap()).unwrap();
        assert_eq!(workflow::load(&app).unwrap().revision, next.revision);
        assert!(!root.join(PENDING).exists());
    }

    #[test]
    fn first_save_recovers_even_when_workflow_file_was_not_yet_published() {
        let (_temp, app) = workflow::tests::fixture();
        let state = workflow::load(&app).unwrap();
        let (path, _) = workflow::storage(&app).unwrap();
        let (metadata, documents) = encode(&state).unwrap();
        let pending = Transaction {
            version: 1,
            base_revision: None,
            workflow: metadata,
            documents,
        };
        fs::write(
            path.parent().unwrap().join(PENDING),
            serde_json::to_vec(&pending).unwrap(),
        )
        .unwrap();
        fs::remove_file(&path).unwrap();
        assert_eq!(workflow::load(&app).unwrap().review_id, state.review_id);
        assert!(path.exists());
    }

    #[test]
    fn missing_modified_and_invalid_range_documents_fail_without_overwriting_data() {
        for filename in ["summary.md", "assessment.json", "review.md", "trace.md"] {
            let (_temp, app, state) = populated();
            let (path, _) = workflow::storage(&app).unwrap();
            save(&path, &state).unwrap();
            let document = path.parent().unwrap().join(filename);
            fs::write(&document, "External edit").unwrap();
            assert!(workflow::load(&app)
                .unwrap_err()
                .contains("changed outside"));
            assert!(
                workflow::update(&app, state.revision, Action::View { step: Step::Review })
                    .is_err()
            );
            assert_eq!(fs::read_to_string(&document).unwrap(), "External edit");
            fs::remove_file(&document).unwrap();
            assert!(workflow::load(&app)
                .unwrap_err()
                .contains("Cannot read review document"));
            assert!(!document.exists());
        }
        let (_temp, app, state) = populated();
        let (path, _) = workflow::storage(&app).unwrap();
        save(&path, &state).unwrap();
        let mut metadata = read_metadata(&path).unwrap().unwrap();
        metadata["steps"][0]["points"][0]["originalText"]["start"] = json!(u64::MAX);
        fs::write(&path, serde_json::to_vec(&metadata).unwrap()).unwrap();
        assert!(workflow::load(&app).is_err());
        metadata["steps"][0]["points"][0]["originalText"]["document"] = json!("../source.md");
        fs::write(&path, serde_json::to_vec(&metadata).unwrap()).unwrap();
        assert!(workflow::load(&app).unwrap_err().contains("wrong document"));
    }

    #[test]
    fn conflicting_or_wrong_review_journal_is_preserved_without_replay() {
        let (_temp, app, mut next) = populated();
        let (path, _) = workflow::storage(&app).unwrap();
        save(&path, &next).unwrap();
        let before = fs::read(&path).unwrap();
        let base = next.revision;
        next.revision += 1;
        next.outputs
            .as_mut()
            .unwrap()
            .review
            .push_str("Pending edit");
        let (metadata, documents) = encode(&next).unwrap();
        let mut pending = Transaction {
            version: 1,
            base_revision: Some(base - 1),
            workflow: metadata,
            documents,
        };
        let journal = path.parent().unwrap().join(PENDING);
        pending.workflow["revision"] = json!(base);
        fs::write(&journal, serde_json::to_vec(&pending).unwrap()).unwrap();
        assert!(workflow::load(&app).unwrap_err().contains("conflicts"));
        pending.base_revision = Some(base);
        pending.workflow["revision"] = json!(base + 1);
        pending.workflow["reviewId"] = json!(uuid::Uuid::new_v4().to_string());
        fs::write(&journal, serde_json::to_vec(&pending).unwrap()).unwrap();
        assert!(workflow::load(&app)
            .unwrap_err()
            .contains("different review"));
        assert_eq!(fs::read(&path).unwrap(), before);
        assert!(journal.exists());
    }
}
