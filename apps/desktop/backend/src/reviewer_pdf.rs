use crate::private_files::{file_digest, file_identity, DigestKind};
use std::{
    fs,
    io::Read,
    path::{Component, Path},
};

pub(crate) fn relative_pdf(value: &str) -> Result<(), String> {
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
    let before = file_identity(&path).map_err(|e| format!("Cannot inspect PDF: {e}"))?;
    let mut file = fs::File::open(&path).map_err(|e| format!("Cannot read PDF: {e}"))?;
    let mut header = [0; 5];
    file.read_exact(&mut header)
        .map_err(|e| format!("Cannot read PDF header: {e}"))?;
    if &header != b"%PDF-" {
        return Err("Evidence source is not a PDF".into());
    }
    // Reuse verified source and clone hashes, while still checking the PDF header.
    let (stamp, digest) = file_digest(&path, DigestKind::Sha1)?;
    if stamp != before {
        return Err("The PDF changed while it was being verified".into());
    }
    Ok(digest)
}
