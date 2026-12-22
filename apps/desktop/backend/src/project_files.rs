use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    fs,
    path::{Component, Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use crate::host::WindowContext;

struct ProjectWatch {
    id: String,
    _watcher: RecommendedWatcher,
    stopped: Arc<AtomicBool>,
}
impl ProjectFiles {
    pub fn close_window(&self, window_id: &str) {
        if let Ok(mut watches) = self.watches.lock() {
            watches.remove(window_id);
        }
    }
}

impl Drop for ProjectWatch {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::Relaxed);
    }
}

#[derive(Default)]
pub struct ProjectFiles {
    watches: Mutex<HashMap<String, ProjectWatch>>,
    writes: Mutex<()>,
}

pub(crate) fn ignored(path: &Path) -> bool {
    path.components().any(|part| {
        matches!(
            part.as_os_str().to_str(),
            Some(".git" | ".catalex" | ".prism" | "node_modules" | "target" | "dist")
        )
    }) || matches!(
        path.extension().and_then(|s| s.to_str()),
        Some(
            "aux"
                | "log"
                | "out"
                | "toc"
                | "fls"
                | "fdb_latexmk"
                | "synctex"
                | "gz"
                | "bbl"
                | "blg"
                | "bcf"
                | "tmp"
        )
    )
}

fn review_git_metadata(path: &Path) -> bool {
    let text = path.to_string_lossy().replace('\\', "/");
    matches!(text.as_str(), "" | "HEAD" | "index" | "index.lock" | "MERGE_HEAD" | "CHERRY_PICK_HEAD" | "REVERT_HEAD")
        || text.starts_with("refs/heads/") || text.starts_with("rebase-")
        || text.starts_with("sequencer/")
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FileChanges {
    project_root: String,
    watch_id: String,
    paths: Vec<String>,
    rescan: bool,
}

pub fn watch_project_files(
    window: WindowContext,
    project_root: String,
    watch_id: String,
) -> Result<(), String> {
    let target = window.clone();
    watch_project_files_with_emitter(&window, project_root, watch_id, move |event, changes| {
        let _ = target.emit(event, changes);
    })
}

fn watch_project_files_with_emitter(
    window: &WindowContext,
    project_root: String,
    watch_id: String,
    emit: impl Fn(&str, FileChanges) + Send + 'static,
) -> Result<(), String> {
    let root = fs::canonicalize(&project_root).map_err(|e| e.to_string())?;
    if !root.is_dir() {
        return Err("Project folder does not exist".into());
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let mut watcher = notify::recommended_watcher(move |event| {
        let _ = tx.send(event);
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(&root, RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    // Git can live outside the project, particularly for linked worktrees and
    // projects opened below a repository root. Only relevant metadata triggers refresh.
    let mut git_roots = Vec::new();
    if let Ok(repo) = git2::Repository::discover(&root) {
        git_roots.push(repo.path().to_path_buf());
        if let Ok(common) = fs::read_to_string(repo.path().join("commondir")) {
            if let Ok(common) = fs::canonicalize(repo.path().join(common.trim())) {
                if !git_roots.contains(&common) { git_roots.push(common); }
            }
        }
    }
    for git_root in &git_roots {
        if !git_root.starts_with(&root) {
            watcher.watch(git_root, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
        }
    }
    let stopped = Arc::new(AtomicBool::new(false));
    let entry = ProjectWatch {
        id: watch_id.clone(),
        _watcher: watcher,
        stopped: stopped.clone(),
    };
    window.service.project_files
        .watches
        .lock()
        .map_err(|e| e.to_string())?
        .insert(window.label().into(), entry);
    std::thread::spawn(move || {
        let mut paths = BTreeSet::new();
        let mut rescan = false;
        let mut reconcile_all = false;
        let mut first = None;
        while !stopped.load(Ordering::Relaxed) {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(Ok(event)) if !matches!(event.kind, EventKind::Access(_)) => {
                    if event.need_rescan() {
                        rescan = true;
                        reconcile_all = true;
                        first.get_or_insert_with(Instant::now);
                    }
                    let mut relevant = false;
                    for path in event.paths {
                        if git_roots.iter().any(|git_root| path.strip_prefix(git_root).is_ok_and(review_git_metadata)) {
                            relevant = true;
                            rescan = true;
                            reconcile_all = true;
                        }
                        if let Ok(relative) = path.strip_prefix(&root) {
                            if !ignored(relative) {
                                paths.insert(relative.to_string_lossy().replace('\\', "/"));
                                relevant = true;
                            }
                        }
                    }
                    if relevant {
                        rescan |= matches!(
                            event.kind,
                            EventKind::Create(_)
                                | EventKind::Remove(_)
                                | EventKind::Modify(notify::event::ModifyKind::Name(_))
                                | EventKind::Any
                                | EventKind::Other
                        );
                        first.get_or_insert_with(Instant::now);
                    }
                }
                Ok(Ok(_)) => {}
                Ok(Err(_)) => {
                    rescan = true;
                    reconcile_all = true;
                    first.get_or_insert_with(Instant::now);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    if first.is_some() {
                        rescan |= paths.is_empty();
                    }
                }
            }
            // Bound latency even during a continuous build or Git operation.
            if first.is_some_and(|at| at.elapsed() >= Duration::from_millis(200)) {
                if stopped.load(Ordering::Relaxed) {
                    break;
                }
                emit(
                    "project-files-changed",
                    FileChanges {
                        project_root: project_root.clone(),
                        watch_id: watch_id.clone(),
                        paths: if reconcile_all {
                            vec![]
                        } else {
                            paths.iter().cloned().collect()
                        },
                        rescan,
                    },
                );
                paths.clear();
                rescan = false;
                reconcile_all = false;
                first = None;
            }
        }
    });
    Ok(())
}

pub fn unwatch_project_files(window: WindowContext, watch_id: String) -> Result<(), String> {
    let state = &window.service.project_files;
    let mut watches = state.watches.lock().map_err(|e| e.to_string())?;
    if watches
        .get(window.label())
        .is_some_and(|watch| watch.id == watch_id)
    {
        watches.remove(window.label());
    }
    Ok(())
}

// Resolve aliases even before the first extension has been installed.
fn canonical_or_missing(path: &Path) -> std::io::Result<PathBuf> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let Some((parent, name)) = path.parent().zip(path.file_name()) else {
                return Err(e);
            };
            Ok(canonical_or_missing(parent)?.join(name))
        }
        Err(e) => Err(e),
        Ok(_) => fs::canonicalize(path),
    }
}

fn project_path(root: &Path, relative: &str, extensions: &Path) -> Result<PathBuf, String> {
    let relative = Path::new(relative);
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Invalid project file path".into());
    }
    let path = root.join(relative);
    let private = canonical_or_missing(extensions).map_err(|e| e.to_string())?;
    let canonical = canonical_or_missing(&path).map_err(|e| e.to_string())?;
    let parent =
        fs::canonicalize(path.parent().ok_or("Missing parent")?).map_err(|e| e.to_string())?;
    for target in [root, &path, &parent, &canonical] {
        if target.starts_with(&private) || target.starts_with(extensions) {
            return Err("Private application data is inaccessible.".into());
        }
    }
    if !canonical.starts_with(root) {
        return Err("File is outside the project".into());
    }
    Ok(canonical)
}

#[derive(Serialize)]
pub struct SaveResult {
    written: bool,
    current: Option<String>,
    #[serde(rename = "commentWarning", skip_serializing_if = "Option::is_none")]
    comment_warning: Option<String>,
}

/// Publish a complete replacement only after writing succeeds. A failed write
/// leaves the previous file intact, including on Windows.
pub(crate) fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    replace_file_prepared(path, bytes, None, |_| Ok(()))
}

/// Recovery publishes saved content and its Git executable bit together.
/// None preserves the old byte-only journal behavior.
pub(crate) fn replace_file_prepared(
    path: &Path,
    bytes: &[u8],
    mode: Option<u32>,
    mut prepared: impl FnMut(&Path) -> Result<(), String>,
) -> Result<(), String> {
    replace_streamed_file(
        path,
        mode,
        |tmp| fs::write(tmp, bytes).map_err(|e| e.to_string()),
        &mut prepared,
    )
}

pub(crate) fn replace_streamed_file(
    path: &Path,
    mode: Option<u32>,
    write: impl FnOnce(&Path) -> Result<(), String>,
    mut prepared: impl FnMut(&Path) -> Result<(), String>,
) -> Result<(), String> {
    if mode.is_some_and(|mode| !matches!(mode, 0o100644 | 0o100755)) {
        return Err("Unsupported recovery file mode".into());
    }
    let parent = path.parent().ok_or("Missing parent directory")?;
    let temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| e.to_string())?
        .into_temp_path();
    write(&temporary)?;
    let file = fs::File::open(&temporary).map_err(|e| e.to_string())?;
    if let Ok(metadata) = fs::metadata(path) {
        file.set_permissions(metadata.permissions())
            .map_err(|e| e.to_string())?;
    }
    #[cfg(unix)]
    if let Some(mode) = mode {
        use std::os::unix::fs::PermissionsExt;
        let permissions = file
            .metadata()
            .map_err(|e| e.to_string())?
            .permissions()
            .mode();
        let executable = mode == 0o100755;
        let permissions = if (permissions & 0o111 != 0) == executable {
            permissions
        } else if executable {
            permissions | 0o111
        } else {
            permissions & !0o111
        };
        file.set_permissions(fs::Permissions::from_mode(permissions))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    let _ = mode;
    file.sync_all().map_err(|e| e.to_string())?;
    prepared(&temporary)?;
    temporary.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
fn checked_save(path: &Path, expected: Option<&str>, content: &str) -> Result<SaveResult, String> {
    checked_save_prepared(path, expected, content, |_| {})
}

fn checked_save_prepared(path: &Path, expected: Option<&str>, content: &str, mut prepared: impl FnMut(&Path)) -> Result<SaveResult, String> {
    use crate::private_files::DEFAULT_LARGE_FILE_LIMIT_BYTES;
    use std::io::Read;

    if content.len() as u64 > DEFAULT_LARGE_FILE_LIMIT_BYTES {
        return Err("The document is too large to save safely here. Reduce its size or save elsewhere.".into());
    }
    let current = match fs::File::open(path) {
        Ok(file) => {
            let mut bytes = Vec::new();
            let size = file.take(DEFAULT_LARGE_FILE_LIMIT_BYTES + 1)
                .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            if size as u64 > DEFAULT_LARGE_FILE_LIMIT_BYTES {
                return Err("The file on disk is too large to overwrite safely. Reload or save elsewhere.".into());
            }
            Some(String::from_utf8(bytes).map_err(|e| e.to_string())?)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.to_string()),
    };
    if current.as_deref() != expected {
        return Ok(SaveResult {
            comment_warning: None,
            written: false,
            current,
        });
    }
    if current.as_deref() != Some(content) {
        // Keep existing symlink semantics: publish to the validated target,
        // rather than replacing the link itself.
        let target = if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
            fs::canonicalize(path).map_err(|e| e.to_string())?
        } else {
            path.to_path_buf()
        };
        replace_file_prepared(&target, content.as_bytes(), None, |path| { prepared(path); Ok(()) })?;
    }
    Ok(SaveResult {
        comment_warning: None,
        written: true,
        current: Some(content.into()),
    })
}

pub fn save_file_if_unchanged(
    service: &crate::host::ServiceContext,
    project_root: String,
    file_path: String,
    expected: Option<String>,
    content: String,
) -> Result<SaveResult, String> {
    let _comments = service.comments.lock_project_blocking(&project_root)?;
    let _guard = service.project_files.writes.lock().map_err(|e| e.to_string())?;
    let project_lock = crate::agent_workspace::project_apply_lock(&project_root)?;
    let _project_guard = project_lock.lock().map_err(|e| e.to_string())?;
    let root = fs::canonicalize(&project_root).map_err(|e| e.to_string())?;
    if service.bound_project_storage.as_ref().is_some_and(|(source, _, _)| source != &root) {
        return Err("Expected the registered Reviewer project.".into());
    }
    let target = project_path(&root, &file_path, &service.custom_extensions.root())?;
    let mut warning = None;
    let mut result = checked_save_prepared(
        &target, expected.as_deref(), &content,
        |temporary| {
            let prepared = crate::comments::prepare_project_save(service, &project_root, &root, &file_path, temporary);
            if let Err(error) = prepared { warning = Some(error); }
        },
    )?;
    result.comment_warning = warning;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::ServiceState;
    use serde_json::{json, Value};
    use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};

    const DEADLINE: Duration = Duration::from_secs(5);

    fn watch(root: &Path) -> (WindowContext, Receiver<Value>) {
        let window = WindowContext {
            id: "main".into(),
            service: ServiceState::with_storage(
                root.join("data"),
                root.join("cache"),
                root.join("resources"),
            ),
        };
        let (tx, rx) = channel();
        watch_project_files_with_emitter(
            &window,
            root.to_string_lossy().into_owned(),
            "current".into(),
            move |event, changes| {
                let _ = tx.send(json!({ "event": event, "payload": changes }));
            },
        )
        .unwrap();
        (window, rx)
    }

    fn next_change(root: &Path, rx: &Receiver<Value>, deadline: Instant) -> (Vec<String>, bool) {
        let remaining = deadline
            .checked_duration_since(Instant::now())
            .expect("watch deadline reached");
        let event = rx.recv_timeout(remaining).expect("expected a file change");
        assert_eq!(event["event"], "project-files-changed");
        let payload = &event["payload"];
        assert_eq!(payload["projectRoot"], json!(root));
        assert_eq!(payload["watchId"], "current");
        let paths: Vec<String> = serde_json::from_value(payload["paths"].clone()).unwrap();
        assert!(
            paths.windows(2).all(|pair| pair[0] < pair[1]),
            "expected sorted, unique paths: {paths:?}"
        );
        (paths, payload["rescan"].as_bool().unwrap())
    }

    fn expect_paths(root: &Path, rx: &Receiver<Value>, expected: &[&str]) {
        // The OS can split a burst across batches, report a path again in a
        // later batch, or deliver directory notifications ("", parent dirs)
        // alongside file writes on macOS 15 FSEvents.
        let deadline = Instant::now() + DEADLINE;
        let mut seen = BTreeSet::new();
        while seen.len() < expected.len() {
            let (paths, _) = next_change(root, rx, deadline);
            for path in paths {
                if expected.contains(&path.as_str()) {
                    seen.insert(path);
                } else if path.is_empty()
                    || expected
                        .iter()
                        .any(|item| Path::new(item).ancestors().any(|dir| dir == Path::new(&path)))
                {
                    continue;
                } else {
                    panic!("unexpected path: {path}");
                }
            }
        }
    }

    #[test]
    fn watch_batches_writes_and_reports_unique_relative_paths() {
        let root = tempfile::tempdir().unwrap();
        let chapter = root.path().join("chapters");
        fs::create_dir(&chapter).unwrap();
        let (_window, rx) = watch(root.path());
        fs::write(root.path().join("comments.json"), "[]").unwrap();
        fs::write(chapter.join("intro.tex"), "first").unwrap();
        fs::write(chapter.join("intro.tex"), "second").unwrap();

        expect_paths(root.path(), &rx, &["chapters/intro.tex", "comments.json"]);
    }

    #[test]
    fn watch_ignores_build_and_internal_writes() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(".catalex")).unwrap();
        let (_window, rx) = watch(root.path());
        for file in ["main.aux", "note.tmp", ".catalex/settings.json"] {
            fs::write(root.path().join(file), "ignored").unwrap();
        }
        // Check silence for ignored paths before a visible write, allowing only
        // root-directory creation notifications ("") from freshly created tempdirs.
        let quiet_until = Instant::now() + Duration::from_secs(1);
        while let Some(remaining) = quiet_until.checked_duration_since(Instant::now()) {
            match rx.recv_timeout(remaining) {
                Ok(event) => {
                    let paths: Vec<String> =
                        serde_json::from_value(event["payload"]["paths"].clone()).unwrap();
                    assert!(
                        paths.iter().all(|path| path.is_empty()),
                        "ignored writes should not report file paths: {paths:?}"
                    );
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(error) => panic!("watcher stopped unexpectedly: {error:?}"),
            }
        }
        fs::write(root.path().join("main.aux"), "updated").unwrap();
        fs::write(root.path().join("note.md"), "visible").unwrap();
        expect_paths(root.path(), &rx, &["note.md"]);
    }

    #[test]
    fn watch_rescans_on_git_head_and_index_changes() {
        // A second HEAD notification must not satisfy the index check.
        fn expect_rescan(change: impl FnOnce(&git2::Repository)) {
            let root = tempfile::tempdir().unwrap();
            let repo = git2::Repository::init(root.path()).unwrap();
            let (_window, rx) = watch(root.path());
            change(&repo);
            let deadline = Instant::now() + DEADLINE;
            loop {
                let (paths, rescan) = next_change(root.path(), &rx, deadline);
                assert!(paths.iter().all(|path| !Path::new(path).starts_with(".git")));
                if rescan && paths.is_empty() {
                    break;
                }
            }
        }
        expect_rescan(|repo| repo.set_head("refs/heads/next").unwrap());
        expect_rescan(|repo| repo.index().unwrap().write().unwrap());
    }

    #[test]
    fn only_the_current_watch_id_stops_delivery() {
        let root = tempfile::tempdir().unwrap();
        let (window, rx) = watch(root.path());
        unwatch_project_files(window.clone(), "previous".into()).unwrap();
        let file = root.path().join("paper.tex");
        fs::write(&file, "first").unwrap();
        expect_paths(root.path(), &rx, &["paper.tex"]);

        fs::write(&file, "pending").unwrap();
        unwatch_project_files(window.clone(), "current".into()).unwrap();
        fs::write(&file, "after").unwrap();
        // The sender lives on the debounce thread. Wait for its actual exit.
        assert_eq!(rx.recv_timeout(DEADLINE), Err(RecvTimeoutError::Disconnected));
    }

    #[test]
    fn checked_save_rejects_oversized_edits_and_allows_a_smaller_retry() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("main.tex");
        fs::write(&path, "base").unwrap();
        let large = "x".repeat(crate::private_files::DEFAULT_LARGE_FILE_LIMIT_BYTES as usize + 1);
        let error = checked_save(&path, Some("base"), &large).err().unwrap();
        assert!(error.contains("too large to save safely"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "base");
        assert!(checked_save(&path, Some("base"), "small").unwrap().written);
        assert_eq!(fs::read_to_string(path).unwrap(), "small");
    }

    #[test]
    fn checked_save_rejects_oversized_external_replacement_without_writing() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("main.tex");
        fs::write(&path, "base").unwrap();
        let replacement = vec![b'x'; crate::private_files::DEFAULT_LARGE_FILE_LIMIT_BYTES as usize + 1];
        fs::write(&path, &replacement).unwrap();
        let error = checked_save(&path, Some("base"), "local").err().unwrap();
        assert!(error.contains("too large to overwrite safely"));
        assert!(fs::read(path).unwrap() == replacement);
    }

    #[test]
    fn stale_saves_and_external_deletions_preserve_disk() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("note.json");
        fs::write(&path, "external").unwrap();
        assert!(!checked_save(&path, Some("base"), "local").unwrap().written);
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
        fs::remove_file(&path).unwrap();
        assert!(!checked_save(&path, Some("base"), "local").unwrap().written);
        assert!(!path.exists());
        assert!(checked_save(&path, None, "recovered").unwrap().written);
    }
    #[cfg(unix)]
    #[test]
    fn replacement_preserves_symlinks_and_file_permissions() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("target.tex");
        let link = root.path().join("linked.tex");
        fs::write(&target, "before").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();
        symlink(&target, &link).unwrap();
        assert!(checked_save(&link, Some("before"), "after").unwrap().written);
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&target).unwrap(), "after");
        assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o640);
    }

    #[test]
    fn saves_cannot_read_or_replace_private_extension_data() -> Result<(), Box<dyn std::error::Error>> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        let broad = root.to_string_lossy().into_owned();
        let app = ServiceState::with_storage(root.join("data"), root.join("cache"), root.clone());
        let private = app.custom_extensions.root();
        fs::create_dir_all(&private)?;
        fs::write(private.join("token"), "secret")?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&private, root.join("alias"))?;
        let paths = crate::project_storage::resolve_project_storage(&app, &broad)?;
        let reviewer = ServiceState::with_bound_project(
            root.join("round"),
            root.join("review-cache"),
            root.clone(),
            Some((root.clone(), paths, "round".into())),
            None,
            app.custom_extensions.clone(),
        );
        for service in [&app, &reviewer] {
            for file in [
                "data/extensions/token",
                "data/extensions/missing",
                #[cfg(unix)]
                "alias/token",
                #[cfg(unix)]
                "alias/missing",
            ] {
                for expected in [None, Some("secret".into())] {
                    let result = save_file_if_unchanged(
                        service,
                        broad.clone(),
                        file.into(),
                        expected,
                        "changed".into(),
                    );
                    assert_eq!(
                        result.err().as_deref(),
                        Some("Private application data is inaccessible.")
                    );
                }
            }
            assert!(save_file_if_unchanged(
                service,
                private.display().to_string(),
                "token".into(),
                None,
                "x".into()
            )
            .is_err());
        }
        assert!(
            save_file_if_unchanged(&reviewer, broad, "ok.tex".into(), None, "allowed".into())?.written
        );
        assert_eq!(fs::read_to_string(root.join("ok.tex"))?, "allowed");
        assert!(!private.join("missing").exists());
        assert_eq!(fs::read_to_string(private.join("token"))?, "secret");
        Ok(())
    }

    #[test]
    fn rejects_traversal_and_filters_generated_events() {
        let root = tempfile::tempdir().unwrap();
        assert!(project_path(root.path(), "../other", &root.path().join("extensions")).is_err());
        assert!(ignored(Path::new(".git/index")));
        assert!(ignored(Path::new("build/main.aux")));
        assert!(!ignored(Path::new("comments.json")));
    }
}
