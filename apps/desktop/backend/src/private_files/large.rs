//! Shared identity and streaming I/O for private project files.
use sha1::{Digest, Sha1};
use sha2::Sha256;
use std::{
    collections::HashMap,
    fs::{self, File, Metadata},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};

// Consumers of the new limits and materializer land with History and draft coverage.
#[allow(dead_code)]
pub(crate) const DEFAULT_LARGE_FILE_LIMIT_BYTES: u64 = 8 * 1024 * 1024;
#[allow(dead_code)]
pub(crate) const DEFAULT_COPY_FALLBACK_BUDGET_BYTES: u64 = 250 * 1024 * 1024;
#[allow(dead_code)]
pub(crate) fn is_large_file(size_bytes: u64, limit_bytes: u64) -> bool {
    size_bytes > limit_bytes
}

const CHUNK: usize = 256 * 1024;
const SCAN_TRUST_NANOS: u128 = 2_000_000_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct FileIdentityStamp {
    dev: u64,
    ino: u64,
    size: u64,
    mtime_nanos: u128,
    ctime_sec: i64,
    ctime_nsec: i64,
    mode: u32,
}

impl FileIdentityStamp {
    fn from_metadata(meta: &Metadata) -> io::Result<Self> {
        if !meta.is_file() {
            return Err(io::Error::other(
                "Expected a regular file, not a link or directory",
            ));
        }
        #[cfg(unix)]
        let (dev, ino, ctime_sec, ctime_nsec, mode) = {
            use std::os::unix::fs::MetadataExt;
            (
                meta.dev(),
                meta.ino(),
                meta.ctime(),
                meta.ctime_nsec(),
                meta.mode(),
            )
        };
        #[cfg(not(unix))]
        let (dev, ino, ctime_sec, ctime_nsec, mode) =
            (0, 0, 0, 0, u32::from(meta.permissions().readonly()) << 8);
        let mtime_nanos = meta
            .modified()?
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        Ok(Self {
            dev,
            ino,
            size: meta.len(),
            mtime_nanos,
            ctime_sec,
            ctime_nsec,
            mode,
        })
    }

    fn trusted(self) -> bool {
        // Decide before reading. A racy scan never becomes trustworthy just by aging.
        cfg!(unix)
            && self.mtime_nanos != 0
            && self.mtime_nanos.saturating_add(SCAN_TRUST_NANOS)
                <= SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |d| d.as_nanos())
    }

    pub(crate) fn size(self) -> u64 {
        self.size
    }

    pub(crate) fn git_mode(self) -> u32 {
        if cfg!(unix) && self.mode & 0o111 != 0 {
            0o100755
        } else {
            0o100644
        }
    }

    fn verify(self, path: &Path, file: &File) -> io::Result<()> {
        if Self::from_metadata(&file.metadata()?)? != self || file_identity(path)? != self {
            return Err(io::Error::other("File changed during scan"));
        }
        Ok(())
    }
}

pub(crate) fn file_identity(path: &Path) -> io::Result<FileIdentityStamp> {
    FileIdentityStamp::from_metadata(&fs::symlink_metadata(path)?)
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) enum DigestKind {
    Sha1,
    Sha256,
}

// Draft inventory uses SHA-256 while review revisions require SHA-1.
// Bind both results to the same verified read and in-flight cache slot.
struct Digests {
    sha1: String,
    sha256: String,
}

fn stream(
    path: &Path,
    stamp: FileIdentityStamp,
    mut out: impl Write,
    mut sha1: Option<&mut Sha1>,
) -> io::Result<String> {
    let mut options = File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = options.open(path)?;
    stamp.verify(path, &file)?;
    #[cfg(test)]
    tests::record_read(path);
    let mut sha256 = Sha256::new();
    let mut buffer = vec![0; CHUNK];
    let mut remaining = stamp.size;
    while remaining > 0 {
        let len = remaining.min(CHUNK as u64) as usize;
        file.read_exact(&mut buffer[..len])?;
        let bytes = &buffer[..len];
        if let Some(hash) = &mut sha1 {
            hash.update(bytes);
        }
        sha256.update(bytes);
        out.write_all(bytes)?;
        remaining -= len as u64;
    }
    stamp.verify(path, &file)?;
    Ok(format!("{:x}", sha256.finalize()))
}

// One slot per path. OnceLock lets waiters share errors as well
// as digests, without retaining the map lock during I/O or waits.
type Slot = Arc<OnceLock<Result<Digests, String>>>;
type Cache = HashMap<PathBuf, (FileIdentityStamp, Slot)>;
static DIGESTS: LazyLock<Mutex<Cache>> = LazyLock::new(Mutex::default);

pub(crate) fn file_digest(
    path: &Path,
    kind: DigestKind,
) -> Result<(FileIdentityStamp, String), String> {
    let stamp =
        file_identity(path).map_err(|e| format!("Cannot inspect {}: {e}", path.display()))?;
    let key = path.canonicalize().map_err(|e| e.to_string())?;
    let slot = {
        let mut cache = DIGESTS.lock().map_err(|_| "Digest cache unavailable")?;
        if cache.len() >= 65536 && !cache.contains_key(&key) {
            cache.retain(|_, (_, slot)| slot.get().is_none());
        }
        let entry = cache
            .entry(key.clone())
            .or_insert_with(|| (stamp, Slot::default()));
        if entry.0 != stamp {
            *entry = (stamp, Slot::default());
        }
        entry.1.clone()
    };
    #[cfg(test)]
    tests::joined();
    let digest = slot
        .get_or_init(|| {
            let trusted = stamp.trusted();
            let mut sha1 = Sha1::new();
            let result = stream(path, stamp, io::sink(), Some(&mut sha1))
                .map(|sha256| Digests {
                    sha1: format!("{:x}", sha1.finalize()),
                    sha256,
                })
                .map_err(|e| format!("Cannot hash {}: {e}", path.display()));
            if !trusted || result.is_err() {
                let mut cache = DIGESTS.lock().map_err(|_| "Digest cache unavailable")?;
                if cache
                    .get(&key)
                    .is_some_and(|(_, current)| Arc::ptr_eq(current, &slot))
                {
                    cache.remove(&key);
                }
            }
            result
        })
        .as_ref()
        .map_err(String::clone)?;
    if file_identity(path).map_err(|e| e.to_string())? != stamp {
        return Err(format!("File changed during scan: {}", path.display()));
    }
    Ok((
        stamp,
        match kind {
            DigestKind::Sha1 => digest.sha1.clone(),
            DigestKind::Sha256 => digest.sha256.clone(),
        },
    ))
}

pub(crate) fn seed_clone_digest(
    source: &Path,
    before: FileIdentityStamp,
    dest: &Path,
    staged: FileIdentityStamp,
) {
    let (Ok(src), Ok(dst), Ok(after), Ok(clone)) = (
        source.canonicalize(),
        dest.canonicalize(),
        file_identity(source),
        file_identity(dest),
    ) else {
        return;
    };
    // Rename can update ctime. Check the staged inode and cache under the
    // published file's own full stamp, never under the source's identity.
    if before != after
        || !before.trusted()
        || !clone.trusted()
        || clone.dev != staged.dev
        || clone.ino != staged.ino
        || clone.size != before.size
        || clone.mtime_nanos != before.mtime_nanos
        || clone.mode != before.mode
    {
        return;
    }
    let Ok(mut cache) = DIGESTS.lock() else {
        return;
    };
    if let Some((stamp, slot)) = cache.get(&src) {
        if *stamp == before && matches!(slot.get(), Some(Ok(_))) {
            let slot = slot.clone();
            cache.insert(dst, (clone, slot));
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum MaterializedFile {
    Cloned { size: u64 },
    Copied { size: u64, sha256: String },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ClonePolicy {
    PreferClone,
    #[cfg(test)]
    ForceCopy,
}

#[cfg(unix)]
fn c_path(path: &Path) -> io::Result<std::ffi::CString> {
    use std::os::unix::ffi::OsStrExt;
    Ok(std::ffi::CString::new(path.as_os_str().as_bytes())?)
}

#[cfg(unix)]
fn check_space(parent: &Path, size: u64) -> io::Result<()> {
    let path = c_path(parent)?;
    let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: path is NUL-terminated and statvfs initializes stats on success.
    let stats = unsafe {
        if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error());
        }
        stats.assume_init()
    };
    let available = u128::from(stats.f_bavail) * u128::from(stats.f_frsize);
    if available < u128::from(size) + 1024 * 1024 {
        return Err(io::Error::other(
            "Insufficient disk space for the draft copy",
        ));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn try_clone(source: &Path, parent: &Path) -> io::Result<Option<tempfile::TempPath>> {
    let path = parent.join(format!(".clone-{}", uuid::Uuid::new_v4()));
    let src = c_path(source)?;
    let dst = c_path(&path)?;
    // SAFETY: both strings live through the call. clonefile creates the
    // destination exclusively. Only take cleanup ownership after success.
    if unsafe { libc::clonefile(src.as_ptr(), dst.as_ptr(), 0) } == 0 {
        return tempfile::TempPath::try_from_path(path).map(Some);
    }
    let error = io::Error::last_os_error();
    match error.raw_os_error() {
        Some(libc::EXDEV | libc::ENOTSUP | libc::EOPNOTSUPP) => Ok(None),
        _ => Err(error),
    }
}

#[cfg(test)]
thread_local! {
    pub(crate) static FORCE_COPY: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub(crate) fn materialize_isolated_file(
    source: &Path,
    dest: &Path,
    budget: &mut u64,
) -> io::Result<MaterializedFile> {
    #[cfg(test)]
    if FORCE_COPY.get() {
        return materialize(source, dest, budget, ClonePolicy::ForceCopy);
    }
    materialize(source, dest, budget, ClonePolicy::PreferClone)
}

fn materialize(
    source: &Path,
    dest: &Path,
    budget: &mut u64,
    policy: ClonePolicy,
) -> io::Result<MaterializedFile> {
    let metadata = fs::symlink_metadata(source)?;
    let stamp = FileIdentityStamp::from_metadata(&metadata)?;
    let size = stamp.size;
    let parent = dest
        .parent()
        .ok_or_else(|| io::Error::other("Missing draft directory"))?;
    fs::create_dir_all(parent)?;
    let parent = parent.canonicalize()?;
    #[cfg(target_os = "macos")]
    if policy == ClonePolicy::PreferClone {
        if let Some(tmp) = try_clone(source, &parent)? {
            let staged = file_identity(&tmp)?;
            if file_identity(source)? != stamp || staged.size != size || staged.mode != stamp.mode {
                return Err(io::Error::other("File changed while cloning"));
            }
            tmp.persist(dest).map_err(|e| e.error)?;
            seed_clone_digest(source, stamp, dest, staged);
            return Ok(MaterializedFile::Cloned { size });
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = policy;
    if size > *budget {
        return Err(io::Error::other(format!(
            "This volume does not support zero-copy clones. The project's large files exceed the draft copy limit ({size} bytes needed, {budget} remaining)."
        )));
    }
    #[cfg(unix)]
    check_space(&parent, size)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    let sha256 = stream(source, stamp, tmp.as_file_mut(), None)?;
    // Keep the same incremental staging semantics as clonefile.
    tmp.as_file().set_modified(metadata.modified()?)?;
    tmp.as_file().set_permissions(metadata.permissions())?;
    tmp.as_file().sync_all()?;
    tmp.into_temp_path().persist(dest).map_err(|e| e.error)?;
    *budget -= size;
    Ok(MaterializedFile::Copied { size, sha256 })
}

#[cfg(test)]
pub(crate) fn hash_reads(root: &Path) -> usize {
    tests::reads(root)
}

// st_blocks counts shared extents once per clone. Ask APFS which of those
// bytes are actually private to the file.
#[cfg(all(test, target_os = "macos"))]
pub(crate) fn private_size(path: &Path) -> u64 {
    let path = c_path(path).unwrap();
    let mut attributes = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: 0,
        dirattr: 0,
        fileattr: 0,
        forkattr: libc::ATTR_CMNEXT_PRIVATESIZE,
    };
    // getattrlist packs the 64-bit result after a 32-bit length field.
    let mut buffer = [0_u8; 12];
    // SAFETY: the C string, attribute list and fixed-size output live through the call.
    let rc = unsafe {
        libc::getattrlist(
            path.as_ptr(),
            std::ptr::addr_of_mut!(attributes).cast(),
            buffer.as_mut_ptr().cast(),
            buffer.len(),
            libc::FSOPT_ATTR_CMN_EXTENDED,
        )
    };
    assert_eq!(rc, 0, "{}", io::Error::last_os_error());
    assert_eq!(u32::from_ne_bytes(buffer[..4].try_into().unwrap()), 12);
    u64::from_ne_bytes(buffer[4..].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use std::time::Duration;

    static READS: LazyLock<Mutex<HashMap<PathBuf, usize>>> = LazyLock::new(Mutex::default);
    thread_local! {
        static JOIN: std::cell::Cell<Option<Arc<Barrier>>> = const { std::cell::Cell::new(None) };
    }

    pub(super) fn joined() {
        JOIN.with(|slot| {
            if let Some(barrier) = slot.take() {
                barrier.wait();
            }
        });
    }

    pub(super) fn record_read(path: &Path) {
        *READS.lock().unwrap().entry(path.to_owned()).or_default() += 1;
    }

    pub(super) fn reads(root: &Path) -> usize {
        READS
            .lock()
            .unwrap()
            .iter()
            .filter(|(path, _)| path.starts_with(root))
            .map(|(_, n)| *n)
            .sum()
    }

    fn stable_file(root: &Path) -> PathBuf {
        let path = root.join("source");
        fs::write(&path, b"original").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - Duration::from_secs(10))
            .unwrap();
        path
    }

    #[test]
    fn threshold_is_exclusive_and_copy_is_isolated_and_budgeted() {
        let limit = DEFAULT_LARGE_FILE_LIMIT_BYTES;
        assert!(!is_large_file(limit, limit));
        assert!(is_large_file(limit + 1, limit));
        assert!(is_large_file(2, 1));
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source");
        let dest = dir.path().join("nested/candidate");
        let bytes = vec![37; CHUNK * 2 + 7];
        fs::write(&source, &bytes).unwrap();
        let size = bytes.len() as u64;
        let mut budget = size;
        assert_eq!(
            materialize(&source, &dest, &mut budget, ClonePolicy::ForceCopy).unwrap(),
            MaterializedFile::Copied {
                size,
                sha256: format!("{:x}", Sha256::digest(&bytes))
            }
        );
        assert_eq!(budget, 0);
        assert_eq!(fs::read(&dest).unwrap(), bytes);
        fs::write(&dest, "keep").unwrap();
        assert_eq!(fs::read(&source).unwrap(), bytes);
        budget = DEFAULT_COPY_FALLBACK_BUDGET_BYTES;
        File::create(&source).unwrap().set_len(budget + 1).unwrap();
        let error = materialize(&source, &dest, &mut budget, ClonePolicy::ForceCopy).unwrap_err();
        assert!(error.to_string().contains("copy limit"));
        assert_eq!(budget, DEFAULT_COPY_FALLBACK_BUDGET_BYTES);
        assert_eq!(fs::read(dest).unwrap(), b"keep");
        assert_eq!(reads(dir.path()), 1);
    }

    #[cfg(unix)]
    #[test]
    fn links_are_rejected_and_failed_publication_cleans_up() {
        let dir = tempfile::tempdir().unwrap();
        let source = stable_file(dir.path());
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&source, &link).unwrap();
        let dest = dir.path().join("dest");
        let mut budget = 100;
        assert!(materialize_isolated_file(&link, &dest, &mut budget).is_err());
        assert!(file_digest(&link, DigestKind::Sha1).is_err());
        fs::create_dir(&dest).unwrap();
        assert!(materialize(&source, &dest, &mut budget, ClonePolicy::ForceCopy).is_err());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 3);
        assert_eq!(budget, 100);
        assert!(check_space(dir.path(), u64::MAX).is_err());
    }

    #[test]
    fn concurrent_racy_requests_share_only_the_inflight_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new");
        fs::write(&path, "new").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() + Duration::from_secs(60))
            .unwrap();
        let barrier = Arc::new(Barrier::new(8));
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    JOIN.with(|slot| slot.set(Some(barrier.clone())));
                    assert_eq!(
                        file_digest(&path, DigestKind::Sha256).unwrap().1,
                        format!("{:x}", Sha256::digest(b"new"))
                    );
                });
            }
        });
        assert_eq!(reads(dir.path()), 1);
        file_digest(&path, DigestKind::Sha256).unwrap();
        assert_eq!(reads(dir.path()), 2);
    }

    #[cfg(unix)]
    #[test]
    fn warm_digest_reads_nothing_and_replacement_invalidates() {
        let dir = tempfile::tempdir().unwrap();
        let path = stable_file(dir.path());
        let first = file_digest(&path, DigestKind::Sha1).unwrap();
        assert_eq!(file_digest(&path, DigestKind::Sha1).unwrap(), first);
        assert_eq!(
            file_digest(&path, DigestKind::Sha256).unwrap().1,
            format!("{:x}", Sha256::digest(b"original"))
        );
        assert_eq!(reads(dir.path()), 1);
        let replacement = dir.path().join("replacement");
        fs::write(&replacement, "replaced").unwrap();
        File::options()
            .write(true)
            .open(&replacement)
            .unwrap()
            .set_modified(fs::metadata(&path).unwrap().modified().unwrap())
            .unwrap();
        fs::rename(replacement, &path).unwrap();
        assert_ne!(file_digest(&path, DigestKind::Sha1).unwrap().1, first.1);
        assert_eq!(reads(dir.path()), 2);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn three_isolated_clones_share_one_verified_source_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let source = stable_file(dir.path());
        fs::set_permissions(&source, fs::Permissions::from_mode(0o755)).unwrap();
        let digest = file_digest(&source, DigestKind::Sha256).unwrap().1;
        let mut budget = 0;
        for i in 0..3 {
            let dest = dir.path().join(format!("draft-{i}/candidate"));
            assert_eq!(
                materialize_isolated_file(&source, &dest, &mut budget).unwrap(),
                MaterializedFile::Cloned { size: 8 }
            );
            let (stamp, value) = file_digest(&dest, DigestKind::Sha256).unwrap();
            assert_eq!(stamp.git_mode(), 0o100755);
            assert_eq!(value, digest);
            fs::write(&dest, "edited").unwrap();
            assert_eq!(fs::read(&source).unwrap(), b"original");
        }
        assert_eq!(reads(dir.path()), 1);
    }
}
