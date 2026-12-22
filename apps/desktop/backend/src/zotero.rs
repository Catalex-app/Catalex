//! Unified read-only Zotero engine supporting Zotero Local API (primary),
//! optional Better BibTeX JSON-RPC enhancement, and Zotero Web API v3 fallback.

pub mod bibtex;
pub use bibtex::ZoteroDuplicateBehavior;

use crate::host::ServiceContext;
use crate::project_storage::{resolve_project_storage, ProjectRole};
use crate::workspace_mcp::{tool_result, ToolCall, ToolDef, ToolFuture};
use bibtex::{
    extract_first_citekey, merge_bibtex, parse_entries_by_lower_key, rewrite_entry_citekey,
    safe_bib_filename, IncomingBibEntry,
};
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use reqwest::StatusCode;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tempfile::NamedTempFile;

const DEFAULT_LOCAL_PORT: u16 = 23119;
const DEFAULT_LOCAL_API_BASE: &str = "http://127.0.0.1:23119/api";
const DEFAULT_BBT_RPC_URL: &str = "http://127.0.0.1:23119/better-bibtex/json-rpc";
const DEFAULT_WEB_API_BASE: &str = "https://api.zotero.org";

const GLOBAL_CONFIG_FILE: &str = "zotero.json";
const PROJECT_CONFIG_FILE: &str = "zotero-project.json";

const PROBE_CONNECT_TIMEOUT: Duration = Duration::from_millis(1_000);
const PROBE_REQUEST_TIMEOUT: Duration = Duration::from_millis(1_500);
const BBT_PROBE_TIMEOUT: Duration = Duration::from_millis(600);
const BBT_CACHE_TTL: Duration = Duration::from_secs(30);
const API_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const API_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_RETRY_ATTEMPTS: usize = 3;
const MAX_RETRY_WAIT: Duration = Duration::from_secs(5);
const PAGE_LIMIT: usize = 100;
const MAX_PAGES: usize = 500;
const DEFAULT_SEARCH_LIMIT: usize = 25;
const MAX_SEARCH_LIMIT: usize = 100;
const FULLTEXT_MAX_CHARS: usize = 12_000;

// ─── Public Data Model ───

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ZoteroLocalStatus {
    Available,
    NotRunning,
    LocalApiDisabled,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ZoteroTransport {
    Local,
    Web,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroAgentToolInfo {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroStatus {
    pub extension_enabled: bool,
    pub connected: bool,
    pub active_transport: ZoteroTransport,
    pub local_available: bool,
    pub local_status: ZoteroLocalStatus,
    pub bbt_available: bool,
    pub web_configured: bool,
    pub web_username: Option<String>,
    pub web_user_id: Option<String>,
    pub local_enabled: bool,
    pub bbt_enabled: bool,
    pub web_enabled: bool,
    pub local_port: u16,
    pub local_endpoint: String,
    pub bbt_endpoint: String,
    pub web_endpoint: String,
    pub mcp_enabled: bool,
    pub available_tools: Vec<ZoteroAgentToolInfo>,
    pub enabled_tools: Vec<String>,
}

impl ZoteroStatus {
    fn connection_error(&self, local_only: bool) -> &'static str {
        if !self.local_enabled {
            return if local_only {
                "Zotero Local API is disabled in Catalex settings."
            } else if self.web_enabled {
                "Zotero Web API key required. Save a Web API key or enable Local API in Catalex settings."
            } else {
                "All Zotero connectors are disabled in Catalex settings."
            };
        }
        match (self.local_status, self.web_enabled && !local_only) {
            (ZoteroLocalStatus::LocalApiDisabled, false) =>
                "Zotero Local API is disabled. Enable it in Zotero Settings -> Advanced.",
            (ZoteroLocalStatus::LocalApiDisabled, true) =>
                "Zotero Local API is disabled (enable it in Zotero Settings -> Advanced) and no Web API key is configured.",
            (_, false) => "Zotero is not connected. Is Zotero Desktop open?",
            (_, true) =>
                "Zotero is not connected. Is Zotero Desktop open? Start Zotero Desktop or save a Web API key.",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroConnectorSettingsPatch {
    pub extension_enabled: Option<bool>,
    pub local_enabled: Option<bool>,
    pub bbt_enabled: Option<bool>,
    pub web_enabled: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub local_port: Option<Option<u16>>,
    pub mcp_enabled: Option<bool>,
    pub enabled_tools: Option<Vec<String>>,
    pub tool_toggle: Option<ZoteroToolToggle>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZoteroToolToggle {
    pub name: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ZoteroLibraryKind {
    User,
    Group,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroLibrary {
    pub id: String,
    pub kind: ZoteroLibraryKind,
    pub name: String,
    pub group_id: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroCollection {
    pub key: String,
    pub library_id: String,
    pub name: String,
    pub parent_key: Option<String>,
    pub item_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroTag {
    pub tag: String,
    pub library_id: String,
    pub item_count: Option<u32>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ZoteroScopeMode {
    #[default]
    All,
    Custom,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroScopedCollection {
    pub library_id: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroProjectScope {
    #[serde(default)]
    pub mode: ZoteroScopeMode,
    #[serde(default)]
    pub libraries: Vec<String>,
    #[serde(default)]
    pub collections: Vec<ZoteroScopedCollection>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroProjectConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub scope: ZoteroProjectScope,
    #[serde(default)]
    pub target_bib_path: Option<String>,
    #[serde(default)]
    pub duplicate_behavior: ZoteroDuplicateBehavior,
    #[serde(default)]
    pub last_synced_at: Option<String>,
    #[serde(default)]
    pub item_key_map: HashMap<String, String>,
}

fn deserialize_optional_nullable<'de, T, D>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Some(Option::<T>::deserialize(deserializer)?))
}

// Omitted expectations preserve older clients. Explicit null means the value
// must still be unset, in particular on the first sync.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroSyncRevision {
    last_synced_at: Option<String>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    expected_last_synced_at: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    expected_target_bib_path: Option<Option<String>>,
}

impl From<Option<String>> for ZoteroSyncRevision {
    fn from(last_synced_at: Option<String>) -> Self {
        Self { last_synced_at, ..Self::default() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroProjectConfigPatch {
    pub enabled: Option<bool>,
    pub scope: Option<ZoteroProjectScope>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub target_bib_path: Option<Option<String>>,
    pub duplicate_behavior: Option<ZoteroDuplicateBehavior>,
    #[serde(default, deserialize_with = "deserialize_optional_nullable")]
    pub last_synced_at: Option<Option<String>>,
    pub item_key_map: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroBrowseRequest {
    pub project_root: Option<String>,
    pub library_id: Option<String>,
    pub collection_key: Option<String>,
    pub tag_prefix: Option<String>,
    #[serde(default)]
    pub local_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroBrowseResult {
    pub status: ZoteroStatus,
    pub libraries: Vec<ZoteroLibrary>,
    pub collections: Vec<ZoteroCollection>,
    pub tags: Vec<ZoteroTag>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_scope: Option<ZoteroProjectScope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_bib_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroItemRef {
    pub library_id: String,
    pub key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroItemSummary {
    pub key: String,
    pub library_id: String,
    pub item_type: String,
    pub citekey: String,
    pub title: String,
    pub authors: Vec<String>,
    pub year: Option<String>,
    pub venue: Option<String>,
    pub doi: Option<String>,
    pub url: Option<String>,
    pub tags: Vec<String>,
    pub collections: Vec<String>,
    pub num_children: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_notes: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_highlights: Option<bool>,
    pub has_pdf: bool,
    pub pdf_attachment_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroAnnotation {
    pub annotation_key: String,
    pub attachment_key: String,
    pub text: Option<String>,
    pub comment: Option<String>,
    pub page_label: Option<String>,
    pub color: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroAttachment {
    pub key: String,
    pub title: String,
    pub content_type: Option<String>,
    pub filename: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroItemDetail {
    #[serde(flatten)]
    pub summary: ZoteroItemSummary,
    pub abstract_text: Option<String>,
    pub notes: Vec<String>,
    pub annotations: Vec<ZoteroAnnotation>,
    pub attachments: Vec<ZoteroAttachment>,
    pub bibtex: String,
    pub fulltext: Option<String>,
    pub fulltext_truncated: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ZoteroSearchScopeMode {
    Project,
    All,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroSearchRequest {
    pub project_root: Option<String>,
    pub scope_mode: Option<ZoteroSearchScopeMode>,
    pub query: Option<String>,
    pub library_id: Option<String>,
    pub collection_key: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub limit: Option<usize>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub local_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroSearchResult {
    pub items: Vec<ZoteroItemSummary>,
    pub total_results: usize,
    #[serde(default)]
    pub has_more: bool,
    pub effective_scope: ZoteroSearchScopeMode,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ZoteroBibMergeMode {
    Scope,
    Items,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroBibMergeResponse {
    pub merged_bibtex: String,
    pub citekeys: Vec<String>,
    pub added_count: usize,
    pub updated_count: usize,
    pub unchanged_count: usize,
    pub total_items: usize,
    pub item_key_map: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroLegacyCollectionInfo {
    pub collection_key: Option<String>,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub bib_file_name: String,
    #[serde(default)]
    pub key_map: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroLegacyMigrationPayload {
    pub api_key: Option<String>,
    #[serde(alias = "userID")]
    pub user_id: Option<String>,
    pub username: Option<String>,
    #[serde(default)]
    pub synced_collections: HashMap<String, HashMap<String, ZoteroLegacyCollectionInfo>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ZoteroMigrateLegacyResult {
    pub migrated: bool,
}

// ─── Internal Persisted Global Config & Transport ───

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZoteroGlobalConfig {
    #[serde(default = "default_true")]
    extension_enabled: bool,
    #[serde(default = "default_true")]
    local_enabled: bool,
    #[serde(default = "default_true")]
    bbt_enabled: bool,
    #[serde(default = "default_true")]
    web_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    local_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    web_api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    web_user_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    web_username: Option<String>,
    #[serde(default = "default_true")]
    mcp_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    enabled_tools: Option<Vec<String>>,
}

impl ZoteroGlobalConfig {
    fn disabled() -> Self {
        Self {
            extension_enabled: false,
            local_enabled: false,
            bbt_enabled: false,
            web_enabled: false,
            mcp_enabled: false,
            enabled_tools: Some(Vec::new()),
            ..Self::default()
        }
    }

    fn effective_enabled_tools(&self) -> Vec<String> {
        match &self.enabled_tools {
            None => TOOLS.iter().map(|tool| tool.name.to_string()).collect(),
            Some(selected) => TOOLS
                .iter()
                .filter(|tool| selected.iter().any(|name| name == tool.name))
                .map(|tool| tool.name.to_string())
                .collect(),
        }
    }
}

impl Default for ZoteroGlobalConfig {
    fn default() -> Self {
        Self {
            extension_enabled: true,
            local_enabled: true,
            bbt_enabled: true,
            web_enabled: true,
            local_port: None,
            web_api_key: None,
            web_user_id: None,
            web_username: None,
            mcp_enabled: true,
            enabled_tools: None,
        }
    }
}

fn available_agent_tools() -> Vec<ZoteroAgentToolInfo> {
    TOOLS
        .iter()
        .map(|tool| ZoteroAgentToolInfo {
            name: tool.name.to_string(),
            description: tool.description.to_string(),
        })
        .collect()
}

#[derive(Debug, Clone)]
enum ResolvedTransport {
    Local {
        api_base: String,
        bbt_rpc_url: String,
        bbt_available: bool,
    },
    Web {
        api_key: String,
        user_id: String,
    },
}

#[derive(Debug, Clone)]
struct BbtProbeCache {
    rpc_url: String,
    available: bool,
    checked_at: Instant,
}

enum HttpFetch {
    Ok {
        headers: HeaderMap,
        body: String,
    },
    NotModified,
}

#[derive(Debug, Clone)]
struct RawZoteroItem {
    key: String,
    library_id: String,
    data: Value,
    meta: Value,
    links: Value,
    native_bibtex: Option<String>,
}

struct ScopedFetchParams<'a> {
    project_root: Option<&'a str>,
    scope_mode: Option<ZoteroSearchScopeMode>,
    query: Option<&'a str>,
    library_id: Option<&'a str>,
    collection_key: Option<&'a str>,
    req_tags: &'a [String],
    offset: usize,
    limit: Option<usize>,
}

// ─── Scope Planning (Shared Helper) ───

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ScopeTarget {
    WholeLibrary(String),
    Collection { library_id: String, key: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ScopePlan {
    pub targets: Vec<ScopeTarget>,
    pub scope_tags: Vec<String>,
    pub effective_scope: ZoteroSearchScopeMode,
}

struct ScopedPage {
    start_offset: usize,
    per_target_limit: Option<usize>,
    reference_goal: Option<usize>,
    skip: usize,
}

impl ScopePlan {
    fn page(&self, offset: usize, limit: Option<usize>) -> ScopedPage {
        // Only one unfiltered target can use a server offset. Otherwise we need
        // the prefix to apply scope tags and deduplicate overlapping collections.
        let direct = self.targets.len() == 1 && self.scope_tags.is_empty();
        let skip = if direct { 0 } else { offset };
        ScopedPage {
            start_offset: if direct { offset } else { 0 },
            per_target_limit: if self.scope_tags.is_empty() {
                limit.map(|n| skip.saturating_add(n).saturating_add(10))
            } else {
                None
            },
            reference_goal: if direct { limit } else { None },
            skip,
        }
    }
}

fn has_more_results(offset: usize, count: usize, total: usize) -> bool {
    count != 0 && offset.saturating_add(count) < total
}

/// Expand `(library_id, collection_key)` to include the collection itself and all
/// descendant subcollections (cycle-safe).
pub(crate) fn expand_collection_descendants(
    library_id: &str,
    root_key: &str,
    all_collections: &[ZoteroCollection],
) -> Vec<String> {
    let mut children_by_parent: HashMap<&str, Vec<&str>> = HashMap::new();
    for col in all_collections {
        if col.library_id == library_id {
            if let Some(parent) = col.parent_key.as_deref() {
                children_by_parent
                    .entry(parent)
                    .or_default()
                    .push(col.key.as_str());
            }
        }
    }

    let mut visited = HashSet::new();
    let mut ordered = Vec::new();
    let mut stack = vec![root_key];
    while let Some(current) = stack.pop() {
        if !visited.insert(current.to_string()) {
            continue;
        }
        ordered.push(current.to_string());
        if let Some(children) = children_by_parent.get(current) {
            for child in children.iter().rev() {
                if !visited.contains(*child) {
                    stack.push(child);
                }
            }
        }
    }
    ordered
}

/// Compute the deterministic fetch targets and scope-level OR tag filter for
/// search, sync, and MCP tools.
pub(crate) fn resolve_scope_plan(
    project_scope: Option<&ZoteroProjectScope>,
    requested_mode: Option<ZoteroSearchScopeMode>,
    available_libraries: &[ZoteroLibrary],
    all_collections: &[ZoteroCollection],
    req_library_id: Option<&str>,
    req_collection_key: Option<&str>,
) -> ScopePlan {
    let effective_scope = match requested_mode {
        Some(mode) => mode,
        None => match project_scope {
            Some(scope) if scope.mode == ZoteroScopeMode::Custom => ZoteroSearchScopeMode::Project,
            _ => ZoteroSearchScopeMode::All,
        },
    };

    let available_ids: HashSet<&str> = available_libraries.iter().map(|l| l.id.as_str()).collect();
    let ordered_lib_ids: Vec<String> = available_libraries.iter().map(|l| l.id.clone()).collect();

    let custom_scope = if effective_scope == ZoteroSearchScopeMode::Project {
        project_scope.filter(|s| s.mode == ZoteroScopeMode::Custom)
    } else {
        None
    };

    let Some(scope) = custom_scope else {
        // Mode = All (either explicitly requested or project scope is "all")
        let targets = if let Some(col_key) = req_collection_key.filter(|k| !k.trim().is_empty()) {
            let lib_id = req_library_id.unwrap_or("user");
            if available_ids.contains(lib_id) {
                expand_collection_descendants(lib_id, col_key, all_collections)
                    .into_iter()
                    .map(|key| ScopeTarget::Collection {
                        library_id: lib_id.to_string(),
                        key,
                    })
                    .collect()
            } else {
                Vec::new()
            }
        } else if let Some(lib_id) = req_library_id.filter(|l| !l.trim().is_empty()) {
            if available_ids.contains(lib_id) {
                vec![ScopeTarget::WholeLibrary(lib_id.to_string())]
            } else {
                Vec::new()
            }
        } else {
            ordered_lib_ids
                .into_iter()
                .map(ScopeTarget::WholeLibrary)
                .collect()
        };

        return ScopePlan {
            targets,
            scope_tags: Vec::new(),
            effective_scope,
        };
    };

    let scope_tags: Vec<String> = scope
        .tags
        .iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();

    let has_libraries = !scope.libraries.is_empty();
    let has_collections = !scope.collections.is_empty();

    // Empty custom scope (no libraries, no collections, no tags): return empty safely.
    if !has_libraries && !has_collections && scope_tags.is_empty() {
        return ScopePlan {
            targets: Vec::new(),
            scope_tags,
            effective_scope,
        };
    }

    // Build allowed whole libraries and allowed collections (including descendants).
    let mut allowed_whole_libs: HashSet<String> = HashSet::new();
    let mut allowed_cols_by_lib: HashMap<String, Vec<String>> = HashMap::new();

    if !has_libraries && !has_collections {
        // Tag-only custom scope searches across all available libraries.
        for lib_id in &ordered_lib_ids {
            allowed_whole_libs.insert(lib_id.clone());
        }
    } else {
        for lib_id in &scope.libraries {
            if available_ids.contains(lib_id.as_str()) {
                allowed_whole_libs.insert(lib_id.clone());
            }
        }
        for sc in &scope.collections {
            if !available_ids.contains(sc.library_id.as_str())
                || allowed_whole_libs.contains(&sc.library_id)
            {
                continue;
            }
            let entry = allowed_cols_by_lib
                .entry(sc.library_id.clone())
                .or_default();
            for key in expand_collection_descendants(&sc.library_id, &sc.key, all_collections) {
                if !entry.contains(&key) {
                    entry.push(key);
                }
            }
        }
    }

    let mut targets = Vec::new();
    let filter_lib = req_library_id.filter(|l| !l.trim().is_empty());
    let filter_col = req_collection_key.filter(|k| !k.trim().is_empty());

    if let Some(col_key) = filter_col {
        let lib_id = filter_lib.unwrap_or("user");
        let requested_keys = expand_collection_descendants(lib_id, col_key, all_collections);
        if allowed_whole_libs.contains(lib_id) {
            for key in requested_keys {
                targets.push(ScopeTarget::Collection {
                    library_id: lib_id.to_string(),
                    key,
                });
            }
        } else if let Some(scoped_keys) = allowed_cols_by_lib.get(lib_id) {
            let scoped_set: HashSet<&str> = scoped_keys.iter().map(String::as_str).collect();
            for key in requested_keys {
                if scoped_set.contains(key.as_str()) {
                    targets.push(ScopeTarget::Collection {
                        library_id: lib_id.to_string(),
                        key,
                    });
                }
            }
        }
    } else {
        for lib_id in &ordered_lib_ids {
            if let Some(only_lib) = filter_lib {
                if lib_id != only_lib {
                    continue;
                }
            }
            if allowed_whole_libs.contains(lib_id) {
                targets.push(ScopeTarget::WholeLibrary(lib_id.clone()));
            } else if let Some(keys) = allowed_cols_by_lib.get(lib_id) {
                for key in keys {
                    targets.push(ScopeTarget::Collection {
                        library_id: lib_id.clone(),
                        key: key.clone(),
                    });
                }
            }
        }
    }

    ScopePlan {
        targets,
        scope_tags,
        effective_scope,
    }
}

// ─── ZoteroService ───

pub(crate) const REVIEWER_UNAVAILABLE: &str = "Zotero is unavailable in reviewer mode.";

pub struct ZoteroService {
    pub(crate) policy: crate::extensions::ExtensionPolicy,
    data_dir: PathBuf,
    local_api_base: String,
    bbt_rpc_url: String,
    web_api_base: String,
    probe_client: reqwest::Client,
    client: reqwest::Client,
    bbt_cache: tokio::sync::Mutex<Option<BbtProbeCache>>,
    backoff_until: tokio::sync::Mutex<Option<Instant>>,
    config_lock: tokio::sync::Mutex<()>,
}

impl Default for ZoteroService {
    fn default() -> Self {
        Self::new(std::env::temp_dir().join("catalex-zotero-default"))
    }
}

impl ZoteroService {
    pub fn new(data_dir: PathBuf) -> Self {
        Self::with_endpoints(
            data_dir,
            DEFAULT_LOCAL_API_BASE,
            DEFAULT_BBT_RPC_URL,
            DEFAULT_WEB_API_BASE,
        )
    }

    pub(crate) fn with_endpoints(
        data_dir: PathBuf,
        local_api_base: impl Into<String>,
        bbt_rpc_url: impl Into<String>,
        web_api_base: impl Into<String>,
    ) -> Self {
        let probe_client = reqwest::Client::builder()
            .connect_timeout(PROBE_CONNECT_TIMEOUT)
            .timeout(PROBE_REQUEST_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        let client = reqwest::Client::builder()
            .connect_timeout(API_CONNECT_TIMEOUT)
            .timeout(API_REQUEST_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            policy: Default::default(),
            data_dir,
            local_api_base: local_api_base.into().trim_end_matches('/').to_string(),
            bbt_rpc_url: bbt_rpc_url.into(),
            web_api_base: web_api_base.into().trim_end_matches('/').to_string(),
            probe_client,
            client,
            bbt_cache: tokio::sync::Mutex::new(None),
            backoff_until: tokio::sync::Mutex::new(None),
            config_lock: tokio::sync::Mutex::new(()),
        }
    }

    // ─── Persistence ───

    fn global_config_path(&self) -> PathBuf {
        self.data_dir.join(GLOBAL_CONFIG_FILE)
    }

    fn read_global_config_checked(&self) -> Result<ZoteroGlobalConfig, String> {
        let path = self.global_config_path();
        match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str(&raw).map_err(|err| {
                format!("Invalid Zotero settings at line {}, column {}. Repair or move {} and retry.",
                    err.line(), err.column(), path.display())
            }),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(ZoteroGlobalConfig::default()),
            Err(err) => Err(format!("Cannot read Zotero settings at {}: {err}", path.display())),
        }
    }

    fn read_global_config(&self) -> ZoteroGlobalConfig {
        self.read_global_config_checked().unwrap_or_else(|err| {
            eprintln!("[zotero] {err} Disabling Zotero.");
            ZoteroGlobalConfig::disabled()
        })
    }

    fn write_global_config(&self, config: &ZoteroGlobalConfig) -> Result<(), String> {
        write_json_atomic(&self.global_config_path(), config, true)?;
        let active = config.extension_enabled && config.mcp_enabled;
        let tools = config.effective_enabled_tools();
        self.policy.commit_tools(None, |name| active && tools.iter().any(|tool| tool == name));
        Ok(())
    }

    pub fn is_agent_tool_enabled(&self, tool_name: &str) -> bool {
        let global = self.read_global_config();
        global.extension_enabled
            && global.mcp_enabled
            && global
                .effective_enabled_tools()
                .iter()
                .any(|name| name == tool_name)
    }

    fn project_config_path(
        service: &ServiceContext,
        project_root: &str,
    ) -> Result<PathBuf, String> {
        if service.agent_project_role() != ProjectRole::Author {
            return Err(REVIEWER_UNAVAILABLE.into());
        }
        let paths = resolve_project_storage(service, project_root)?;
        Ok(paths.data_dir.join(PROJECT_CONFIG_FILE))
    }

    pub fn is_project_enabled(&self, service: &ServiceContext, project_root: &str) -> bool {
        if service.agent_project_role() != ProjectRole::Author || !self.read_global_config().extension_enabled {
            return false;
        }
        self.get_project_config(service, project_root)
            .map(|config| config.enabled)
            .unwrap_or(false)
    }

    pub fn get_project_config(
        &self,
        service: &ServiceContext,
        project_root: &str,
    ) -> Result<ZoteroProjectConfig, String> {
        let path = Self::project_config_path(service, project_root)?;
        match fs::read_to_string(&path) {
            Ok(raw) => serde_json::from_str(&raw)
                .map_err(|e| format!("Failed to parse Zotero project config: {e}")),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                Ok(ZoteroProjectConfig::default())
            }
            Err(err) => Err(format!("Failed to read Zotero project config: {err}")),
        }
    }

    pub async fn set_project_config(
        &self,
        service: &ServiceContext,
        project_root: &str,
        patch: ZoteroProjectConfigPatch,
    ) -> Result<ZoteroProjectConfig, String> {
        self.commit_project_config(service, project_root, patch, None).await
    }

    async fn commit_project_config(
        &self,
        service: &ServiceContext,
        project_root: &str,
        patch: ZoteroProjectConfigPatch,
        sync: Option<ZoteroSyncRevision>,
    ) -> Result<ZoteroProjectConfig, String> {
        let _guard = self.config_lock.lock().await;
        let path = Self::project_config_path(service, project_root)?;
        let mut current = if let Some(sync) = sync {
            // Never replace unreadable sync state with defaults.
            let current = self.get_project_config(service, project_root)?;
            if !self.read_global_config().extension_enabled || !current.enabled {
                return Err("Zotero was disabled before sync metadata could be recorded.".into());
            }
            if sync.expected_last_synced_at.is_some_and(|value| value != current.last_synced_at)
                || sync.expected_target_bib_path.is_some_and(|value| value != current.target_bib_path)
            {
                return Err("Zotero sync state changed during merge; metadata was not overwritten.".into());
            }
            current
        } else {
            match fs::read_to_string(&path) {
                Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
                Err(_) => ZoteroProjectConfig::default(),
            }
        };

        if let Some(enabled) = patch.enabled {
            current.enabled = enabled;
        }
        if let Some(scope) = patch.scope {
            current.scope = scope;
        }
        if let Some(target_bib_path) = patch.target_bib_path {
            current.target_bib_path = target_bib_path
                .map(|p| normalize_relative_bib_path(&p))
                .transpose()?;
        }
        if let Some(duplicate_behavior) = patch.duplicate_behavior {
            current.duplicate_behavior = duplicate_behavior;
        }
        if let Some(last_synced_at) = patch.last_synced_at {
            current.last_synced_at = last_synced_at;
        }
        if let Some(item_key_map) = patch.item_key_map {
            current.item_key_map = item_key_map;
        }

        write_json_atomic(&path, &current, false)?;
        self.policy.committed(path.parent(), current.enabled);
        let _ = service.emit(
            "zotero:config-changed",
            json!({ "projectRoot": project_root, "enabled": current.enabled }),
        );
        Ok(current)
    }

    pub async fn record_sync(
        &self,
        service: &ServiceContext,
        project_root: &str,
        target_bib_path: Option<String>,
        item_key_map: HashMap<String, String>,
        revision: impl Into<ZoteroSyncRevision>,
    ) -> Result<ZoteroProjectConfig, String> {
        let mut revision = revision.into();
        let timestamp = revision.last_synced_at.take().unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
        let patch = ZoteroProjectConfigPatch {
            enabled: None,
            scope: None,
            target_bib_path: target_bib_path.map(Some),
            duplicate_behavior: None,
            last_synced_at: Some(Some(timestamp)),
            item_key_map: Some(item_key_map),
        };
        self.commit_project_config(service, project_root, patch, Some(revision)).await
    }

    pub async fn migrate_legacy(
        &self,
        service: &ServiceContext,
        payload: ZoteroLegacyMigrationPayload,
    ) -> Result<ZoteroMigrateLegacyResult, String> {
        let _guard = self.config_lock.lock().await;
        let mut migrated = false;

        // 1. Migrate Web API credentials only if Rust has none saved yet.
        let mut global = self.read_global_config_checked()?;
        let has_saved_key = global
            .web_api_key
            .as_deref()
            .is_some_and(|k| !k.trim().is_empty());
        if !has_saved_key {
            if let (Some(api_key), Some(user_id)) = (
                payload.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                payload.user_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
            ) {
                global.web_api_key = Some(api_key.to_string());
                global.web_user_id = Some(user_id.to_string());
                global.web_username = payload
                    .username
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from);
                self.write_global_config(&global)?;
                migrated = true;
            }
        }

        // 2. Migrate per-project syncedCollections for existing project folders.
        let mut project_paths: Vec<String> = payload.synced_collections.keys().cloned().collect();
        project_paths.sort();

        for project_path in project_paths {
            let Some(col_map) = payload.synced_collections.get(&project_path) else {
                continue;
            };
            if col_map.is_empty() || !Path::new(&project_path).is_dir() {
                continue;
            }
            let Ok(config_path) = Self::project_config_path(service, &project_path) else {
                continue;
            };
            if config_path.exists() {
                continue;
            }

            let mut entries: Vec<(&String, &ZoteroLegacyCollectionInfo)> = col_map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.cmp(b));

            let has_my_library = entries
                .iter()
                .any(|(store_k, info)| store_k.as_str() == "__my_library__" || info.collection_key.is_none());

            let scope = if has_my_library {
                ZoteroProjectScope {
                    mode: ZoteroScopeMode::All,
                    libraries: Vec::new(),
                    collections: Vec::new(),
                    tags: Vec::new(),
                }
            } else {
                let mut collections = Vec::new();
                for (_, info) in &entries {
                    if let Some(key) = info.collection_key.as_deref().map(str::trim).filter(|k| !k.is_empty()) {
                        collections.push(ZoteroScopedCollection {
                            library_id: "user".to_string(),
                            key: key.to_string(),
                        });
                    }
                }
                ZoteroProjectScope {
                    mode: ZoteroScopeMode::Custom,
                    libraries: Vec::new(),
                    collections,
                    tags: Vec::new(),
                }
            };

            let target_bib_path = entries
                .iter()
                .find_map(|(_, info)| {
                    let candidate = info.bib_file_name.trim();
                    if candidate.is_empty() || candidate == ".bib" {
                        None
                    } else {
                        normalize_relative_bib_path(candidate).ok()
                    }
                })
                .or_else(|| Some("references.bib".to_string()));

            let mut item_key_map = HashMap::new();
            for (_, info) in &entries {
                for (item_key, citekey) in &info.key_map {
                    let k = item_key.trim();
                    let c = citekey.trim();
                    if !k.is_empty() && !c.is_empty() {
                        item_key_map.insert(format!("user:{k}"), c.to_string());
                    }
                }
            }

            let migrated_config = ZoteroProjectConfig {
                enabled: true,
                scope,
                target_bib_path,
                duplicate_behavior: ZoteroDuplicateBehavior::default(),
                last_synced_at: None,
                item_key_map,
            };
            write_json_atomic(&config_path, &migrated_config, false)?;
            self.policy.committed(config_path.parent(), migrated_config.enabled);
            migrated = true;
        }

        if migrated {
            let _ = service.emit("zotero:config-changed", json!({ "projectRoot": Value::Null }));
        }

        Ok(ZoteroMigrateLegacyResult { migrated })
    }

    // ─── Probing & Status ───

    fn effective_local_port(&self, global: &ZoteroGlobalConfig) -> u16 {
        if let Some(port) = global.local_port.filter(|&p| p > 0) {
            return port;
        }
        reqwest::Url::parse(&self.local_api_base)
            .ok()
            .and_then(|url| url.port())
            .unwrap_or(DEFAULT_LOCAL_PORT)
    }

    fn effective_local_api_base(&self, global: &ZoteroGlobalConfig) -> String {
        if let Some(port) = global.local_port.filter(|&p| p > 0) {
            format!("http://127.0.0.1:{port}/api")
        } else {
            self.local_api_base.clone()
        }
    }

    fn effective_bbt_rpc_url(&self, global: &ZoteroGlobalConfig) -> String {
        if let Some(port) = global.local_port.filter(|&p| p > 0) {
            format!("http://127.0.0.1:{port}/better-bibtex/json-rpc")
        } else {
            self.bbt_rpc_url.clone()
        }
    }

    async fn probe_local_api(&self, local_api_base: &str) -> ZoteroLocalStatus {
        let url = format!("{local_api_base}/users/0/collections?limit=1");
        let response = self
            .probe_client
            .get(&url)
            .header("Zotero-API-Version", "3")
            .send()
            .await;

        match response {
            Ok(resp) => match resp.status() {
                StatusCode::OK | StatusCode::NOT_MODIFIED => ZoteroLocalStatus::Available,
                StatusCode::UNAUTHORIZED
                | StatusCode::FORBIDDEN
                | StatusCode::NOT_FOUND
                | StatusCode::METHOD_NOT_ALLOWED => ZoteroLocalStatus::LocalApiDisabled,
                _ => ZoteroLocalStatus::NotRunning,
            },
            Err(_) => ZoteroLocalStatus::NotRunning,
        }
    }

    async fn probe_bbt(&self, bbt_rpc_url: &str, force_refresh: bool) -> bool {
        if !force_refresh {
            let cache = self.bbt_cache.lock().await;
            if let Some(entry) = cache.as_ref() {
                if entry.rpc_url == bbt_rpc_url && entry.checked_at.elapsed() < BBT_CACHE_TTL {
                    return entry.available;
                }
            }
        }

        let payload = br#"{"jsonrpc":"2.0","method":"api.ready","params":[]}"#.to_vec();
        let available = match self
            .probe_client
            .post(bbt_rpc_url)
            .timeout(BBT_PROBE_TIMEOUT)
            .header(CONTENT_TYPE, HeaderValue::from_static("application/json"))
            .body(payload)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(text) => serde_json::from_str::<Value>(&text)
                    .ok()
                    .is_some_and(|v| v.get("error").is_none() && v.get("result").is_some_and(|r| !r.is_null())),
                Err(_) => false,
            },
            _ => false,
        };

        let mut cache = self.bbt_cache.lock().await;
        *cache = Some(BbtProbeCache {
            rpc_url: bbt_rpc_url.to_string(),
            available,
            checked_at: Instant::now(),
        });
        available
    }

    async fn status_inner(&self, local_only: bool, force_bbt_refresh: bool) -> (ZoteroStatus, Option<ResolvedTransport>) {
        let global = self.read_global_config();
        let local_port = self.effective_local_port(&global);
        let local_endpoint = self.effective_local_api_base(&global);
        let bbt_endpoint = self.effective_bbt_rpc_url(&global);
        let web_endpoint = self.web_api_base.clone();

        let web_creds = match (&global.web_api_key, &global.web_user_id) {
            (Some(key), Some(uid)) if !key.trim().is_empty() && !uid.trim().is_empty() => {
                Some((key.clone(), uid.clone()))
            }
            _ => None,
        };
        let web_configured = web_creds.is_some();

        let enabled_tools = global.effective_enabled_tools();
        let mut status = ZoteroStatus {
            extension_enabled: global.extension_enabled,
            connected: false,
            active_transport: ZoteroTransport::None,
            local_available: false,
            local_status: ZoteroLocalStatus::NotRunning,
            bbt_available: false,
            web_configured,
            web_username: global.web_username,
            web_user_id: global.web_user_id,
            local_enabled: global.local_enabled,
            bbt_enabled: global.bbt_enabled,
            web_enabled: global.web_enabled,
            local_port,
            local_endpoint,
            bbt_endpoint,
            web_endpoint,
            mcp_enabled: global.mcp_enabled,
            available_tools: available_agent_tools(),
            enabled_tools,
        };
        if !status.extension_enabled {
            return (status, None);
        }

        if status.local_enabled {
            status.local_status = self.probe_local_api(&status.local_endpoint).await;
            status.local_available = status.local_status == ZoteroLocalStatus::Available;
        }
        if status.local_available && status.bbt_enabled {
            status.bbt_available = self.probe_bbt(&status.bbt_endpoint, force_bbt_refresh).await;
        }

        let resolved = if status.local_available {
            status.active_transport = ZoteroTransport::Local;
            Some(ResolvedTransport::Local {
                api_base: status.local_endpoint.clone(),
                bbt_rpc_url: status.bbt_endpoint.clone(),
                bbt_available: status.bbt_available,
            })
        } else if !local_only && status.web_enabled {
            web_creds.map(|(api_key, user_id)| {
                status.active_transport = ZoteroTransport::Web;
                ResolvedTransport::Web { api_key, user_id }
            })
        } else {
            None
        };
        status.connected = resolved.is_some();
        (status, resolved)
    }

    pub async fn status(&self, local_only: bool) -> ZoteroStatus {
        self.status_inner(local_only, true).await.0
    }

    pub async fn set_connector_settings(
        &self,
        service: &ServiceContext,
        patch: ZoteroConnectorSettingsPatch,
    ) -> Result<ZoteroStatus, String> {
        if let Some(Some(0)) = patch.local_port {
            return Err("Local port must be between 1 and 65535.".into());
        }
        {
            let _guard = self.config_lock.lock().await;
            let mut global = self.read_global_config_checked()?;
            if patch.tool_toggle.is_some() && patch.enabled_tools.is_some() {
                return Err("Specify either enabledTools or toolToggle.".into());
            }
            let validate_tool = |name: &str| {
                if TOOLS.iter().any(|tool| tool.name == name) {
                    Ok(())
                } else {
                    Err(format!("Unknown Zotero agent tool: {name}"))
                }
            };
            if let Some(toggle) = patch.tool_toggle {
                validate_tool(&toggle.name)?;
                let mut tools = global.effective_enabled_tools();
                tools.retain(|name| name != &toggle.name);
                if toggle.enabled {
                    tools.push(toggle.name);
                }
                global.enabled_tools = Some(tools);
            } else if let Some(tools) = patch.enabled_tools {
                for name in &tools {
                    validate_tool(name)?;
                }
                global.enabled_tools = Some(tools);
            }
            if let Some(extension_enabled) = patch.extension_enabled {
                global.extension_enabled = extension_enabled;
            }
            if let Some(local_enabled) = patch.local_enabled {
                global.local_enabled = local_enabled;
            }
            if let Some(bbt_enabled) = patch.bbt_enabled {
                global.bbt_enabled = bbt_enabled;
            }
            if let Some(web_enabled) = patch.web_enabled {
                global.web_enabled = web_enabled;
            }
            if let Some(local_port) = patch.local_port {
                global.local_port = match local_port {
                    Some(port) if port != DEFAULT_LOCAL_PORT => Some(port),
                    _ => None,
                };
            }
            if let Some(mcp_enabled) = patch.mcp_enabled {
                global.mcp_enabled = mcp_enabled;
            }
            self.write_global_config(&global)?;
        }

        {
            let mut cache = self.bbt_cache.lock().await;
            *cache = None;
        }

        let _ = service.emit(
            "zotero:config-changed",
            json!({ "projectRoot": Value::Null, "enabled": patch.extension_enabled }),
        );
        Ok(self.status(false).await)
    }

    pub async fn save_web_api_key(
        &self,
        service: &ServiceContext,
        api_key: &str,
    ) -> Result<ZoteroStatus, String> {
        let key = api_key.trim();
        if key.is_empty() {
            return Err("Zotero Web API key is required.".into());
        }
        if key.chars().any(|c| c.is_whitespace() || c == '/' || c == '?' || c == '#') {
            return Err("Invalid Zotero Web API key format.".into());
        }

        // Do not send a key for validation if settings cannot be read.
        self.read_global_config_checked()?;
        let url = format!("{}/keys/{}", self.web_api_base, key);
        let resp = self
            .client
            .get(&url)
            .header("Zotero-API-Version", "3")
            .header("Zotero-API-Key", key)
            .send()
            .await
            .map_err(|e| format!("Could not reach Zotero Web API: {e}"))?;

        let status = resp.status();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND {
            return Err("Invalid or expired Zotero Web API key.".into());
        }
        if !status.is_success() {
            return Err(format!("Zotero Web API error ({status})."));
        }

        let body = resp
            .text()
            .await
            .map_err(|e| format!("Failed to read Zotero key validation response: {e}"))?;
        let parsed: Value = serde_json::from_str(&body)
            .map_err(|e| format!("Invalid Zotero key validation JSON: {e}"))?;

        let user_id = match parsed.get("userID") {
            Some(Value::Number(n)) => n.to_string(),
            Some(Value::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
            _ => return Err("Zotero key response missing userID.".into()),
        };
        let username = parsed
            .get("username")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from);

        {
            let _guard = self.config_lock.lock().await;
            let mut global = self.read_global_config_checked()?;
            global.web_api_key = Some(key.to_string());
            global.web_user_id = Some(user_id);
            global.web_username = username;
            self.write_global_config(&global)?;
        }

        let _ = service.emit("zotero:config-changed", json!({ "projectRoot": Value::Null }));
        Ok(self.status(false).await)
    }

    pub async fn clear_web_api_key(&self, service: &ServiceContext) -> Result<ZoteroStatus, String> {
        {
            let _guard = self.config_lock.lock().await;
            let mut global = self.read_global_config_checked()?;
            global.web_api_key = None;
            global.web_user_id = None;
            global.web_username = None;
            self.write_global_config(&global)?;
        }
        let _ = service.emit("zotero:config-changed", json!({ "projectRoot": Value::Null }));
        Ok(self.status(false).await)
    }

    // ─── HTTP & Pagination Helpers ───

    async fn resolve_transport(&self, local_only: bool) -> Result<(ZoteroStatus, ResolvedTransport), String> {
        let (status, transport) = self.status_inner(local_only, false).await;
        if !status.extension_enabled {
            return Err("Zotero extension is disabled in Settings.".into());
        }
        match transport {
            Some(t) => Ok((status, t)),
            None => Err(status.connection_error(local_only).into()),
        }
    }

    fn base_url<'a>(&'a self, transport: &'a ResolvedTransport) -> &'a str {
        match transport {
            ResolvedTransport::Local { api_base, .. } => api_base.as_str(),
            ResolvedTransport::Web { .. } => &self.web_api_base,
        }
    }

    fn user_prefix(&self, transport: &ResolvedTransport) -> String {
        match transport {
            ResolvedTransport::Local { .. } => "users/0".to_string(),
            ResolvedTransport::Web { user_id, .. } => format!("users/{user_id}"),
        }
    }

    fn library_prefix(&self, transport: &ResolvedTransport, library_id: &str) -> Result<String, String> {
        if library_id == "user" {
            return Ok(self.user_prefix(transport));
        }
        if let Some(group_str) = library_id.strip_prefix("group:") {
            if group_str.chars().all(|c| c.is_ascii_digit()) && !group_str.is_empty() {
                return Ok(format!("groups/{group_str}"));
            }
        }
        Err(format!("Invalid Zotero library ID: {library_id}"))
    }

    async fn wait_for_backoff(&self) {
        let sleep_dur = {
            let guard = self.backoff_until.lock().await;
            guard.and_then(|until| until.checked_duration_since(Instant::now()))
        };
        if let Some(dur) = sleep_dur {
            tokio::time::sleep(dur.min(MAX_RETRY_WAIT)).await;
        }
    }

    async fn record_backoff_header(&self, headers: &HeaderMap) {
        if let Some(secs) = parse_delay_seconds(headers.get("backoff")) {
            let capped = Duration::from_secs(secs).min(MAX_RETRY_WAIT);
            if !capped.is_zero() {
                let mut guard = self.backoff_until.lock().await;
                *guard = Some(Instant::now() + capped);
            }
        }
    }

    async fn api_get(
        &self,
        transport: &ResolvedTransport,
        path: &str,
        query: &[(String, String)],
        if_modified_since_version: Option<u64>,
    ) -> Result<HttpFetch, String> {
        let url = format!("{}/{}", self.base_url(transport), path.trim_start_matches('/'));

        for attempt in 0..MAX_RETRY_ATTEMPTS {
            self.wait_for_backoff().await;

            let mut req = self
                .client
                .get(&url)
                .header("Zotero-API-Version", "3");

            if let ResolvedTransport::Web { api_key, .. } = transport {
                req = req.header("Zotero-API-Key", api_key);
            }
            if let Some(ver) = if_modified_since_version {
                req = req.header("If-Modified-Since-Version", ver.to_string());
            }
            if !query.is_empty() {
                req = req.query(query);
            }

            let resp = req
                .send()
                .await
                .map_err(|e| format!("Zotero request failed: {e}"))?;

            let status = resp.status();
            let headers = resp.headers().clone();
            self.record_backoff_header(&headers).await;

            if status == StatusCode::NOT_MODIFIED {
                return Ok(HttpFetch::NotModified);
            }

            if (status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::SERVICE_UNAVAILABLE)
                && attempt + 1 < MAX_RETRY_ATTEMPTS
            {
                let wait_secs = parse_delay_seconds(headers.get("retry-after"))
                    .or_else(|| parse_delay_seconds(headers.get("backoff")))
                    .unwrap_or(1);
                let delay = Duration::from_secs(wait_secs).min(MAX_RETRY_WAIT);
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                continue;
            }

            if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                return match transport {
                    ResolvedTransport::Local { .. } => {
                        Err("Zotero Local API rejected the request (check Local API setting).".into())
                    }
                    ResolvedTransport::Web { .. } => {
                        Err("Zotero Web API rejected the saved API key (401/403).".into())
                    }
                };
            }

            if !status.is_success() {
                return Err(format!("Zotero API error ({status}) for {path}."));
            }

            let body = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read Zotero response body: {e}"))?;
            return Ok(HttpFetch::Ok { headers, body });
        }

        Err(format!("Zotero API rate-limited after {MAX_RETRY_ATTEMPTS} attempts for {path}."))
    }

    async fn fetch_paginated_array(
        &self,
        transport: &ResolvedTransport,
        path: &str,
        extra_query: &[(String, String)],
        max_items: Option<usize>,
    ) -> Result<(Vec<Value>, usize), String> {
        self.fetch_paginated_array_from(transport, path, extra_query, 0, max_items, None)
            .await
    }

    async fn fetch_paginated_array_from(
        &self,
        transport: &ResolvedTransport,
        path: &str,
        extra_query: &[(String, String)],
        start_offset: usize,
        max_items: Option<usize>,
        reference_goal: Option<usize>,
    ) -> Result<(Vec<Value>, usize), String> {
        let mut results = Vec::new();
        let mut start = start_offset;
        let mut total_results: Option<usize> = None;

        for _ in 0..MAX_PAGES {
            let page_limit = match max_items {
                Some(cap) => {
                    let remaining = cap.saturating_sub(results.len());
                    if remaining == 0 {
                        break;
                    }
                    remaining.min(PAGE_LIMIT)
                }
                None => PAGE_LIMIT,
            };

            let mut query = extra_query.to_vec();
            query.push(("format".to_string(), "json".to_string()));
            query.push(("limit".to_string(), page_limit.to_string()));
            query.push(("start".to_string(), start.to_string()));

            let fetch = self.api_get(transport, path, &query, None).await?;
            let HttpFetch::Ok { headers, body } = fetch else {
                break;
            };

            if total_results.is_none() {
                total_results = headers
                    .get("total-results")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.trim().parse::<usize>().ok());
            }

            let page: Vec<Value> = serde_json::from_str(&body)
                .map_err(|e| format!("Invalid Zotero JSON array for {path}: {e}"))?;
            let page_len = page.len();
            if page_len == 0 {
                break;
            }

            results.extend(page);
            start = start.saturating_add(page_len);

            if let Some(cap) = max_items {
                if results.len() >= cap {
                    results.truncate(cap);
                    break;
                }
            }
            if let Some(total) = total_results {
                if start >= total {
                    break;
                }
                // A full reference page needs no extra HTTP request for the lookahead.
                if reference_goal.is_some_and(|goal| {
                    results
                        .iter()
                        .filter(|v| !is_non_reference_item_type(&v["data"]))
                        .count() >= goal
                }) {
                    break;
                }
            }
            if page_len < page_limit {
                break;
            }
        }

        let total = total_results.unwrap_or(start);
        Ok((results, total))
    }

    // ─── Better BibTeX JSON-RPC Helpers ───

    async fn bbt_rpc(&self, bbt_rpc_url: &str, method: &str, params: Value) -> Option<Value> {
        let payload = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        }))
        .ok()?;

        let resp = self
            .client
            .post(bbt_rpc_url)
            .timeout(Duration::from_secs(5))
            .header(CONTENT_TYPE, HeaderValue::from_static("application/json"))
            .body(payload)
            .send()
            .await
            .ok()?;

        if !resp.status().is_success() {
            return None;
        }
        let body = resp.text().await.ok()?;
        let parsed: Value = serde_json::from_str(&body).ok()?;
        if parsed.get("error").is_some() {
            return None;
        }
        parsed.get("result").cloned()
    }

    async fn bbt_fetch_citekeys(
        &self,
        bbt_rpc_url: &str,
        items: &[RawZoteroItem],
        library_names: &HashMap<String, String>,
    ) -> HashMap<(String, String), String> {
        let mut map = HashMap::new();
        if items.is_empty() {
            return map;
        }

        // Group items by library_id for clean BBT key formatting.
        let mut by_lib: HashMap<&str, Vec<&str>> = HashMap::new();
        for item in items {
            by_lib
                .entry(item.library_id.as_str())
                .or_default()
                .push(item.key.as_str());
        }

        for (lib_id, keys) in by_lib {
            let group_prefix = if lib_id == "user" {
                None
            } else {
                library_names.get(lib_id).map(String::as_str).or_else(|| lib_id.strip_prefix("group:"))
            };

            for chunk in keys.chunks(PAGE_LIMIT) {
                let query_keys: Vec<String> = chunk
                    .iter()
                    .map(|k| match group_prefix {
                        Some(prefix) => format!("{prefix}:{k}"),
                        None => (*k).to_string(),
                    })
                    .collect();

                let Some(Value::Object(obj)) = self
                    .bbt_rpc(bbt_rpc_url, "item.citationkey", json!([query_keys]))
                    .await
                else {
                    continue;
                };

                for (raw_key, qkey) in chunk.iter().zip(query_keys.iter()) {
                    let found = obj
                        .get(qkey)
                        .or_else(|| obj.get(*raw_key))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if let Some(ck) = found {
                        map.insert((lib_id.to_string(), (*raw_key).to_string()), ck.to_string());
                    }
                }
            }
        }

        map
    }

    async fn bbt_export_bibtex(
        &self,
        bbt_rpc_url: &str,
        citekeys: &[String],
        library_name: Option<&str>,
    ) -> HashMap<String, String> {
        let mut exported = HashMap::new();
        if citekeys.is_empty() {
            return exported;
        }

        for chunk in citekeys.chunks(PAGE_LIMIT) {
            let params = match library_name {
                Some(name) => json!([chunk, "Better BibTeX", name]),
                None => json!([chunk, "Better BibTeX"]),
            };
            let Some(result) = self.bbt_rpc(bbt_rpc_url, "item.export", params).await else {
                continue;
            };
            let bib_str = match result {
                Value::String(s) => Some(s),
                Value::Array(arr) => arr.get(2).and_then(Value::as_str).map(String::from),
                _ => None,
            };
            if let Some(bib) = bib_str {
                for (k, v) in parse_entries_by_lower_key(&bib) {
                    exported.entry(k).or_insert(v);
                }
            }
        }

        exported
    }

    // ─── Libraries / Collections / Tags ───

    async fn fetch_libraries(&self, transport: &ResolvedTransport) -> Result<Vec<ZoteroLibrary>, String> {
        let mut libraries = vec![ZoteroLibrary {
            id: "user".to_string(),
            kind: ZoteroLibraryKind::User,
            name: "My Library".to_string(),
            group_id: None,
        }];

        let groups_path = format!("{}/groups", self.user_prefix(transport));
        if let Ok((group_vals, _)) = self.fetch_paginated_array(transport, &groups_path, &[], None).await {
            for val in group_vals {
                let group_id = val
                    .get("id")
                    .and_then(Value::as_u64)
                    .or_else(|| val.pointer("/data/id").and_then(Value::as_u64));
                let Some(gid) = group_id else {
                    continue;
                };
                let name = val
                    .pointer("/data/name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .unwrap_or_else(|| format!("Group {gid}"));
                libraries.push(ZoteroLibrary {
                    id: format!("group:{gid}"),
                    kind: ZoteroLibraryKind::Group,
                    name,
                    group_id: Some(gid),
                });
            }
        }

        Ok(libraries)
    }

    async fn fetch_collections_for_library(
        &self,
        transport: &ResolvedTransport,
        library_id: &str,
    ) -> Result<Vec<ZoteroCollection>, String> {
        let prefix = self.library_prefix(transport, library_id)?;
        let path = format!("{prefix}/collections");
        let (values, _) = self.fetch_paginated_array(transport, &path, &[], None).await?;
        let mut collections = Vec::with_capacity(values.len());
        for val in values {
            let key = val
                .get("key")
                .and_then(Value::as_str)
                .or_else(|| val.pointer("/data/key").and_then(Value::as_str))
                .unwrap_or("")
                .trim()
                .to_string();
            if key.is_empty() {
                continue;
            }
            let name = val
                .pointer("/data/name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let parent_key = normalize_parent_key(val.pointer("/data/parentCollection"));
            let item_count = val
                .pointer("/meta/numItems")
                .and_then(Value::as_u64)
                .unwrap_or(0) as u32;
            collections.push(ZoteroCollection {
                key,
                library_id: library_id.to_string(),
                name,
                parent_key,
                item_count,
            });
        }
        Ok(collections)
    }

    async fn fetch_tags_for_target(
        &self,
        transport: &ResolvedTransport,
        library_id: &str,
        collection_key: Option<&str>,
    ) -> Result<Vec<ZoteroTag>, String> {
        let prefix = self.library_prefix(transport, library_id)?;
        let path = match collection_key.filter(|k| !k.trim().is_empty()) {
            Some(col) => {
                validate_key_segment(col)?;
                format!("{prefix}/collections/{col}/items/tags")
            }
            None => format!("{prefix}/tags"),
        };
        let (values, _) = self.fetch_paginated_array(transport, &path, &[], None).await?;
        let mut tags = Vec::with_capacity(values.len());
        for val in values {
            let tag = val
                .get("tag")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if tag.is_empty() {
                continue;
            }
            let item_count = val
                .pointer("/meta/numItems")
                .and_then(Value::as_u64)
                .map(|n| n as u32);
            tags.push(ZoteroTag {
                tag,
                library_id: library_id.to_string(),
                item_count,
            });
        }
        Ok(tags)
    }

    pub async fn browse(
        &self,
        service: &ServiceContext,
        req: ZoteroBrowseRequest,
    ) -> Result<ZoteroBrowseResult, String> {
        let (status, transport) = self.resolve_transport(req.local_only).await?;
        let libraries = self.fetch_libraries(&transport).await?;

        let explicit_lib = req
            .library_id
            .as_deref()
            .map(str::trim)
            .filter(|l| !l.is_empty());
        let target_lib_ids: Vec<&str> = match explicit_lib {
            Some(lib_id) => vec![lib_id],
            None => libraries.iter().map(|l| l.id.as_str()).collect(),
        };

        let mut collections = Vec::new();
        let mut tags = Vec::new();
        for lib_id in &target_lib_ids {
            let is_primary = explicit_lib.is_some() || *lib_id == "user";
            match self.fetch_collections_for_library(&transport, lib_id).await {
                Ok(cols) => collections.extend(cols),
                Err(err) if is_primary => return Err(err),
                Err(_) => {}
            }
            let col_filter = if target_lib_ids.len() == 1 {
                req.collection_key.as_deref()
            } else {
                None
            };
            match self.fetch_tags_for_target(&transport, lib_id, col_filter).await {
                Ok(lib_tags) => tags.extend(lib_tags),
                Err(err) if is_primary => return Err(err),
                Err(_) => {}
            }
        }

        if let Some(prefix) = req.tag_prefix.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            let lower_prefix = prefix.to_lowercase();
            tags.retain(|t| t.tag.to_lowercase().starts_with(&lower_prefix));
        }

        let project_cfg = req
            .project_root
            .as_deref()
            .and_then(|root| self.get_project_config(service, root).ok());
        let project_scope = project_cfg.as_ref().map(|cfg| cfg.scope.clone());
        let target_bib_path = project_cfg.and_then(|cfg| cfg.target_bib_path);

        Ok(ZoteroBrowseResult {
            status,
            libraries,
            collections,
            tags,
            project_scope,
            target_bib_path,
        })
    }

    // ─── Items / Search / Details / Merge ───

    async fn fetch_items_for_target(
        &self,
        transport: &ResolvedTransport,
        target: &ScopeTarget,
        params: &ScopedFetchParams<'_>,
        page: &ScopedPage,
    ) -> Result<(Vec<RawZoteroItem>, usize), String> {
        let (library_id, path) = match target {
            ScopeTarget::WholeLibrary(lib_id) => {
                let prefix = self.library_prefix(transport, lib_id)?;
                (lib_id.as_str(), format!("{prefix}/items/top"))
            }
            ScopeTarget::Collection { library_id, key } => {
                validate_key_segment(key)?;
                let prefix = self.library_prefix(transport, library_id)?;
                (library_id.as_str(), format!("{prefix}/collections/{key}/items/top"))
            }
        };

        let mut extra_query = vec![("include".to_string(), "data,bibtex".to_string())];
        if let Some(q) = params.query.map(str::trim).filter(|s| !s.is_empty()) {
            extra_query.push(("q".to_string(), q.to_string()));
            extra_query.push(("qmode".to_string(), "everything".to_string()));
        }
        for tag in params.req_tags {
            let t = tag.trim();
            if !t.is_empty() {
                extra_query.push(("tag".to_string(), t.to_string()));
            }
        }

        let (values, total) = self
            .fetch_paginated_array_from(
                transport,
                &path,
                &extra_query,
                page.start_offset,
                page.per_target_limit,
                page.reference_goal,
            )
            .await?;

        let parsed = values
            .into_iter()
            .filter_map(|val| parse_raw_item(library_id, val))
            .collect();
        Ok((parsed, total))
    }

    async fn fetch_scoped_raw_items(
        &self,
        service: &ServiceContext,
        transport: &ResolvedTransport,
        params: ScopedFetchParams<'_>,
    ) -> Result<(Vec<RawZoteroItem>, usize, HashMap<String, String>, ZoteroSearchScopeMode), String> {
        let project_config = params
            .project_root
            .map(|root| self.get_project_config(service, root))
            .transpose()?;
        let libraries = self.fetch_libraries(transport).await?;
        let library_names: HashMap<String, String> = libraries
            .iter()
            .map(|l| (l.id.clone(), l.name.clone()))
            .collect();

        // Only fetch collections if we need collection-tree descendant expansion.
        let needs_collections = params.collection_key.is_some()
            || project_config
                .as_ref()
                .is_some_and(|c| c.scope.mode == ZoteroScopeMode::Custom && !c.scope.collections.is_empty());

        let mut all_collections = Vec::new();
        if needs_collections {
            for lib in &libraries {
                if let Ok(cols) = self.fetch_collections_for_library(transport, &lib.id).await {
                    all_collections.extend(cols);
                }
            }
        }

        let plan = resolve_scope_plan(
            project_config.as_ref().map(|c| &c.scope),
            params.scope_mode,
            &libraries,
            &all_collections,
            params.library_id,
            params.collection_key,
        );

        let scope_tag_set: Vec<String> = plan
            .scope_tags
            .iter()
            .map(|t| t.to_lowercase())
            .collect();
        let req_tag_set: Vec<String> = params
            .req_tags
            .iter()
            .map(|t| t.trim().to_lowercase())
            .filter(|t| !t.is_empty())
            .collect();

        let page = plan.page(params.offset, params.limit);
        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut items = Vec::new();
        let mut capped_server_total = 0usize;
        let mut any_capped = false;

        for target in &plan.targets {
            let (fetched, server_total) = self
                .fetch_items_for_target(transport, target, &params, &page)
                .await?;
            if server_total > fetched.len() {
                any_capped = true;
            }
            capped_server_total = capped_server_total.saturating_add(server_total);

            for raw in fetched {
                if is_non_reference_item_type(&raw.data) {
                    continue;
                }
                if !seen.insert((raw.library_id.clone(), raw.key.clone())) {
                    continue;
                }
                if !matches_tag_filters(&raw.data, &scope_tag_set, &req_tag_set) {
                    continue;
                }
                items.push(raw);
            }
        }

        let total_results = if any_capped {
            capped_server_total.max(items.len())
        } else {
            items.len()
        };

        if let Some(limit) = params.limit {
            items = items.into_iter().skip(page.skip).take(limit).collect();
        }
        Ok((items, total_results, library_names, plan.effective_scope))
    }

    pub async fn search(
        &self,
        service: &ServiceContext,
        req: ZoteroSearchRequest,
    ) -> Result<ZoteroSearchResult, String> {
        let (_, transport) = self.resolve_transport(req.local_only).await?;
        let limit = req
            .limit
            .unwrap_or(DEFAULT_SEARCH_LIMIT)
            .clamp(1, MAX_SEARCH_LIMIT);

        let (page_items, total_results, library_names, effective_scope) = self
            .fetch_scoped_raw_items(
                service,
                &transport,
                ScopedFetchParams {
                    project_root: req.project_root.as_deref(),
                    scope_mode: req.scope_mode,
                    query: req.query.as_deref(),
                    library_id: req.library_id.as_deref(),
                    collection_key: req.collection_key.as_deref(),
                    req_tags: &req.tags,
                    offset: req.offset,
                    limit: Some(limit),
                },
            )
            .await?;
        let has_more = has_more_results(req.offset, page_items.len(), total_results);

        let bbt_keys = match &transport {
            ResolvedTransport::Local {
                bbt_rpc_url,
                bbt_available: true,
                ..
            } => {
                self.bbt_fetch_citekeys(bbt_rpc_url, &page_items, &library_names)
                    .await
            }
            _ => HashMap::new(),
        };

        let items = page_items
            .iter()
            .map(|raw| {
                let bbt_key = bbt_keys.get(&(raw.library_id.clone(), raw.key.clone())).map(String::as_str);
                build_item_summary(raw, bbt_key)
            })
            .collect();

        Ok(ZoteroSearchResult {
            items,
            total_results,
            has_more,
            effective_scope,
        })
    }

    async fn fetch_single_raw_item(
        &self,
        transport: &ResolvedTransport,
        item_ref: &ZoteroItemRef,
    ) -> Result<RawZoteroItem, String> {
        validate_key_segment(&item_ref.key)?;
        let prefix = self.library_prefix(transport, &item_ref.library_id)?;
        let path = format!("{prefix}/items/{}", item_ref.key);
        let query = vec![
            ("format".to_string(), "json".to_string()),
            ("include".to_string(), "data,bibtex".to_string()),
        ];
        let fetch = self.api_get(transport, &path, &query, None).await?;
        let HttpFetch::Ok { body, .. } = fetch else {
            return Err(format!("Item {} not returned by Zotero.", item_ref.key));
        };
        let val: Value = serde_json::from_str(&body)
            .map_err(|e| format!("Invalid Zotero item JSON for {}: {e}", item_ref.key))?;
        parse_raw_item(&item_ref.library_id, val)
            .ok_or_else(|| format!("Malformed Zotero item payload for {}.", item_ref.key))
    }

    async fn fetch_children(
        &self,
        transport: &ResolvedTransport,
        library_id: &str,
        parent_key: &str,
    ) -> Vec<Value> {
        if validate_key_segment(parent_key).is_err() {
            return Vec::new();
        }
        let Ok(prefix) = self.library_prefix(transport, library_id) else {
            return Vec::new();
        };
        let path = format!("{prefix}/items/{parent_key}/children");
        self.fetch_paginated_array(transport, &path, &[], None)
            .await
            .map(|(vals, _)| vals)
            .unwrap_or_default()
    }

    async fn fetch_fulltext(
        &self,
        transport: &ResolvedTransport,
        library_id: &str,
        item_key: &str,
    ) -> Option<(String, bool)> {
        validate_key_segment(item_key).ok()?;
        let prefix = self.library_prefix(transport, library_id).ok()?;
        let path = format!("{prefix}/items/{item_key}/fulltext");
        let HttpFetch::Ok { body, .. } = self.api_get(transport, &path, &[], None).await.ok()? else {
            return None;
        };
        let parsed: Value = serde_json::from_str(&body).ok()?;
        let content = parsed.get("content").and_then(Value::as_str)?;
        let trimmed = content.trim();
        if trimmed.is_empty() {
            return None;
        }
        let char_count = trimmed.chars().count();
        if char_count > FULLTEXT_MAX_CHARS {
            let truncated: String = trimmed.chars().take(FULLTEXT_MAX_CHARS).collect();
            Some((truncated, true))
        } else {
            Some((trimmed.to_string(), false))
        }
    }

    async fn resolve_bibtex_for_items(
        &self,
        transport: &ResolvedTransport,
        raw_items: &[RawZoteroItem],
        library_names: &HashMap<String, String>,
    ) -> Vec<(String, String)> {
        let bbt_rpc_url = match transport {
            ResolvedTransport::Local {
                bbt_rpc_url,
                bbt_available: true,
                ..
            } => Some(bbt_rpc_url.as_str()),
            _ => None,
        };
        let bbt_keys = if let Some(rpc_url) = bbt_rpc_url {
            self.bbt_fetch_citekeys(rpc_url, raw_items, library_names)
                .await
        } else {
            HashMap::new()
        };

        let resolved_citekeys: Vec<String> = raw_items
            .iter()
            .map(|raw| {
                let bbt_key = bbt_keys
                    .get(&(raw.library_id.clone(), raw.key.clone()))
                    .map(String::as_str);
                resolve_citekey(raw, bbt_key)
            })
            .collect();

        // When BBT is available, attempt batch BBT BibTeX export per library.
        let mut bbt_bibtex_by_lib: HashMap<String, HashMap<String, String>> = HashMap::new();
        if let Some(rpc_url) = bbt_rpc_url {
            let mut keys_by_lib: HashMap<&str, Vec<String>> = HashMap::new();
            for (raw, ck) in raw_items.iter().zip(resolved_citekeys.iter()) {
                if bbt_keys.contains_key(&(raw.library_id.clone(), raw.key.clone())) {
                    keys_by_lib
                        .entry(raw.library_id.as_str())
                        .or_default()
                        .push(ck.clone());
                }
            }
            for (lib_id, cks) in keys_by_lib {
                let lib_name = if lib_id == "user" {
                    None
                } else {
                    library_names.get(lib_id).map(String::as_str)
                };
                let exported = self.bbt_export_bibtex(rpc_url, &cks, lib_name).await;
                if !exported.is_empty() {
                    bbt_bibtex_by_lib.insert(lib_id.to_string(), exported);
                }
            }
        }

        raw_items
            .iter()
            .zip(resolved_citekeys.into_iter())
            .map(|(raw, citekey)| {
                let lower = citekey.to_ascii_lowercase();
                let bib = bbt_bibtex_by_lib
                    .get(&raw.library_id)
                    .and_then(|m| m.get(&lower))
                    .cloned()
                    .or_else(|| {
                        raw.native_bibtex
                            .as_deref()
                            .map(str::trim)
                            .filter(|b| !b.is_empty())
                            .map(|b| rewrite_entry_citekey(b, &citekey))
                    })
                    .unwrap_or_else(|| synthesize_fallback_bibtex(raw, &citekey));
                (citekey, bib)
            })
            .collect()
    }

    pub async fn get_items(
        &self,
        items: &[ZoteroItemRef],
        include_fulltext: bool,
        local_only: bool,
    ) -> Result<Vec<ZoteroItemDetail>, String> {
        if items.is_empty() {
            return Ok(Vec::new());
        }

        let (_, transport) = self.resolve_transport(local_only).await?;
        let has_group = items.iter().any(|i| i.library_id != "user");
        let library_names: HashMap<String, String> = if has_group {
            self.fetch_libraries(&transport)
                .await
                .unwrap_or_default()
                .into_iter()
                .map(|l| (l.id, l.name))
                .collect()
        } else {
            HashMap::new()
        };

        let mut raw_items = Vec::with_capacity(items.len());
        for item_ref in items {
            let raw = self.fetch_single_raw_item(&transport, item_ref).await?;
            raw_items.push(raw);
        }

        let citekeys_and_bibs = self
            .resolve_bibtex_for_items(&transport, &raw_items, &library_names)
            .await;

        let mut details = Vec::with_capacity(raw_items.len());
        for (raw, (citekey, bibtex)) in raw_items.into_iter().zip(citekeys_and_bibs.into_iter()) {
            let mut summary = build_item_summary(&raw, Some(&citekey));
            summary.citekey = citekey;

            let children = self.fetch_children(&transport, &raw.library_id, &raw.key).await;
            let direct_children_count = children.len() as u32;
            let mut notes = Vec::new();
            let mut attachments = Vec::new();
            let mut annotations = Vec::new();
            let mut pdf_keys = Vec::new();

            for child in children {
                let child_key = child
                    .get("key")
                    .and_then(Value::as_str)
                    .or_else(|| child.pointer("/data/key").and_then(Value::as_str))
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let child_data = child.get("data").unwrap_or(&Value::Null);
                let child_type = child_data
                    .get("itemType")
                    .and_then(Value::as_str)
                    .unwrap_or("");

                match child_type {
                    "note" => {
                        if let Some(html) = child_data.get("note").and_then(Value::as_str) {
                            let plain = strip_html_to_text(html);
                            if !plain.is_empty() {
                                notes.push(plain);
                            }
                        }
                    }
                    "attachment" => {
                        let title = child_data
                            .get("title")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        let content_type = non_empty_str(child_data.get("contentType"));
                        let filename = non_empty_str(child_data.get("filename"));
                        let is_pdf = content_type
                            .as_deref()
                            .is_some_and(|ct| ct.eq_ignore_ascii_case("application/pdf"))
                            || filename
                                .as_deref()
                                .is_some_and(|f| f.to_ascii_lowercase().ends_with(".pdf"));
                        if is_pdf && !child_key.is_empty() {
                            pdf_keys.push(child_key.clone());
                        }
                        attachments.push(ZoteroAttachment {
                            key: child_key,
                            title,
                            content_type,
                            filename,
                        });
                    }
                    "annotation" => {
                        if let Some(ann) = parse_annotation(&child_key, &raw.key, child_data) {
                            annotations.push(ann);
                        }
                    }
                    _ => {}
                }
            }

            // Zotero stores PDF highlights/annotations as children of each PDF attachment.
            for pdf_key in &pdf_keys {
                let att_children = self.fetch_children(&transport, &raw.library_id, pdf_key).await;
                for att_child in att_children {
                    let ann_key = att_child
                        .get("key")
                        .and_then(Value::as_str)
                        .or_else(|| att_child.pointer("/data/key").and_then(Value::as_str))
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let ann_data = att_child.get("data").unwrap_or(&Value::Null);
                    if ann_data.get("itemType").and_then(Value::as_str) == Some("annotation") {
                        if let Some(ann) = parse_annotation(&ann_key, pdf_key, ann_data) {
                            annotations.push(ann);
                        }
                    }
                }
            }

            if summary.pdf_attachment_key.is_none() {
                summary.pdf_attachment_key = pdf_keys.first().cloned();
            }
            summary.num_children = summary.num_children.max(direct_children_count);
            summary.has_pdf = summary.pdf_attachment_key.is_some();
            summary.has_notes = Some(!notes.is_empty());
            summary.has_highlights = Some(!annotations.is_empty());

            let (fulltext, fulltext_truncated) = if include_fulltext {
                let mut fetched_ft = None;
                if let Some(pdf_key) = summary.pdf_attachment_key.as_deref() {
                    fetched_ft = self.fetch_fulltext(&transport, &raw.library_id, pdf_key).await;
                }
                if fetched_ft.is_none() {
                    fetched_ft = self.fetch_fulltext(&transport, &raw.library_id, &raw.key).await;
                }
                match fetched_ft {
                    Some((text, truncated)) => (Some(text), truncated),
                    None => (None, false),
                }
            } else {
                (None, false)
            };

            let abstract_text = non_empty_str(raw.data.get("abstractNote"));
            details.push(ZoteroItemDetail {
                summary,
                abstract_text,
                notes,
                annotations,
                attachments,
                bibtex,
                fulltext,
                fulltext_truncated,
            });
        }

        Ok(details)
    }

    pub async fn prepare_bib_merge(
        &self,
        service: &ServiceContext,
        project_root: &str,
        existing_content: &str,
        mode: ZoteroBibMergeMode,
        items: Option<&[ZoteroItemRef]>,
        local_only: bool,
    ) -> Result<ZoteroBibMergeResponse, String> {
        let (_, transport) = self.resolve_transport(local_only).await?;
        let project_config = self.get_project_config(service, project_root)?;

        let (raw_items, library_names) = match mode {
            ZoteroBibMergeMode::Scope => {
                let (fetched, _, lib_names, _) = self
                    .fetch_scoped_raw_items(
                        service,
                        &transport,
                        ScopedFetchParams {
                            project_root: Some(project_root),
                            scope_mode: Some(ZoteroSearchScopeMode::Project),
                            query: None,
                            library_id: None,
                            collection_key: None,
                            req_tags: &[],
                            offset: 0,
                            limit: None,
                        },
                    )
                    .await?;
                (fetched, lib_names)
            }
            ZoteroBibMergeMode::Items => {
                let refs = items.unwrap_or(&[]);
                if refs.is_empty() {
                    return Ok(ZoteroBibMergeResponse {
                        merged_bibtex: existing_content.to_string(),
                        citekeys: Vec::new(),
                        added_count: 0,
                        updated_count: 0,
                        unchanged_count: 0,
                        total_items: 0,
                        item_key_map: project_config.item_key_map,
                    });
                }
                let has_group = refs.iter().any(|r| r.library_id != "user");
                let lib_names: HashMap<String, String> = if has_group {
                    self.fetch_libraries(&transport)
                        .await
                        .unwrap_or_default()
                        .into_iter()
                        .map(|l| (l.id, l.name))
                        .collect()
                } else {
                    HashMap::new()
                };
                let mut fetched = Vec::with_capacity(refs.len());
                let mut seen = HashSet::new();
                for item_ref in refs {
                    if !seen.insert((item_ref.library_id.clone(), item_ref.key.clone())) {
                        continue;
                    }
                    let raw = self.fetch_single_raw_item(&transport, item_ref).await?;
                    fetched.push(raw);
                }
                (fetched, lib_names)
            }
        };

        let resolved = self
            .resolve_bibtex_for_items(&transport, &raw_items, &library_names)
            .await;

        let incoming: Vec<IncomingBibEntry> = raw_items
            .iter()
            .zip(resolved.into_iter())
            .map(|(raw, (citekey, bibtex))| IncomingBibEntry {
                item_uid: format!("{}:{}", raw.library_id, raw.key),
                citekey,
                bibtex,
            })
            .collect();

        let total_items = incoming.len();
        let merge_result = merge_bibtex(
            existing_content,
            &incoming,
            &project_config.item_key_map,
            project_config.duplicate_behavior,
        );

        // Preserve input order of final (possibly disambiguated) citekeys so callers
        // such as Quick Cite can insert `\cite{k1,k2}` cleanly.
        let citekeys: Vec<String> = incoming
            .iter()
            .filter_map(|inc| merge_result.key_map.get(&inc.item_uid).cloned())
            .collect();

        Ok(ZoteroBibMergeResponse {
            merged_bibtex: merge_result.merged_bibtex,
            citekeys,
            added_count: merge_result.added_keys.len(),
            updated_count: merge_result.updated_keys.len(),
            unchanged_count: merge_result.unchanged_count,
            total_items,
            item_key_map: merge_result.key_map,
        })
    }
}

// ─── Parsing, Formatting & Utility Helpers ───

fn write_json_atomic<T: Serialize>(
    path: &Path,
    value: &T,
    restrict_permissions: bool,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory {}: {e}", parent.display()))?;
    }
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid config path: {}", path.display()))?;
    let mut temp = NamedTempFile::new_in(parent)
        .map_err(|e| format!("Failed to create temporary config file: {e}"))?;

    #[cfg(unix)]
    if restrict_permissions {
        use std::os::unix::fs::PermissionsExt;
        temp.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("Failed to set 0600 permissions on Zotero config: {e}"))?;
    }
    #[cfg(not(unix))]
    let _ = restrict_permissions;

    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| format!("Failed to serialize Zotero config: {e}"))?;
    temp.write_all(&bytes)
        .map_err(|e| format!("Failed to write Zotero config: {e}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|e| format!("Failed to flush Zotero config: {e}"))?;
    temp.persist(path)
        .map_err(|e| format!("Failed to save Zotero config {}: {}", path.display(), e.error))?;
    Ok(())
}

fn normalize_relative_bib_path(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim().replace('\\', "/");
    let trimmed = cleaned.trim_start_matches("./").trim_start_matches('/');
    if trimmed.is_empty() {
        return Err("Target .bib path cannot be empty.".into());
    }
    let parts: Vec<&str> = trimmed.split('/').filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || parts.iter().any(|p| *p == "." || *p == "..") {
        return Err(format!("Invalid relative .bib path: {raw}"));
    }
    if parts.len() == 1 && parts[0] == ".bib" {
        return Ok("references.bib".to_string());
    }
    Ok(parts.join("/"))
}

fn validate_key_segment(key: &str) -> Result<(), String> {
    let trimmed = key.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
    {
        return Err(format!("Invalid Zotero key: {key}"));
    }
    Ok(())
}

fn parse_delay_seconds(value: Option<&HeaderValue>) -> Option<u64> {
    let text = value?.to_str().ok()?.trim();
    if let Ok(secs) = text.parse::<u64>() {
        return Some(secs);
    }
    if let Ok(float_secs) = text.parse::<f64>() {
        if float_secs.is_finite() && float_secs >= 0.0 {
            return Some(float_secs.ceil() as u64);
        }
    }
    None
}

fn normalize_parent_key(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        _ => None,
    }
}

fn non_empty_str(value: Option<&Value>) -> Option<String> {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn parse_raw_item(library_id: &str, val: Value) -> Option<RawZoteroItem> {
    let key = val
        .get("key")
        .and_then(Value::as_str)
        .or_else(|| val.pointer("/data/key").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let data = val.get("data").cloned().unwrap_or(Value::Null);
    let meta = val.get("meta").cloned().unwrap_or(Value::Null);
    let links = val.get("links").cloned().unwrap_or(Value::Null);
    let native_bibtex = val
        .get("bibtex")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    Some(RawZoteroItem {
        key,
        library_id: library_id.to_string(),
        data,
        meta,
        links,
        native_bibtex,
    })
}

fn is_non_reference_item_type(data: &Value) -> bool {
    matches!(
        data.get("itemType").and_then(Value::as_str),
        Some("note" | "attachment" | "annotation")
    )
}

fn extract_item_tags(data: &Value) -> Vec<String> {
    let mut tags = Vec::new();
    let mut seen = HashSet::new();
    if let Some(arr) = data.get("tags").and_then(Value::as_array) {
        for entry in arr {
            if let Some(tag) = entry.get("tag").and_then(Value::as_str).map(str::trim) {
                if !tag.is_empty() && seen.insert(tag.to_lowercase()) {
                    tags.push(tag.to_string());
                }
            }
        }
    }
    tags
}

fn matches_tag_filters(data: &Value, scope_tags_or: &[String], req_tags_and: &[String]) -> bool {
    if scope_tags_or.is_empty() && req_tags_and.is_empty() {
        return true;
    }
    let item_tags: HashSet<String> = extract_item_tags(data)
        .into_iter()
        .map(|t| t.to_lowercase())
        .collect();
    if !scope_tags_or.is_empty() && !scope_tags_or.iter().any(|t| item_tags.contains(t)) {
        return false;
    }
    if !req_tags_and.is_empty() && !req_tags_and.iter().all(|t| item_tags.contains(t)) {
        return false;
    }
    true
}

fn extract_authors(data: &Value) -> Vec<String> {
    let Some(creators) = data.get("creators").and_then(Value::as_array) else {
        return Vec::new();
    };
    let format_creator = |c: &Value| -> Option<String> {
        if let Some(name) = non_empty_str(c.get("name")) {
            return Some(name);
        }
        let last = non_empty_str(c.get("lastName"));
        let first = non_empty_str(c.get("firstName"));
        match (last, first) {
            (Some(l), Some(f)) => Some(format!("{l}, {f}")),
            (Some(l), None) => Some(l),
            (None, Some(f)) => Some(f),
            (None, None) => None,
        }
    };

    let authors: Vec<String> = creators
        .iter()
        .filter(|c| c.get("creatorType").and_then(Value::as_str) == Some("author"))
        .filter_map(format_creator)
        .collect();
    if !authors.is_empty() {
        return authors;
    }
    creators.iter().filter_map(format_creator).collect()
}

fn extract_year(data: &Value, meta: &Value) -> Option<String> {
    let candidates = [
        meta.get("parsedDate").and_then(Value::as_str),
        data.get("date").and_then(Value::as_str),
    ];
    for candidate in candidates.into_iter().flatten() {
        let bytes = candidate.as_bytes();
        for window in bytes.windows(4) {
            if window.iter().all(u8::is_ascii_digit) {
                if let Ok(year_str) = std::str::from_utf8(window) {
                    if let Ok(year_num) = year_str.parse::<u32>() {
                        if (1000..=2999).contains(&year_num) {
                            return Some(year_str.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}

fn extract_venue(data: &Value) -> Option<String> {
    for field in [
        "publicationTitle",
        "proceedingsTitle",
        "conferenceName",
        "bookTitle",
        "journalAbbreviation",
        "university",
        "institution",
        "publisher",
        "websiteTitle",
        "blogTitle",
    ] {
        if let Some(v) = non_empty_str(data.get(field)) {
            return Some(v);
        }
    }
    None
}

fn extract_extra_citation_key(data: &Value) -> Option<String> {
    let extra = data.get("extra").and_then(Value::as_str)?;
    for line in extra.lines() {
        let trimmed = line.trim();
        let Some((label, value)) = trimmed.split_once(':') else {
            continue;
        };
        if label.trim().eq_ignore_ascii_case("citation key") {
            let key = value.trim();
            if !key.is_empty() {
                return Some(key.to_string());
            }
        }
    }
    None
}

fn fallback_citekey(raw: &RawZoteroItem) -> String {
    let author_slug = extract_authors(&raw.data)
        .first()
        .map(|a| {
            let surname = a.split(',').next().unwrap_or(a);
            surname
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .map(|c| c.to_ascii_lowercase())
                .collect::<String>()
        })
        .unwrap_or_default();
    let year = extract_year(&raw.data, &raw.meta).unwrap_or_default();
    let key_lower = raw.key.to_ascii_lowercase();
    if !author_slug.is_empty() && !year.is_empty() {
        format!("{author_slug}{year}_{key_lower}")
    } else if !author_slug.is_empty() {
        format!("{author_slug}_{key_lower}")
    } else {
        format!("zotero_{key_lower}")
    }
}

/// Resolve citekey following the strict priority order:
/// 1. BBT `item.citationkey`
/// 2. Zotero native `data.citationKey` (Zotero 8+) or `Citation Key:` in `data.extra`
/// 3. Citekey extracted from Zotero BibTeX export
/// 4. Deterministic fallback (`authorYear_key` or `zotero_<key>`) — never empty
fn resolve_citekey(raw: &RawZoteroItem, bbt_citekey: Option<&str>) -> String {
    if let Some(bbt) = bbt_citekey.map(str::trim).filter(|s| !s.is_empty()) {
        return bbt.to_string();
    }
    if let Some(native) = non_empty_str(raw.data.get("citationKey")) {
        return native;
    }
    if let Some(extra_key) = extract_extra_citation_key(&raw.data) {
        return extra_key;
    }
    if let Some(bib_key) = raw
        .native_bibtex
        .as_deref()
        .and_then(extract_first_citekey)
        .filter(|s| !s.is_empty())
    {
        return bib_key;
    }
    fallback_citekey(raw)
}

fn extract_pdf_attachment_from_links(links: &Value) -> Option<String> {
    let attachment = links.get("attachment")?;
    let att_type = attachment
        .get("attachmentType")
        .or_else(|| attachment.get("type"))
        .and_then(Value::as_str)?;
    if !att_type.eq_ignore_ascii_case("application/pdf") {
        return None;
    }
    let href = attachment.get("href").and_then(Value::as_str)?;
    let last = href.trim_end_matches('/').rsplit('/').next()?;
    let trimmed = last.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn build_item_summary(raw: &RawZoteroItem, bbt_citekey: Option<&str>) -> ZoteroItemSummary {
    let citekey = resolve_citekey(raw, bbt_citekey);
    let item_type = non_empty_str(raw.data.get("itemType")).unwrap_or_else(|| "misc".to_string());
    let title = non_empty_str(raw.data.get("title")).unwrap_or_else(|| "(Untitled)".to_string());
    let authors = extract_authors(&raw.data);
    let year = extract_year(&raw.data, &raw.meta);
    let venue = extract_venue(&raw.data);
    let doi = non_empty_str(raw.data.get("DOI"));
    let url = non_empty_str(raw.data.get("url"));
    let tags = extract_item_tags(&raw.data);
    let collections = raw
        .data
        .get("collections")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let pdf_attachment_key = extract_pdf_attachment_from_links(&raw.links);
    let has_pdf = pdf_attachment_key.is_some();
    let num_children = raw
        .meta
        .get("numChildren")
        .and_then(Value::as_u64)
        .unwrap_or(0) as u32;

    ZoteroItemSummary {
        key: raw.key.clone(),
        library_id: raw.library_id.clone(),
        item_type,
        citekey,
        title,
        authors,
        year,
        venue,
        doi,
        url,
        tags,
        collections,
        num_children,
        has_notes: None,
        has_highlights: None,
        has_pdf,
        pdf_attachment_key,
    }
}

fn parse_annotation(
    annotation_key: &str,
    attachment_key: &str,
    data: &Value,
) -> Option<ZoteroAnnotation> {
    let text = non_empty_str(data.get("annotationText"));
    let comment = non_empty_str(data.get("annotationComment"));
    let page_label = non_empty_str(data.get("annotationPageLabel"));
    let color = non_empty_str(data.get("annotationColor"));
    if text.is_none() && comment.is_none() {
        return None;
    }
    Some(ZoteroAnnotation {
        annotation_key: annotation_key.to_string(),
        attachment_key: attachment_key.to_string(),
        text,
        comment,
        page_label,
        color,
    })
}

fn synthesize_fallback_bibtex(raw: &RawZoteroItem, citekey: &str) -> String {
    let title = non_empty_str(raw.data.get("title")).unwrap_or_else(|| "Untitled".to_string());
    let authors = extract_authors(&raw.data);
    let year = extract_year(&raw.data, &raw.meta);
    let doi = non_empty_str(raw.data.get("DOI"));
    let url = non_empty_str(raw.data.get("url"));

    let mut lines = vec![format!("@misc{{{citekey},")];
    lines.push(format!("  title = {{{}}},", escape_bibtex_value(&title)));
    if !authors.is_empty() {
        lines.push(format!(
            "  author = {{{}}},",
            escape_bibtex_value(&authors.join(" and "))
        ));
    }
    if let Some(y) = year {
        lines.push(format!("  year = {{{y}}},"));
    }
    if let Some(d) = doi {
        lines.push(format!("  doi = {{{}}},", escape_bibtex_value(&d)));
    }
    if let Some(u) = url {
        lines.push(format!("  url = {{{}}},", escape_bibtex_value(&u)));
    }
    if let Some(last) = lines.last_mut() {
        if last.ends_with(',') {
            last.pop();
        }
    }
    lines.push("}".to_string());
    lines.join("\n")
}

fn escape_bibtex_value(value: &str) -> String {
    value.replace('{', "\\{").replace('}', "\\}")
}

/// Strip Zotero note HTML into clean readable plain text.
pub(crate) fn strip_html_to_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut chars = html.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '<' {
            let mut tag = String::new();
            for tc in chars.by_ref() {
                if tc == '>' {
                    break;
                }
                tag.push(tc);
            }
            let normalized = tag.trim().to_ascii_lowercase();
            let name = normalized
                .trim_start_matches('/')
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_end_matches('/');
            let is_closing = normalized.starts_with('/');
            if name == "br"
                || (is_closing
                    && matches!(
                        name,
                        "p" | "div" | "li" | "tr" | "blockquote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
                    ))
            {
                out.push('\n');
            }
        } else if ch == '&' {
            let mut entity = String::new();
            let mut closed = false;
            while let Some(&ec) = chars.peek() {
                if ec == ';' {
                    chars.next();
                    closed = true;
                    break;
                }
                if ec.is_whitespace() || ec == '<' || entity.len() >= 10 {
                    break;
                }
                entity.push(ec);
                chars.next();
            }
            if closed {
                if let Some(decoded) = decode_html_entity(&entity) {
                    out.push(decoded);
                } else {
                    out.push('&');
                    out.push_str(&entity);
                    out.push(';');
                }
            } else {
                out.push('&');
                out.push_str(&entity);
            }
        } else {
            out.push(ch);
        }
    }

    let lines: Vec<String> = out
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect();
    lines.join("\n")
}

fn decode_html_entity(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

/// Public helper exposed for callers generating safe default `.bib` filenames.
#[allow(dead_code)]
pub fn default_bib_filename(name: &str) -> String {
    safe_bib_filename(name)
}

// ─── WorkspaceMcp Read-Only Zotero Tools ───

const MCP_DEFAULT_SEARCH_LIMIT: usize = 20;
const MCP_MAX_SEARCH_LIMIT: usize = 50;
const MCP_MAX_GET_ITEMS: usize = 10;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BrowseToolInput {
    library_id: Option<String>,
    collection_key: Option<String>,
    tag_prefix: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SearchToolInput {
    query: Option<String>,
    scope: Option<ZoteroSearchScopeMode>,
    library_id: Option<String>,
    collection_key: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
    limit: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GetItemRefInput {
    library_id: Option<String>,
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GetItemToolInput {
    items: Vec<GetItemRefInput>,
    #[serde(default)]
    include_fulltext: bool,
}

fn zotero_browse_input() -> Value {
    json!({
        "type": "object",
        "properties": {
            "libraryId": { "type": "string" },
            "collectionKey": { "type": "string" },
            "tagPrefix": { "type": "string" }
        },
        "additionalProperties": false
    })
}

fn zotero_search_input() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string" },
            "scope": { "type": "string", "enum": ["project", "all"] },
            "libraryId": { "type": "string" },
            "collectionKey": { "type": "string" },
            "tags": { "type": "array", "items": { "type": "string" } },
            "limit": { "type": "integer" }
        },
        "additionalProperties": false
    })
}

fn zotero_get_item_input() -> Value {
    json!({
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "libraryId": { "type": "string" },
                        "key": { "type": "string" }
                    },
                    "required": ["key"]
                }
            },
            "includeFulltext": { "type": "boolean" }
        },
        "required": ["items"],
        "additionalProperties": false
    })
}

fn run_zotero_browse(call: ToolCall) -> ToolFuture {
    Box::pin(async move {
        let input: BrowseToolInput = match serde_json::from_value(call.arguments) {
            Ok(input) => input,
            Err(error) => return tool_result(Err(format!("invalid_input: {error}"))),
        };
        if call.window.service.agent_project_role() != ProjectRole::Author {
            return tool_result(Err(REVIEWER_UNAVAILABLE.into()));
        }
        let local_only = false;
        let result = call
            .window
            .service
            .zotero
            .browse(
                &call.window.service,
                ZoteroBrowseRequest {
                    project_root: Some(call.source_root),
                    library_id: input.library_id,
                    collection_key: input.collection_key,
                    tag_prefix: input.tag_prefix,
                    local_only,
                },
            )
            .await
            .and_then(|res| serde_json::to_value(res).map_err(|e| e.to_string()));
        tool_result(result)
    })
}

fn run_zotero_search(call: ToolCall) -> ToolFuture {
    Box::pin(async move {
        let input: SearchToolInput = match serde_json::from_value(call.arguments) {
            Ok(input) => input,
            Err(error) => return tool_result(Err(format!("invalid_input: {error}"))),
        };
        if call.window.service.agent_project_role() != ProjectRole::Author {
            return tool_result(Err(REVIEWER_UNAVAILABLE.into()));
        }
        let local_only = false;
        let limit = input
            .limit
            .unwrap_or(MCP_DEFAULT_SEARCH_LIMIT)
            .clamp(1, MCP_MAX_SEARCH_LIMIT);
        let result = call
            .window
            .service
            .zotero
            .search(
                &call.window.service,
                ZoteroSearchRequest {
                    project_root: Some(call.source_root),
                    scope_mode: input.scope,
                    query: input.query,
                    library_id: input.library_id,
                    collection_key: input.collection_key,
                    tags: input.tags,
                    offset: 0,
                    limit: Some(limit),
                    local_only,
                },
            )
            .await
            .and_then(|res| serde_json::to_value(res).map_err(|e| e.to_string()));
        tool_result(result)
    })
}

fn run_zotero_get_item(call: ToolCall) -> ToolFuture {
    Box::pin(async move {
        let input: GetItemToolInput = match serde_json::from_value(call.arguments) {
            Ok(input) => input,
            Err(error) => return tool_result(Err(format!("invalid_input: {error}"))),
        };
        if input.items.is_empty() || input.items.len() > MCP_MAX_GET_ITEMS {
            return tool_result(Err(format!(
                "invalid_input: items must contain between 1 and {MCP_MAX_GET_ITEMS} entries"
            )));
        }
        let mut refs = Vec::with_capacity(input.items.len());
        for item in input.items {
            let key = item.key.trim().to_string();
            if key.is_empty() {
                return tool_result(Err("invalid_input: item key must not be empty".into()));
            }
            let library_id = item
                .library_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("user")
                .to_string();
            refs.push(ZoteroItemRef { library_id, key });
        }
        if call.window.service.agent_project_role() != ProjectRole::Author {
            return tool_result(Err(REVIEWER_UNAVAILABLE.into()));
        }
        let local_only = false;
        let result = call
            .window
            .service
            .zotero
            .get_items(&refs, input.include_fulltext, local_only)
            .await
            .and_then(|details| {
                serde_json::to_value(details)
                    .map(|items| json!({ "items": items }))
                    .map_err(|e| e.to_string())
            });
        tool_result(result)
    })
}

pub(crate) const TOOLS: &[ToolDef] = &[
    ToolDef {
        name: "zotero_browse",
        description: "Scope, collections, tags, optional targetBibPath.",
        input: zotero_browse_input,
        waits_on_app: true,
        run: run_zotero_browse,
    },
    ToolDef {
        name: "zotero_search",
        description: "Search project scope or all Zotero.",
        input: zotero_search_input,
        waits_on_app: true,
        run: run_zotero_search,
    },
    ToolDef {
        name: "zotero_get_item",
        description: "Get 1-10 items with BibTeX, abstracts, notes and highlights.",
        input: zotero_get_item_input,
        waits_on_app: true,
        run: run_zotero_get_item,
    },
];

#[cfg(test)]
mod tests;
