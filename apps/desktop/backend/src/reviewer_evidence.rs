//! PDF-native evidence and notes. Anchors remain tied to the exact bytes from
//! which they were selected; changed/missing papers never silently reattach.
use crate::{comments::CommentColor, host::ServiceContext, reviewer_workflow};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Read},
    path::{Component, Path, PathBuf},
};

const VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Kind {
    Human,
    Assistant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Anchor {
    pub id: String,
    pub document_revision: String,
    pub file_path: String,
    pub page: u32,
    pub rects: Vec<Rect>,
    pub quote: String,
    pub kind: Kind,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<CommentColor>,
    pub point_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub number: Option<u64>,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AnchorInput {
    pub document_revision: String,
    pub file_path: String,
    pub page: u32,
    pub rects: Vec<Rect>,
    pub quote: String,
    pub kind: Kind,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub point_id: Option<String>,
}

/// The renderer can supply a color while native citation callers use AnchorInput.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SelectionAnchorInput {
    #[serde(flatten)]
    anchor: AnchorInput,
    #[serde(default)]
    color: Option<CommentColor>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SavedEvidence {
    version: u32,
    review_id: String,
    revision: u64,
    anchors: Vec<Anchor>,
    #[serde(default)]
    next_number: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DocumentState {
    pub file_path: String,
    pub current_revision: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvidenceState {
    pub version: u32,
    pub review_id: String,
    pub revision: u64,
    pub anchors: Vec<Anchor>,
    pub documents: Vec<DocumentState>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Action {
    #[serde(skip)]
    Add {
        anchor: AnchorInput,
    },
    #[serde(rename = "add")]
    AddSelection {
        anchor: SelectionAnchorInput,
    },
    SetResolved {
        id: String,
        resolved: bool,
    },
    UpdateNote {
        id: String,
        text: String,
    },
    SetColor {
        id: String,
        color: Option<CommentColor>,
    },
    LocateEvidence {
        id: String,
        document_revision: String,
        rects: Vec<Rect>,
    },
    Remove {
        id: String,
    },
    #[serde(skip)]
    DiscardUnattached {
        id: String,
    },
}

fn relative_pdf(value: &str) -> Result<(), String> {
    let path = Path::new(value);
    if value.is_empty()
        || value.contains(['\\', ':'])
        || path.is_absolute()
        || path
            .components()
            .any(|p| !matches!(p, Component::Normal(_)))
        || !path
            .extension()
            .is_some_and(|v| v.eq_ignore_ascii_case("pdf"))
    {
        return Err("Evidence must reference a project-relative PDF".into());
    }
    Ok(())
}

/// The caller's root comes only from host registration (service.rs replaces
/// renderer arguments). A digest identifies bytes, not a file name or mtime.
pub(crate) fn document_revision(root: &Path, relative: &str) -> Result<String, String> {
    relative_pdf(relative)?;
    let root = fs::canonicalize(root).map_err(|e| format!("Cannot open source project: {e}"))?;
    let path =
        fs::canonicalize(root.join(relative)).map_err(|e| format!("Cannot open PDF: {e}"))?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err("Evidence PDF must stay inside the source project".into());
    }
    let mut file = fs::File::open(path).map_err(|e| format!("Cannot read PDF: {e}"))?;
    let mut header = [0; 5];
    file.read_exact(&mut header)
        .map_err(|e| format!("Cannot read PDF header: {e}"))?;
    if &header != b"%PDF-" {
        return Err("Evidence source is not a PDF".into());
    }
    let mut digest = Sha1::new();
    digest.update(header);
    let mut buffer = [0; 64 * 1024];
    loop {
        let n = file
            .read(&mut buffer)
            .map_err(|e| format!("Cannot read PDF: {e}"))?;
        if n == 0 {
            break;
        }
        digest.update(&buffer[..n]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn validate_anchor(anchor: &Anchor) -> Result<(), String> {
    if anchor.kind == Kind::Assistant && anchor.color.is_some() {
        return Err("Assistant evidence cannot be recolored".into());
    }
    uuid::Uuid::parse_str(&anchor.id).map_err(|_| "Invalid evidence ID")?;
    if let Some(id) = &anchor.point_id {
        uuid::Uuid::parse_str(id).map_err(|_| "Invalid evidence point ID")?;
    }
    relative_pdf(&anchor.file_path)?;
    if anchor.document_revision.len() != 40
        || !anchor
            .document_revision
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err("Invalid evidence document revision".into());
    }
    if anchor.page == 0
        || anchor.page > 100_000
        || (anchor.rects.is_empty() && anchor.kind == Kind::Human)
        || anchor.rects.len() > 2000
    {
        return Err("Evidence needs a valid page and selection rectangles".into());
    }
    for rect in &anchor.rects {
        if ![rect.x, rect.y, rect.width, rect.height]
            .iter()
            .all(|n| n.is_finite())
            || rect.x < 0.0
            || rect.y < 0.0
            || rect.width <= 0.0
            || rect.height <= 0.0
            || rect.x + rect.width > 1.0 + 1e-8
            || rect.y + rect.height > 1.0 + 1e-8
        {
            return Err("Evidence rectangles must use normalized page coordinates".into());
        }
    }
    if anchor.quote.trim().is_empty()
        || anchor.quote.len() > 200_000
        || anchor.quote.contains('\0')
        || anchor.text.len() > 200_000
        || anchor.text.contains('\0')
    {
        return Err("Invalid evidence quote or annotation text".into());
    }
    Ok(())
}

fn read_saved(app: &ServiceContext) -> Result<(PathBuf, String, SavedEvidence), String> {
    let (review_id, main_pdf) = reviewer_workflow::bound_review(app)?;
    let path = app
        .data_dir
        .parent()
        .ok_or("Missing review storage")?
        .join("evidence.json");
    let storage = path.parent().unwrap().join("comments");
    let stored = crate::comments::read_review_comments(&storage)?;
    let imported = stored.is_none();
    let mut saved: SavedEvidence = match stored {
        Some(value) => serde_json::from_value(value).map_err(|e| {
            format!("Invalid saved reviewer comments; original data preserved: {e}")
        })?,
        None => match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
                format!("Invalid saved PDF evidence; the original file was preserved: {e}")
            })?,
            Err(e) if e.kind() == ErrorKind::NotFound => SavedEvidence {
                version: VERSION,
                review_id: review_id.clone(),
                revision: 0,
                anchors: vec![],
                next_number: 0,
            },
            Err(e) => return Err(format!("Cannot read saved PDF evidence: {e}")),
        },
    };
    if saved.version != VERSION {
        return Err("Unsupported PDF evidence version; the original file was preserved".into());
    }
    if saved.review_id != review_id {
        return Err("Saved PDF evidence belongs to another review".into());
    }
    let mut unique = HashSet::new();
    for anchor in &saved.anchors {
        validate_anchor(anchor)?;
        if !unique.insert(&anchor.id) {
            return Err("Duplicate saved evidence ID".into());
        }
    }
    saved.next_number = saved.next_number.max(
        saved
            .anchors
            .iter()
            .filter_map(|a| a.number)
            .max()
            .unwrap_or(0),
    );
    let mut numbers = HashSet::new();
    for anchor in &mut saved.anchors {
        if anchor.number.is_none() {
            saved.next_number = saved
                .next_number
                .checked_add(1)
                .ok_or("Comment number overflow")?;
            anchor.number = Some(saved.next_number);
        }
        if anchor.number == Some(0) || !numbers.insert(anchor.number) {
            return Err("Invalid saved reviewer comment number".into());
        }
    }
    if imported {
        crate::comments::write_review_comments(
            &storage,
            &serde_json::to_value(&saved).map_err(|e| e.to_string())?,
            None,
        )?;
    }
    Ok((storage, main_pdf, saved))
}

fn state(saved: SavedEvidence, root: &Path, main_pdf: String) -> EvidenceState {
    let mut files = vec![main_pdf];
    for anchor in &saved.anchors {
        if !files.contains(&anchor.file_path) {
            files.push(anchor.file_path.clone());
        }
    }
    let documents = files
        .into_iter()
        .map(|file_path| {
            let (current_revision, error) = match document_revision(root, &file_path) {
                Ok(revision) => (Some(revision), None),
                Err(error) => (None, Some(error)),
            };
            DocumentState {
                file_path,
                current_revision,
                error,
            }
        })
        .collect();
    EvidenceState {
        version: saved.version,
        review_id: saved.review_id,
        revision: saved.revision,
        anchors: saved.anchors,
        documents,
    }
}

pub(crate) fn load(app: &ServiceContext, project_root: &str) -> Result<EvidenceState, String> {
    let _guard = reviewer_workflow::WORKFLOW_LOCK
        .lock()
        .map_err(|_| "Evidence storage lock is poisoned")?;
    let (_, main_pdf, saved) = read_saved(app)?;
    Ok(state(saved, Path::new(project_root), main_pdf))
}

pub(crate) fn update(
    app: &ServiceContext,
    project_root: &str,
    expected_revision: u64,
    action: Action,
) -> Result<EvidenceState, String> {
    let _guard = reviewer_workflow::WORKFLOW_LOCK
        .lock()
        .map_err(|_| "Evidence storage lock is poisoned")?;
    let (point_id, color) = match &action {
        Action::Add { anchor } => (anchor.point_id.as_deref(), None),
        Action::AddSelection { anchor } => (anchor.anchor.point_id.as_deref(), anchor.color),
        _ => (None, None),
    };
    if let Some(id) = point_id {
        reviewer_workflow::read_for_evidence(app)?.find_point(id)?;
    }
    if let Action::DiscardUnattached { id } = &action {
        let workflow = reviewer_workflow::read_for_evidence(app)?;
        if workflow
            .steps
            .iter()
            .flat_map(|step| &step.points)
            .any(|point| {
                point.evidence_ids.contains(id)
                    || point
                        .discussion
                        .iter()
                        .any(|message| message.evidence_ids.contains(id))
            })
        {
            return Err("Referenced evidence cannot be discarded".into());
        }
    }
    let (path, main_pdf, mut saved) = read_saved(app)?;
    if saved.revision != expected_revision {
        return Err("PDF annotations changed; reload them before saving".into());
    }
    match action {
        Action::Add { anchor }
        | Action::AddSelection {
            anchor: SelectionAnchorInput { anchor, .. },
        } => {
            if saved.anchors.len() >= 10_000 {
                return Err("This review has reached its annotation limit".into());
            }
            let now = chrono::Utc::now().to_rfc3339();
            saved.next_number = saved
                .next_number
                .checked_add(1)
                .ok_or("Comment number overflow")?;
            let anchor = Anchor {
                id: uuid::Uuid::new_v4().to_string(),
                document_revision: anchor.document_revision,
                file_path: anchor.file_path,
                page: anchor.page,
                rects: anchor.rects,
                quote: anchor.quote,
                kind: anchor.kind,
                text: anchor.text,
                color,
                point_id: anchor.point_id,
                created_at: now.clone(),
                updated_at: now,
                number: Some(saved.next_number),
                resolved: false,
                deleted: false,
            };
            validate_anchor(&anchor)?;
            if document_revision(Path::new(project_root), &anchor.file_path)?
                != anchor.document_revision
            {
                return Err("The PDF changed since this selection was made; reopen it before adding evidence".into());
            }
            saved.anchors.push(anchor);
        }
        Action::SetResolved { id, resolved } => {
            let anchor = saved
                .anchors
                .iter_mut()
                .find(|a| a.id == id && !a.deleted)
                .ok_or("PDF annotation was not found")?;
            anchor.resolved = resolved;
            anchor.updated_at = chrono::Utc::now().to_rfc3339();
        }
        Action::UpdateNote { id, text } => {
            let anchor = saved
                .anchors
                .iter_mut()
                .find(|a| a.id == id && !a.deleted)
                .ok_or("PDF annotation was not found")?;
            anchor.text = text;
            anchor.updated_at = chrono::Utc::now().to_rfc3339();
            validate_anchor(anchor)?;
        }
        Action::SetColor { id, color } => {
            let anchor = saved
                .anchors
                .iter_mut()
                .find(|a| a.id == id && !a.deleted)
                .ok_or("PDF annotation was not found")?;
            if anchor.kind == Kind::Assistant {
                return Err("Assistant evidence cannot be recolored".into());
            }
            anchor.color = color;
            anchor.updated_at = chrono::Utc::now().to_rfc3339();
        }
        Action::LocateEvidence {
            id,
            document_revision: revision,
            rects,
        } => {
            let anchor = saved
                .anchors
                .iter_mut()
                .find(|a| a.id == id)
                .ok_or("PDF evidence was not found")?;
            if anchor.document_revision != revision
                || document_revision(Path::new(project_root), &anchor.file_path)? != revision
            {
                return Err(
                    "The PDF changed; existing evidence cannot be located in different bytes"
                        .into(),
                );
            }
            if rects.is_empty() {
                return Err("Locating evidence requires matching selection rectangles".into());
            }
            anchor.rects = rects;
            anchor.updated_at = chrono::Utc::now().to_rfc3339();
            validate_anchor(anchor)?;
        }
        Action::DiscardUnattached { id } => {
            let at = saved
                .anchors
                .iter()
                .position(|anchor| anchor.id == id)
                .ok_or("PDF annotation was not found")?;
            saved.anchors.remove(at);
        }
        Action::Remove { id } => {
            let anchor = saved
                .anchors
                .iter_mut()
                .find(|a| a.id == id && !a.deleted)
                .ok_or("PDF annotation was not found")?;
            // Deleting the UI comment must not erase a quote already cited in HAD.
            anchor.deleted = true;
            anchor.updated_at = chrono::Utc::now().to_rfc3339();
        }
    }
    saved.revision = saved
        .revision
        .checked_add(1)
        .ok_or("Evidence revision overflow")?;
    crate::comments::write_review_comments(
        &path,
        &serde_json::to_value(&saved).map_err(|e| e.to_string())?,
        Some(expected_revision),
    )?;
    Ok(state(saved, Path::new(project_root), main_pdf))
}

/// Called under the shared workflow/evidence lock.
pub(crate) fn validate_references(
    app: &ServiceContext,
    point_id: &str,
    ids: &[String],
) -> Result<(), String> {
    let (_, _, saved) = read_saved(app)?;
    for id in ids {
        let anchor = saved
            .anchors
            .iter()
            .find(|a| &a.id == id && !a.deleted)
            .ok_or("Evidence reference was not found in this review")?;
        if anchor.point_id.as_deref().is_some_and(|p| p != point_id) {
            return Err("Evidence belongs to a different review point".into());
        }
    }
    Ok(())
}

/// A standalone trace records the archived quote and byte identity rather than
/// claiming that its coordinates still match a subsequently changed paper.
pub(crate) fn trace_entries(app: &ServiceContext, ids: &[String]) -> Result<String, String> {
    let (_, _, saved) = read_saved(app)?;
    let mut trace = String::from("\n## PDF evidence\n");
    for id in ids {
        let anchor = saved
            .anchors
            .iter()
            .find(|anchor| &anchor.id == id)
            .ok_or("Saved deliberation evidence is missing")?;
        trace.push_str(&format!(
            "\n### {}\n\nFile: {} · Page: {}\n\nDocument SHA1: {}\n\nOrigin: {:?}\n\n",
            anchor.id, anchor.file_path, anchor.page, anchor.document_revision, anchor.kind
        ));
        for line in anchor.quote.lines() {
            trace.push_str(&format!("> {line}\n"));
        }
        if !anchor.text.is_empty() {
            trace.push_str("\nNote:\n\n");
            for line in anchor.text.lines() {
                trace.push_str(&format!("> {line}\n"));
            }
        }
    }
    Ok(trace)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ambiguous_assistant_quotes_keep_citations_without_fabricating_highlights() {
        let (_temp, app, root) = fixture();
        let mut anchor = input(&root);
        anchor.kind = Kind::Assistant;
        let rects = anchor.rects.clone();
        let revision = anchor.document_revision.clone();
        anchor.rects.clear();
        let saved = update(&app, &root, 0, Action::Add { anchor }).unwrap();
        let id = saved.anchors[0].id.clone();
        assert!(saved.anchors[0].rects.is_empty());
        assert_eq!(saved.anchors[0].quote, "Selected paper text");
        let located = update(
            &app,
            &root,
            1,
            Action::LocateEvidence {
                id: id.clone(),
                document_revision: revision.clone(),
                rects: rects.clone(),
            },
        )
        .unwrap();
        assert_eq!(located.anchors[0].rects.len(), 1);
        fs::write(Path::new(&root).join("paper.pdf"), b"%PDF-1.7\nchanged").unwrap();
        assert!(update(
            &app,
            &root,
            2,
            Action::LocateEvidence {
                id,
                document_revision: revision,
                rects
            }
        )
        .unwrap_err()
        .contains("PDF changed"));
    }

    fn fixture() -> (tempfile::TempDir, ServiceContext, String) {
        let temp = tempfile::tempdir().unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let review = temp.path().join("reviews").join(&id);
        let source = temp.path().join("source");
        fs::create_dir_all(&review).unwrap();
        fs::create_dir(&source).unwrap();
        fs::write(source.join("paper.pdf"), b"%PDF-1.7\nfixture").unwrap();
        fs::write(review.join("review.json"), serde_json::to_vec(&serde_json::json!({
            "version":1,"id":id,"reviewerProjectId":uuid::Uuid::new_v4().to_string(),"mainPdf":"paper.pdf"
        })).unwrap()).unwrap();
        let app = crate::host::ServiceState::with_storage(
            review.join("runtime-data"),
            temp.path().join("cache"),
            temp.path().join("resources"),
        );
        (temp, app, source.to_str().unwrap().into())
    }

    fn input(root: &str) -> AnchorInput {
        AnchorInput {
            document_revision: document_revision(Path::new(root), "paper.pdf").unwrap(),
            file_path: "paper.pdf".into(),
            page: 1,
            rects: vec![Rect {
                x: 0.1,
                y: 0.2,
                width: 0.3,
                height: 0.04,
            }],
            quote: "Selected paper text".into(),
            kind: Kind::Human,
            text: "My annotation".into(),
            point_id: None,
        }
    }

    #[test]
    fn colored_human_highlights_and_notes_round_trip() {
        let (_temp, app, root) = fixture();
        let input = input(&root);
        let action = serde_json::from_value(serde_json::json!({
            "type": "add",
            "anchor": {
                "documentRevision": input.document_revision,
                "filePath": input.file_path,
                "page": input.page,
                "rects": input.rects,
                "quote": input.quote,
                "kind": "human",
                "text": "",
                "color": "pink"
            }
        }))
        .unwrap();
        let saved = update(&app, &root, 0, action).unwrap();
        let id = saved.anchors[0].id.clone();
        let reopened = load(&app, &root).unwrap();
        assert_eq!(reopened.anchors[0].color, Some(CommentColor::Pink));
        assert!(reopened.anchors[0].text.is_empty());
        assert_eq!(reopened.anchors[0].number, Some(1));
        assert!(!trace_entries(&app, &[]).unwrap().contains(&id));

        let color = serde_json::from_value(serde_json::json!({
            "type": "setColor", "id": id
        }))
        .unwrap();
        update(&app, &root, 1, color).unwrap();
        let note = update(
            &app,
            &root,
            2,
            Action::UpdateNote {
                id,
                text: "Review note".into(),
            },
        )
        .unwrap();
        let reopened = load(&app, &root).unwrap();
        assert_eq!(reopened.anchors[0].id, note.anchors[0].id);
        assert_eq!(reopened.anchors[0].text, "Review note");
        assert_eq!(reopened.anchors[0].color, None);
    }

    #[test]
    fn assistant_anchors_cannot_be_recolored() {
        let (_temp, app, root) = fixture();
        let mut anchor = input(&root);
        anchor.kind = Kind::Assistant;
        let saved = update(&app, &root, 0, Action::Add { anchor }).unwrap();
        let error = update(
            &app,
            &root,
            1,
            Action::SetColor {
                id: saved.anchors[0].id.clone(),
                color: Some(CommentColor::Green),
            },
        )
        .unwrap_err();
        assert!(error.contains("Assistant evidence cannot be recolored"));
        let reopened = load(&app, &root).unwrap();
        assert_eq!(reopened.revision, 1);
        assert_eq!(reopened.anchors[0].color, None);
    }

    #[test]
    fn annotations_survive_restart_and_changed_pdf_keeps_original_anchors() {
        let (_temp, app, root) = fixture();
        let expected = input(&root);
        let saved = update(
            &app,
            &root,
            0,
            Action::Add {
                anchor: expected.clone(),
            },
        )
        .unwrap();
        assert_eq!(saved.anchors.len(), 1);
        assert_eq!(
            saved.documents[0].current_revision.as_deref(),
            Some(expected.document_revision.as_str())
        );
        let restored = load(&app, &root).unwrap();
        assert_eq!(restored.anchors[0].id, saved.anchors[0].id);
        fs::write(
            Path::new(&root).join("paper.pdf"),
            b"%PDF-1.7\nchanged bytes",
        )
        .unwrap();
        let changed = load(&app, &root).unwrap();
        assert_eq!(
            changed.anchors[0].document_revision,
            expected.document_revision
        );
        assert_ne!(
            changed.documents[0].current_revision.as_deref(),
            Some(expected.document_revision.as_str())
        );
        assert!(update(&app, &root, 1, Action::Add { anchor: expected })
            .unwrap_err()
            .contains("PDF changed"));
        fs::remove_file(Path::new(&root).join("paper.pdf")).unwrap();
        let missing = load(&app, &root).unwrap();
        assert_eq!(missing.anchors[0].id, saved.anchors[0].id);
        assert!(missing.documents[0].current_revision.is_none());
        assert!(missing.documents[0].error.is_some());
    }

    #[test]
    fn geometry_and_relative_paths_are_validated_before_saving() {
        let (_temp, app, root) = fixture();
        let mut invalids = Vec::new();
        let mut anchor = input(&root);
        anchor.page = 0;
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.rects[0].x = -0.1;
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.rects[0].height = 0.0;
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.rects[0].width = f64::NAN;
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.rects[0].y = 0.99;
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.rects.clear();
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.quote = " ".into();
        invalids.push(anchor);
        let mut anchor = input(&root);
        anchor.file_path = "../paper.pdf".into();
        invalids.push(anchor);
        for anchor in invalids {
            assert!(update(&app, &root, 0, Action::Add { anchor }).is_err());
        }
        assert!(load(&app, &root).unwrap().anchors.is_empty());
        assert!(!app
            .data_dir
            .parent()
            .unwrap()
            .join("evidence.json")
            .exists());
    }

    #[cfg(unix)]
    #[test]
    fn source_symlinks_cannot_escape_project() {
        let (temp, app, root) = fixture();
        let outside = temp.path().join("outside.pdf");
        fs::write(&outside, b"%PDF-1.7\nprivate paper").unwrap();
        std::os::unix::fs::symlink(outside, Path::new(&root).join("linked.pdf")).unwrap();
        let mut anchor = input(&root);
        anchor.file_path = "linked.pdf".into();
        assert!(update(&app, &root, 0, Action::Add { anchor })
            .unwrap_err()
            .contains("inside the source"));
    }

    #[test]
    fn notes_cas_and_corrupt_data_are_not_lost() {
        let (_temp, app, root) = fixture();
        let saved = update(
            &app,
            &root,
            0,
            Action::Add {
                anchor: input(&root),
            },
        )
        .unwrap();
        let id = saved.anchors[0].id.clone();
        assert!(update(
            &app,
            &root,
            0,
            Action::UpdateNote {
                id: id.clone(),
                text: "stale".into()
            }
        )
        .is_err());
        let changed = update(
            &app,
            &root,
            1,
            Action::UpdateNote {
                id: id.clone(),
                text: "Updated note".into(),
            },
        )
        .unwrap();
        assert_eq!(changed.anchors[0].text, "Updated note");
        let removed = update(&app, &root, 2, Action::Remove { id }).unwrap();
        assert!(removed.anchors[0].deleted);
        let path = app
            .data_dir
            .parent()
            .unwrap()
            .join("comments/comments.polodb");
        fs::rename(&path, path.with_extension("backup")).unwrap();
        fs::write(&path, b"corrupt evidence").unwrap();
        assert!(load(&app, &root).is_err());
        assert!(update(
            &app,
            &root,
            3,
            Action::Add {
                anchor: input(&root)
            }
        )
        .is_err());
        assert_eq!(fs::read(path).unwrap(), b"corrupt evidence");
    }

    #[test]
    fn legacy_notes_import_once_with_identity_and_original_backup_intact() {
        let (_temp, app, root) = fixture();
        let (review_id, _) = reviewer_workflow::bound_review(&app).unwrap();
        let input = input(&root);
        let id = uuid::Uuid::new_v4().to_string();
        let legacy = serde_json::json!({
            "version":1,"reviewId":review_id,"revision":7,"anchors":[{
                "id":id,"documentRevision":input.document_revision,"filePath":input.file_path,
                "page":input.page,"rects":input.rects,"quote":input.quote,"kind":"human",
                "text":"Existing note","pointId":null,"createdAt":"2026-01-01T00:00:00Z",
                "updatedAt":"2026-01-01T00:00:00Z"
            }]
        });
        let bytes = serde_json::to_vec_pretty(&legacy).unwrap();
        let path = app.data_dir.parent().unwrap().join("evidence.json");
        fs::write(&path, &bytes).unwrap();
        let imported = load(&app, &root).unwrap();
        assert_eq!(imported.revision, 7);
        assert_eq!(imported.anchors[0].id, id);
        assert_eq!(imported.anchors[0].number, Some(1));
        assert_eq!(imported.anchors[0].color, None);
        update(
            &app,
            &root,
            7,
            Action::UpdateNote {
                id: id.clone(),
                text: "Edited in shared comments".into(),
            },
        )
        .unwrap();
        let reopened = load(&app, &root).unwrap();
        assert_eq!(reopened.anchors.len(), 1);
        assert_eq!(reopened.anchors[0].id, id);
        assert_eq!(reopened.anchors[0].text, "Edited in shared comments");
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert!(path
            .parent()
            .unwrap()
            .join("comments/comments.polodb")
            .is_dir());
    }

    #[test]
    fn invalid_legacy_notes_are_not_imported_or_overwritten() {
        let (_temp, app, root) = fixture();
        let path = app.data_dir.parent().unwrap().join("evidence.json");
        fs::write(&path, b"invalid old notes").unwrap();
        assert!(load(&app, &root)
            .unwrap_err()
            .contains("original file was preserved"));
        assert!(update(
            &app,
            &root,
            0,
            Action::Add {
                anchor: input(&root)
            }
        )
        .is_err());
        assert_eq!(fs::read(path).unwrap(), b"invalid old notes");
    }

    #[test]
    fn resolve_delete_and_numbers_survive_restart_without_changing_author_comments() {
        let (temp, app, root) = fixture();
        let author = temp.path().join("author-comments/human.json");
        crate::comments::test_write(&author, serde_json::json!({"version":1,"files":{
            "paper.pdf":[{"id":"author","from":0,"to":4,"line":1,"text":"Author note","resolved":false}]
        }}).to_string()).unwrap();
        let original = crate::comments::test_read(&author).unwrap();
        let first = update(
            &app,
            &root,
            0,
            Action::Add {
                anchor: input(&root),
            },
        )
        .unwrap();
        let id = first.anchors[0].id.clone();
        let resolved = update(
            &app,
            &root,
            1,
            Action::SetResolved {
                id: id.clone(),
                resolved: true,
            },
        )
        .unwrap();
        assert!(resolved.anchors[0].resolved);
        update(&app, &root, 2, Action::Remove { id }).unwrap();
        let next = update(
            &app,
            &root,
            3,
            Action::Add {
                anchor: input(&root),
            },
        )
        .unwrap();
        assert_eq!(next.anchors[1].number, Some(2));
        let restarted = crate::host::ServiceState::with_storage(
            app.data_dir.clone(),
            app.cache_dir.clone(),
            app.resource_dir.clone(),
        );
        let restored = load(&restarted, &root).unwrap();
        assert!(restored.anchors[0].deleted);
        assert!(restored.anchors[0].resolved);
        assert_eq!(restored.anchors[1].number, Some(2));
        assert_eq!(crate::comments::test_read(&author).unwrap(), original);
    }

    #[test]
    fn evidence_references_cannot_cross_reviews_or_points_and_trace_retains_them() {
        let (_temp, app, root) = fixture();
        let state = reviewer_workflow::load(&app).unwrap();
        let state = reviewer_workflow::update(
            &app,
            state.revision,
            reviewer_workflow::Action::AddPoint {
                step: reviewer_workflow::Step::Summary,
                text: "My summary".into(),
            },
        )
        .unwrap();
        let point_id = state.viewing_point_id.clone().unwrap();
        let mut anchor = input(&root);
        anchor.kind = Kind::Assistant;
        anchor.point_id = Some(point_id.clone());
        let saved = update(&app, &root, 0, Action::Add { anchor }).unwrap();
        let id = saved.anchors[0].id.clone();
        assert!(validate_references(&app, "other-point", &[id.clone()]).is_err());
        assert!(validate_references(&app, &point_id, &["other-review-evidence".into()]).is_err());
        let state = reviewer_workflow::update(
            &app,
            state.revision,
            reviewer_workflow::Action::AttachEvidence {
                point_id: point_id.clone(),
                evidence_ids: vec![id.clone()],
            },
        )
        .unwrap();
        assert_eq!(
            state.find_point(&point_id).unwrap().1.evidence_ids,
            vec![id.clone()]
        );
        let deleted = update(&app, &root, 1, Action::Remove { id }).unwrap();
        assert!(deleted.anchors[0].deleted);
        assert!(validate_references(
            &app,
            &point_id,
            &state.find_point(&point_id).unwrap().1.evidence_ids
        )
        .is_err());
        let trace =
            trace_entries(&app, &state.find_point(&point_id).unwrap().1.evidence_ids).unwrap();
        assert!(trace.contains("Selected paper text"));
        assert!(trace.contains("paper.pdf · Page: 1"));
        assert!(trace.contains(&saved.anchors[0].document_revision));
    }
}
