use super::{storage, WORKFLOW_LOCK};
use crate::{
    agent_workspace::project_apply_lock,
    host::ServiceContext,
    private_files::{file_identity, materialize_isolated_file, FileIdentityStamp},
    project_files::replace_file,
    project_storage::reviewer_agent_project_path,
    reviewer_agent::PaperFile,
    reviewer_pdf::document_revision,
};
use std::{
    collections::HashSet,
    fmt::Write as _,
    fs, io,
    path::{Path, PathBuf},
};

struct StagedPaper {
    pdf: PathBuf,
    text: String,
    source: PathBuf,
    source_stamp: FileIdentityStamp,
    // A matching mirror needs only an identity check at publication.
    update: PaperUpdate,
}

enum PaperUpdate {
    Keep(FileIdentityStamp),
    Replace {
        temporary: tempfile::TempPath,
        stamp: FileIdentityStamp,
        cloned: bool,
    },
}

fn round_directory(app: &ServiceContext, papers: &[PaperFile]) -> Result<PathBuf, String> {
    let (path, binding) = storage(app)?;
    if !papers.iter().map(|paper| &paper.file).eq(&binding.files) {
        return Err("Use the files selected for this review".into());
    }
    path.parent()
        .map(Path::to_owned)
        .ok_or_else(|| "Missing review directory".into())
}

pub(crate) fn sync_papers(
    app: &ServiceContext,
    source: &Path,
    papers: &[PaperFile],
) -> Result<(), String> {
    let round = round_directory(app, papers)?;
    let root = reviewer_agent_project_path(&round);
    fs::create_dir_all(&root).map_err(|e| format!("Cannot create review project: {e}"))?;
    if !fs::symlink_metadata(&root).is_ok_and(|meta| meta.is_dir()) {
        return Err("Invalid review project directory".into());
    }
    let source =
        fs::canonicalize(source).map_err(|e| format!("Cannot open source project: {e}"))?;
    let mut staged = Vec::new();
    for paper in papers {
        let source_pdf = fs::canonicalize(source.join(&paper.file)).map_err(|e| e.to_string())?;
        if !source_pdf.starts_with(&source) || !source_pdf.is_file() {
            return Err("Evidence PDF must stay inside the source project".into());
        }
        let source_stamp = file_identity(&source_pdf).map_err(|e| e.to_string())?;
        let pdf = root.join(&paper.file);
        let update = match file_identity(&pdf) {
            Ok(stamp)
                if document_revision(&root, &paper.file).as_ref()
                    == Ok(&paper.document_revision) =>
            {
                PaperUpdate::Keep(stamp)
            }
            // Stage beside project/ so a concurrent draft or prune cannot see the temporary PDF.
            _ => copy_pdf(&source_pdf, paper, &round)
                .map_err(|e| format!("Cannot copy {} into the review project: {e}", paper.file))?,
        };
        let mut pages: Vec<_> = paper.pages.iter().collect();
        pages.sort_unstable_by_key(|page| page.page);
        let mut text = String::new();
        for page in pages {
            let _ = writeln!(text, "[Page {}]\n{}\n", page.page, page.text);
        }
        staged.push(StagedPaper {
            pdf,
            text,
            source: source_pdf,
            source_stamp,
            update,
        });
    }

    let lock = project_apply_lock(&root.to_string_lossy())?;
    let _project = lock.lock().map_err(|_| "Project lock unavailable")?;
    #[cfg(test)]
    AFTER_PROJECT_LOCK.with(|hook| {
        if let Some(tx) = hook.take() {
            let _ = tx.send(());
        }
    });
    let _guard = WORKFLOW_LOCK
        .lock()
        .map_err(|_| "HAD workflow lock is poisoned")?;
    // The selection, source, or an existing mirror may have changed while staging.
    if round_directory(app, papers)? != round {
        return Err("The review directory changed".into());
    }
    for item in &staged {
        let (current, stamp) = match &item.update {
            PaperUpdate::Keep(stamp) => (item.pdf.as_path(), stamp),
            PaperUpdate::Replace {
                temporary, stamp, ..
            } => (temporary.as_ref(), stamp),
        };
        if file_identity(&item.source).ok() != Some(item.source_stamp)
            || file_identity(current).ok() != Some(*stamp)
        {
            return Err("The PDF changed while it was being copied".into());
        }
    }
    let mut selected = HashSet::new();
    for (paper, item) in papers.iter().zip(staged) {
        if let PaperUpdate::Replace {
            temporary,
            cloned,
            stamp,
        } = item.update
        {
            let parent = item.pdf.parent().ok_or("Missing review paper directory")?;
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            temporary.persist(&item.pdf).map_err(|e| e.to_string())?;
            // The cache is path-keyed, and the final rename can change ctime.
            if cloned {
                crate::private_files::seed_clone_digest(
                    &item.source,
                    item.source_stamp,
                    &item.pdf,
                    stamp,
                );
            }
        }
        let text_file = root.join(format!("{}.txt", paper.file));
        write_text(&text_file, &item.text)?;
        for file in [item.pdf, text_file] {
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

fn copy_pdf(source_pdf: &Path, paper: &PaperFile, parent: &Path) -> Result<PaperUpdate, String> {
    let temporary = tempfile::NamedTempFile::with_suffix_in(".pdf", parent)
        .map_err(|e| e.to_string())?
        .into_temp_path();
    let mut budget = u64::MAX;
    let materialized = materialize_isolated_file(source_pdf, &temporary, &mut budget)
        .map_err(|e| e.to_string())?;
    let stamp = file_identity(&temporary).map_err(|e| e.to_string())?;
    let name = temporary
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Missing temporary PDF name")?;
    if document_revision(parent, name)? != paper.document_revision {
        return Err("The PDF changed while it was being copied".into());
    }
    Ok(PaperUpdate::Replace {
        temporary,
        stamp,
        cloned: matches!(
            materialized,
            crate::private_files::MaterializedFile::Cloned { .. }
        ),
    })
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

#[cfg(test)]
thread_local! {
    static AFTER_PROJECT_LOCK: std::cell::Cell<Option<std::sync::mpsc::Sender<()>>> =
        const { std::cell::Cell::new(None) };
}

#[cfg(test)]
#[test]
fn sync_locks_project_before_workflow_and_only_replaces_selected_evidence() {
    use crate::{host::ServiceState, reviewer_agent::PaperPage, reviewer_project};
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source");
    fs::create_dir_all(source.join("parts")).unwrap();
    let name = "parts/paper.pdf";
    let bytes = b"%PDF-1.7\nfixture".repeat(4096);
    fs::write(source.join(name), &bytes).unwrap();
    // A fresh mtime intentionally bypasses the trusted digest cache.
    fs::File::options()
        .write(true)
        .open(source.join(name))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(10))
        .unwrap();
    let base = ServiceState::with_storage(
        temp.path().join("data"),
        temp.path().join("cache"),
        temp.path().join("resources"),
    );
    let path = source.to_str().unwrap().to_owned();
    let opened = reviewer_project::open_reviewer_project(base.clone(), path.clone()).unwrap();
    reviewer_project::set_review_files(base.clone(), path.clone(), opened.id, 0, vec![name.into()])
        .unwrap();
    let context = reviewer_project::reviewer_context(base.clone(), path).unwrap();
    let app = context.bind(&base, false);
    let root = &context.agent_project_root;
    fs::write(root.join("summary.md"), "notes").unwrap();
    fs::write(root.join("old.pdf"), &bytes).unwrap();
    fs::write(root.join("old.pdf.txt"), "old text").unwrap();
    let papers = [PaperFile {
        file: name.into(),
        document_revision: document_revision(&source, name).unwrap(),
        pages: vec![
            PaperPage {
                page: 2,
                text: "second".into(),
            },
            PaperPage {
                page: 1,
                text: "first".into(),
            },
        ],
    }];
    let project = project_apply_lock(&root.to_string_lossy()).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        // Hold Workflow to stop publication. The worker must already own
        // the project at that point, even when a PDF needed staging.
        let workflow = WORKFLOW_LOCK.lock().unwrap();
        let worker = scope.spawn(|| {
            AFTER_PROJECT_LOCK.with(|hook| hook.set(Some(tx)));
            sync_papers(&app, &source, &papers)
        });
        let ready = rx.recv_timeout(std::time::Duration::from_secs(10));
        let locked = project.try_lock().is_err();
        let untouched = root.join("old.pdf").exists() && !root.join(name).exists();
        drop(workflow);
        ready.unwrap();
        assert!(locked && untouched);
        worker.join().unwrap().unwrap();
    });
    assert_eq!(fs::read(root.join(name)).unwrap(), bytes);
    assert_eq!(
        fs::read_to_string(root.join("parts/paper.pdf.txt")).unwrap(),
        "[Page 1]\nfirst\n\n[Page 2]\nsecond\n\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("summary.md")).unwrap(),
        "notes"
    );
    assert!(!root.join("old.pdf").exists() && !root.join("old.pdf.txt").exists());
    let original = file_identity(&root.join(name)).unwrap();
    sync_papers(&app, &source, &papers).unwrap();
    assert_eq!(file_identity(&root.join(name)).unwrap(), original);
    #[cfg(target_os = "macos")]
    {
        assert_eq!(crate::private_files::private_size(&root.join(name)), 0);
        // One source hash, none for staged or published clones.
        assert_eq!(
            crate::private_files::hash_reads(&temp.path().canonicalize().unwrap()),
            1
        );
    }
    fs::write(root.join(name), b"%PDF-edited").unwrap();
    assert_eq!(fs::read(source.join(name)).unwrap(), bytes);
}

#[cfg(test)]
#[test]
fn forced_copy_checks_staged_pdf_revision_and_cleans_up_on_failure() {
    use crate::private_files::{hash_reads, FORCE_COPY};
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("paper.pdf");
    let round = temp.path().join("round");
    fs::create_dir(&round).unwrap();
    let bytes = b"%PDF-1.7\nfixture";
    fs::write(&source, bytes).unwrap();
    let paper = PaperFile {
        file: "paper.pdf".into(),
        document_revision: document_revision(temp.path(), "paper.pdf").unwrap(),
        pages: vec![],
    };
    FORCE_COPY.set(true);
    let staged = copy_pdf(&source, &paper, &round);
    FORCE_COPY.set(false);
    let PaperUpdate::Replace {
        temporary, cloned, ..
    } = staged.unwrap()
    else {
        panic!("expected a staged replacement");
    };
    assert!(!cloned);
    assert_eq!(hash_reads(&round.canonicalize().unwrap()), 1);
    assert_eq!(fs::read(&temporary).unwrap(), bytes);
    fs::write(&temporary, b"%PDF-edited").unwrap();
    assert_eq!(fs::read(&source).unwrap(), bytes);
    drop(temporary);
    fs::write(&source, b"%PDF-changed").unwrap();
    assert!(matches!(copy_pdf(&source, &paper, &round), Err(e) if e.contains("changed")));
    assert_eq!(fs::read_dir(round).unwrap().count(), 0);
}
