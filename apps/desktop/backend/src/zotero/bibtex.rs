//! Brace- and quote-aware BibTeX parser and non-destructive merger.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ZoteroDuplicateBehavior {
    #[default]
    Skip,
    Update,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BibSegment {
    Raw(String),
    Entry {
        entry_type: String,
        citekey: String,
        key_lower: String,
        raw: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncomingBibEntry {
    pub item_uid: String,
    pub citekey: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BibMergeResult {
    pub merged_bibtex: String,
    pub added_keys: Vec<String>,
    pub updated_keys: Vec<String>,
    pub unchanged_count: usize,
    pub key_map: HashMap<String, String>,
}

/// Generate a safe `.bib` filename from any human label (including non-ASCII).
/// Never produces `".bib"` or an empty stem.
pub fn safe_bib_filename(name: &str) -> String {
    let trimmed = name.trim();
    let without_ext = trimmed
        .strip_suffix(".bib")
        .or_else(|| trimmed.strip_suffix(".BIB"))
        .unwrap_or(trimmed);

    let mut slug = String::new();
    let mut prev_hyphen = false;
    for ch in without_ext.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            slug.push(ch.to_ascii_lowercase());
            prev_hyphen = false;
        } else if (ch == '-' || ch.is_whitespace()) && !slug.is_empty() && !prev_hyphen {
            slug.push('-');
            prev_hyphen = true;
        }
    }
    let stem = slug.trim_matches(['-', '_', '.']);
    if stem.is_empty() {
        "references.bib".to_string()
    } else {
        format!("{stem}.bib")
    }
}

/// Parse BibTeX text into an ordered stream of raw text and bibliographic entry segments.
/// Concatenating all segment raw strings reproduces `input` byte-for-byte.
pub fn parse_bibtex_segments(input: &str) -> Vec<BibSegment> {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let mut segments = Vec::new();
    let mut cursor = 0usize;
    let mut raw_start = 0usize;

    while cursor < len {
        match bytes[cursor] {
            // Top-level `%` comments extend to end of line and must not start an entry.
            b'%' => {
                cursor += 1;
                while cursor < len && bytes[cursor] != b'\n' {
                    cursor += 1;
                }
            }
            b'@' => {
                if let Some((end, segment)) = try_parse_at_construct(input, cursor) {
                    if cursor > raw_start {
                        push_raw(&mut segments, &input[raw_start..cursor]);
                    }
                    match segment {
                        BibSegment::Raw(raw) => push_raw(&mut segments, &raw),
                        entry @ BibSegment::Entry { .. } => segments.push(entry),
                    }
                    cursor = end;
                    raw_start = end;
                } else {
                    cursor += 1;
                }
            }
            _ => {
                cursor += 1;
            }
        }
    }

    if raw_start < len {
        push_raw(&mut segments, &input[raw_start..len]);
    }

    segments
}

fn push_raw(segments: &mut Vec<BibSegment>, text: &str) {
    if text.is_empty() {
        return;
    }
    if let Some(BibSegment::Raw(existing)) = segments.last_mut() {
        existing.push_str(text);
    } else {
        segments.push(BibSegment::Raw(text.to_string()));
    }
}

fn is_entry_type_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn try_parse_at_construct(input: &str, start: usize) -> Option<(usize, BibSegment)> {
    let bytes = input.as_bytes();
    let len = bytes.len();
    if start >= len || bytes[start] != b'@' {
        return None;
    }

    let type_start = start + 1;
    let mut pos = type_start;
    while pos < len && is_entry_type_byte(bytes[pos]) {
        pos += 1;
    }
    if pos == type_start {
        return None;
    }
    let entry_type = &input[type_start..pos];

    // Skip optional whitespace between `@type` and opening delimiter.
    while pos < len && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    if pos >= len {
        return None;
    }

    let opener = bytes[pos];
    if opener != b'{' && opener != b'(' {
        return None;
    }

    let end = find_matching_delimiter(input, pos, opener)?;
    let slice = &input[start..end];

    let type_lower = entry_type.to_ascii_lowercase();
    if matches!(type_lower.as_str(), "preamble" | "string" | "comment") {
        return Some((end, BibSegment::Raw(slice.to_string())));
    }

    let inner = &input[pos + 1..end - 1];
    let citekey = extract_key_from_inner(inner);
    if let Some(key) = citekey {
        Some((
            end,
            BibSegment::Entry {
                entry_type: entry_type.to_string(),
                key_lower: key.to_ascii_lowercase(),
                citekey: key,
                raw: slice.to_string(),
            },
        ))
    } else {
        Some((end, BibSegment::Raw(slice.to_string())))
    }
}

fn find_matching_delimiter(input: &str, opener_pos: usize, opener: u8) -> Option<usize> {
    let bytes = input.as_bytes();
    let len = bytes.len();
    let base_depth: usize = if opener == b'{' { 1 } else { 0 };
    let mut brace_depth = base_depth;
    let mut in_quotes = false;
    let mut pos = opener_pos + 1;

    while pos < len {
        let b = bytes[pos];
        if b == b'\\' {
            // Consume escape sequence (`\"`, `\{`, `\}`, `\\`, etc.) on UTF-8 char boundary.
            pos += 1;
            if pos < len {
                let ch_len = input[pos..].chars().next().map_or(1, char::len_utf8);
                pos += ch_len;
            }
            continue;
        }

        match b {
            b'{' => {
                brace_depth += 1;
            }
            b'}' => {
                if brace_depth > 0 {
                    brace_depth -= 1;
                    if opener == b'{' && brace_depth == 0 {
                        return Some(pos + 1);
                    }
                }
            }
            b'"' => {
                // Only treat `"` as a BibTeX string delimiter at base field depth;
                // quotes nested inside `{...}` (e.g. `{\"o}`) are literal accents.
                if brace_depth == base_depth {
                    in_quotes = !in_quotes;
                }
            }
            b')' if opener == b'(' && brace_depth == 0 && !in_quotes => {
                return Some(pos + 1);
            }
            _ => {}
        }
        pos += 1;
    }

    None
}

fn extract_key_from_inner(inner: &str) -> Option<String> {
    let comma = inner.find(',')?;
    let raw_key = inner[..comma].trim();
    if raw_key.is_empty()
        || raw_key
            .chars()
            .any(|ch| ch.is_whitespace() || matches!(ch, '{' | '}' | '(' | ')' | '@' | '='))
    {
        return None;
    }
    Some(raw_key.to_string())
}

/// Extract the first bibliographic entry's citekey from a BibTeX string.
pub fn extract_first_citekey(bibtex: &str) -> Option<String> {
    for segment in parse_bibtex_segments(bibtex) {
        if let BibSegment::Entry { citekey, .. } = segment {
            return Some(citekey);
        }
    }
    None
}

/// Parse a BibTeX export into a map of lowercased citekey -> trimmed entry string.
pub fn parse_entries_by_lower_key(bibtex: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for segment in parse_bibtex_segments(bibtex) {
        if let BibSegment::Entry { key_lower, raw, .. } = segment {
            map.entry(key_lower).or_insert_with(|| raw.trim().to_string());
        }
    }
    map
}

/// Rewrite the citekey of the first bibliographic entry in `bibtex` to `new_key`.
/// Preserves entry type, delimiters, and all field formatting verbatim.
pub fn rewrite_entry_citekey(bibtex: &str, new_key: &str) -> String {
    let trimmed_key = new_key.trim();
    if trimmed_key.is_empty() {
        return bibtex.trim().to_string();
    }
    let mut segments = parse_bibtex_segments(bibtex);
    for segment in &mut segments {
        if let BibSegment::Entry { raw, .. } = segment {
            if let Some(rewritten) = replace_key_in_entry_raw(raw, trimmed_key) {
                return rewritten.trim().to_string();
            }
            return raw.trim().to_string();
        }
    }
    bibtex.trim().to_string()
}

fn replace_key_in_entry_raw(raw: &str, new_key: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut pos = 1usize; // skip '@'
    while pos < bytes.len() && is_entry_type_byte(bytes[pos]) {
        pos += 1;
    }
    while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
        pos += 1;
    }
    if pos >= bytes.len() || (bytes[pos] != b'{' && bytes[pos] != b'(') {
        return None;
    }
    let key_region_start = pos + 1;
    let comma_offset = raw[key_region_start..].find(',')?;
    let comma_pos = key_region_start + comma_offset;
    let mut out = String::with_capacity(raw.len() + new_key.len());
    out.push_str(&raw[..key_region_start]);
    out.push_str(new_key);
    out.push_str(&raw[comma_pos..]);
    Some(out)
}

/// Normalize an incoming entry: ensure its BibTeX string has a single clean entry
/// matching `citekey`, and resolve duplicate citekeys across distinct Zotero items
/// without silently overwriting or dropping any entry.
pub fn merge_bibtex(
    existing_content: &str,
    incoming: &[IncomingBibEntry],
    prev_item_key_map: &HashMap<String, String>,
    duplicate_behavior: ZoteroDuplicateBehavior,
) -> BibMergeResult {
    let mut segments = parse_bibtex_segments(existing_content);
    let mut key_map = prev_item_key_map.clone();

    // Collect keys already present in the file and owned by *other* Zotero items,
    // so merging a new item with a colliding citekey disambiguates instead of overwriting.
    let mut existing_keys_in_file: HashSet<String> = segments
        .iter()
        .filter_map(|seg| match seg {
            BibSegment::Entry { key_lower, .. } => Some(key_lower.clone()),
            BibSegment::Raw(_) => None,
        })
        .collect();

    let mut owner_by_key_lower: HashMap<String, String> = HashMap::new();
    for (uid, citekey) in prev_item_key_map {
        let lower = citekey.to_ascii_lowercase();
        if existing_keys_in_file.contains(&lower) {
            owner_by_key_lower
                .entry(lower)
                .or_insert_with(|| uid.clone());
        }
    }

    let mut claimed_in_batch: HashSet<String> = HashSet::new();
    let mut added_keys = Vec::new();
    let mut updated_keys = Vec::new();
    let mut unchanged_count = 0usize;
    let mut to_append: Vec<String> = Vec::new();

    for item in incoming {
        let trimmed_bib = item.bibtex.trim();
        if trimmed_bib.is_empty() {
            continue;
        }

        let extracted = extract_first_citekey(trimmed_bib);
        let base_key = if !item.citekey.trim().is_empty() {
            item.citekey.trim().to_string()
        } else if let Some(found) = extracted {
            found
        } else {
            continue;
        };

        let final_key = disambiguate_citekey(
            &base_key,
            &item.item_uid,
            &claimed_in_batch,
            &owner_by_key_lower,
            &existing_keys_in_file,
        );
        let final_key_lower = final_key.to_ascii_lowercase();

        let prev_key_lower = prev_item_key_map
            .get(&item.item_uid)
            .map(|k| k.to_ascii_lowercase());

        let cur_idx = find_entry_index(&segments, &final_key_lower);
        let prev_idx = prev_key_lower
            .as_deref()
            .filter(|prev| *prev != final_key_lower)
            .filter(|prev| owner_by_key_lower.get(*prev) == Some(&item.item_uid))
            .and_then(|prev| find_entry_index(&segments, prev));

        let target_idx = cur_idx.or(prev_idx);

        if duplicate_behavior == ZoteroDuplicateBehavior::Skip {
            if let Some(BibSegment::Entry {
                citekey, key_lower, ..
            }) = target_idx.map(|idx| &segments[idx])
            {
                // Only claim the key that actually remains in the file.
                unchanged_count += 1;
                claimed_in_batch.insert(key_lower.clone());
                existing_keys_in_file.insert(key_lower.clone());
                owner_by_key_lower.insert(key_lower.clone(), item.item_uid.clone());
                key_map.insert(item.item_uid.clone(), citekey.clone());
                continue;
            }
        }

        claimed_in_batch.insert(final_key_lower.clone());
        let final_bib = rewrite_entry_citekey(trimmed_bib, &final_key);
        if let Some(idx) = target_idx {
            if let BibSegment::Entry {
                citekey,
                key_lower,
                raw,
                ..
            } = &mut segments[idx]
            {
                if raw.trim() == final_bib.trim() {
                    unchanged_count += 1;
                } else {
                    *citekey = final_key.clone();
                    *key_lower = final_key_lower.clone();
                    *raw = final_bib;
                    updated_keys.push(final_key.clone());
                }
            }
        } else {
            to_append.push(final_bib);
            added_keys.push(final_key.clone());
        }

        if let Some(prev) = prev_key_lower.as_deref() {
            if prev != final_key_lower {
                if owner_by_key_lower.get(prev) == Some(&item.item_uid) {
                    owner_by_key_lower.remove(prev);
                }
                if find_entry_index(&segments, prev).is_none() {
                    existing_keys_in_file.remove(prev);
                }
            }
        }
        existing_keys_in_file.insert(final_key_lower.clone());
        owner_by_key_lower.insert(final_key_lower, item.item_uid.clone());
        key_map.insert(item.item_uid.clone(), final_key);
    }

    let mut out = String::with_capacity(existing_content.len() + to_append.len() * 256);
    for seg in &segments {
        match seg {
            BibSegment::Raw(raw) => out.push_str(raw),
            BibSegment::Entry { raw, .. } => out.push_str(raw),
        }
    }

    if !to_append.is_empty() {
        let joined = to_append.join("\n\n");
        if out.is_empty() {
            out.push_str(&joined);
            out.push('\n');
        } else if out.trim().is_empty() {
            // Preserve leading blank space only if non-empty comments existed;
            // whitespace-only file gets clean start.
            out.clear();
            out.push_str(&joined);
            out.push('\n');
        } else {
            if out.ends_with("\n\n") {
                // Already separated by a blank line.
            } else if out.ends_with('\n') {
                out.push('\n');
            } else {
                out.push_str("\n\n");
            }
            out.push_str(&joined);
            out.push('\n');
        }
    }

    BibMergeResult {
        merged_bibtex: out,
        added_keys,
        updated_keys,
        unchanged_count,
        key_map,
    }
}

fn find_entry_index(segments: &[BibSegment], target_lower: &str) -> Option<usize> {
    segments.iter().position(|seg| match seg {
        BibSegment::Entry { key_lower, .. } => key_lower == target_lower,
        BibSegment::Raw(_) => false,
    })
}

fn disambiguate_citekey(
    base_key: &str,
    item_uid: &str,
    claimed_in_batch: &HashSet<String>,
    owner_by_key_lower: &HashMap<String, String>,
    existing_keys_in_file: &HashSet<String>,
) -> String {
    let is_available = |candidate: &str, allow_unowned_existing: bool| {
        let lower = candidate.to_ascii_lowercase();
        if claimed_in_batch.contains(&lower) {
            return false;
        }
        match owner_by_key_lower.get(&lower) {
            Some(owner) => owner == item_uid,
            None => allow_unowned_existing || !existing_keys_in_file.contains(&lower),
        }
    };

    if is_available(base_key, true) {
        return base_key.to_string();
    }

    let mut suffix = 2usize;
    loop {
        let candidate = format!("{base_key}-{suffix}");
        if is_available(&candidate, false) {
            return candidate;
        }
        suffix += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_bib_filename_handles_ascii_and_non_ascii() {
        assert_eq!(safe_bib_filename("My Library"), "my-library.bib");
        assert_eq!(safe_bib_filename("ICLR 2026!"), "iclr-2026.bib");
        assert_eq!(safe_bib_filename("references.bib"), "references.bib");
        assert_eq!(safe_bib_filename("论文"), "references.bib");
        assert_eq!(safe_bib_filename("综述 (2026)"), "2026.bib");
        assert_eq!(safe_bib_filename("   "), "references.bib");
        assert_eq!(safe_bib_filename("..."), "references.bib");
    }

    #[test]
    fn parser_preserves_comments_preamble_string_and_nested_at_verbatim() {
        let input = "\
% Leading bibliography comment
% @article{commented_out, title = {Should not be parsed}}

@preamble{\"\\newcommand{\\noopsort}[1]{}\"}
@string{ICML = {International Conference on Machine Learning}}
@comment{Internal note with @symbol inside}

@article{smith2024,
  author = {Schr{\\\"o}der, Alice and Smith, Bob},
  title = {Email alice@uni.edu and {AT@T} 100% accuracy},
  note = \"Quoted \\\"inner\\\" {with @ and (parens)}\",
  year = {2024}
}

@inproceedings(doe2025,
  title = \"Paren-delimited (2025) entry\",
  booktitle = ICML
)
";
        let segments = parse_bibtex_segments(input);
        let reconstructed: String = segments
            .iter()
            .map(|s| match s {
                BibSegment::Raw(r) | BibSegment::Entry { raw: r, .. } => r.as_str(),
            })
            .collect();
        assert_eq!(reconstructed, input);

        let keys: Vec<&str> = segments
            .iter()
            .filter_map(|s| match s {
                BibSegment::Entry { citekey, .. } => Some(citekey.as_str()),
                BibSegment::Raw(_) => None,
            })
            .collect();
        assert_eq!(keys, vec!["smith2024", "doe2025"]);
    }

    #[test]
    fn merge_preserves_manual_entries_updates_renamed_key_and_disambiguates_duplicates() {
        let existing = "\
% Custom header comment
@preamble{\"\\noop{}\"}
@string{NEURIPS = {NeurIPS}}

@article{manual2020,
  author = {Manual Author},
  title = {Handwritten Reference},
  note = {contact@lab.org}
}

@article{oldKey2023,
  author = {Old Author},
  title = {Old Title}
}
";

        let mut prev_map = HashMap::new();
        prev_map.insert("user:ITEM1".to_string(), "oldKey2023".to_string());

        let incoming = vec![
            IncomingBibEntry {
                item_uid: "user:ITEM1".to_string(),
                citekey: "renamedKey2023".to_string(),
                bibtex: "@article{oldKey2023,\n  author = {Old Author},\n  title = {Updated Title}\n}".to_string(),
            },
            IncomingBibEntry {
                item_uid: "user:ITEM2".to_string(),
                citekey: "dup2024".to_string(),
                bibtex: "@article{dup2024,\n  title = {First Paper}\n}".to_string(),
            },
            IncomingBibEntry {
                item_uid: "user:ITEM3".to_string(),
                citekey: "dup2024".to_string(),
                bibtex: "@article{dup2024,\n  title = {Second Paper}\n}".to_string(),
            },
        ];

        let merged = merge_bibtex(
            existing,
            &incoming,
            &prev_map,
            ZoteroDuplicateBehavior::Update,
        );
        assert_eq!(merged.updated_keys, vec!["renamedKey2023"]);
        assert_eq!(merged.added_keys, vec!["dup2024", "dup2024-2"]);
        assert_eq!(merged.unchanged_count, 0);
        assert_eq!(
            merged.key_map.get("user:ITEM1").map(String::as_str),
            Some("renamedKey2023")
        );
        assert_eq!(
            merged.key_map.get("user:ITEM2").map(String::as_str),
            Some("dup2024")
        );
        assert_eq!(
            merged.key_map.get("user:ITEM3").map(String::as_str),
            Some("dup2024-2")
        );

        assert!(merged.merged_bibtex.contains("% Custom header comment"));
        assert!(merged.merged_bibtex.contains("@preamble{\"\\noop{}\"}"));
        assert!(merged.merged_bibtex.contains("@string{NEURIPS = {NeurIPS}}"));
        assert!(merged.merged_bibtex.contains("@article{manual2020,"));
        assert!(merged.merged_bibtex.contains("@article{renamedKey2023,"));
        assert!(!merged.merged_bibtex.contains("@article{oldKey2023,"));
        assert!(merged.merged_bibtex.contains("Updated Title"));
        assert!(!merged.merged_bibtex.contains("Old Title"));
        assert!(merged.merged_bibtex.contains("@article{dup2024,"));
        assert!(merged.merged_bibtex.contains("First Paper"));
        assert!(merged.merged_bibtex.contains("@article{dup2024-2,"));
        assert!(merged.merged_bibtex.contains("Second Paper"));
    }

    #[test]
    fn skip_keeps_manual_fields_and_claims_only_the_preserved_key() {
        let existing = "% notes\n@article{OldKey, title = {Hand edited}}\n";
        let prev_map = HashMap::from([("user:A".to_string(), "oldkey".to_string())]);
        let incoming = [
            ("user:A", "newKey"),
            ("user:B", "oldkey"),
            ("user:C", "newKey"),
        ]
        .map(|(uid, key)| IncomingBibEntry {
            item_uid: uid.to_string(),
            citekey: key.to_string(),
            bibtex: format!("@article{{{key}, title = {{{uid}}}}}"),
        });

        let merged = merge_bibtex(
            existing,
            &incoming,
            &prev_map,
            ZoteroDuplicateBehavior::Skip,
        );
        assert_eq!(merged.unchanged_count, 1);
        assert!(merged.updated_keys.is_empty());
        assert_eq!(merged.added_keys, ["oldkey-2", "newKey"]);
        assert_eq!(merged.key_map["user:A"], "OldKey");
        assert_eq!(merged.key_map["user:B"], "oldkey-2");
        assert_eq!(merged.key_map["user:C"], "newKey");
        assert_eq!(
            merged.merged_bibtex,
            format!("{existing}\n@article{{oldkey-2, title = {{user:B}}}}\n\n@article{{newKey, title = {{user:C}}}}\n")
        );
    }

    #[test]
    fn both_modes_disambiguate_a_key_owned_by_another_item() {
        let existing = "@article{Smith, title={Original}}\n";
        let prev_map = HashMap::from([("user:A".to_string(), "Smith".to_string())]);
        let incoming = [IncomingBibEntry {
            item_uid: "user:B".to_string(),
            citekey: "smith".to_string(),
            bibtex: "@article{smith, title={Another}}".to_string(),
        }];
        for behavior in [
            ZoteroDuplicateBehavior::Skip,
            ZoteroDuplicateBehavior::Update,
        ] {
            let merged = merge_bibtex(existing, &incoming, &prev_map, behavior);
            assert_eq!(merged.added_keys, ["smith-2"]);
            assert_eq!(merged.key_map["user:B"], "smith-2");
            assert!(merged.merged_bibtex.starts_with(existing));
            assert!(merged
                .merged_bibtex
                .contains("@article{smith-2, title={Another}}"));
        }
    }

    #[test]
    fn merge_matches_case_insensitively_and_counts_unchanged() {
        let existing = "@article{Smith2024,\n  title = {Exact}\n}\n";
        let incoming = vec![IncomingBibEntry {
            item_uid: "user:A".to_string(),
            citekey: "Smith2024".to_string(),
            bibtex: "@article{Smith2024,\n  title = {Exact}\n}".to_string(),
        }];
        let merged = merge_bibtex(
            existing,
            &incoming,
            &HashMap::new(),
            ZoteroDuplicateBehavior::Update,
        );
        assert_eq!(merged.unchanged_count, 1);
        assert!(merged.added_keys.is_empty());
        assert!(merged.updated_keys.is_empty());
        assert_eq!(merged.merged_bibtex, existing);

        // Case-insensitive update
        let incoming2 = vec![IncomingBibEntry {
            item_uid: "user:A".to_string(),
            citekey: "smith2024".to_string(),
            bibtex: "@article{smith2024,\n  title = {Revised}\n}".to_string(),
        }];
        let skipped = merge_bibtex(
            existing,
            &incoming2,
            &HashMap::new(),
            ZoteroDuplicateBehavior::Skip,
        );
        assert_eq!(skipped.merged_bibtex, existing);
        assert_eq!(skipped.key_map["user:A"], "Smith2024");
        assert_eq!(skipped.unchanged_count, 1);

        let merged2 = merge_bibtex(
            existing,
            &incoming2,
            &HashMap::new(),
            ZoteroDuplicateBehavior::Update,
        );
        assert_eq!(merged2.updated_keys, vec!["smith2024"]);
        assert!(merged2.merged_bibtex.contains("Revised"));
        assert!(!merged2.merged_bibtex.contains("Exact"));
    }

    #[test]
    fn merge_frees_renamed_key_for_reuse_in_same_batch() {
        let existing = "@article{smith2024,\n  title = {Paper A}\n}\n";
        let mut prev_map = HashMap::new();
        prev_map.insert("user:A".to_string(), "smith2024".to_string());

        let incoming = vec![
            IncomingBibEntry {
                item_uid: "user:A".to_string(),
                citekey: "smith2024a".to_string(),
                bibtex: "@article{smith2024a,\n  title = {Paper A}\n}".to_string(),
            },
            IncomingBibEntry {
                item_uid: "user:B".to_string(),
                citekey: "smith2024".to_string(),
                bibtex: "@article{smith2024,\n  title = {Paper B}\n}".to_string(),
            },
        ];

        let merged = merge_bibtex(
            existing,
            &incoming,
            &prev_map,
            ZoteroDuplicateBehavior::Update,
        );
        assert_eq!(merged.updated_keys, vec!["smith2024a"]);
        assert_eq!(merged.added_keys, vec!["smith2024"]);
        assert_eq!(
            merged.key_map.get("user:A").map(String::as_str),
            Some("smith2024a")
        );
        assert_eq!(
            merged.key_map.get("user:B").map(String::as_str),
            Some("smith2024")
        );
        assert!(merged.merged_bibtex.contains("@article{smith2024a,"));
        assert!(merged.merged_bibtex.contains("@article{smith2024,"));
        assert!(!merged.merged_bibtex.contains("smith2024-2"));
    }
}
