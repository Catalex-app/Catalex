//! Private draft storage. Only the candidate is materialized; immutable states
//! share the project's history object database. Callers serialize mutations with
//! the history gate so retention cannot collect objects during a transaction.
use super::*;
use git2::{
    DiffFindOptions, Index, IndexEntry, IndexTime, Oid, Repository, Signature, WorktreeAddOptions,
};

fn repository_path(dir: &Path) -> Result<PathBuf, String> {
    let workspaces = dir.parent().ok_or("Workspace has no parent")?;
    // Production storage is a sibling of history.git; standalone test stores
    // deliberately own their own repository as well.
    Ok(
        if workspaces
            .file_name()
            .is_some_and(|name| name == "agent-workspaces")
        {
            workspaces
                .parent()
                .ok_or("Workspace has no project storage")?
                .join("history.git")
        } else {
            workspaces.join("history.git")
        },
    )
}
pub(super) fn repository(dir: &Path) -> Result<Repository, String> {
    Repository::open(repository_path(dir)?)
        .map_err(|e| format!("Private draft repository unavailable: {e}"))
}
fn entry(path: &str, oid: Oid, size: usize) -> IndexEntry {
    IndexEntry {
        ctime: IndexTime::new(0, 0),
        mtime: IndexTime::new(0, 0),
        dev: 0,
        ino: 0,
        mode: 0o100644,
        uid: 0,
        gid: 0,
        file_size: size.min(u32::MAX as usize) as u32,
        id: oid,
        flags: 0,
        flags_extended: 0,
        path: path.as_bytes().to_vec(),
    }
}
fn tree(repo: &Repository, files: &BTreeMap<String, FileEntry>) -> Result<Oid, String> {
    let mut index = Index::new().map_err(|e| e.to_string())?;
    for (path, file) in files {
        safe_relative_path(path)?;
        if file.large_size.is_some() {
            continue;
        }
        let oid = repo.blob(&file.bytes).map_err(|e| e.to_string())?;
        let mut item = entry(path, oid, file.bytes.len());
        item.mode = file.mode;
        index.add(&item).map_err(|e| e.to_string())?;
    }
    index.write_tree_to(repo).map_err(|e| e.to_string())
}
fn commit(repo: &Repository, tree: Oid, parent: Option<Oid>, message: &str) -> Result<Oid, String> {
    let tree = repo.find_tree(tree).map_err(|e| e.to_string())?;
    let parent = parent
        .map(|oid| repo.find_commit(oid))
        .transpose()
        .map_err(|e| e.to_string())?;
    let sig = Signature::now(env!("APP_BRAND_NAME"), "catalex@local").map_err(|e| e.to_string())?;
    repo.commit(
        None,
        &sig,
        &sig,
        message,
        &tree,
        &parent.iter().collect::<Vec<_>>(),
    )
    .map_err(|e| e.to_string())
}
fn session_id(dir: &Path) -> Result<&str, String> {
    dir.file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "Invalid session directory".into())
}
fn pin(repo: &Repository, id: &str, kind: &str, oid: Oid) -> Result<(), String> {
    // OID-named refs keep previous revision snapshots across baseline changes.
    repo.reference(
        &format!("refs/catalex/agents/{id}/{kind}/{oid}"),
        oid,
        true,
        "Private draft checkpoint",
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}
fn attach(repo: &Repository, dir: &Path, baseline: Oid) -> Result<(), String> {
    let id = session_id(dir)?;
    let name = format!("catalex-agent-{id}");
    let branch = repo
        .reference(
            &format!("refs/heads/{name}"),
            baseline,
            true,
            "Private agent draft",
        )
        .map_err(|e| e.to_string())?;
    let mut opts = WorktreeAddOptions::new();
    opts.reference(Some(&branch));
    let candidate = dir.join(CANDIDATE_DIR_NAME);
    if repo.find_worktree(&name).is_err() {
        repo.worktree(&name, &candidate, Some(&opts))
            .map_err(|e| format!("Cannot create private worktree: {e}"))?;
    }
    Ok(())
}
pub(super) fn create(
    dir: &Path,
    source: &BTreeMap<String, FileEntry>,
    baseline: &BTreeMap<String, FileEntry>,
) -> Result<(String, String), String> {
    let path = repository_path(dir)?;
    let repo = if path.exists() {
        repository(dir)?
    } else {
        Repository::init(&path).map_err(|e| e.to_string())?
    };
    let source_tree = tree(&repo, source)?;
    let source_oid = commit(&repo, source_tree, None, "Agent starting project snapshot")?;
    let baseline_tree = tree(&repo, baseline)?;
    let baseline_oid = if source_tree == baseline_tree {
        source_oid
    } else {
        commit(
            &repo,
            baseline_tree,
            Some(source_oid),
            "Agent editor baseline",
        )?
    };
    let id = session_id(dir)?;
    pin(&repo, id, "source", source_oid)?;
    pin(&repo, id, "baseline", baseline_oid)?;
    attach(&repo, dir, baseline_oid)?;
    Ok((source_oid.to_string(), baseline_oid.to_string()))
}
pub(super) fn snapshot(dir: &Path, oid: &str) -> Result<BTreeMap<String, FileEntry>, String> {
    let repo = repository(dir)?;
    let tree = repo
        .find_commit(Oid::from_str(oid).map_err(|e| e.to_string())?)
        .and_then(|commit| commit.tree())
        .map_err(|e| e.to_string())?;
    let mut files = BTreeMap::new();
    fn visit(
        repo: &Repository,
        tree: &git2::Tree<'_>,
        prefix: &str,
        files: &mut BTreeMap<String, FileEntry>,
    ) -> Result<(), String> {
        for item in tree {
            let name = item.name().ok_or("Draft contains a non-UTF8 filename")?;
            let path = format!("{prefix}{name}");
            match item.kind() {
                Some(git2::ObjectType::Tree) => visit(
                    repo,
                    &repo.find_tree(item.id()).map_err(|e| e.to_string())?,
                    &format!("{path}/"),
                    files,
                )?,
                Some(git2::ObjectType::Blob) => {
                    files.insert(path, tree_file(repo, item.id(), item.filemode() as u32)?);
                }
                _ => return Err("Unsupported object in private draft".into()),
            }
        }
        Ok(())
    }
    visit(&repo, &tree, "", &mut files)?;
    Ok(files)
}
/// File metadata that changes whenever the content is replaced or edited.
#[derive(Clone, PartialEq, Eq)]
struct FileStamp {
    size: u64,
    modified: u128,
    // Inode and status-change time: a write cannot keep both, even when it
    // restores the modification time. Unavailable outside Unix.
    identity: Option<(u64, i64, i64)>,
    mode: u32,
}

struct ScannedFile {
    stamp: FileStamp,
    // When the content was read. Compared with `modified` below.
    seen: u128,
    oid: Oid,
}

// A file modified in the same timestamp tick as the scan can change again
// without a new timestamp. Two seconds covers the coarsest filesystem clocks.
const SCAN_TRUST_NANOS: u128 = 2_000_000_000;

/// Blob IDs of each draft's files from its last scan, for this process only.
/// A restart, a failed scan, or a missing object falls back to reading the file.
fn scans() -> &'static Mutex<HashMap<PathBuf, HashMap<String, ScannedFile>>> {
    static SCANS: OnceLock<Mutex<HashMap<PathBuf, HashMap<String, ScannedFile>>>> =
        OnceLock::new();
    SCANS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn file_stamp(path: &Path) -> Result<FileStamp, String> {
    let metadata = fs::metadata(path)
        .map_err(|error| format!("Failed to inspect {}: {error}", path.display()))?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_nanos());
    #[cfg(unix)]
    let (identity, mode) = {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        (
            Some((metadata.ino(), metadata.ctime(), metadata.ctime_nsec())),
            if metadata.permissions().mode() & 0o111 != 0 { 0o100755 } else { 0o100644 },
        )
    };
    #[cfg(not(unix))]
    let (identity, mode) = (None, 0o100644);
    Ok(FileStamp { size: metadata.len(), modified, identity, mode })
}

/// Returns the draft tree and how many files had to be read. Files whose
/// metadata is unchanged since the last scan reuse their stored content.
#[cfg(test)]
fn scan_counts(repo: &Repository, root: &Path) -> Result<(Oid, usize), String> {
    let (tree, _, count) = scan_inventory(repo, root)?;
    Ok((tree, count))
}

fn scan_inventory(repo: &Repository, root: &Path) -> Result<(Oid, LargeFiles, usize), String> {
    let mut large = LargeFiles::new();
    let previous = scans()
        .lock()
        .map_err(|_| "Draft scan state unavailable")?
        .remove(root)
        .unwrap_or_default();
    let odb = repo.odb().map_err(|e| e.to_string())?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    let mut next = HashMap::new();
    let mut read = 0;
    let mut index = Index::new().map_err(|e| e.to_string())?;
    let mut add = |relative: String, path: &Path| -> Result<(), String> {
        // Inspect before reading: a later edit then changes the stamp.
        let stamp = file_stamp(path)?;
        let known = previous.get(&relative).filter(|known| {
            known.stamp == stamp
                && stamp.modified.saturating_add(SCAN_TRUST_NANOS) <= known.seen
                && odb.exists(known.oid)
        });
        let (oid, seen) = match known {
            Some(known) => (known.oid, known.seen),
            None => {
                read += 1;
                let file = disk_entry(path)?.ok_or("Draft changed during scan")?;
                if let Some(identity) = file.identity() {
                    large.insert(relative, identity);
                    return Ok(());
                }
                (repo.blob(&file.bytes).map_err(|e| e.to_string())?, now)
            }
        };
        let mut item = entry(&relative, oid, stamp.size.min(usize::MAX as u64) as usize);
        item.mode = stamp.mode;
        index.add(&item).map_err(|e| e.to_string())?;
        next.insert(relative, ScannedFile { stamp, seen, oid });
        Ok(())
    };
    visit_inventory_paths(root, root, &mut add)?;
    // Explicit editor buffers remain part of the draft even when their suffix
    // normally denotes generated output. Internal paths are still rejected.
    let session = read_session_manifest(root.parent().ok_or("Missing draft directory")?)?;
    for buffer in &session.dirty_buffers {
        let path = safe_relative_path(&buffer.relative_path)?;
        if !crate::private_files::excluded(root, &path) {
            continue;
        }
        let full = root.join(&path);
        if !full.try_exists().map_err(|e| e.to_string())? {
            continue;
        }
        ensure_no_symlink_components(root, &buffer.relative_path)?;
        add(buffer.relative_path.clone(), &full)?;
    }
    let oid = index.write_tree_to(repo).map_err(|e| e.to_string())?;
    scans()
        .lock()
        .map_err(|_| "Draft scan state unavailable")?
        .insert(root.to_path_buf(), next);
    Ok((oid, large, read))
}

fn tree_file(repo: &Repository, oid: Oid, mode: u32) -> Result<FileEntry, String> {
    let odb = repo.odb().map_err(|e| e.to_string())?;
    let (size, _) = odb.read_header(oid).map_err(|e| e.to_string())?;
    if size as u64 > DEFAULT_LARGE_FILE_LIMIT_BYTES {
        // Pre-v3 worktrees could contain large Git blobs.
        let mut hash = sha2::Sha256::new();
        crate::history::stream_git_blob(repo, oid, &mut hash)?;
        return Ok(FileEntry {
            mode,
            large_size: Some(size as u64),
            bytes: Vec::new(),
            digest: format!("{:x}", hash.finalize()),
        });
    }
    let bytes = repo
        .find_blob(oid)
        .map_err(|e| e.to_string())?
        .content()
        .to_vec();
    Ok(FileEntry {
        large_size: None,
        digest: hex_digest(&bytes),
        bytes,
        mode,
    })
}

pub(super) fn snapshot_records(
    dir: &Path,
    oid: &str,
    records: &[ChangeRecord],
) -> Result<BTreeMap<String, FileEntry>, String> {
    let repo = repository(dir)?;
    let tree = repo
        .find_commit(Oid::from_str(oid).map_err(|e| e.to_string())?)
        .and_then(|c| c.tree())
        .map_err(|e| e.to_string())?;
    let mut files = BTreeMap::new();
    let session = read_session_manifest(dir)?;
    for path in records
        .iter()
        .flat_map(|r| r.old_path.iter().chain(r.new_path.iter()))
        .collect::<BTreeSet<_>>()
    {
        if let Some(file) = session.source_large.get(path) {
            files.insert(path.clone(), FileEntry::large(file));
            continue;
        }
        match tree.get_path(Path::new(path)) {
            Ok(item) => {
                files.insert(
                    path.clone(),
                    tree_file(&repo, item.id(), item.filemode() as u32)?,
                );
            }
            Err(e) if e.code() == git2::ErrorCode::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(files)
}

pub(super) fn checkpoint(dir: &Path) -> Result<LargeFiles, String> {
    checkpoint_with_parent(dir, None)
}

fn checkpoint_with_parent(dir: &Path, baseline: Option<Oid>) -> Result<LargeFiles, String> {
    let repo = repository(dir)?;
    let (oid, large, _) = scan_inventory(&repo, &dir.join(CANDIDATE_DIR_NAME))?;
    let reference_name = format!("refs/heads/catalex-agent-{}", session_id(dir)?);
    let parent = repo
        .find_reference(&reference_name)
        .and_then(|r| r.peel_to_commit())
        .map_err(|e| e.to_string())?;
    if parent.tree_id() == oid
        && baseline.is_none_or(|base| parent.id() == base || parent.parent_id(0).ok() == Some(base))
    {
        return Ok(large);
    }
    let next = commit(
        &repo,
        oid,
        Some(baseline.unwrap_or(parent.id())),
        "Agent proposal revision",
    )?;
    pin(&repo, session_id(dir)?, "revision", next)?;
    repo.reference(&reference_name, next, true, "Private draft revision")
        .map_err(|e| e.to_string())?;
    // The worktree index follows its saved revision; no checkout touches files.
    let wt = Repository::open(dir.join(CANDIDATE_DIR_NAME)).map_err(|e| e.to_string())?;
    let expected = repo
        .path()
        .join("worktrees")
        .join(format!("catalex-agent-{}", session_id(dir)?));
    if fs::canonicalize(wt.path()).map_err(|e| e.to_string())?
        != fs::canonicalize(expected).map_err(|e| e.to_string())?
    {
        return Err("Agent worktree Git metadata was changed; private draft retained".into());
    }
    let mut index = wt.index().map_err(|e| e.to_string())?;
    index
        .read_tree(&repo.find_tree(oid).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    index.write().map_err(|e| e.to_string())?;
    Ok(large)
}
// Existing v2 snapshots may contain outputs captured before the shared policy.
// Filter their tree entries too, so an exclusion never becomes a deletion proposal.
fn review_baseline_tree(
    repo: &Repository,
    tree: &git2::Tree<'_>,
    session: &AgentWorkspaceSession,
) -> Result<Oid, String> {
    fn visit(
        repo: &Repository,
        tree: &git2::Tree<'_>,
        prefix: &str,
        session: &AgentWorkspaceSession,
        index: &mut Index,
    ) -> Result<(), String> {
        for item in tree {
            let path = format!("{prefix}{}", item.name().ok_or("Non-UTF8 draft path")?);
            if item.kind() == Some(git2::ObjectType::Tree) {
                if !crate::private_files::internal(Path::new(&path)) {
                    visit(
                        repo,
                        &repo.find_tree(item.id()).map_err(|e| e.to_string())?,
                        &format!("{path}/"),
                        session,
                        index,
                    )?;
                }
            } else {
                let relative = Path::new(&path);
                let explicit = session
                    .dirty_buffers
                    .iter()
                    .any(|buffer| buffer.relative_path == path);
                if (!explicit
                    && crate::private_files::excluded(Path::new(&session.project_root), relative))
                    || (relative.components().count() == 1 && crate::comments::is_sidecar(&path))
                {
                    continue;
                }
                let mut value = entry(&path, item.id(), 0);
                value.mode = item.filemode() as u32;
                index.add(&value).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
    let mut index = Index::new().map_err(|e| e.to_string())?;
    visit(repo, tree, "", session, &mut index)?;
    index.write_tree_to(repo).map_err(|e| e.to_string())
}

pub(super) fn changes(dir: &Path) -> Result<Vec<ChangeRecord>, String> {
    let session = load_session(dir)?;
    let repo = repository(dir)?;

    let before = repo
        .find_commit(Oid::from_str(&session.baseline_commit).map_err(|e| e.to_string())?)
        .and_then(|c| c.tree())
        .map_err(|e| e.to_string())?;
    let before = repo
        .find_tree(review_baseline_tree(&repo, &before, &session)?)
        .map_err(|e| e.to_string())?;
    let (oid, large, _) = scan_inventory(&repo, &dir.join(CANDIDATE_DIR_NAME))?;
    let after = repo.find_tree(oid).map_err(|e| e.to_string())?;
    let mut records = joined_changes(&repo, &before, &after, &session, large, false)?;
    for record in &mut records {
        for path in record.old_path.iter().chain(&record.new_path) {
            record.outside_history |= session.source_large.contains_key(path)
                || fs::symlink_metadata(Path::new(&session.project_root).join(path))
                    .is_ok_and(|m| m.len() > DEFAULT_LARGE_FILE_LIMIT_BYTES);
        }
    }
    Ok(records)
}

pub(super) fn checkpointed_review_stage_changes(dir: &Path, session: &AgentWorkspaceSession) -> Result<Vec<ChangeRecord>, String> {
    let repo = repository(dir)?;
    let baseline = Oid::from_str(&session.baseline_commit).map_err(|e| e.to_string())?;
    let before = repo
        .find_commit(baseline)
        .and_then(|commit| commit.tree())
        .map_err(|e| e.to_string())?;
    let after = repo
        .find_reference(&format!("refs/heads/catalex-agent-{}", session.session_id))
        .and_then(|reference| reference.peel_to_tree())
        .map_err(|e| e.to_string())?;
    joined_changes(
        &repo,
        &before,
        &after,
        session,
        session.checkpoint_large.clone(),
        true,
    )
}

fn joined_changes(
    repo: &Repository,
    before: &git2::Tree<'_>,
    after: &git2::Tree<'_>,
    session: &AgentWorkspaceSession,
    mut new: LargeFiles,
    stages: bool,
) -> Result<Vec<ChangeRecord>, String> {
    let mut old = session.baseline_large.clone();
    // Include oversized entries retained by a v2 snapshot, before similarity matching.
    for (tree, files) in [(before, &mut old), (after, &mut new)] {
        let odb = repo.odb().map_err(|e| e.to_string())?;
        for (path, (oid, mode)) in tree_entries(repo, tree.id())? {
            if odb.read_header(oid).map_err(|e| e.to_string())?.0 as u64
                > DEFAULT_LARGE_FILE_LIMIT_BYTES
            {
                if let Some(identity) = tree_file(repo, oid, mode)?.identity() {
                    files.insert(path, identity);
                }
            }
        }
    }
    if old.is_empty() && new.is_empty() {
        return diff_changes(repo, before, after, stages);
    }
    let mut left = Index::new().map_err(|e| e.to_string())?;
    let mut right = Index::new().map_err(|e| e.to_string())?;
    left.read_tree(before).map_err(|e| e.to_string())?;
    right.read_tree(after).map_err(|e| e.to_string())?;
    let mut records = Vec::new();
    let mut removed = BTreeMap::new();
    let mut added = BTreeMap::new();
    for path in old.keys().chain(new.keys()).collect::<BTreeSet<_>>() {
        let take = |index: &mut Index, large: &LargeFiles| -> Result<Option<FileEntry>, String> {
            if let Some(small) = index.get_path(Path::new(path), 0) {
                index
                    .remove(Path::new(path), 0)
                    .map_err(|e| e.to_string())?;
                if !large.contains_key(path) {
                    return tree_file(repo, small.id, small.mode).map(Some);
                }
            }
            Ok(large.get(path).map(FileEntry::large))
        };
        let a = take(&mut left, &old)?;
        let b = take(&mut right, &new)?;
        if a == b || (stages && !crate::reviewer_workflow::is_stage_file(path)) {
            continue;
        }
        match (a, b) {
            (Some(a), None) => {
                removed.insert(path.clone(), a);
            }
            (None, Some(b)) => {
                added.insert(path.clone(), b);
            }
            (a, b) => records.push(make_record(
                ChangeKind::Modified,
                Some(path.clone()),
                Some(path.clone()),
                a,
                b,
            )),
        }
    }
    let group = |files: &BTreeMap<String, FileEntry>| {
        let mut groups = BTreeMap::<_, Vec<String>>::new();
        for (path, file) in files {
            groups
                .entry((file.size(), file.digest.clone()))
                .or_default()
                .push(path.clone());
        }
        groups
    };
    let destinations = group(&added);
    for (key, paths) in group(&removed) {
        if let ([from], Some([to])) = (paths.as_slice(), destinations.get(&key).map(Vec::as_slice))
        {
            records.push(make_record(
                ChangeKind::Renamed,
                Some(from.clone()),
                Some(to.clone()),
                removed.remove(from),
                added.remove(to),
            ));
        }
    }
    for (path, file) in removed {
        records.push(make_record(
            ChangeKind::Deleted,
            Some(path),
            None,
            Some(file),
            None,
        ));
    }
    for (path, file) in added {
        records.push(make_record(
            ChangeKind::Added,
            None,
            Some(path),
            None,
            Some(file),
        ));
    }
    let tree = |mut index: Index| {
        index
            .write_tree_to(repo)
            .and_then(|id| repo.find_tree(id))
            .map_err(|e| e.to_string())
    };
    records.extend(diff_changes(repo, &tree(left)?, &tree(right)?, stages)?);
    records.sort_by_key(display_path);
    Ok(records)
}

fn diff_changes(repo: &Repository, before: &git2::Tree<'_>, after: &git2::Tree<'_>, stage_files_only: bool) -> Result<Vec<ChangeRecord>, String> {
    let mut diff = repo
        .diff_tree_to_tree(Some(before), Some(after), None)
        .map_err(|e| e.to_string())?;
    diff.find_similar(Some(DiffFindOptions::new().renames(true)))
        .map_err(|e| e.to_string())?;
    let mut records = Vec::new();
    for delta in diff.deltas() {
        let (kind, old, new) = match delta.status() {
            git2::Delta::Added => (ChangeKind::Added, None, delta.new_file().path()),
            git2::Delta::Deleted => (ChangeKind::Deleted, delta.old_file().path(), None),
            git2::Delta::Renamed => (
                ChangeKind::Renamed,
                delta.old_file().path(),
                delta.new_file().path(),
            ),
            git2::Delta::Modified | git2::Delta::Typechange => (
                ChangeKind::Modified,
                delta.old_file().path(),
                delta.new_file().path(),
            ),
            _ => continue,
        };
        let old = old.map(|p| p.to_string_lossy().into_owned());
        let new = new.map(|p| p.to_string_lossy().into_owned());
        if stage_files_only && old.iter().chain(&new).any(|path| !crate::reviewer_workflow::is_stage_file(path)) {
            continue;
        }
        if matches!(kind, ChangeKind::Modified) && delta.old_file().id() == delta.new_file().id() {
            continue;
        }
        let baseline = if old.is_some() {
            Some(tree_file(
                repo,
                delta.old_file().id(),
                delta.old_file().mode().into(),
            )?)
        } else {
            None
        };
        let candidate = if new.is_some() {
            Some(tree_file(
                repo,
                delta.new_file().id(),
                delta.new_file().mode().into(),
            )?)
        } else {
            None
        };
        records.push(make_record(kind, old, new, baseline, candidate));
    }
    records.sort_by_key(display_path);
    Ok(records)
}

pub(super) fn merge(
    dir: &Path,
    base: &[u8],
    current: &[u8],
    proposed: &[u8],
) -> Result<(Vec<u8>, Vec<ConflictSegment>), String> {
    crate::text_merge::merge(&repository(dir)?, base, current, proposed)
}

pub(super) fn discard_legacy(dir: &Path) -> Result<(), String> {
    // A failed old migration may have left a worktree and private refs.
    if repository_path(dir)?.exists() {
        discard(dir)?;
    }
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub(super) fn remove_worktree(dir: &Path) -> Result<(), String> {
    let repo = repository(dir)?;
    let name = format!("catalex-agent-{}", session_id(dir)?);
    if let Ok(wt) = repo.find_worktree(&name) {
        let mut options = git2::WorktreePruneOptions::new();
        options.valid(true).locked(true).working_tree(true);
        wt.prune(Some(&mut options))
            .map_err(|e| format!("Cannot remove private worktree: {e}"))?;
    } else if dir.join(CANDIDATE_DIR_NAME).exists() {
        fs::remove_dir_all(dir.join(CANDIDATE_DIR_NAME)).map_err(|e| e.to_string())?;
    }
    Ok(())
}
/// Makes the next scan of this draft read every file.
pub(super) fn forget_scan(dir: &Path) {
    if let Ok(mut scans) = scans().lock() {
        scans.remove(&dir.join(CANDIDATE_DIR_NAME));
    }
}

pub(super) fn discard(dir: &Path) -> Result<(), String> {
    forget_scan(dir);
    remove_worktree(dir)?;
    let repo = repository(dir)?;
    let id = session_id(dir)?;
    if let Ok(mut reference) = repo.find_reference(&format!("refs/heads/catalex-agent-{id}")) {
        reference.delete().map_err(|e| e.to_string())?;
    }
    for reference in repo
        .references_glob(&format!("refs/catalex/agents/{id}/*"))
        .map_err(|e| e.to_string())?
    {
        reference
            .map_err(|e| e.to_string())?
            .delete()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum StoredFile {
    Git {
        blob: String,
        mode: Option<u32>,
    },
    Staged {
        token: String,
        size: u64,
        mode: Option<u32>,
        sha256: String,
    },
}

impl StoredFile {
    fn mode(&self) -> Option<u32> {
        match self {
            Self::Git { mode, .. } | Self::Staged { mode, .. } => *mode,
        }
    }
}

fn staging_path(dir: &Path, id: &str, token: &str) -> Result<PathBuf, String> {
    for part in [id, token] {
        if uuid::Uuid::parse_str(part)
            .map_err(|e| e.to_string())?
            .to_string()
            != part
        {
            return Err("Invalid staging token".into());
        }
    }
    let relative = format!(".tx/{id}/{token}");
    ensure_no_symlink_components(dir, &relative)?;
    Ok(dir.join(relative))
}

fn clean_staging(dir: &Path) -> Result<(), String> {
    if dir
        .join(SETTLEMENT)
        .try_exists()
        .map_err(|e| e.to_string())?
    {
        return Ok(());
    }
    let root = dir.join(".tx");
    match fs::symlink_metadata(&root) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(root).map_err(|e| e.to_string()),
        Ok(_) => Err("Unsafe draft staging directory".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

struct Staging<'a> {
    dir: &'a Path,
    id: String,
    tokens: BTreeMap<(u64, String), String>,
    budget: u64,
}

impl<'a> Staging<'a> {
    fn new(dir: &'a Path) -> Result<Self, String> {
        if dir.join(SETTLEMENT).exists() {
            return Err("An earlier settlement is pending".into());
        }
        clean_staging(dir)?;
        Ok(Self {
            dir,
            id: uuid::Uuid::new_v4().to_string(),
            tokens: BTreeMap::new(),
            budget: DEFAULT_COPY_FALLBACK_BUDGET_BYTES,
        })
    }

    fn capture(
        &mut self,
        repo: &Repository,
        root: &Path,
        relative: &str,
    ) -> Result<Option<StoredFile>, String> {
        ensure_no_symlink_components(root, relative)?;
        let path = root.join(safe_relative_path(relative)?);
        let Some(file) = disk_entry(&path)? else {
            return Ok(None);
        };
        let mode = Some(file.mode);
        let Some(size) = file.large_size else {
            return store_file(repo, &file.bytes, mode).map(Some);
        };
        let sha256 = file.digest;
        let key = (size, sha256.clone());
        let token = if let Some(token) = self.tokens.get(&key) {
            token.clone()
        } else {
            let token = uuid::Uuid::new_v4().to_string();
            let dest = staging_path(self.dir, &self.id, &token)?;
            materialize_isolated_file(&path, &dest, &mut self.budget).map_err(|e| e.to_string())?;
            verify_staged(&dest, size, &sha256)?;
            self.tokens.insert(key, token.clone());
            token
        };
        Ok(Some(StoredFile::Staged {
            token,
            size,
            mode,
            sha256,
        }))
    }
}

impl Drop for Staging<'_> {
    fn drop(&mut self) {
        let _ = clean_staging(self.dir);
    }
}

fn verify_staged(path: &Path, size: u64, sha256: &str) -> Result<(), String> {
    let (stamp, digest) = file_digest(path, DigestKind::Sha256)?;
    if stamp.size() != size || digest != sha256 {
        return Err("Staged draft content changed".into());
    }
    Ok(())
}

type StoredFiles = BTreeMap<String, Option<StoredFile>>;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum SettlementDirection {
    Apply,
    Rollback,
}

#[derive(Serialize, Deserialize)]
struct Settlement {
    version: u32,
    #[serde(default)]
    comment_recovery_id: String,
    #[serde(default)]
    comment_before: crate::comments::recovery::FileRevisions,
    direction: SettlementDirection,
    #[serde(default)]
    follow_only: bool,
    session: AgentWorkspaceSession,
    before: StoredFiles,
    candidate_before: StoredFiles,
    #[serde(default)]
    partial_paths: BTreeSet<String>,
    after: StoredFiles,
    changed_paths: Vec<String>,
    comment_storage: Option<PathBuf>,
    #[serde(default)]
    comment_path_changes: Vec<crate::comments::CommentPathChange>,
}

#[derive(Serialize, Deserialize)]
struct LegacySettlement<T = Vec<u8>> {
    session: AgentWorkspaceSession,
    before: BTreeMap<String, Option<T>>,
    candidate_before: BTreeMap<String, Option<T>>,
    after: BTreeMap<String, Option<T>>,
}

// Old unversioned journals embed byte arrays. Decode directly to temporary
// files so a pre-limit draft can still be recovered with bounded memory.
struct LegacyBytes(tempfile::NamedTempFile);

impl<'de> Deserialize<'de> for LegacyBytes {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Bytes;
        impl<'de> serde::de::Visitor<'de> for Bytes {
            type Value = LegacyBytes;
            fn expecting(&self, fmt: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                fmt.write_str("legacy draft bytes")
            }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(
                self,
                mut input: A,
            ) -> Result<LegacyBytes, A::Error> {
                use serde::de::Error;
                use std::io::Write;
                let mut file = tempfile::NamedTempFile::new().map_err(A::Error::custom)?;
                let mut out = std::io::BufWriter::new(&mut file);
                while let Some(byte) = input.next_element::<u8>()? {
                    out.write_all(&[byte]).map_err(A::Error::custom)?;
                }
                out.flush().map_err(A::Error::custom)?;
                drop(out);
                Ok(LegacyBytes(file))
            }
        }
        d.deserialize_seq(Bytes)
    }
}
const SETTLEMENT: &str = "settlement.json";

fn store_file(repo: &Repository, bytes: &[u8], mode: Option<u32>) -> Result<StoredFile, String> {
    if bytes.len() as u64 > DEFAULT_LARGE_FILE_LIMIT_BYTES {
        return Err("Save this oversized text result before reviewing it".into());
    }
    Ok(StoredFile::Git {
        blob: repo.blob(bytes).map_err(|e| e.to_string())?.to_string(),
        mode,
    })
}
fn blob<'a>(repo: &'a Repository, file: &StoredFile) -> Result<git2::Blob<'a>, String> {
    let StoredFile::Git { blob, .. } = file else {
        return Err("Expected a Git blob".into());
    };
    repo.find_blob(Oid::from_str(blob).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

fn matches_file(
    root: &Path,
    relative: &str,
    expected: &Option<StoredFile>,
) -> Result<bool, String> {
    ensure_no_symlink_components(root, relative)?;
    let path = root.join(safe_relative_path(relative)?);
    Ok(match (disk_entry(&path)?, expected) {
        (None, None) => true,
        (Some(actual), Some(file)) if file.mode().is_none_or(|m| m == actual.mode) => match file {
            StoredFile::Staged { size, sha256, .. } => {
                actual.size() == *size && actual.digest == *sha256
            }
            StoredFile::Git { blob, .. } if actual.large_size.is_some() => {
                let mut hash = Sha1::new();
                hash.update(format!("blob {}\0", actual.size()));
                std::io::copy(
                    &mut fs::File::open(path).map_err(|e| e.to_string())?,
                    &mut hash,
                )
                .map_err(|e| e.to_string())?;
                format!("{:x}", hash.finalize()) == *blob
            }
            StoredFile::Git { blob, .. } => {
                Oid::hash_object(git2::ObjectType::Blob, &actual.bytes)
                    .map_err(|e| e.to_string())?
                    .to_string()
                    == *blob
            }
        },
        _ => false,
    })
}
fn save_settlement(dir: &Path, pending: &Settlement) -> Result<(), String> {
    atomic_write(
        &dir.join(SETTLEMENT),
        &serde_json::to_vec(pending).map_err(|e| e.to_string())?,
    )
}

// Pin all recovery blobs before publishing the journal. Git maintenance then
// retains them just like other active-draft snapshots, without duplicate bytes.
fn pin_settlement(repo: &Repository, pending: &Settlement) -> Result<(), String> {
    let mut index = Index::new().map_err(|e| e.to_string())?;
    for (prefix, files) in [
        ("before", &pending.before),
        ("candidate", &pending.candidate_before),
        ("after", &pending.after),
    ] {
        for (path, file) in files {
            safe_relative_path(path)?;
            if let Some(file @ StoredFile::Git { blob, .. }) = file {
                let oid = Oid::from_str(blob).map_err(|e| e.to_string())?;
                let mut item = entry(&format!("{prefix}/{path}"), oid, 0);
                item.mode = file.mode().unwrap_or(0o100644);
                index.add(&item).map_err(|e| e.to_string())?;
            }
        }
    }
    let tree = index.write_tree_to(repo).map_err(|e| e.to_string())?;
    let oid = commit(repo, tree, None, "Pending draft acceptance recovery")?;
    pin(repo, &pending.session.session_id, "settlement", oid)
}

fn load_settlement(dir: &Path, repo: &Repository) -> Result<Settlement, String> {
    #[derive(Deserialize)]
    struct Header {
        version: Option<u32>,
    }
    let open = || {
        fs::File::open(dir.join(SETTLEMENT))
            .map(std::io::BufReader::new)
            .map_err(|e| e.to_string())
    };
    let header: Header = serde_json::from_reader(open()?).map_err(|e| e.to_string())?;
    let mut pending = if let Some(version) = header.version {
        if !matches!(version, 2 | 3) {
            return Err("Unsupported pending acceptance version; recovery data preserved".into());
        }
        let mut value: serde_json::Value =
            serde_json::from_reader(open()?).map_err(|e| e.to_string())?;
        if version == 2 {
            for name in ["before", "candidate_before", "after"] {
                if let Some(files) = value[name].as_object_mut() {
                    for file in files.values_mut().filter(|f| f.is_object()) {
                        file["kind"] = "git".into();
                    }
                }
            }
        }
        serde_json::from_value::<Settlement>(value).map_err(|e| e.to_string())?
    } else {
        let old: LegacySettlement<LegacyBytes> =
            serde_json::from_reader(open()?).map_err(|e| e.to_string())?;
        let mut stage = Staging {
            dir,
            id: uuid::Uuid::new_v4().to_string(),
            tokens: BTreeMap::new(),
            budget: DEFAULT_COPY_FALLBACK_BUDGET_BYTES,
        };
        let mut convert =
            |files: BTreeMap<String, Option<LegacyBytes>>| -> Result<StoredFiles, String> {
                files
                    .into_iter()
                    .map(|(path, bytes)| {
                        safe_relative_path(&path)?;
                        let file = if let Some(bytes) = bytes {
                            let tmp = bytes.0.path();
                            let mut file = stage.capture(
                                repo,
                                tmp.parent().ok_or("Missing temporary directory")?,
                                tmp.file_name()
                                    .and_then(|s| s.to_str())
                                    .ok_or("Invalid temporary file")?,
                            )?;
                            if let Some(
                                StoredFile::Git { mode, .. } | StoredFile::Staged { mode, .. },
                            ) = &mut file
                            {
                                *mode = None;
                            }
                            file
                        } else {
                            None
                        };
                        Ok((path, file))
                    })
                    .collect()
            };
        let before = convert(old.before)?;
        let candidate_before = convert(old.candidate_before)?;
        let after = convert(old.after)?;
        let changed_paths = after
            .iter()
            .filter(|(path, file)| before.get(*path) != Some(*file))
            .map(|(path, _)| path.clone())
            .collect();
        let pending = Settlement {
            version: if stage.tokens.is_empty() { 2 } else { 3 },
            comment_recovery_id: stage.id.clone(),
            comment_before: Default::default(),
            direction: SettlementDirection::Apply,
            follow_only: false,
            session: old.session,
            before,
            candidate_before,
            partial_paths: BTreeSet::new(),
            after,
            changed_paths,
            comment_path_changes: Vec::new(),
            comment_storage: dir
                .parent()
                .filter(|parent| {
                    parent
                        .file_name()
                        .is_some_and(|name| name == "agent-workspaces")
                })
                .and_then(Path::parent)
                .map(|data| data.join("comments")),
        };
        if pending.session.session_id != session_id(dir)? {
            return Err("Invalid pending draft transaction".into());
        }
        pin_settlement(repo, &pending)?;
        save_settlement(dir, &pending)?;
        pending
    };
    if pending.session.session_id != session_id(dir)? {
        return Err("Invalid pending draft transaction".into());
    }
    // Validate every reference before modifying any file. Missing/corrupt objects
    // must leave both the journal and project intact.
    if (pending.follow_only
        && (pending.before != pending.after || !pending.changed_paths.is_empty()))
        || pending.before.keys().ne(pending.after.keys())
        || pending.candidate_before.keys().ne(pending.after.keys())
        || pending.partial_paths.iter().any(|path| !pending.after.contains_key(path))
    {
        return Err("Incomplete pending draft transaction".into());
    }
    for files in [&pending.before, &pending.candidate_before, &pending.after] {
        for (path, file) in files {
            safe_relative_path(path)?;
            if let Some(file) = file {
                if file
                    .mode()
                    .is_some_and(|mode| !matches!(mode, 0o100644 | 0o100755))
                {
                    return Err("Unsupported recovery file mode".into());
                }
                match file {
                    StoredFile::Git { blob, .. } => {
                        let oid = Oid::from_str(blob).map_err(|e| e.to_string())?;
                        let (size, kind) = repo
                            .odb()
                            .and_then(|odb| odb.read_header(oid))
                            .map_err(|e| e.to_string())?;
                        if kind != git2::ObjectType::Blob
                            || (size as u64 > DEFAULT_LARGE_FILE_LIMIT_BYTES
                                && pending.version >= 3)
                        {
                            return Err("Invalid recovery blob".into());
                        }
                    }
                    StoredFile::Staged {
                        token,
                        size,
                        sha256,
                        ..
                    } => verify_staged(
                        &staging_path(dir, &pending.comment_recovery_id, token)?,
                        *size,
                        sha256,
                    )?,
                }
            }
        }
    }
    if pending.comment_recovery_id.is_empty() {
        pending.comment_recovery_id = uuid::Uuid::new_v4().to_string();
        save_settlement(dir, &pending)?;
    }
    uuid::Uuid::parse_str(&pending.comment_recovery_id).map_err(|e| e.to_string())?;
    Ok(pending)
}

fn advance_large(files: &mut LargeFiles, decided: &StoredFiles) {
    for (path, file) in decided {
        if let Some(StoredFile::Staged {
            size, mode, sha256, ..
        }) = file
        {
            files.insert(
                path.clone(),
                LargeFileEntry {
                    size: *size,
                    mode: mode.unwrap_or(0o100644),
                    sha256: sha256.clone(),
                },
            );
        } else {
            files.remove(path);
        }
    }
}

/// Commits `parent`'s tree with only the decided paths replaced or removed.
/// Every other file keeps its stored content without being loaded.
fn advance_commit(
    repo: &Repository,
    parent: &str,
    decided: &StoredFiles,
    message: &str,
) -> Result<Oid, String> {
    let parent = Oid::from_str(parent).map_err(|e| e.to_string())?;
    let tree = repo
        .find_commit(parent)
        .and_then(|commit| commit.tree())
        .map_err(|e| e.to_string())?;
    let mut index = Index::new().map_err(|e| e.to_string())?;
    index.read_tree(&tree).map_err(|e| e.to_string())?;
    for (path, file) in decided {
        safe_relative_path(path)?;
        match file {
            Some(file @ StoredFile::Git { blob, .. }) => {
                let oid = Oid::from_str(blob).map_err(|e| e.to_string())?;
                let mut item = entry(path, oid, 0);
                item.mode = file.mode().unwrap_or(0o100644);
                index.add(&item).map_err(|e| e.to_string())?;
            }
            None | Some(StoredFile::Staged { .. }) => {
                if index.get_path(Path::new(path), 0).is_some() {
                    index.remove(Path::new(path), 0).map_err(|e| e.to_string())?;
                }
            }
        }
    }
    let next = index.write_tree_to(repo).map_err(|e| e.to_string())?;
    if next == tree.id() {
        return Ok(parent);
    }
    commit(repo, next, Some(parent), message)
}

/// Path, stored content and mode of every file in a tree, without loading content.
fn tree_entries(
    repo: &Repository,
    tree: Oid,
) -> Result<BTreeMap<String, (Oid, u32)>, String> {
    let tree = repo.find_tree(tree).map_err(|e| e.to_string())?;
    let mut entries = BTreeMap::new();
    tree.walk(git2::TreeWalkMode::PreOrder, |parent, entry| {
        if entry.kind() == Some(git2::ObjectType::Blob) {
            if let Some(name) = entry.name() {
                entries.insert(format!("{parent}{name}"), (entry.id(), entry.filemode() as u32));
            }
        }
        git2::TreeWalkResult::Ok
    })
    .map_err(|e| e.to_string())?;
    Ok(entries)
}

/// The part of building a review that covers files the agent did not change
/// (the draft copy equals the draft baseline). The three-way merge of the
/// recorded project state, the project now and the draft has nothing from the
/// agent's side, so wherever only the project changed the result is the
/// project's current version: the draft file, the baseline and the recorded
/// state all move to it. This covers files edited, added or deleted in the
/// project since the draft was made, by the user or by another accepted draft.
/// Such files are shown as they are and are not proposals.
///
/// Where the baseline itself differs from the recorded state it holds an editor
/// buffer that was unsaved when the draft started. If the project now equals
/// it, only the recorded state moves. If the project holds a third version,
/// both sides changed and nothing is merged here.
///
/// Must not run while the agent is writing. Returns the paths that changed in
/// the draft.
pub(super) fn follow_project_in_untouched_files(
    dir: &Path,
    session: &mut AgentWorkspaceSession,
) -> Result<Vec<String>, String> {
    let repo = repository(dir)?;
    let commit_tree = |oid: &str| -> Result<git2::Tree<'_>, String> {
        repo.find_commit(Oid::from_str(oid).map_err(|e| e.to_string())?)
            .and_then(|commit| commit.tree())
            .map_err(|e| e.to_string())
    };
    let identities =
        |tree: Oid, large: &LargeFiles| -> Result<BTreeMap<String, (String, u32)>, String> {
            let mut result = BTreeMap::new();
            let odb = repo.odb().map_err(|e| e.to_string())?;
            for (path, (id, mode)) in tree_entries(&repo, tree)? {
                let digest = if odb.read_header(id).map_err(|e| e.to_string())?.0 as u64
                    > DEFAULT_LARGE_FILE_LIMIT_BYTES
                {
                    tree_file(&repo, id, mode)?.digest
                } else {
                    id.to_string()
                };
                result.insert(path, (digest, mode));
            }
            result.extend(
                large
                    .iter()
                    .map(|(p, f)| (p.clone(), (f.sha256.clone(), f.mode))),
            );
            Ok(result)
        };
    let source = identities(
        commit_tree(&session.source_commit)?.id(),
        &session.source_large,
    )?;
    let baseline = identities(
        review_baseline_tree(&repo, &commit_tree(&session.baseline_commit)?, session)?,
        &session.baseline_large,
    )?;
    let root = dir.join(CANDIDATE_DIR_NAME);
    let (tree, large, _) = scan_inventory(&repo, &root)?;
    let candidate = identities(tree, &large)?;
    let project_root = PathBuf::from(&session.project_root);
    let mut project = BTreeMap::new();
    visit_inventory(&project_root, &project_root, &mut |path, file| {
        let digest = if file.large_size.is_some() {
            file.digest
        } else {
            Oid::hash_object(git2::ObjectType::Blob, &file.bytes)
                .map_err(|e| e.to_string())?
                .to_string()
        };
        project.insert(path, (digest, file.mode));
        Ok(())
    })?;

    // A follow is a candidate-only settlement. Journal the entire set before
    // publishing any file so interruption cannot turn a partial copy into a proposal.
    let mut stage = Staging::new(dir)?;
    let mut before = StoredFiles::new();
    let mut after = StoredFiles::new();
    let mut written = Vec::new();
    for path in project.keys().chain(baseline.keys()).chain(candidate.keys()).collect::<BTreeSet<_>>() {
        let (current, starting) = (project.get(path), source.get(path));
        if candidate.get(path) != baseline.get(path) || current == starting {
            continue;
        }
        if baseline.get(path) == starting {
            written.push(path.clone());
        } else if current != baseline.get(path) {
            continue;
        }
        let old = stage.capture(&repo, &root, path)?;
        let new = stage.capture(&repo, &project_root, path)?;
        let key = |f: &StoredFile| {
            (
                match f {
                    StoredFile::Git { blob, .. } => blob.clone(),
                    StoredFile::Staged { sha256, .. } => sha256.clone(),
                },
                f.mode().unwrap_or(0o100644),
            )
        };
        if old.as_ref().map(key).as_ref() != candidate.get(path)
            || new.as_ref().map(key).as_ref() != current
        {
            return Err(format!("{path} changed during draft refresh"));
        }
        before.insert(path.clone(), old);
        after.insert(path.clone(), new);
    }
    if after.is_empty() {
        return Ok(written);
    }
    let mut next = session.clone();
    advance_snapshots(&repo, &mut next, &after)?;
    let pending = Settlement {
        version: 3,
        direction: SettlementDirection::Apply,
        follow_only: true,
        session: next,
        comment_recovery_id: stage.id.clone(),
        comment_before: Default::default(),
        before: after.clone(),
        candidate_before: before,
        after,
        partial_paths: BTreeSet::new(),
        changed_paths: Vec::new(),
        comment_storage: None,
        comment_path_changes: Vec::new(),
    };
    pin_settlement(&repo, &pending)?;
    let original = fs::read(dir.join(MANIFEST_FILE_NAME)).map_err(|e| e.to_string())?;
    save_settlement(dir, &pending)?;
    if let Err(error) = recover_settlement(dir, session) {
        // A failed refresh must not leave a partially updated sandbox.
        if dir.join(SETTLEMENT).exists()
            && fs::read(dir.join(MANIFEST_FILE_NAME)).map_err(|e| e.to_string())? == original
        {
            rollback_settlement(dir)?;
        }
        return Err(error);
    }
    Ok(written)
}

fn advance_snapshots(
    repo: &Repository,
    next: &mut AgentWorkspaceSession,
    after: &StoredFiles,
) -> Result<(), String> {
    let source = advance_commit(repo, &next.source_commit, after, "Updated project snapshot")?;
    let baseline = advance_commit(
        repo,
        &next.baseline_commit,
        after,
        "Remaining proposal baseline",
    )?;
    pin(repo, &next.session_id, "source", source)?;
    pin(repo, &next.session_id, "baseline", baseline)?;
    next.source_commit = source.to_string();
    next.baseline_commit = baseline.to_string();
    advance_large(&mut next.source_large, after);
    advance_large(&mut next.baseline_large, after);
    next.updated_at = now_millis();
    Ok(())
}

/// Persist the approved transition before touching project files.
#[cfg(test)]
pub(super) fn prepare_settlement(
    dir: &Path,
    session: &AgentWorkspaceSession,
    records: &[ChangeRecord],
    decisions: &HashMap<String, AgentWorkspaceDecision>,
    operations: &[PlannedOperation],
    comment_storage: Option<&Path>,
) -> Result<(), String> {
    prepare_reviewed_settlement(
        dir,
        session,
        records,
        decisions,
        operations,
        comment_storage,
        None,
    )
}

pub(super) fn prepare_reviewed_settlement(
    dir: &Path,
    session: &AgentWorkspaceSession,
    records: &[ChangeRecord],
    decisions: &HashMap<String, AgentWorkspaceDecision>,
    operations: &[PlannedOperation],
    comment_storage: Option<&Path>,
    revision: Option<&str>,
) -> Result<(), String> {
    let mut stage = Staging::new(dir)?;
    let checkpoint = checkpoint(dir)?;
    let repo = repository(dir)?;
    let mut before = StoredFiles::new();
    for record in records.iter().filter(|r| decisions.contains_key(&r.id)) {
        for path in record.old_path.iter().chain(record.new_path.iter()) {
            before.insert(
                path.clone(),
                stage.capture(&repo, Path::new(&session.project_root), path)?,
            );
        }
    }
    let candidate_before = before
        .keys()
        .map(|path| {
            Ok((
                path.clone(),
                stage.capture(&repo, &dir.join(CANDIDATE_DIR_NAME), path)?,
            ))
        })
        .collect::<Result<StoredFiles, String>>()?;
    let mut after = before.clone();
    let mut changed_paths = BTreeSet::new();
    for operation in operations {
        for path in &operation.remove_paths {
            after.insert(path.clone(), None);
            changed_paths.insert(path.clone());
        }
        if let (Some(path), None) = (&operation.write_path, &operation.write_bytes) {
            let mut file = candidate_before
                .get(path)
                .cloned()
                .flatten()
                .ok_or("Missing reviewed candidate")?;
            if let Some(existing) = before.get(path).and_then(Option::as_ref).and_then(StoredFile::mode) {
                match &mut file {
                    StoredFile::Git { mode, .. } | StoredFile::Staged { mode, .. } => *mode = Some(existing),
                }
            }
            after.insert(path.clone(), Some(file));
            changed_paths.insert(path.clone());
        }
        if let (Some(path), Some(bytes)) = (&operation.write_path, &operation.write_bytes) {
            // Preserve the current publication policy: existing destination
            // permissions remain; this change does not introduce chmod proposals.
            let mode = before
                .get(path)
                .and_then(|f| f.as_ref())
                .and_then(StoredFile::mode)
                .unwrap_or(0o100644);
            after.insert(path.clone(), Some(store_file(&repo, bytes, Some(mode))?));
            changed_paths.insert(path.clone());
        }
    }
    let mut next = session.clone();
    next.checkpoint_large = checkpoint;
    next.requires_explicit_review |=
        records.iter().any(|record| record.outside_history) || session.incomplete_follow;
    advance_snapshots(&repo, &mut next, &after)?;
    let partial_paths: BTreeSet<_> = records
        .iter()
        .filter(|record| {
            decisions
                .get(&record.id)
                .is_some_and(|decision| decision.partial)
        })
        .flat_map(|record| {
            record
                .old_path
                .iter()
                .chain(record.new_path.iter())
                .cloned()
        })
        .collect();
    next.status = if partial_paths.is_empty() && records.iter().all(|r| decisions.contains_key(&r.id)) {
        "settled"
    } else {
        "review"
    }
    .into();
    next.updated_at = now_millis();
    let pending = Settlement {
        version: 3,
        comment_recovery_id: stage.id.clone(),
        comment_before: crate::comments::recovery::capture(Path::new(&session.project_root), &changed_paths.iter().cloned().collect::<Vec<_>>())?,
        direction: SettlementDirection::Apply,
        follow_only: false,
        session: next,
        before,
        candidate_before,
        partial_paths,
        after,
        changed_paths: changed_paths.into_iter().collect(),
        comment_storage: comment_storage.map(Path::to_path_buf),
        comment_path_changes: records.iter().filter(|record| {
            matches!(record.kind, ChangeKind::Renamed)
                && decisions.get(&record.id).is_some_and(|decision| decision.accept && !decision.partial)
        }).filter_map(|record| Some(crate::comments::CommentPathChange {
            old_path: record.old_path.clone()?, new_path: record.new_path.clone()?, folder: false,
        })).collect(),
    };
    pin_settlement(&repo, &pending)?;
    if let Some(expected) = revision {
        if source_revision(Path::new(&session.project_root), records)? != expected
            || !decided_files_match_draft(dir, records, decisions)?
        {
            return Err("Project or draft changed while staging. Refresh the review.".into());
        }
        for (root, files) in [
            (PathBuf::from(&session.project_root), &pending.before),
            (dir.join(CANDIDATE_DIR_NAME), &pending.candidate_before),
        ] {
            for (path, file) in files {
                if !matches_file(&root, path, file)? {
                    return Err(format!("{path} changed before publication"));
                }
            }
        }
    }
    save_settlement(dir, &pending)
}

/// A partial decision advances source/baseline but keeps the already-flushed draft.
fn candidate_after(pending: &Settlement) -> StoredFiles {
    pending.after.iter().map(|(path, file)| {
        (path.clone(), if pending.partial_paths.contains(path) {
            pending.candidate_before[path].clone()
        } else {
            file.clone()
        })
    }).collect()
}

fn validate_files(
    root: &Path,
    before: &StoredFiles,
    after: &StoredFiles,
    label: &str,
) -> Result<(), String> {
    for (path, approved) in after {
        if !matches_file(root, path, approved)?
            && !matches_file(root, path, before.get(path).ok_or("Missing recovery path")?)?
        {
            return Err(format!("{label} changed during interrupted acceptance of {path}; newer edits and recovery checkpoint preserved"));
        }
    }
    Ok(())
}
#[cfg(test)]
fn publish_files(repo: &Repository, root: &Path, files: &StoredFiles) -> Result<(), String> {
    publish_files_prepared(repo, root, files, None, |_, _| Ok(()))
}
fn publish_source(
    dir: &Path,
    repo: &Repository,
    root: &Path,
    files: &StoredFiles,
    pending: &Settlement,
) -> Result<(), String> {
    if pending.follow_only {
        return Ok(());
    }
    let original = if pending.direction == SettlementDirection::Apply {
        &pending.before
    } else {
        &pending.after
    };
    publish_files_prepared(
        repo,
        root,
        files,
        Some((dir, pending, original)),
        |relative, prepared| {
            if let Some(storage) = &pending.comment_storage {
                if !pending.changed_paths.is_empty() {
                    crate::comments::recovery::record_file(
                        storage,
                        &pending.comment_recovery_id,
                        relative,
                        prepared,
                    )?;
                }
            }
            Ok(())
        },
    )
}
fn publish_files_prepared(
    repo: &Repository,
    root: &Path,
    files: &StoredFiles,
    context: Option<(&Path, &Settlement, &StoredFiles)>,
    mut prepared: impl FnMut(&str, Option<&Path>) -> Result<(), String>,
) -> Result<(), String> {
    // Publish destinations before removing sources, including during rollback.
    for (relative, file) in files
        .iter()
        .filter(|(_, file)| file.is_some())
        .chain(files.iter().filter(|(_, file)| file.is_none()))
    {
        if matches_file(root, relative, file)? {
            continue;
        }
        let path = root.join(safe_relative_path(relative)?);
        let recheck = || -> Result<(), String> {
            if let Some((dir, pending, previous)) = context {
                if pending.direction == SettlementDirection::Apply
                    && root == Path::new(&pending.session.project_root)
                {
                    let candidate = dir.join(CANDIDATE_DIR_NAME);
                    let old = pending
                        .candidate_before
                        .get(relative)
                        .ok_or("Missing original draft")?;
                    if !matches_file(&candidate, relative, old)?
                        && !matches_file(&candidate, relative, file)?
                    {
                        return Err(format!("Draft changed before publishing {relative}"));
                    }
                }
                if !matches_file(
                    root,
                    relative,
                    previous.get(relative).ok_or("Missing original")?,
                )? {
                    return Err(format!("{relative} changed before publication"));
                }
            }
            Ok(())
        };
        if let Some(file) = file {
            let parent = path.parent().ok_or("Path has no parent")?;
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            let ready = |temporary: &Path| {
                prepared(relative, Some(temporary))?;
                recheck()
            };
            match file {
                StoredFile::Git { blob: id, mode } => {
                    let oid = Oid::from_str(id).map_err(|e| e.to_string())?;
                    if repo
                        .odb()
                        .and_then(|odb| odb.read_header(oid))
                        .map_err(|e| e.to_string())?
                        .0 as u64
                        > DEFAULT_LARGE_FILE_LIMIT_BYTES
                    {
                        crate::project_files::replace_streamed_file(
                            &path,
                            *mode,
                            |tmp| {
                                crate::history::stream_git_blob(
                                    repo,
                                    oid,
                                    &mut fs::File::create(tmp).map_err(|e| e.to_string())?,
                                )
                            },
                            ready,
                        )?;
                    } else {
                        crate::project_files::replace_file_prepared(
                            &path,
                            blob(repo, file)?.content(),
                            *mode,
                            ready,
                        )?;
                    }
                }
                StoredFile::Staged {
                    token,
                    size,
                    mode,
                    sha256,
                } => {
                    let (dir, pending, _) = context.ok_or("Missing staging directory")?;
                    let source = staging_path(dir, &pending.comment_recovery_id, token)?;
                    crate::project_files::replace_streamed_file(
                        &path,
                        *mode,
                        |tmp| {
                            let mut budget = DEFAULT_COPY_FALLBACK_BUDGET_BYTES;
                            materialize_isolated_file(&source, tmp, &mut budget)
                                .map_err(|e| e.to_string())?;
                            verify_staged(tmp, *size, sha256)
                        },
                        ready,
                    )?;
                }
            }
        } else if path.exists() {
            prepared(relative, None)?;
            recheck()?;
            fs::remove_file(&path).map_err(|e| e.to_string())?;
            remove_empty_parent_dirs(&path, root);
        }
    }
    Ok(())
}
fn prepare_comments(dir: &Path, pending: &Settlement) -> Result<(), String> {
    if let Some(storage) = &pending.comment_storage {
        if pending.changed_paths.is_empty() { return Ok(()); }
        crate::comments::recovery::defer(
            Path::new(&pending.session.project_root), storage, &dir.join(SETTLEMENT),
            &pending.comment_recovery_id, &pending.changed_paths,
            if pending.direction == SettlementDirection::Apply { &pending.comment_path_changes } else { &[] },
            &pending.comment_before,
        )?;
    }
    Ok(())
}
fn finish_comments(pending: &Settlement) -> Option<String> {
    let storage = pending.comment_storage.as_ref()?;
    let root = Path::new(&pending.session.project_root);
    crate::comments::recovery::recover(root, storage)
        .and_then(|_| crate::comments::recover_path_changes(root, storage))
        .err()
}
fn clear_settlement(dir: &Path) -> Result<(), String> {
    // Only an old-format transaction may have left this copy. It is no longer
    // needed once the journal's chosen outcome has been fully published.
    let old_rollback = dir.join("rollback");
    if old_rollback.exists() {
        fs::remove_dir_all(old_rollback).map_err(|e| e.to_string())?;
    }
    fs::remove_file(dir.join(SETTLEMENT)).map_err(|e| e.to_string())?;
    clean_staging(dir)
}
fn finish_rollback(dir: &Path, repo: &Repository, pending: &Settlement) -> Result<(), String> {
    let root = Path::new(&pending.session.project_root);
    if !pending.follow_only {
        validate_files(root, &pending.before, &pending.after, "Project")?;
    }
    prepare_comments(dir, pending)?;
    if let Some(storage) = &pending.comment_storage {
        if !pending.changed_paths.is_empty() {
            crate::comments::recovery::prepare_rollback(root, storage, &pending.comment_recovery_id, &pending.changed_paths)?;
        }
    }
    publish_source(dir, repo, root, &pending.before, pending)?;
    if pending.version >= 3 {
        let candidate = dir.join(CANDIDATE_DIR_NAME);
        let proposed = candidate_after(pending);
        validate_files(&candidate, &pending.candidate_before, &proposed, "Draft")?;
        publish_files_prepared(
            repo,
            &candidate,
            &pending.candidate_before,
            Some((dir, pending, &proposed)),
            |_, _| Ok(()),
        )?;
    }
    clear_settlement(dir)?;
    // Comment I/O cannot turn a completed file rollback into a failed rollback.
    let _ = finish_comments(pending);
    Ok(())
}
pub(super) fn rollback_settlement(dir: &Path) -> Result<(), String> {
    let repo = repository(dir)?;
    let mut pending = load_settlement(dir, &repo)?;
    pending.direction = SettlementDirection::Rollback;
    save_settlement(dir, &pending)?;
    finish_rollback(dir, &repo, &pending)
}

pub(super) fn apply_settlement_files(dir: &Path) -> Result<Vec<String>, String> {
    let repo = repository(dir)?;
    let pending = load_settlement(dir, &repo)?;
    let root = Path::new(&pending.session.project_root);
    let validation = (|| {
        if !pending.follow_only {
            validate_files(root, &pending.before, &pending.after, "Project")?;
        }
        validate_files(
            &dir.join(CANDIDATE_DIR_NAME),
            &pending.candidate_before,
            &candidate_after(&pending),
            "Draft",
        )?;
        Ok::<(), String>(())
    })();
    if let Err(error) = validation {
        // Record cancellation even if newer external content prevents cleanup.
        let _ = rollback_settlement(dir);
        return Err(error);
    }
    if let Err(error) = prepare_comments(dir, &pending)
        .and_then(|_| publish_source(dir, &repo, root, &pending.after, &pending))
    {
        return Err(match rollback_settlement(dir) {
            Ok(()) => format!("{error}; all partial changes were rolled back"),
            Err(rollback) => format!("{error}; rollback is pending: {rollback}"),
        });
    }
    Ok(pending.changed_paths)
}

pub(super) fn recover_settlement(
    dir: &Path,
    session: &mut AgentWorkspaceSession,
) -> Result<Option<String>, String> {
    if !dir.join(SETTLEMENT).exists() {
        clean_staging(dir)?;
        return Ok(None);
    }
    let repo = repository(dir)?;
    let pending = load_settlement(dir, &repo)?;
    ensure_session_project(&pending.session, &session.project_root)?;
    if pending.direction == SettlementDirection::Rollback {
        return finish_rollback(dir, &repo, &pending).map(|_| None);
    }
    let root = Path::new(&session.project_root);
    if !pending.follow_only {
        validate_files(root, &pending.before, &pending.after, "Project")?;
    }
    validate_files(
        &dir.join(CANDIDATE_DIR_NAME),
        &pending.candidate_before,
        &candidate_after(&pending),
        "Draft",
    )?;
    prepare_comments(dir, &pending)?;
    publish_source(dir, &repo, root, &pending.after, &pending)?;
    publish_files_prepared(
        &repo,
        &dir.join(CANDIDATE_DIR_NAME),
        &candidate_after(&pending),
        Some((dir, &pending, &pending.candidate_before)),
        |_, _| Ok(()),
    )?;
    if pending.before != pending.after {
        atomic_write(&dir.join("history-pending"), b"Applied agent changes")?;
    }
    *session = pending.session.clone();
    session.checkpoint_large = checkpoint_with_parent(
        dir,
        Some(Oid::from_str(&session.baseline_commit).map_err(|e| e.to_string())?),
    )?;
    save_session(dir, session)?;
    // Comment continuity was persisted before source publication. There is no
    // second storage handoff here which could fail after acceptance completed.
    clear_settlement(dir)?;
    Ok(finish_comments(&pending))
}

// Benchmark the actual combined comments/project critical section. The
// unlocked preview scan is included only in the end-to-end latency.
#[cfg(test)]
thread_local! {
    static LOCK_TIMES: std::cell::Cell<(f64, f64)> = const { std::cell::Cell::new((0., 0.)) };
}
#[cfg(test)]
pub(super) struct LockTiming {
    wait: std::time::Duration,
    start: std::time::Instant,
}
#[cfg(test)]
impl LockTiming {
    pub(super) fn acquired(waiting: std::time::Instant) -> Self {
        Self { wait: waiting.elapsed(), start: std::time::Instant::now() }
    }
}
#[cfg(test)]
impl Drop for LockTiming {
    fn drop(&mut self) {
        LOCK_TIMES.set((self.wait.as_secs_f64() * 1000., self.start.elapsed().as_secs_f64() * 1000.));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    fn fixture() -> (TempDir, TempDir, AgentWorkspaceSession, PathBuf) {
        let project = TempDir::new().unwrap();
        let workspaces = TempDir::new().unwrap();
        fs::write(project.path().join("a.tex"), "a original\n").unwrap();
        fs::write(project.path().join("b.tex"), "b original\n").unwrap();
        let session = prepare_workspace_in_root(
            workspaces.path(),
            project_storage::ProjectRole::Author,
            project.path().to_str().unwrap(),
            "tab",
            None,
            "ask",
            vec![],
        )
        .unwrap();
        let dir = workspaces.path().join(&session.session_id);
        (project, workspaces, session, dir)
    }
    fn set_modified(path: &Path, seconds: u64) {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(seconds))
            .unwrap();
    }

    fn large(path: &Path, seed: u8) {
        fs::write(path, [seed]).unwrap();
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_len(DEFAULT_LARGE_FILE_LIMIT_BYTES + 1)
            .unwrap();
        set_modified(path, 1_700_000_000);
    }

    fn start(project: &TempDir, store: &TempDir) -> AgentWorkspaceSession {
        prepare_workspace_in_root(
            store.path(),
            project_storage::ProjectRole::Author,
            project.path().to_str().unwrap(),
            "tab",
            None,
            "edit",
            vec![],
        )
        .unwrap()
    }

    #[test]
    fn isolated_large_draft_copy_cap_and_oversized_buffer_preserve_backup() {
        let project = TempDir::new().unwrap();
        let store = TempDir::new().unwrap();
        fs::create_dir(project.path().join("data")).unwrap();
        let path = project.path().join("data/sample.bin");
        large(&path, 1);
        let mut backup = start(&project, &store);
        assert_eq!(backup.version, 3);
        let dir = store.path().join(&backup.session_id);
        backup.status = "resume-backup".into();
        save_session(&dir, &backup).unwrap();
        assert_eq!(backup.source_large, backup.checkpoint_large);
        assert!(snapshot(&dir, &backup.source_commit).unwrap().is_empty());
        let draft = dir.join("candidate/data/sample.bin");
        assert_eq!(disk_entry(&draft).unwrap(), disk_entry(&path).unwrap());
        #[cfg(target_os = "macos")]
        {
            let mut budget = 0;
            materialize_isolated_file(&path, &store.path().join("clone"), &mut budget).unwrap();
        }
        fs::write(&draft, "isolated").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().len(),
            DEFAULT_LARGE_FILE_LIMIT_BYTES + 1
        );
        crate::private_files::FORCE_COPY.set(true);
        let copied = start(&project, &store);
        assert_eq!(copied.source_large, backup.source_large);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(DEFAULT_COPY_FALLBACK_BUDGET_BYTES + 1)
            .unwrap();
        let count = || fs::read_dir(store.path()).unwrap().count();
        let existing = count();
        let error = prepare_workspace_in_root(
            store.path(),
            project_storage::ProjectRole::Author,
            project.path().to_str().unwrap(),
            "tab",
            None,
            "ask",
            vec![],
        )
        .unwrap_err();
        crate::private_files::FORCE_COPY.set(false);
        assert!(error.contains("draft copy limit"), "{error}");
        assert_eq!(count(), existing);
        assert_eq!(load_session(&dir).unwrap().status, "resume-backup");
        assert_eq!(fs::read(&draft).unwrap(), b"isolated");
        fs::write(&path, "a\r\n").unwrap();
        let error = prepare_workspace_in_root(
            store.path(),
            project_storage::ProjectRole::Author,
            project.path().to_str().unwrap(),
            "tab",
            None,
            "ask",
            vec![DirtyBuffer {
                relative_path: "data/sample.bin".into(),
                content: "\n".repeat(DEFAULT_LARGE_FILE_LIMIT_BYTES as usize / 2 + 1),
            }],
        )
        .unwrap_err();
        assert!(error.contains("Save"));
        assert_eq!(count(), existing);
    }

    #[test]
    fn large_follow_covers_crossings_and_stages_everything_before_writing() {
        let project = TempDir::new().unwrap();
        let store = TempDir::new().unwrap();
        let root = project.path();
        for name in ["shrink", "edit", "remove"] {
            large(&root.join(name), 1);
        }
        fs::write(root.join("grow"), "small").unwrap();
        let mut session = start(&project, &store);
        let dir = store.path().join(&session.session_id);
        large(&root.join("add"), 2);
        large(&root.join("edit"), 2);
        large(&root.join("grow"), 2);
        fs::write(root.join("shrink"), "small").unwrap();
        fs::remove_file(root.join("remove")).unwrap();
        let candidate = dir.join("candidate");
        fs::create_dir(candidate.join("z")).unwrap();
        fs::write(root.join("z"), "collision").unwrap();
        assert!(follow_project_in_untouched_files(&dir, &mut session).is_err());
        assert!(!candidate.join("add").exists());
        fs::remove_file(root.join("z")).unwrap();
        assert_eq!(
            follow_project_in_untouched_files(&dir, &mut session)
                .unwrap()
                .len(),
            5
        );
        assert_eq!(inventory(root).unwrap(), inventory(&candidate).unwrap());
        assert_eq!(session.baseline_large, session.source_large);
        assert_eq!(session.checkpoint_large, session.source_large);
        assert_eq!(session.source_large.len(), 3);
        assert!(changes(&dir).unwrap().is_empty());
        assert!(!dir.join(".tx").exists());
    }

    #[test]
    fn crossings_moves_and_ambiguous_large_copies_require_whole_file_review() {
        let project = TempDir::new().unwrap();
        let store = TempDir::new().unwrap();
        let root = project.path();
        for (name, seed) in [("move", 1), ("duplicate", 2), ("shrink", 3)] {
            large(&root.join(name), seed);
        }
        fs::write(root.join("grow"), "tiny").unwrap();
        fs::write(root.join("notes"), "before").unwrap();
        let session = start(&project, &store);
        let dir = store.path().join(&session.session_id);
        let candidate = dir.join("candidate");
        fs::rename(candidate.join("move"), candidate.join("moved")).unwrap();
        fs::remove_file(candidate.join("duplicate")).unwrap();
        for name in ["copy-a", "copy-b", "grow"] {
            large(&candidate.join(name), 2);
        }
        fs::write(candidate.join("shrink"), "tiny").unwrap();
        fs::write(candidate.join("notes"), "after").unwrap();
        let preview = preview_workspace(&dir, session.clone(), &[]).unwrap();
        assert!(preview.requires_explicit_review);
        assert_eq!(preview.changes.len(), 7);
        for c in &preview.changes {
            if c.file_path == "notes" {
                assert!(!c.requires_explicit_review);
                continue;
            }
            assert!(c.binary && c.requires_explicit_review && c.outside_history);
            assert!(c.old_content.is_none() && c.new_content.is_none());
            assert_eq!(
                c.kind,
                match c.file_path.as_str() {
                    "moved" => "renamed",
                    "duplicate" => "deleted",
                    "grow" | "shrink" => "modified",
                    _ => "added",
                }
            );
        }
        let c = preview
            .changes
            .iter()
            .find(|c| c.file_path == "shrink")
            .unwrap();
        assert_eq!(c.new_size_bytes, Some(4));
        let decision = AgentWorkspaceDecision {
            change_id: c.id.clone(),
            accept: true,
            proposal_revision: Some(c.proposal_revision.clone()),
            ..Default::default()
        };
        let apply = |d, auto| {
            apply_workspace_with_role(
                None,
                &dir,
                &session.project_root,
                vec![d],
                Some(preview.source_revision.clone()),
                project_storage::ProjectRole::Author,
                auto,
            )
        };
        assert!(apply(decision.clone(), true).is_err());
        assert!(apply(
            AgentWorkspaceDecision {
                content: Some("text".into()),
                ..decision.clone()
            },
            false
        )
        .is_err());
        assert!(apply(
            AgentWorkspaceDecision {
                partial: true,
                ..decision.clone()
            },
            false
        )
        .is_err());
        assert!(apply(AgentWorkspaceDecision::default(), false).is_err());
        fs::write(candidate.join("shrink"), "other").unwrap();
        for accept in [true, false] {
            assert!(apply(
                AgentWorkspaceDecision {
                    accept,
                    ..decision.clone()
                },
                false
            )
            .is_err());
        }
        assert_eq!(fs::read(candidate.join("shrink")).unwrap(), b"other");
    }

    #[test]
    fn reviewer_cannot_publish_assets_or_invalid_stage_text() {
        let (_project, _store, session, dir) = fixture();
        for (name, data) in [
            ("summary.md", vec![0xff]),
            ("summary.md", vec![b'x'; 200_001]),
            ("paper.pdf", b"pdf".to_vec()),
        ] {
            fs::write(dir.join("candidate").join(name), data).unwrap();
            let record = changes(&dir).unwrap().remove(0);
            let d = AgentWorkspaceDecision {
                accept: true,
                change_id: record.id.clone(),
                ..Default::default()
            };
            assert!(apply_workspace_with_role(
                None,
                &dir,
                &session.project_root,
                vec![d],
                None,
                project_storage::ProjectRole::Reviewer,
                false
            )
            .is_err());
            fs::remove_file(dir.join("candidate").join(name)).unwrap();
        }
    }

    #[test]
    fn large_crash_boundaries_replay_or_roll_back_with_exact_maps() {
        for boundary in 0..5 {
            let project = TempDir::new().unwrap();
            let store = TempDir::new().unwrap();
            let root = project.path();
            for name in ["edit", "reject", "delete", "shrink"] {
                large(&root.join(name), 1);
            }
            fs::write(root.join("grow"), "old").unwrap();
            let session = start(&project, &store);
            let dir = store.path().join(&session.session_id);
            let candidate = dir.join("candidate");
            for name in ["edit", "reject", "grow", "add"] {
                large(&candidate.join(name), 2);
            }
            fs::write(candidate.join("shrink"), "new").unwrap();
            fs::remove_file(candidate.join("delete")).unwrap();
            let original = inventory(root).unwrap();
            let draft = inventory(&candidate).unwrap();
            prepare_review(
                &dir,
                &session,
                &[
                    ("edit", true),
                    ("reject", false),
                    ("grow", true),
                    ("add", true),
                    ("delete", true),
                    ("shrink", true),
                ],
                None,
            );
            let repo = repository(&dir).unwrap();
            let mut pending = load_settlement(&dir, &repo).unwrap();
            let tx = dir.join(".tx").join(&pending.comment_recovery_id);
            assert_eq!(fs::read_dir(&tx).unwrap().count(), 2);
            if boundary > 0 {
                let mut files = pending.after.clone();
                if boundary == 1 {
                    files.retain(|p, _| p == "edit");
                }
                publish_source(&dir, &repo, root, &files, &pending).unwrap();
            }
            if boundary >= 3 {
                publish_files_prepared(
                    &repo,
                    &candidate,
                    &candidate_after(&pending),
                    Some((&dir, &pending, &pending.candidate_before)),
                    |_, _| Ok(()),
                )
                .unwrap();
            }
            if boundary == 2 || boundary == 4 {
                pending.direction = SettlementDirection::Rollback;
                save_settlement(&dir, &pending).unwrap();
                load_session(&dir).unwrap();
                assert_eq!(inventory(root).unwrap(), original);
                assert_eq!(inventory(&candidate).unwrap(), draft);
            } else {
                let done = load_session(&dir).unwrap();
                assert_eq!(done.status, "settled");
                let mut expected = draft.clone();
                expected.insert("reject".into(), original["reject"].clone());
                assert_eq!(inventory(root).unwrap(), expected);
                assert_eq!(inventory(&candidate).unwrap(), expected);
                assert_eq!(done.source_large, large_files(&expected));
                assert_eq!(done.baseline_large, done.source_large);
                assert_eq!(done.checkpoint_large, done.source_large);
                assert!(changes(&dir).unwrap().is_empty());
                assert_eq!(snapshot(&dir, &done.source_commit).unwrap().len(), 1);
            }
            assert!(!dir.join(SETTLEMENT).exists() && !dir.join(".tx").exists());
        }
    }

    #[test]
    fn staging_rejects_traversal_and_changed_bytes_without_losing_journal() {
        let (project, _workspaces, session, dir) = fixture();
        large(&dir.join("candidate/a.tex"), 1);
        prepare_review(&dir, &session, &[("a.tex", true)], None);
        let repo = repository(&dir).unwrap();
        let mut pending = load_settlement(&dir, &repo).unwrap();
        let Some(Some(StoredFile::Staged { token, .. })) = pending.after.get_mut("a.tex") else {
            panic!("Expected staged file");
        };
        let path = staging_path(&dir, &pending.comment_recovery_id, token).unwrap();
        let original = token.clone();
        *token = "../other".into();
        save_settlement(&dir, &pending).unwrap();
        assert!(load_session(&dir).is_err());
        if let Some(Some(StoredFile::Staged { token, .. })) = pending.after.get_mut("a.tex") {
            *token = original;
        }
        save_settlement(&dir, &pending).unwrap();
        fs::write(&path, "corrupt").unwrap();
        assert!(load_session(&dir).is_err());
        #[cfg(unix)]
        {
            fs::remove_file(&path).unwrap();
            std::os::unix::fs::symlink(dir.join("candidate/a.tex"), &path).unwrap();
            assert!(load_session(&dir).is_err());
        }
        assert_eq!(
            fs::read(project.path().join("a.tex")).unwrap(),
            b"a original\n"
        );
        assert!(dir.join(SETTLEMENT).exists());
    }

    #[test]
    fn legacy_large_git_object_is_streamed_for_comparison() {
        let (project, _workspaces, _session, dir) = fixture();
        let path = project.path().join("old");
        large(&path, 9);
        let repo = repository(&dir).unwrap();
        let oid = repo.blob_path(&path).unwrap();
        let file = tree_file(&repo, oid, 0o100644).unwrap();
        assert_eq!(Some(file), disk_entry(&path).unwrap());
    }

    #[test]
    fn version_two_session_and_untagged_journal_resume_before_upgrade() {
        let (project, _workspaces, mut session, dir) = fixture();
        session.version = 2;
        save_session(&dir, &session).unwrap();
        fs::write(dir.join("candidate/a.tex"), "new").unwrap();
        prepare_review(&dir, &session, &[("a.tex", true)], None);
        let mut json: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.join(SETTLEMENT)).unwrap()).unwrap();
        json["version"] = 2.into();
        for key in ["before", "after", "candidate_before"] {
            json[key]["a.tex"].as_object_mut().unwrap().remove("kind");
        }
        fs::write(dir.join(SETTLEMENT), serde_json::to_vec(&json).unwrap()).unwrap();
        let done = load_session(&dir).unwrap();
        assert_eq!(done.version, 2);
        assert_eq!(fs::read(project.path().join("a.tex")).unwrap(), b"new");
        assert!(!dir.join(SETTLEMENT).exists());
    }

    #[test]
    fn draft_scans_read_only_new_changed_or_recent_files() {
        let (_p, _w, session, dir) = fixture();
        let candidate = Path::new(&session.candidate_root);
        let repo = repository(&dir).unwrap();
        for name in ["a.tex", "b.tex"] {
            set_modified(&candidate.join(name), 1_700_000_000);
        }
        let (first, _) = scan_counts(&repo, candidate).unwrap();
        assert_eq!(scan_counts(&repo, candidate).unwrap(), (first, 0));

        // Restoring the modification time (and, on Unix, the size) does not hide an edit.
        let edited = if cfg!(unix) { "a changed!\n" } else { "a changed\n" };
        fs::write(candidate.join("a.tex"), edited).unwrap();
        set_modified(&candidate.join("a.tex"), 1_700_000_000);
        let (second, read) = scan_counts(&repo, candidate).unwrap();
        assert_eq!(read, 1);
        assert_ne!(second, first);
        assert_eq!(scan_counts(&repo, candidate).unwrap(), (second, 0));

        // A file modified moments ago is read on every scan.
        fs::write(candidate.join("b.tex"), "b recent\n").unwrap();
        let (third, read) = scan_counts(&repo, candidate).unwrap();
        assert_eq!(read, 1);
        assert_eq!(scan_counts(&repo, candidate).unwrap(), (third, 1));

        fs::remove_file(candidate.join("b.tex")).unwrap();
        let (fourth, read) = scan_counts(&repo, candidate).unwrap();
        assert_eq!(read, 0);
        assert_ne!(fourth, third);

        // Each result matches a scan that reads every file.
        scans().lock().unwrap().remove(candidate);
        assert_eq!(scan_counts(&repo, candidate).unwrap(), (fourth, 1));
    }

    #[test]
    fn acceptance_rereads_a_decided_file_the_scan_missed() {
        let (p, _w, session, dir) = fixture();
        let candidate = dir.join(CANDIDATE_DIR_NAME);
        fs::write(candidate.join("a.tex"), "a proposed\n").unwrap();
        let preview = preview_workspace(&dir, session.clone(), &[]).unwrap();
        let reviewed = preview.changes[0].clone();

        // An edit the scan cannot see: its metadata equals the scanned version.
        fs::write(candidate.join("a.tex"), "a replaced\n").unwrap();
        {
            let mut scans = scans().lock().unwrap();
            let known = scans.get_mut(&candidate).unwrap().get_mut("a.tex").unwrap();
            known.stamp = file_stamp(&candidate.join("a.tex")).unwrap();
            known.seen = u128::MAX;
        }
        let stale = preview_workspace(&dir, session.clone(), &[]).unwrap();
        assert_eq!(stale.changes[0].new_content.as_deref(), Some("a proposed\n"));

        let error = apply_workspace(
            &dir,
            p.path().to_str().unwrap(),
            vec![AgentWorkspaceDecision {
                change_id: reviewed.id.clone(),
                accept: true,
                proposal_revision: Some(reviewed.proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision),
        )
        .unwrap_err();
        assert!(error.contains("Agent proposal changed since review"), "{error}");
        assert_eq!(fs::read_to_string(p.path().join("a.tex")).unwrap(), "a original\n");
        let fresh = preview_workspace(&dir, session, &[]).unwrap();
        assert_eq!(fresh.changes[0].new_content.as_deref(), Some("a replaced\n"));
    }

    #[test]
    fn acceptance_advances_only_decided_paths_in_source_and_baseline() {
        let (p, _w, session, dir) = fixture();
        let candidate = Path::new(&session.candidate_root);
        fs::write(candidate.join("a.tex"), "a proposed\n").unwrap();
        fs::write(candidate.join("c.tex"), "c proposed\n").unwrap();
        fs::remove_file(candidate.join("b.tex")).unwrap();
        let preview = preview_workspace(&dir, session.clone(), &[]).unwrap();
        // An edit, an addition and a deletion all match the draft, so the
        // apply does not read the whole draft again.
        let records = reconcile_records(&dir).unwrap();
        let every = records
            .iter()
            .map(|record| (record.id.clone(), AgentWorkspaceDecision::default()))
            .collect();
        assert!(decided_files_match_draft(&dir, &records, &every).unwrap());
        let decisions = preview
            .changes
            .iter()
            .filter(|change| change.file_path != "c.tex")
            .map(|change| AgentWorkspaceDecision {
                change_id: change.id.clone(),
                accept: true,
                proposal_revision: Some(change.proposal_revision.clone()),
                ..Default::default()
            })
            .collect();
        let result = apply_workspace(
            &dir,
            p.path().to_str().unwrap(),
            decisions,
            Some(preview.source_revision),
        )
        .unwrap();
        assert!(result.applied);
        let next = load_session(&dir).unwrap();
        let repo = repository(&dir).unwrap();
        for (old, new) in [
            (&session.source_commit, &next.source_commit),
            (&session.baseline_commit, &next.baseline_commit),
        ] {
            let files = snapshot(&dir, new).unwrap();
            assert_eq!(files.keys().collect::<Vec<_>>(), ["a.tex"]);
            assert_eq!(files["a.tex"].bytes, b"a proposed\n");
            assert_eq!(
                repo.find_commit(Oid::from_str(new).unwrap())
                    .unwrap()
                    .parent_id(0)
                    .unwrap(),
                Oid::from_str(old).unwrap()
            );
        }
        let remaining = result.remaining_preview.unwrap();
        assert_eq!(remaining.changes.len(), 1);
        assert_eq!(remaining.changes[0].file_path, "c.tex");
    }

    #[test]
    fn agent_draft_works_in_a_project_with_a_nested_git_repository() {
        let project = TempDir::new().unwrap();
        let data = TempDir::new().unwrap();
        let d = data.path().to_path_buf();
        let paths = crate::project_storage::ProjectStoragePaths {
            project_id: "test-project".into(),
            history_dir: d.join("history.git"),
            history_exclude_file: d.join("history-exclude"),
            history_settings_file: d.join("history-settings.json"),
            shared_comments_dir: None,
            sessions_dir: d.join("sessions"),
            agent_workspaces_dir: d.join("agent-workspaces"),
            latex_build_dir: d.join("latex-build"),
            cache_dir: d.join("cache"),
            data_dir: d.clone(),
        };
        let root = project.path().to_str().unwrap().to_string();
        fs::write(project.path().join("main.tex"), "main original\n").unwrap();
        fs::create_dir(project.path().join("nested")).unwrap();
        Repository::init(project.path().join("nested")).unwrap();
        fs::write(project.path().join("nested/in.tex"), "nested original\n").unwrap();

        // The same steps as starting an agent run.
        crate::history::history_init_at(&root, &paths).unwrap();
        crate::history::history_snapshot_unlocked_at(&root, &paths, "[agent] Before agent work".into()).unwrap();
        let session = prepare_workspace_in_root(&paths.agent_workspaces_dir, project_storage::ProjectRole::Author, &root, "tab", None, "ask", vec![]).unwrap();
        let dir = paths.agent_workspaces_dir.join(&session.session_id);
        let candidate = dir.join(CANDIDATE_DIR_NAME);
        assert_eq!(fs::read_to_string(candidate.join("nested/in.tex")).unwrap(), "nested original\n");
        assert!(!candidate.join("nested/.git").exists());

        // Untouched nested files are not proposed; an edited one is.
        fs::write(candidate.join("main.tex"), "main proposed\n").unwrap();
        fs::write(candidate.join("nested/in.tex"), "nested proposed\n").unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let mut proposed: Vec<_> = preview.changes.iter().map(|change| change.file_path.clone()).collect();
        proposed.sort();
        assert_eq!(proposed, ["main.tex", "nested/in.tex"]);
        let decisions = preview
            .changes
            .iter()
            .map(|change| AgentWorkspaceDecision {
                change_id: change.id.clone(),
                accept: true,
                proposal_revision: Some(change.proposal_revision.clone()),
                ..Default::default()
            })
            .collect();
        let result = apply_workspace(&dir, &root, decisions, Some(preview.source_revision)).unwrap();
        assert!(result.applied);
        assert_eq!(fs::read_to_string(project.path().join("nested/in.tex")).unwrap(), "nested proposed\n");
        assert!(project.path().join("nested/.git").exists());

        let applied = crate::history::history_snapshot_unlocked_at(&root, &paths, "[agent] Applied reviewed changes".into())
            .unwrap()
            .unwrap();
        let mut changed = applied.changed_files;
        changed.sort();
        assert_eq!(changed, ["main.tex", "nested/in.tex"]);
    }

    fn text(dir: &Path, path: &str) -> Option<String> {
        fs::read_to_string(dir.join(path)).ok()
    }

    #[test]
    fn files_the_agent_did_not_change_follow_the_project() {
        let project = TempDir::new().unwrap();
        let workspaces = TempDir::new().unwrap();
        for (name, content) in [("a.tex", "a original\n"), ("b.tex", "b original\n"), ("gone.tex", "gone\n")] {
            fs::write(project.path().join(name), content).unwrap();
        }
        let root = project.path().to_str().unwrap();
        let started = prepare_workspace_in_root(workspaces.path(), project_storage::ProjectRole::Author, root, "tab", None, "ask", vec![]).unwrap();
        let dir = workspaces.path().join(&started.session_id);
        let candidate = dir.join(CANDIDATE_DIR_NAME);

        // The agent changes a.tex. Meanwhile the user edits b.tex, deletes
        // gone.tex and adds a file in a new folder.
        fs::write(candidate.join("a.tex"), "a proposed\n").unwrap();
        fs::write(project.path().join("b.tex"), "b edited by the user\n").unwrap();
        fs::remove_file(project.path().join("gone.tex")).unwrap();
        fs::create_dir(project.path().join("sub")).unwrap();
        fs::write(project.path().join("sub/new.tex"), "new\n").unwrap();

        let mut session = load_session(&dir).unwrap();
        let followed = follow_project_in_untouched_files(&dir, &mut session).unwrap();
        assert_eq!(followed, ["b.tex", "gone.tex", "sub/new.tex"]);
        assert_eq!(text(&candidate, "a.tex").as_deref(), Some("a proposed\n"));
        assert_eq!(text(&candidate, "b.tex").as_deref(), Some("b edited by the user\n"));
        assert_eq!(text(&candidate, "gone.tex"), None);
        assert_eq!(text(&candidate, "sub/new.tex").as_deref(), Some("new\n"));

        // Only the agent's change is a proposal, and the records moved with the project.
        let records = changes(&dir).unwrap();
        assert_eq!(records.iter().map(display_path).collect::<Vec<_>>(), ["a.tex"]);
        assert_eq!(load_session(&dir).unwrap().source_commit, session.source_commit);
        assert_ne!(session.source_commit, started.source_commit);
        assert_ne!(session.baseline_commit, started.baseline_commit);
        for commit in [&session.source_commit, &session.baseline_commit] {
            let files = snapshot(&dir, commit).unwrap();
            assert_eq!(files.keys().collect::<Vec<_>>(), ["a.tex", "b.tex", "sub/new.tex"]);
            assert_eq!(files["a.tex"].bytes, b"a original\n");
            assert_eq!(files["b.tex"].bytes, b"b edited by the user\n");
        }
        let unchanged = session.clone();
        assert!(follow_project_in_untouched_files(&dir, &mut session).unwrap().is_empty());
        assert_eq!(session.source_commit, unchanged.source_commit);

        // Typing in that file again in the review builds on the project's
        // text, so it applies without a clash.
        fs::write(candidate.join("b.tex"), "b edited by the user\nand again in the review\n").unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        assert!(preview.conflicts.is_empty());
        let again = preview.changes.iter().find(|change| change.file_path == "b.tex").unwrap();
        assert_eq!(again.old_content.as_deref(), Some("b edited by the user\n"));
        let result = apply_workspace(
            &dir,
            root,
            vec![AgentWorkspaceDecision {
                change_id: again.id.clone(),
                accept: true,
                proposal_revision: Some(again.proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision),
        )
        .unwrap();
        assert!(result.applied && result.conflicts.is_empty());
        assert_eq!(
            text(project.path(), "b.tex").as_deref(),
            Some("b edited by the user\nand again in the review\n")
        );
    }

    #[test]
    fn a_waiting_draft_catches_up_with_changes_accepted_from_another_draft() {
        let project = TempDir::new().unwrap();
        let workspaces = TempDir::new().unwrap();
        let unchanged = "Unchanged line.\n".repeat(8);
        let shared = |top: &str, bottom: &str| format!("Top: {top}.\n{unchanged}Bottom: {bottom}.\n");
        fs::write(project.path().join("only-a.tex"), "original a\n").unwrap();
        fs::write(project.path().join("only-b.tex"), "original b\n").unwrap();
        fs::write(project.path().join("shared.tex"), shared("original", "original")).unwrap();
        let root = project.path().to_str().unwrap();
        // Two drafts start from the same project.
        let a = prepare_workspace_in_root(workspaces.path(), project_storage::ProjectRole::Author, root, "a", None, "ask", vec![]).unwrap();
        let b = prepare_workspace_in_root(workspaces.path(), project_storage::ProjectRole::Author, root, "b", None, "ask", vec![]).unwrap();
        let (dir_a, dir_b) = (workspaces.path().join(&a.session_id), workspaces.path().join(&b.session_id));
        fs::write(dir_a.join("candidate/only-a.tex"), "proposed by a\n").unwrap();
        fs::write(dir_a.join("candidate/shared.tex"), shared("changed by a", "original")).unwrap();
        fs::write(dir_b.join("candidate/only-b.tex"), "proposed by b\n").unwrap();
        fs::write(dir_b.join("candidate/shared.tex"), shared("original", "changed by b")).unwrap();

        // Both agents finish; nothing to follow yet.
        let mut waiting = load_session(&dir_b).unwrap();
        assert!(follow_project_in_untouched_files(&dir_b, &mut waiting).unwrap().is_empty());

        // Draft A is accepted in full while B waits.
        let preview = preview_workspace(&dir_a, a, &[]).unwrap();
        let decisions = preview
            .changes
            .iter()
            .map(|change| AgentWorkspaceDecision {
                change_id: change.id.clone(),
                accept: true,
                proposal_revision: Some(change.proposal_revision.clone()),
                ..Default::default()
            })
            .collect();
        assert!(apply_workspace(&dir_a, root, decisions, Some(preview.source_revision)).unwrap().applied);

        // B's review is about to open: the file only A changed catches up.
        let mut waiting = load_session(&dir_b).unwrap();
        assert_eq!(follow_project_in_untouched_files(&dir_b, &mut waiting).unwrap(), ["only-a.tex"]);
        assert_eq!(text(&dir_b.join("candidate"), "only-a.tex").as_deref(), Some("proposed by a\n"));
        // The file both changed is still B's proposal, merged with A's accepted part.
        assert_eq!(
            text(&dir_b.join("candidate"), "shared.tex"),
            Some(shared("original", "changed by b"))
        );
        let preview = preview_workspace(&dir_b, waiting, &[]).unwrap();
        assert!(preview.conflicts.is_empty());
        let mut pending: Vec<_> = preview.changes.iter().map(|change| change.file_path.as_str()).collect();
        pending.sort();
        assert_eq!(pending, ["only-b.tex", "shared.tex"]);
        let merged = preview.changes.iter().find(|change| change.file_path == "shared.tex").unwrap();
        assert_eq!(
            preview.merged_contents[&merged.id],
            Some(shared("changed by a", "changed by b"))
        );
    }

    #[test]
    fn files_the_agent_changed_keep_the_agents_version() {
        let (p, _w, started, dir) = fixture();
        let candidate = dir.join(CANDIDATE_DIR_NAME);
        // Both the agent and the user changed a.tex; the agent deleted b.tex,
        // which the user edited.
        fs::write(candidate.join("a.tex"), "a proposed\n").unwrap();
        fs::remove_file(candidate.join("b.tex")).unwrap();
        fs::write(p.path().join("a.tex"), "a edited by the user\n").unwrap();
        fs::write(p.path().join("b.tex"), "b edited by the user\n").unwrap();

        let mut session = load_session(&dir).unwrap();
        assert!(follow_project_in_untouched_files(&dir, &mut session).unwrap().is_empty());
        assert_eq!(text(&candidate, "a.tex").as_deref(), Some("a proposed\n"));
        assert_eq!(text(&candidate, "b.tex"), None);
        assert_eq!(session.source_commit, started.source_commit);
        assert_eq!(session.baseline_commit, started.baseline_commit);
        // They still go through the three-way review.
        let mut paths: Vec<_> = changes(&dir).unwrap().iter().map(display_path).collect();
        paths.sort();
        assert_eq!(paths, ["a.tex", "b.tex"]);
    }

    #[test]
    fn an_unsaved_buffer_captured_at_the_start_is_not_replaced() {
        let project = TempDir::new().unwrap();
        let workspaces = TempDir::new().unwrap();
        fs::write(project.path().join("a.tex"), "a original\n").unwrap();
        fs::write(project.path().join("b.tex"), "b on disk\n").unwrap();
        let root = project.path().to_str().unwrap();
        // The draft starts from the user's unsaved text in b.tex.
        let started = prepare_workspace_in_root(
            workspaces.path(),
            project_storage::ProjectRole::Author,
            root,
            "tab",
            None,
            "ask",
            vec![DirtyBuffer { relative_path: "b.tex".into(), content: "b unsaved\n".into() }],
        )
        .unwrap();
        let dir = workspaces.path().join(&started.session_id);
        let candidate = dir.join(CANDIDATE_DIR_NAME);
        assert_eq!(text(&candidate, "b.tex").as_deref(), Some("b unsaved\n"));
        let mut session = load_session(&dir).unwrap();

        // The project still has the old disk text: nothing to follow.
        assert!(follow_project_in_untouched_files(&dir, &mut session).unwrap().is_empty());
        assert_eq!(session.source_commit, started.source_commit);

        // A third version in the project is not merged into the draft here.
        fs::write(project.path().join("b.tex"), "b third version\n").unwrap();
        assert!(follow_project_in_untouched_files(&dir, &mut session).unwrap().is_empty());
        assert_eq!(text(&candidate, "b.tex").as_deref(), Some("b unsaved\n"));
        assert_eq!(session.source_commit, started.source_commit);

        // Once the user saves that buffer, the project equals the draft: only
        // the recorded project state moves, and no proposal appears.
        fs::write(project.path().join("b.tex"), "b unsaved\n").unwrap();
        assert!(follow_project_in_untouched_files(&dir, &mut session).unwrap().is_empty());
        assert_ne!(session.source_commit, started.source_commit);
        assert_eq!(session.baseline_commit, started.baseline_commit);
        assert_eq!(snapshot(&dir, &session.source_commit).unwrap()["b.tex"].bytes, b"b unsaved\n");
        assert_eq!(text(&candidate, "b.tex").as_deref(), Some("b unsaved\n"));
        assert!(changes(&dir).unwrap().is_empty());
    }

    #[test]
    fn applied_history_snapshot_already_holds_moved_comment_positions() {
        let project = TempDir::new().unwrap();
        let data = TempDir::new().unwrap();
        let d = data.path().to_path_buf();
        let paths = crate::project_storage::ProjectStoragePaths {
            project_id: "test-project".into(),
            history_dir: d.join("history.git"),
            history_exclude_file: d.join("history-exclude"),
            history_settings_file: d.join("history-settings.json"),
            shared_comments_dir: None,
            sessions_dir: d.join("sessions"),
            agent_workspaces_dir: d.join("agent-workspaces"),
            latex_build_dir: d.join("latex-build"),
            cache_dir: d.join("cache"),
            data_dir: d.clone(),
        };
        let root = project.path().to_str().unwrap().to_string();
        let original = "First line\nCommented line\nLast line\n";
        fs::write(project.path().join("a.tex"), original).unwrap();
        let storage = d.join("comments");
        fs::create_dir_all(&storage).unwrap();
        let from = original.find("Commented").unwrap();
        crate::comments::test_write(
            storage.join("human.json"),
            serde_json::json!({"version": 1, "counter": 1, "files": {"a.tex": [
                {"id": "H-1", "from": from, "to": from + 9, "line": 2, "text": "Keep", "resolved": false,
                 "anchorRevision": hex_digest(original.as_bytes())}
            ]}, "sources": {hex_digest(original.as_bytes()): original}})
            .to_string(),
        )
        .unwrap();
        crate::comments::refresh_revisions(project.path(), &storage, &["a.tex".into()]).unwrap();
        crate::history::history_init_at(&root, &paths).unwrap();
        let session = prepare_workspace_in_root(&paths.agent_workspaces_dir, project_storage::ProjectRole::Author, &root, "tab", None, "ask", vec![]).unwrap();
        let dir = paths.agent_workspaces_dir.join(&session.session_id);
        let inserted = "Inserted by the agent\n";
        fs::write(dir.join("candidate/a.tex"), format!("{inserted}{original}")).unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let result = apply_workspace_with_comments(
            Some(&storage),
            &dir,
            &root,
            vec![AgentWorkspaceDecision {
                change_id: preview.changes[0].id.clone(),
                accept: true,
                proposal_revision: Some(preview.changes[0].proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision),
        )
        .unwrap();
        assert!(result.applied);
        assert_eq!(result.comment_patches.len(), 1);
        let applied = crate::history::history_snapshot_unlocked_at(&root, &paths, "[agent] Applied reviewed changes".into()).unwrap();
        assert!(applied.is_some());

        // The app then reloads comments. That must leave nothing for a second snapshot.
        crate::comments::reconcile_paths(project.path(), &storage).unwrap();
        let saved: serde_json::Value = serde_json::from_slice(&crate::comments::test_read(storage.join("human.json")).unwrap()).unwrap();
        let comment = &saved["files"]["a.tex"][0];
        assert_eq!(comment["from"], from + inserted.len());
        assert_eq!(comment["to"], from + 9 + inserted.len());
        assert!(comment.get("positionReset").is_none());
        // The comment is anchored to the applied text, so the reload has nothing to repair.
        assert_eq!(comment["anchorRevision"], saved["revisions"]["a.tex"][0]);
        let again = crate::history::history_snapshot_unlocked_at(&root, &paths, "After accepted agent edit".into()).unwrap();
        assert!(again.is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "writes 2 GiB of real assets; measures APFS clone sharing"]
    fn measure_large_project_preview() {
        use crate::private_files::{hash_reads, private_size, FORCE_COPY};
        use std::{io::Write, os::unix::fs::MetadataExt, sync::Barrier, time::Instant};

        const MIB: u64 = 1024 * 1024;
        const ASSETS: usize = 4;
        const FILE_MIB: u64 = 512;
        const TABS: usize = 3;

        fn fixture_file(path: &Path, mb: u64, seed: u8) {
            let mut file = fs::File::create(path).unwrap();
            let mut chunk = vec![seed; MIB as usize];
            for n in 0..mb {
                chunk[..8].copy_from_slice(&n.to_le_bytes());
                file.write_all(&chunk).unwrap();
            }
            // Model stable, existing project files outside the racy scan window.
            set_modified(path, 1_700_000_000);
            file.sync_all().unwrap();
            assert!(file.metadata().unwrap().blocks() * 512 >= mb * MIB);
        }

        #[derive(Default)]
        struct Disk {
            logical: u64,
            allocated: u64,
            private: u64,
        }
        impl Disk {
            fn measure(&mut self, root: &Path) {
                for entry in fs::read_dir(root).unwrap() {
                    let entry = entry.unwrap();
                    let m = entry.metadata().unwrap();
                    if m.is_dir() {
                        self.measure(&entry.path());
                    } else if m.is_file() {
                        self.logical += m.len();
                        self.allocated += m.blocks() * 512;
                        self.private += private_size(&entry.path());
                    }
                }
            }
        }

        fn peak_rss() -> i64 {
            let mut usage = std::mem::MaybeUninit::uninit();
            // SAFETY: getrusage initializes the output on success. Darwin uses bytes.
            unsafe {
                assert_eq!(libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()), 0);
                usage.assume_init().ru_maxrss
            }
        }

        fn concurrent<T: Send>(phase: &str, run: impl Fn(usize) -> T + Sync) -> Vec<T> {
            let barrier = Barrier::new(TABS);
            std::thread::scope(|scope| {
                let worker = |i| {
                    barrier.wait();
                    let start = Instant::now();
                    let value = run(i);
                    let ms = start.elapsed().as_secs_f64() * 1000.;
                    (value, ms, LOCK_TIMES.take())
                };
                let threads: Vec<_> = (0..TABS).map(|i| scope.spawn(move || worker(i))).collect();
                threads.into_iter().enumerate().map(|(i, thread)| {
                    let (value, ms, (wait, hold)) = thread.join().unwrap();
                    println!("{phase} tab={} total_ms={ms:.3} lock_wait_ms={wait:.3} lock_hold_ms={hold:.3}", i + 1);
                    value
                }).collect()
            })
        }

        let project = TempDir::new().unwrap();
        let storage = TempDir::new().unwrap();
        let root = project.path().canonicalize().unwrap();
        let store = storage.path().canonicalize().unwrap();
        let app = crate::host::ServiceState::with_storage(
            store.join("data"), store.join("cache"), store.join("resources"),
        );
        let assets = std::array::from_fn::<_, ASSETS, _>(|i| format!("figure-{i}.bin"));
        for (i, name) in assets.iter().enumerate() {
            fixture_file(&root.join(name), FILE_MIB, i as u8 + 1);
        }
        for name in ["a.tex", "b.tex", "generated.aux"] {
            fs::write(root.join(name), "original\n").unwrap();
        }
        let mut source = Disk::default();
        source.measure(&root);
        println!("APFS assets={ASSETS} file_mib={FILE_MIB} tabs={TABS} project_logical_bytes={} project_block_bytes={} baseline_rss_bytes={}", source.logical, source.allocated, peak_rss());
        let project_root = root.to_str().unwrap();
        let sessions = concurrent("cold_prepare", |i| {
            prepare_agent_workspace(app.clone(), project_root.into(), format!("tab-{i}"), None, "ask".into(), vec![]).unwrap()
        });
        let reads = || assets.each_ref().map(|name| {
            hash_reads(&root.join(name)) + sessions.iter().map(|s|
                hash_reads(&Path::new(&s.candidate_root).join(name))).sum::<usize>()
        });
        let cold = reads();
        println!("cold_prepare hash_reads_per_asset={cold:?}");
        assert_eq!(cold, [1; ASSETS]);
        let mut private_assets = 0;
        for session in &sessions {
            let candidate = Path::new(&session.candidate_root);
            assert!(!candidate.join("generated.aux").exists());
            for name in &assets {
                let path = candidate.join(name);
                assert_eq!(path.metadata().unwrap().len(), FILE_MIB * MIB);
                private_assets += private_size(&path);
            }
            fs::write(candidate.join("a.tex"), "changed\n").unwrap();
        }
        for phase in ["cold_preview", "warm_preview"] {
            let before = reads();
            concurrent(phase, |i| {
                let preview = preview_agent_workspace(app.clone(), project_root.into(), sessions[i].session_id.clone(), None).unwrap();
                assert_eq!(preview.changes.len(), 1);
            });
            let after = reads();
            println!("{phase} additional_hash_reads={}", after.iter().sum::<usize>() - before.iter().sum::<usize>());
            assert_eq!(after, before);
        }
        let mut disk = Disk::default();
        disk.measure(&store);
        println!("draft_logical_bytes={} draft_block_bytes={} private_delta_bytes={} large_private_bytes={private_assets} peak_rss_bytes={}", disk.logical, disk.allocated, disk.private, peak_rss());
        assert_eq!(private_assets, 0);
        assert!(disk.private < source.logical / 100);

        let fallback = TempDir::new().unwrap();
        let small = fallback.path().join("small.bin");
        let copy = fallback.path().join("copied.bin");
        fixture_file(&small, 32, 7);
        let mut budget = DEFAULT_COPY_FALLBACK_BUDGET_BYTES;
        FORCE_COPY.set(true);
        let start = Instant::now();
        materialize_isolated_file(&small, &copy, &mut budget).unwrap();
        println!("forced_copy latency_ms={:.3} block_delta_bytes={} private_delta_bytes={}", start.elapsed().as_secs_f64() * 1000., copy.metadata().unwrap().blocks() * 512, private_size(&copy));
        assert_eq!(private_size(&copy), 32 * MIB);
        let rejected = fallback.path().join("over-budget.bin");
        let start = Instant::now();
        let mut budget = DEFAULT_COPY_FALLBACK_BUDGET_BYTES;
        let error = materialize_isolated_file(&root.join(&assets[0]), &rejected, &mut budget).unwrap_err();
        FORCE_COPY.set(false);
        assert!(error.to_string().contains("copy limit"));
        assert_eq!(budget, DEFAULT_COPY_FALLBACK_BUDGET_BYTES);
        assert!(!rejected.exists());
        println!("forced_copy_refused latency_ms={:.3} private_delta_bytes=0 error={error}", start.elapsed().as_secs_f64() * 1000.);
    }

    #[test]
    fn draft_exclusions_preserve_assets_gitignored_sources_and_explicit_buffers() {
        let project = TempDir::new().unwrap(); let store = TempDir::new().unwrap();
        for (name, bytes) in [("main.tex", "source"), ("reference.pdf", "asset"), ("data.gz", "archive"), ("main.aux", "generated"), ("main.pdf", "output"), ("main.fls", "OUTPUT main.pdf"), (".gitignore", "ignored.tex"), ("ignored.tex", "keep")] {
            fs::write(project.path().join(name), bytes).unwrap();
        }
        fs::create_dir_all(project.path().join(".cache")).unwrap();
        fs::write(project.path().join(".cache/cache"), "generated").unwrap();
        let session = prepare_workspace_in_root(store.path(), project_storage::ProjectRole::Author, project.path().to_str().unwrap(), "tab", None, "ask", vec![DirtyBuffer { relative_path: "new.log".into(), content: "explicit buffer".into() }]).unwrap();
        let dir = store.path().join(&session.session_id);
        for path in ["main.tex", "reference.pdf", "data.gz", "ignored.tex", "new.log"] { assert!(dir.join("candidate").join(path).exists(), "{path}"); }
        for path in ["main.aux", "main.pdf", "main.fls", ".cache"] { assert!(!dir.join("candidate").join(path).exists(), "{path}"); }
        assert!(changes(&dir).unwrap().is_empty());
        fs::write(dir.join("candidate/new.log"), "buffer edit").unwrap();
        let records = changes(&dir).unwrap(); assert_eq!(records.len(), 1); assert_eq!(display_path(&records[0]), "new.log");
    }

    #[test]
    fn existing_v2_outputs_do_not_become_deletion_proposals() {
        let (_project, _store, mut session, dir) = fixture();
        let repo = repository(&dir).unwrap();
        let mut baseline = snapshot(&dir, &session.baseline_commit).unwrap();
        baseline.insert(
            "main.aux".into(),
            FileEntry {
                large_size: None,
                mode: 0o100644,
                bytes: b"old output".to_vec(),
                digest: hex_digest(b"old output"),
            },
        );
        session.baseline_commit = commit(
            &repo,
            tree(&repo, &baseline).unwrap(),
            None,
            "Previous v2 baseline",
        )
        .unwrap()
        .to_string();
        save_session(&dir, &session).unwrap();
        fs::write(dir.join("candidate/main.aux"), "new output").unwrap();
        assert!(changes(&dir).unwrap().is_empty());
        assert_eq!(fs::read_to_string(dir.join("candidate/main.aux")).unwrap(), "new output");
    }

    #[test]
    fn legacy_retirement_retries_partial_cleanup_and_never_deletes_unknown_versions() {
        let (project, _current_store, mut old, _current_dir) = fixture();
        let store = TempDir::new().unwrap(); let dir = store.path().join("old");
        fs::create_dir_all(&dir).unwrap(); old.version = 1; old.session_id = "old".into();
        save_session(&dir, &old).unwrap();
        fs::write(store.path().join("history.git"), "unavailable repository").unwrap();
        assert!(retire_legacy_workspace(&dir, &old).is_err());
        assert!(store.path().join(".old.retired.json").exists());
        fs::remove_file(dir.join(MANIFEST_FILE_NAME)).unwrap(); // interrupted folder removal
        fs::remove_file(store.path().join("history.git")).unwrap();
        retire_legacy_workspace(&dir, &old).unwrap();
        assert!(!dir.exists());
        assert!(!store.path().join(".old.retired.json").exists());
        fs::create_dir_all(&dir).unwrap();
        old.version = 4;
        save_session(&dir, &old).unwrap();
        assert!(retire_legacy_workspace(&dir, &old).is_err());
        assert!(dir.join(MANIFEST_FILE_NAME).exists());
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), "a original\n");
    }

    #[test]
    fn one_real_worktree_without_snapshot_directories() {
        let (_p, _w, session, dir) = fixture();
        assert!(Repository::open(&session.candidate_root)
            .unwrap()
            .is_worktree());
        assert!(!dir.join(SOURCE_SNAPSHOT_DIR_NAME).exists());
        assert!(!dir.join(BASELINE_DIR_NAME).exists());
        assert!(!inventory(Path::new(&session.candidate_root))
            .unwrap()
            .contains_key(".git"));
    }
    #[test]
    fn partial_application_and_rejection_keep_remaining_work_across_reload() {
        let (p, _w, session, dir) = fixture();
        fs::write(
            Path::new(&session.candidate_root).join("a.tex"),
            "a proposed\n",
        )
        .unwrap();
        fs::write(
            Path::new(&session.candidate_root).join("b.tex"),
            "b proposed\n",
        )
        .unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let selected = preview
            .changes
            .iter()
            .find(|c| c.file_path == "a.tex")
            .unwrap();
        let result = apply_workspace(
            &dir,
            p.path().to_str().unwrap(),
            vec![AgentWorkspaceDecision {
                change_id: selected.id.clone(),
                accept: true,
                proposal_revision: Some(selected.proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision),
        )
        .unwrap();
        assert!(result.applied);
        let remaining = result.remaining_preview.unwrap();
        assert_eq!(remaining.changes.len(), 1);
        assert_eq!(remaining.changes[0].file_path, "b.tex");
        assert_eq!(
            fs::read_to_string(p.path().join("a.tex")).unwrap(),
            "a proposed\n"
        );
        let reloaded = load_session(&dir).unwrap();
        assert_eq!(reloaded.status, "review");
        let repo = repository(&dir).unwrap();
        let head = repo
            .find_reference(&format!(
                "refs/heads/catalex-agent-{}",
                reloaded.session_id
            ))
            .unwrap()
            .peel_to_commit()
            .unwrap();
        assert_eq!(
            head.parent_id(0).unwrap().to_string(),
            reloaded.baseline_commit
        );
        let result = apply_workspace(
            &dir,
            p.path().to_str().unwrap(),
            vec![AgentWorkspaceDecision {
                change_id: remaining.changes[0].id.clone(),
                accept: false,
                ..Default::default()
            }],
            Some(remaining.source_revision),
        )
        .unwrap();
        assert!(result.applied);
        assert!(result.remaining_preview.is_none());
        assert_eq!(
            fs::read_to_string(p.path().join("b.tex")).unwrap(),
            "b original\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("candidate/b.tex")).unwrap(),
            "b original\n"
        );
    }

    #[test]
    fn inline_review_checkpoint_keeps_pending_candidate_across_refinement() {
        let (project, _workspaces, session, dir) = fixture();
        let candidate = dir.join("candidate/a.tex");
        let proposed = "accepted first\n\nstill proposed\n";
        let reviewed = "accepted first\n\nstill original\n";
        fs::write(&candidate, proposed).unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let change = &preview.changes[0];
        let result = apply_workspace(&dir, project.path().to_str().unwrap(), vec![AgentWorkspaceDecision {
            change_id: change.id.clone(), accept: true, partial: true, resolved_conflict: true,
            content: Some(reviewed.into()), proposal_revision: Some(change.proposal_revision.clone()),
            ..Default::default()
        }], Some(preview.source_revision)).unwrap();
        assert!(result.applied);
        let remaining = result.remaining_preview.unwrap();
        assert_eq!(remaining.changes.len(), 1);
        assert_eq!(remaining.current_contents[&remaining.changes[0].id].as_deref(), Some(reviewed));
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), reviewed);
        assert_eq!(fs::read_to_string(&candidate).unwrap(), proposed);
        assert_eq!(load_session(&dir).unwrap().status, "review");
        let resumed = resume_workspace(&dir, &remaining.session.project_root, "tab", None).unwrap();
        assert_eq!(resumed.status, "active");
        fs::write(&candidate, "accepted first\n\nrefined second\n").unwrap();
        let next = preview_workspace(&dir, resumed, &[]).unwrap();
        assert_eq!(next.current_contents[&next.changes[0].id].as_deref(), Some(reviewed));
        let result = apply_workspace(&dir, project.path().to_str().unwrap(), vec![AgentWorkspaceDecision {
            change_id: next.changes[0].id.clone(), accept: false, ..Default::default()
        }], Some(next.source_revision)).unwrap();
        assert!(result.applied);
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), reviewed);
        assert_eq!(load_session(&dir).unwrap().status, "settled");
    }

    #[test]
    fn inline_checkpoint_keeps_rename_pending_and_comments_on_original_path() {
        let project = TempDir::new().unwrap();
        let workspaces = TempDir::new().unwrap();
        let original = format!("First: original\n{}Last: original\n", "Unchanged context\n".repeat(30));
        let proposed = original.replace("original", "proposed");
        let reviewed = original.replacen("original", "proposed", 1);
        fs::write(project.path().join("a.tex"), &original).unwrap();
        let session = prepare_workspace_in_root(workspaces.path(), project_storage::ProjectRole::Author, project.path().to_str().unwrap(), "tab", None, "ask", vec![]).unwrap();
        let dir = workspaces.path().join(&session.session_id);
        fs::rename(dir.join("candidate/a.tex"), dir.join("candidate/renamed.tex")).unwrap();
        fs::write(dir.join("candidate/renamed.tex"), &proposed).unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let change = &preview.changes[0];
        assert_eq!(change.kind, "renamed");
        let result = apply_workspace(&dir, project.path().to_str().unwrap(), vec![AgentWorkspaceDecision {
            change_id: change.id.clone(), accept: true, partial: true, resolved_conflict: true,
            content: Some(reviewed.clone()), proposal_revision: Some(change.proposal_revision.clone()),
            ..Default::default()
        }], Some(preview.source_revision)).unwrap();
        assert!(result.applied);
        assert!(result.path_changes.is_empty());
        assert_eq!(result.changed_paths, vec!["a.tex"]);
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), reviewed);
        assert!(!project.path().join("renamed.tex").exists());
        assert!(!dir.join("candidate/a.tex").exists());
        assert_eq!(fs::read_to_string(dir.join("candidate/renamed.tex")).unwrap(), proposed);
        let remaining = result.remaining_preview.unwrap();
        assert_eq!(remaining.changes.len(), 1);
        assert_eq!(remaining.changes[0].kind, "renamed");
        let result = apply_workspace(&dir, project.path().to_str().unwrap(), vec![AgentWorkspaceDecision {
            change_id: remaining.changes[0].id.clone(), accept: false, ..Default::default()
        }], Some(remaining.source_revision)).unwrap();
        assert!(result.applied);
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), reviewed);
        assert!(!project.path().join("renamed.tex").exists());
        assert_eq!(load_session(&dir).unwrap().status, "settled");
    }

    #[test]
    fn interrupted_inline_checkpoint_recovers_without_overwriting_pending_proposal() {
        for published in [false, true] {
            let (project, _workspaces, session, dir) = fixture();
            fs::write(dir.join("candidate/a.tex"), "approved\nremaining proposal\n").unwrap();
            let records = changes(&dir).unwrap();
            let change = &records[0];
            let decision = AgentWorkspaceDecision {
                change_id: change.id.clone(), accept: true, partial: true, resolved_conflict: true,
                content: Some("approved\nremaining original\n".into()),
                proposal_revision: Some(proposal_revision(change)), ..Default::default()
            };
            let operations = vec![PlannedOperation { remove_paths: vec![], write_path: Some("a.tex".into()), write_bytes: Some(b"approved\nremaining original\n".to_vec()) }];
            prepare_settlement(&dir, &session, &records, &HashMap::from([(change.id.clone(), decision)]), &operations, None).unwrap();
            if published { apply_settlement_files(&dir).unwrap(); }
            let mut reloaded = load_session(&dir).unwrap();
            recover_settlement(&dir, &mut reloaded).unwrap();
            recover_settlement(&dir, &mut reloaded).unwrap();
            assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), "approved\nremaining original\n");
            assert_eq!(fs::read_to_string(dir.join("candidate/a.tex")).unwrap(), "approved\nremaining proposal\n");
            assert_eq!(reloaded.status, "review");
            assert_eq!(preview_workspace(&dir, reloaded, &[]).unwrap().changes.len(), 1);
        }
    }
    #[test]
    fn git_conflict_segments_preserve_independent_edits_and_require_revision() {
        let (p, _w, session, dir) = fixture();
        let source = "Original title\n\nContext\n\nSamples: 10\n\nOther context\n\nOriginal end\n";
        // Fresh fixture with all three divergent versions captured correctly.
        fs::write(p.path().join("a.tex"), source).unwrap();
        let mut s = load_session(&dir).unwrap();
        let files = inventory(p.path()).unwrap();
        let repo = repository(&dir).unwrap();
        let oid = commit(&repo, tree(&repo, &files).unwrap(), None, "test base").unwrap();
        pin(&repo, &s.session_id, "source", oid).unwrap();
        s.source_commit = oid.to_string();
        s.baseline_commit = oid.to_string();
        save_session(&dir, &s).unwrap();
        fs::write(
            p.path().join("a.tex"),
            source
                .replace("Original title", "User title")
                .replace("10", "20"),
        )
        .unwrap();
        fs::write(
            Path::new(&session.candidate_root).join("a.tex"),
            source
                .replace("10", "15")
                .replace("Original end", "Agent end"),
        )
        .unwrap();
        let preview = preview_workspace(&dir, s, &[]).unwrap();
        let change = &preview.changes[0];
        let segments = &preview.conflict_contents[&change.id];
        let result = segments
            .iter()
            .map(|s| match s {
                ConflictSegment::Resolved { content } => content.as_str(),
                ConflictSegment::Conflict { ancestor, .. } => ancestor.as_str(),
            })
            .collect::<String>();
        assert!(result.contains("User title"));
        assert!(result.contains("Samples: 10"));
        assert!(result.contains("Agent end"));
        let mut decision = AgentWorkspaceDecision {
            change_id: change.id.clone(),
            accept: true,
            content: Some(result.clone()),
            resolved_conflict: true,
            ..Default::default()
        };
        assert!(apply_workspace(
            &dir,
            p.path().to_str().unwrap(),
            vec![decision.clone()],
            Some(preview.source_revision.clone())
        )
        .is_err());
        decision.proposal_revision = Some(change.proposal_revision.clone());
        assert!(
            apply_workspace(
                &dir,
                p.path().to_str().unwrap(),
                vec![decision],
                Some(preview.source_revision)
            )
            .unwrap()
            .applied
        );
        assert_eq!(fs::read_to_string(p.path().join("a.tex")).unwrap(), result);
    }
    #[test]
    fn interrupted_settlement_recovers_without_dropping_pending_work() {
        let (p, _w, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
        fs::write(dir.join("candidate/b.tex"), "pending\n").unwrap();
        let records = changes(&dir).unwrap();
        let chosen = records.iter().find(|r| display_path(r) == "a.tex").unwrap();
        let decision = AgentWorkspaceDecision {
            change_id: chosen.id.clone(),
            accept: true,
            ..Default::default()
        };
        let operation = plan_change(
            chosen,
            &decision,
            p.path(),
            &snapshot(&dir, &session.source_commit).unwrap(),
            &dir,
        )
        .unwrap();
        prepare_settlement(
            &dir,
            &session,
            &records,
            &HashMap::from([(chosen.id.clone(), decision)]),
            &[operation],
            None,
        )
        .unwrap();
        validate_comment_scope_in_root(
            dir.parent().unwrap(),
            &session.project_root,
            &session.candidate_root,
            &session.tab_id,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(p.path().join("a.tex")).unwrap(),
            "a original\n"
        );
        let recovered = load_session(&dir).unwrap();
        assert_eq!(
            fs::read_to_string(p.path().join("a.tex")).unwrap(),
            "approved\n"
        );
        assert_eq!(changes(&dir).unwrap().len(), 1);
        assert_eq!(recovered.status, "review");
        assert!(!dir.join(SETTLEMENT).exists());
    }
    #[test]
    fn interrupted_settlement_refuses_new_external_content() {
        let (p, _w, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
        let records = changes(&dir).unwrap();
        let selected = &records[0];
        let decision = AgentWorkspaceDecision {
            change_id: selected.id.clone(),
            accept: true,
            ..Default::default()
        };
        let operation = plan_change(
            selected,
            &decision,
            p.path(),
            &snapshot(&dir, &session.source_commit).unwrap(),
            &dir,
        )
        .unwrap();
        prepare_settlement(
            &dir,
            &session,
            &records,
            &HashMap::from([(selected.id.clone(), decision)]),
            &[operation],
            None,
        )
        .unwrap();
        fs::write(p.path().join("a.tex"), "new external work").unwrap();
        assert!(load_session(&dir)
            .unwrap_err()
            .contains("interrupted acceptance"));
        assert_eq!(
            fs::read_to_string(p.path().join("a.tex")).unwrap(),
            "new external work"
        );
        assert!(rollback_settlement(&dir).is_err());
        assert!(dir.join(SETTLEMENT).exists());
        fs::write(p.path().join("a.tex"), "a original\n").unwrap();
        rollback_settlement(&dir).unwrap();
        assert!(!dir.join(SETTLEMENT).exists());
    }
    #[test]
    fn resolving_an_absent_version_deletes_instead_of_creating_an_empty_file() {
        let (project, _workspaces, session, dir) = fixture();
        fs::remove_file(project.path().join("a.tex")).unwrap();
        fs::write(
            dir.join("candidate/a.tex"),
            "Agent edited this deleted file\n",
        )
        .unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let change = &preview.changes[0];
        assert_eq!(preview.conflicts.len(), 1);
        let result = apply_workspace(
            &dir,
            project.path().to_str().unwrap(),
            vec![AgentWorkspaceDecision {
                change_id: change.id.clone(),
                accept: true,
                resolved_conflict: true,
                delete_file: true,
                proposal_revision: Some(change.proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision),
        )
        .unwrap();
        assert!(result.applied);
        assert!(!project.path().join("a.tex").exists());
        assert!(!dir.join("candidate/a.tex").exists());
    }

    #[test]
    fn stale_rejection_does_not_discard_a_newer_proposal() {
        let (project, _workspaces, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "first proposal").unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let change = &preview.changes[0];
        fs::write(dir.join("candidate/a.tex"), "newer proposal").unwrap();
        assert!(apply_workspace(
            &dir,
            project.path().to_str().unwrap(),
            vec![AgentWorkspaceDecision {
                change_id: change.id.clone(),
                accept: false,
                proposal_revision: Some(change.proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision)
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(dir.join("candidate/a.tex")).unwrap(),
            "newer proposal"
        );
    }

    #[test]
    fn rename_collision_cannot_overwrite_an_unseen_destination() {
        let (p, _w, session, dir) = fixture();
        fs::rename(
            dir.join("candidate/a.tex"),
            dir.join("candidate/renamed.tex"),
        )
        .unwrap();
        fs::write(p.path().join("renamed.tex"), "Independent destination").unwrap();
        let preview = preview_workspace(&dir, session, &[]).unwrap();
        let change = preview
            .changes
            .iter()
            .find(|c| c.kind == "renamed")
            .unwrap();
        assert!(!preview.conflict_contents.contains_key(&change.id));
        assert!(apply_workspace(
            &dir,
            p.path().to_str().unwrap(),
            vec![AgentWorkspaceDecision {
                change_id: change.id.clone(),
                accept: true,
                content: Some("replacement".into()),
                resolved_conflict: true,
                proposal_revision: Some(change.proposal_revision.clone()),
                ..Default::default()
            }],
            Some(preview.source_revision)
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(p.path().join("renamed.tex")).unwrap(),
            "Independent destination"
        );
        assert!(p.path().join("a.tex").exists());
    }

    #[cfg(unix)]
    #[test]
    fn worktree_preserves_executable_source_scripts() {
        use std::os::unix::fs::PermissionsExt;
        let project = TempDir::new().unwrap();
        let workspaces = TempDir::new().unwrap();
        fs::write(project.path().join("build.sh"), "#!/bin/sh\necho hello\n").unwrap();
        fs::set_permissions(
            project.path().join("build.sh"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        let session = prepare_workspace_in_root(
            workspaces.path(),
            project_storage::ProjectRole::Author,
            project.path().to_str().unwrap(),
            "tab",
            None,
            "ask",
            vec![],
        )
        .unwrap();
        assert_ne!(
            fs::metadata(Path::new(&session.candidate_root).join("build.sh"))
                .unwrap()
                .permissions()
                .mode()
                & 0o111,
            0
        );
    }

    #[test]
    fn overlapping_crlf_edits_keep_line_endings_in_all_three_versions() {
        let (_project, _workspaces, _session, dir) = fixture();
        let (_, segments) = merge(
            &dir,
            b"Samples: 10\r\n",
            b"Samples: 20\r\n",
            b"Samples: 15\r\n",
        )
        .unwrap();
        assert!(
            matches!(&segments[0],ConflictSegment::Conflict{ancestor,current,agent}
            if ancestor=="Samples: 10\r\n" && current=="Samples: 20\r\n" && agent=="Samples: 15\r\n")
        );
    }

    #[test]
    fn interrupted_settlement_preserves_newer_candidate_edits() {
        let (p, _w, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "approved").unwrap();
        let records = changes(&dir).unwrap();
        let selected = &records[0];
        let decision = AgentWorkspaceDecision {
            change_id: selected.id.clone(),
            accept: true,
            ..Default::default()
        };
        let operation = plan_change(
            selected,
            &decision,
            p.path(),
            &snapshot(&dir, &session.source_commit).unwrap(),
            &dir,
        )
        .unwrap();
        prepare_settlement(
            &dir,
            &session,
            &records,
            &HashMap::from([(selected.id.clone(), decision)]),
            &[operation],
            None,
        )
        .unwrap();
        fs::write(dir.join("candidate/a.tex"), "newer draft edit").unwrap();
        assert!(load_session(&dir).unwrap_err().contains("Draft changed"));
        assert_eq!(
            fs::read_to_string(dir.join("candidate/a.tex")).unwrap(),
            "newer draft edit"
        );
        assert_eq!(
            fs::read_to_string(p.path().join("a.tex")).unwrap(),
            "a original\n"
        );
    }

    #[test]
    fn old_draft_retirement_is_idempotent_and_preserves_project_and_current_draft() {
        let (project, workspaces, current, current_dir) = fixture();
        let dir = workspaces.path().join("old-session");
        fs::create_dir_all(dir.join("candidate-migration")).unwrap();
        fs::write(dir.join("candidate-migration/unaccepted.tex"), "discard").unwrap();
        let mut old = current.clone(); old.version = 1; old.session_id = "old-session".into();
        old.candidate_root = dir.join("candidate").to_string_lossy().into_owned();
        save_session(&dir, &old).unwrap();
        assert!(load_session(&dir).unwrap_err().contains("retired"));
        retire_legacy_workspace(&dir, &old).unwrap();
        retire_legacy_workspace(&dir, &old).unwrap();
        assert!(!dir.exists());
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), "a original\n");
        assert_eq!(load_session(&current_dir).unwrap().version, 3);
    }

    fn prepare_review(
        dir: &Path,
        session: &AgentWorkspaceSession,
        paths: &[(&str, bool)],
        comments: Option<&Path>,
    ) {
        let records = changes(dir).unwrap();
        let source = snapshot_records(dir, &session.source_commit, &records).unwrap();
        let mut decisions = HashMap::new();
        let mut operations = Vec::new();
        for (path, accept) in paths {
            let record = records.iter().find(|r| display_path(r) == *path).unwrap();
            let decision = AgentWorkspaceDecision {
                change_id: record.id.clone(),
                accept: *accept,
                ..Default::default()
            };
            if *accept {
                operations.push(
                    plan_change(
                        record,
                        &decision,
                        Path::new(&session.project_root),
                        &source,
                        dir,
                    )
                    .unwrap(),
                );
            }
            decisions.insert(record.id.clone(), decision);
        }
        prepare_settlement(dir, session, &records, &decisions, &operations, comments).unwrap();
    }

    #[test]
    fn recovery_is_idempotent_at_each_publication_boundary() {
        for boundary in 0..7 {
            let (project, _workspaces, session, dir) = fixture();
            fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
            fs::write(dir.join("candidate/b.tex"), "rejected\n").unwrap();
            fs::write(dir.join("candidate/c.tex"), "still pending\n").unwrap();
            prepare_review(&dir, &session, &[("a.tex", true), ("b.tex", false)], None);
            let repo = repository(&dir).unwrap();
            let pending = load_settlement(&dir, &repo).unwrap();
            if boundary >= 1 {
                publish_files(
                    &repo,
                    project.path(),
                    &BTreeMap::from([("a.tex".into(), pending.after["a.tex"].clone())]),
                )
                .unwrap();
            }
            if boundary >= 2 {
                publish_files(&repo, project.path(), &pending.after).unwrap();
            }
            if boundary >= 3 {
                publish_files(
                    &repo,
                    &dir.join("candidate"),
                    &BTreeMap::from([("b.tex".into(), pending.after["b.tex"].clone())]),
                )
                .unwrap();
            }
            if boundary >= 4 {
                publish_files(&repo, &dir.join("candidate"), &pending.after).unwrap();
            }
            if boundary >= 5 {
                save_session(&dir, &pending.session).unwrap();
            }
            if boundary >= 6 {
                checkpoint_with_parent(
                    &dir,
                    Some(Oid::from_str(&pending.session.baseline_commit).unwrap()),
                )
                .unwrap();
            }
            drop(repo);
            for _ in 0..2 {
                let recovered = load_session(&dir).unwrap();
                assert_eq!(recovered.status, "review", "boundary {boundary}");
                assert_eq!(
                    fs::read_to_string(project.path().join("a.tex")).unwrap(),
                    "approved\n"
                );
                assert_eq!(
                    fs::read_to_string(dir.join("candidate/b.tex")).unwrap(),
                    "b original\n"
                );
                let remaining = changes(&dir).unwrap();
                assert_eq!(remaining.len(), 1);
                assert_eq!(display_path(&remaining[0]), "c.tex");
                assert!(dir.join("history-pending").exists());
                assert!(!dir.join(SETTLEMENT).exists());
                assert!(!dir.join("rollback").exists());
            }
        }
    }

    #[test]
    fn interrupted_rollback_never_reapplies_cancelled_changes() {
        let (project, _workspaces, session, dir) = fixture();
        for name in ["a.tex", "b.tex"] {
            fs::write(dir.join("candidate").join(name), "proposal\n").unwrap();
        }
        prepare_review(&dir, &session, &[("a.tex", true), ("b.tex", true)], None);
        let repo = repository(&dir).unwrap();
        let mut pending = load_settlement(&dir, &repo).unwrap();
        publish_files(&repo, project.path(), &pending.after).unwrap();
        pending.direction = SettlementDirection::Rollback;
        save_settlement(&dir, &pending).unwrap();
        publish_files(
            &repo,
            project.path(),
            &BTreeMap::from([("a.tex".into(), pending.before["a.tex"].clone())]),
        )
        .unwrap();
        drop(repo);
        for _ in 0..2 {
            assert_eq!(
                load_session(&dir).unwrap().baseline_commit,
                session.baseline_commit
            );
            for name in ["a", "b"] {
                assert_eq!(
                    fs::read_to_string(project.path().join(format!("{name}.tex"))).unwrap(),
                    format!("{name} original\n")
                );
                assert_eq!(
                    fs::read_to_string(dir.join(format!("candidate/{name}.tex"))).unwrap(),
                    "proposal\n"
                );
            }
            assert!(!dir.join(SETTLEMENT).exists());
            assert!(!dir.join("history-pending").exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn failed_publication_restores_earlier_writes_without_backup_copies() {
        use std::os::unix::fs::PermissionsExt;
        let (project, _workspaces, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "proposal\n").unwrap();
        fs::create_dir(dir.join("candidate/blocked")).unwrap();
        fs::write(dir.join("candidate/blocked/new.tex"), "new file\n").unwrap();
        fs::create_dir(project.path().join("blocked")).unwrap();
        prepare_review(
            &dir,
            &session,
            &[("a.tex", true), ("blocked/new.tex", true)],
            None,
        );
        fs::set_permissions(
            project.path().join("blocked"),
            fs::Permissions::from_mode(0o500),
        )
        .unwrap();
        let outcome = apply_settlement_files(&dir);
        fs::set_permissions(
            project.path().join("blocked"),
            fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        assert!(outcome
            .unwrap_err()
            .contains("all partial changes were rolled back"));
        assert_eq!(
            fs::read_to_string(project.path().join("a.tex")).unwrap(),
            "a original\n"
        );
        assert!(!project.path().join("blocked/new.tex").exists());
        assert!(!dir.join(SETTLEMENT).exists());
        assert!(!dir.join("rollback").exists());
        assert_eq!(changes(&dir).unwrap().len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn accepting_large_files_preserves_existing_modes_and_uses_new_file_modes() {
        use std::os::unix::fs::PermissionsExt;
        let project = TempDir::new().unwrap();
        let store = TempDir::new().unwrap();
        let source = project.path().join("existing");
        large(&source, 1);
        fs::set_permissions(&source, fs::Permissions::from_mode(0o644)).unwrap();
        let session = start(&project, &store);
        let dir = store.path().join(&session.session_id);
        for (name, seed) in [("existing", 2), ("added", 3)] {
            let path = dir.join("candidate").join(name);
            large(&path, seed);
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }

        prepare_review(&dir, &session, &[("existing", true), ("added", true)], None);
        apply_settlement_files(&dir).unwrap();
        load_session(&dir).unwrap();
        assert_eq!(fs::read(&source).unwrap()[0], 2);
        assert_eq!(fs::metadata(source).unwrap().permissions().mode() & 0o777, 0o644);
        assert_eq!(file_mode(&project.path().join("added")).unwrap(), 0o100755);
    }

    #[cfg(unix)]
    #[test]
    fn recovery_preserves_recorded_modes_and_refuses_newer_mode_edits() {
        use std::os::unix::fs::PermissionsExt;
        let (project, _workspaces, session, dir) = fixture();
        fs::set_permissions(
            project.path().join("a.tex"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        fs::write(dir.join("candidate/a.tex"), "proposal\n").unwrap();
        prepare_review(&dir, &session, &[("a.tex", true)], None);
        fs::set_permissions(
            project.path().join("a.tex"),
            fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        assert!(load_session(&dir).unwrap_err().contains("Project changed"));
        assert!(dir.join(SETTLEMENT).exists());
        fs::set_permissions(
            project.path().join("a.tex"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        load_session(&dir).unwrap();
        assert_eq!(file_mode(&project.path().join("a.tex")).unwrap(), 0o100755);
        assert_eq!(file_mode(&dir.join("candidate/a.tex")).unwrap(), 0o100755);
    }

    #[test]
    fn legacy_byte_journal_recovers_and_removes_old_backup_only_after_success() {
        let (project, _workspaces, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
        prepare_review(&dir, &session, &[("a.tex", true)], None);
        let repo = repository(&dir).unwrap();
        let pending = load_settlement(&dir, &repo).unwrap();
        let bytes = |files: &StoredFiles| {
            files
                .iter()
                .map(|(path, file)| {
                    (
                        path.clone(),
                        file.as_ref()
                            .map(|f| blob(&repo, f).unwrap().content().to_vec()),
                    )
                })
                .collect()
        };
        let old = LegacySettlement {
            session: pending.session,
            before: bytes(&pending.before),
            candidate_before: bytes(&pending.candidate_before),
            after: bytes(&pending.after),
        };
        fs::write(dir.join(SETTLEMENT), serde_json::to_vec(&old).unwrap()).unwrap();
        fs::create_dir(dir.join("rollback")).unwrap();
        fs::write(dir.join("rollback/a.tex"), "a original\n").unwrap();
        fs::write(project.path().join("a.tex"), "new external edit").unwrap();
        assert!(load_session(&dir).is_err());
        assert!(dir.join("rollback/a.tex").exists());
        assert_eq!(load_settlement(&dir, &repo).unwrap().version, 2);
        fs::write(project.path().join("a.tex"), "a original\n").unwrap();
        load_session(&dir).unwrap();
        assert_eq!(
            fs::read_to_string(project.path().join("a.tex")).unwrap(),
            "approved\n"
        );
        assert!(!dir.join("rollback").exists());
        assert!(!dir.join(SETTLEMENT).exists());
    }

    #[test]
    fn invalid_recovery_data_is_preserved_without_publishing() {
        for corrupt_blob in [false, true] {
            let (project, _workspaces, session, dir) = fixture();
            fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
            prepare_review(&dir, &session, &[("a.tex", true)], None);
            let mut value: serde_json::Value =
                serde_json::from_slice(&fs::read(dir.join(SETTLEMENT)).unwrap()).unwrap();
            if corrupt_blob {
                value["after"]["a.tex"]["blob"] = "1234567890123456789012345678901234567890".into();
            } else {
                value["version"] = 999.into();
            }
            let bytes = serde_json::to_vec(&value).unwrap();
            fs::write(dir.join(SETTLEMENT), &bytes).unwrap();
            assert!(load_session(&dir).is_err());
            assert_eq!(fs::read(dir.join(SETTLEMENT)).unwrap(), bytes);
            assert_eq!(
                fs::read_to_string(project.path().join("a.tex")).unwrap(),
                "a original\n"
            );
        }
    }

    #[test]
    fn recovery_journal_reuses_git_blobs_and_survives_garbage_collection() {
        let (project, _workspaces, session, dir) = fixture();
        let before = "user text\n".repeat(100_000);
        fs::write(project.path().join("a.tex"), &before).unwrap();
        fs::write(dir.join("candidate/a.tex"), "proposal\n").unwrap();
        // Reject preserves current user bytes, which are absent from the initial snapshots.
        prepare_review(&dir, &session, &[("a.tex", false)], None);
        let repo = repository(&dir).unwrap();
        let pending = load_settlement(&dir, &repo).unwrap();
        assert_eq!(pending.before["a.tex"], pending.after["a.tex"]);
        let journal_bytes = fs::metadata(dir.join(SETTLEMENT)).unwrap().len();
        let old = LegacySettlement {
            session: pending.session.clone(),
            before: BTreeMap::from([("a.tex".into(), Some(before.as_bytes().to_vec()))]),
            candidate_before: BTreeMap::from([("a.tex".into(), Some(b"proposal\n".to_vec()))]),
            after: BTreeMap::from([("a.tex".into(), Some(before.as_bytes().to_vec()))]),
        };
        let legacy_journal_bytes = serde_json::to_vec(&old).unwrap().len();
        println!("Recovery storage: journal {journal_bytes} bytes versus legacy journal {legacy_journal_bytes} bytes for {} bytes of user content (excluding Git objects shared by both).", before.len());
        assert!(journal_bytes < 4096);
        assert!(legacy_journal_bytes > before.len() * 2);
        let git_dir = repo.path().to_path_buf();
        drop(repo);
        assert!(std::process::Command::new("git")
            .arg("--git-dir")
            .arg(git_dir)
            .args(["gc", "--prune=now"])
            .output()
            .unwrap()
            .status
            .success());
        load_session(&dir).unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("candidate/a.tex")).unwrap(),
            before
        );
    }

    #[test]
    fn unavailable_comment_handoff_stops_before_publishing_and_cancels_on_restart() {
        let (project, workspaces, session, dir) = fixture();
        let storage = workspaces.path().join("comments");
        fs::create_dir_all(&storage).unwrap();
        fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
        prepare_review(&dir, &session, &[("a.tex", true)], Some(&storage));
        let blocked = storage.with_extension("recovery");
        fs::write(&blocked, "unavailable directory").unwrap();
        assert!(apply_settlement_files(&dir).is_err());
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), "a original\n");
        assert_eq!(fs::read_to_string(dir.join("candidate/a.tex")).unwrap(), "approved\n");
        fs::remove_file(blocked).unwrap();
        load_session(&dir).unwrap();
        assert!(!dir.join(SETTLEMENT).exists());
        assert_eq!(fs::read_to_string(project.path().join("a.tex")).unwrap(), "a original\n");
    }

    #[test]
    fn interrupted_prepared_file_recovers_comment_identity_before_publication() {
        let (project, workspaces, session, dir) = fixture();
        let storage = workspaces.path().join("comments");
        fs::create_dir_all(&storage).unwrap();
        crate::comments::test_write(storage.join("human.json"), r#"{"version":1,"counter":1,"files":{"a.tex":[{"id":"H-1","from":0,"to":1,"line":1,"text":"Keep","resolved":false}]}}"#).unwrap();
        crate::comments::refresh_revisions(project.path(), &storage, &["a.tex".into()]).unwrap();
        fs::write(dir.join("candidate/a.tex"), "approved\n").unwrap();
        prepare_review(&dir, &session, &[("a.tex", true)], Some(&storage));
        let repo = repository(&dir).unwrap();
        let pending = load_settlement(&dir, &repo).unwrap();
        prepare_comments(&dir, &pending).unwrap();
        let target = project.path().join("a.tex");
        let interrupted = crate::project_files::replace_file_prepared(&target, b"approved\n", None, |temporary| {
            crate::comments::recovery::record_file(&storage, &pending.comment_recovery_id, "a.tex", Some(temporary))?;
            Err("simulated interruption before publication".into())
        });
        assert!(interrupted.is_err());
        assert_eq!(fs::read_to_string(&target).unwrap(), "a original\n");
        assert_eq!(load_session(&dir).unwrap().status, "settled");
        crate::comments::reconcile_paths(project.path(), &storage).unwrap();
        let saved: serde_json::Value = serde_json::from_slice(&crate::comments::test_read(storage.join("human.json")).unwrap()).unwrap();
        assert_eq!(saved["files"]["a.tex"][0]["text"], "Keep");
        assert_eq!(fs::read_to_string(target).unwrap(), "approved\n");
    }

    #[test]
    fn interrupted_rename_recovers_both_comment_groups_and_revisions() {
        let (project, _workspaces, session, dir) = fixture();
        let comments = TempDir::new().unwrap();
        for group in ["human", "agent"] {
            crate::comments::test_write(comments.path().join(format!("{group}.json")), serde_json::json!({"version":1,"counter":1,"files":{"a.tex":[{"id":"comment-1","number":1,"from":0,"to":1,"line":1,"text":"Keep feedback","resolved":true,"origin":if group == "agent" { serde_json::json!({"provider":"codex","sessionId":"test"}) } else { serde_json::Value::Null }}]}}).to_string()).unwrap();
        }
        crate::comments::refresh_revisions(project.path(), comments.path(), &["a.tex".into()])
            .unwrap();
        fs::rename(
            dir.join("candidate/a.tex"),
            dir.join("candidate/renamed.tex"),
        )
        .unwrap();
        crate::comments::prepare_path_changes(
            project.path(),
            comments.path(),
            &[crate::comments::CommentPathChange {
                old_path: "a.tex".into(),
                new_path: "renamed.tex".into(),
                folder: false,
            }],
        )
        .unwrap();
        prepare_review(
            &dir,
            &session,
            &[("renamed.tex", true)],
            Some(comments.path()),
        );
        apply_settlement_files(&dir).unwrap();
        // Metadata failure retains only the independent comment job.
        let human = crate::comments::test_read(comments.path().join("human.json")).unwrap();
        crate::comments::test_write(comments.path().join("human.json"), "invalid JSON").unwrap();
        let settled = load_session(&dir).unwrap();
        assert_eq!(settled.status, "settled");
        assert!(!dir.join(SETTLEMENT).exists());
        crate::comments::test_write(comments.path().join("human.json"), human).unwrap();
        crate::comments::recovery::recover(project.path(), comments.path()).unwrap();
        crate::comments::recover_path_changes(project.path(), comments.path()).unwrap();
        load_session(&dir).unwrap();
        for group in ["human", "agent"] {
            let saved: serde_json::Value = serde_json::from_slice(
                &crate::comments::test_read(comments.path().join(format!("{group}.json"))).unwrap(),
            )
            .unwrap();
            assert!(saved["files"]["a.tex"].is_null());
            assert_eq!(saved["files"]["renamed.tex"][0]["text"], "Keep feedback");
            assert_eq!(
                saved["revisions"]["renamed.tex"].as_array().unwrap().len(),
                1
            );
        }
        assert!(!dir.join(SETTLEMENT).exists());
    }

    #[test]
    fn rollback_objects_survive_gc_even_when_absent_from_all_draft_snapshots() {
        let (project, _workspaces, session, dir) = fixture();
        fs::write(project.path().join("a.tex"), "external before acceptance\n").unwrap();
        fs::write(dir.join("candidate/a.tex"), "approved resolution\n").unwrap();
        let records = changes(&dir).unwrap();
        let chosen = records.iter().find(|r| display_path(r) == "a.tex").unwrap();
        let decision = AgentWorkspaceDecision {
            change_id: chosen.id.clone(),
            accept: true,
            ..Default::default()
        };
        // An explicitly reviewed resolution can replace both divergent texts.
        prepare_settlement(
            &dir,
            &session,
            &records,
            &HashMap::from([(chosen.id.clone(), decision)]),
            &[PlannedOperation {
                remove_paths: vec![],
                write_path: Some("a.tex".into()),
                write_bytes: Some(b"approved resolution\n".to_vec()),
            }],
            None,
        )
        .unwrap();
        apply_settlement_files(&dir).unwrap();
        let repo = repository(&dir).unwrap();
        let git_dir = repo.path().to_path_buf();
        drop(repo);
        assert!(std::process::Command::new("git")
            .arg("--git-dir")
            .arg(git_dir)
            .args(["gc", "--prune=now"])
            .output()
            .unwrap()
            .status
            .success());
        rollback_settlement(&dir).unwrap();
        assert_eq!(
            fs::read_to_string(project.path().join("a.tex")).unwrap(),
            "external before acceptance\n"
        );
        assert_eq!(
            fs::read_to_string(dir.join("candidate/a.tex")).unwrap(),
            "approved resolution\n"
        );
        assert_eq!(
            load_session(&dir).unwrap().source_commit,
            session.source_commit
        );
    }

    #[test]
    fn validation_failure_persists_cancellation_until_newer_edits_are_resolved() {
        let (project, _workspaces, session, dir) = fixture();
        fs::write(dir.join("candidate/a.tex"), "proposal\n").unwrap();
        prepare_review(&dir, &session, &[("a.tex", true)], None);
        fs::write(project.path().join("a.tex"), "newer user edit\n").unwrap();
        assert!(apply_settlement_files(&dir)
            .unwrap_err()
            .contains("Project changed"));
        let repo = repository(&dir).unwrap();
        assert!(matches!(
            load_settlement(&dir, &repo).unwrap().direction,
            SettlementDirection::Rollback
        ));
        assert!(load_session(&dir).is_err());
        assert_eq!(
            fs::read_to_string(project.path().join("a.tex")).unwrap(),
            "newer user edit\n"
        );
        fs::write(project.path().join("a.tex"), "a original\n").unwrap();
        load_session(&dir).unwrap();
        assert_eq!(
            fs::read_to_string(project.path().join("a.tex")).unwrap(),
            "a original\n"
        );
        assert!(!dir.join(SETTLEMENT).exists());
        assert_eq!(changes(&dir).unwrap().len(), 1);
    }

}
