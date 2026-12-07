use super::{documents, read_saved, storage, Workflow, WORKFLOW_LOCK};
use crate::{
    host::ServiceContext, project_files::replace_file, reviewer_agent::PaperFile,
    reviewer_pdf::document_revision,
};
use std::{
    collections::HashSet,
    fmt::Write as _,
    fs, io,
    path::{Path, PathBuf},
};

pub(super) fn write_stages(root: &Path, workflow: &Workflow) -> Result<(), String> {
    fs::create_dir_all(root).map_err(|e| format!("Cannot create review project: {e}"))?;
    for stage in &workflow.steps {
        if let Some(name) = documents::stage_file(stage.id) {
            let text = stage.reviewer_text().collect::<Vec<_>>().join("\n\n");
            write_text(&root.join(name), &text)?;
        }
    }
    Ok(())
}

pub(crate) fn sync_papers(
    app: &ServiceContext,
    source: &Path,
    papers: &[PaperFile],
) -> Result<(), String> {
    // Use the latest saved wording and serialize writes across reviewer windows.
    let _guard = WORKFLOW_LOCK
        .lock()
        .map_err(|_| "HAD workflow lock is poisoned")?;
    let (path, binding) = storage(app)?;
    if !papers.iter().map(|paper| &paper.file).eq(&binding.files) {
        return Err("Use the files selected for this review".into());
    }
    let (path, workflow) = read_saved(path, binding)?;
    let root = path
        .parent()
        .ok_or("Missing review directory")?
        .join("project");
    write_stages(&root, &workflow)?;

    let source =
        fs::canonicalize(source).map_err(|e| format!("Cannot open source project: {e}"))?;
    let mut selected = HashSet::new();
    for paper in papers {
        let pdf = root.join(&paper.file);
        if document_revision(&root, &paper.file).as_ref() != Ok(&paper.document_revision) {
            copy_pdf(&source, paper, &pdf)
                .map_err(|e| format!("Cannot copy {} into the review project: {e}", paper.file))?;
        }
        let mut pages: Vec<_> = paper.pages.iter().collect();
        pages.sort_unstable_by_key(|page| page.page);
        let mut text = String::new();
        for page in pages {
            let _ = writeln!(text, "[Page {}]\n{}\n", page.page, page.text);
        }
        let text_file = root.join(format!("{}.txt", paper.file));
        write_text(&text_file, &text)?;
        for file in [pdf, text_file] {
            selected.insert(fs::canonicalize(file).map_err(|e| e.to_string())?);
        }
    }
    remove_unselected(&root, &selected)
        .map_err(|e| format!("Cannot remove deselected review papers: {e}"))?;
    Ok(())
}

fn write_text(path: &Path, text: &str) -> Result<(), String> {
    if fs::read(path).ok().as_deref() != Some(text.as_bytes()) {
        replace_file(path, text.as_bytes())
            .map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    }
    Ok(())
}

fn copy_pdf(source: &Path, paper: &PaperFile, target: &Path) -> Result<(), String> {
    let source_pdf = fs::canonicalize(source.join(&paper.file)).map_err(|e| e.to_string())?;
    if !source_pdf.starts_with(source) || !source_pdf.is_file() {
        return Err("Evidence PDF must stay inside the source project".into());
    }
    let parent = target.parent().ok_or("Missing review paper directory")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temporary =
        tempfile::NamedTempFile::with_suffix_in(".pdf", parent).map_err(|e| e.to_string())?;
    let mut input = fs::File::open(source_pdf).map_err(|e| e.to_string())?;
    io::copy(&mut input, temporary.as_file_mut()).map_err(|e| e.to_string())?;
    let name = temporary
        .path()
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Missing temporary PDF name")?;
    if document_revision(parent, name)? != paper.document_revision {
        return Err("The PDF changed while it was being copied".into());
    }
    temporary.persist(target).map_err(|e| e.to_string())?;
    Ok(())
}

fn remove_unselected(root: &Path, selected: &HashSet<PathBuf>) -> io::Result<bool> {
    let mut removed = false;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_dir() {
            if remove_unselected(&path, selected)?
                && fs::read_dir(&path)?.next().transpose()?.is_none()
            {
                fs::remove_dir(path)?;
                removed = true;
            }
        } else if kind.is_file() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if (name.ends_with(".pdf") || name.ends_with(".pdf.txt"))
                && !selected.contains(&fs::canonicalize(&path)?)
            {
                fs::remove_file(path)?;
                removed = true;
            }
        }
    }
    Ok(removed)
}
