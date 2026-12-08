//! Paper synchronization for the shared agent workspace.
use crate::{host::ServiceContext, reviewer_workflow};
use serde::Deserialize;
use std::{collections::HashSet, path::Path};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PaperPage {
    pub page: u32,
    pub text: String,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PaperFile {
    pub file: String,
    pub document_revision: String,
    pub pages: Vec<PaperPage>,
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
