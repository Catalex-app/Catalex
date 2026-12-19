use super::*;
use crate::host::ServiceState;
use crate::project_storage::{relocate_project, ProjectRole, Relocation};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tempfile::TempDir;
use tokio::net::TcpListener;

type TestResult = Result<(), Box<dyn std::error::Error>>;

#[derive(Clone, Default)]
struct MockZoteroServerState {
    local_status_override: Arc<Mutex<Option<StatusCode>>>,
    collections_status_override: Arc<Mutex<HashMap<String, StatusCode>>>,
    last_items_limit: Arc<Mutex<Option<usize>>>,
    web_request_count: Arc<AtomicUsize>,
    rate_limit_remaining: Arc<AtomicUsize>,
    return_304_once: Arc<AtomicUsize>,
    transient_web_error: Arc<AtomicUsize>,
    bbt_ready: Arc<Mutex<bool>>,
    bbt_export_fail: Arc<Mutex<bool>>,
    bbt_citekeys: Arc<Mutex<HashMap<String, String>>>,
    bbt_exports: Arc<Mutex<HashMap<String, String>>>,
    collections: Arc<Mutex<HashMap<String, Vec<Value>>>>,
    groups: Arc<Mutex<Vec<Value>>>,
    tags: Arc<Mutex<HashMap<String, Vec<Value>>>>,
    items: Arc<Mutex<HashMap<String, Vec<Value>>>>,
    children: Arc<Mutex<HashMap<String, Vec<Value>>>>,
    fulltext: Arc<Mutex<HashMap<String, String>>>,
    valid_api_keys: Arc<Mutex<HashMap<String, (u64, String)>>>,
}

fn paginated_json(all: &[Value], params: &HashMap<String, String>) -> Response {
    let start = params
        .get("start")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(0);
    let limit = params
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(25);
    let slice: Vec<Value> = all.iter().skip(start).take(limit).cloned().collect();
    let body = serde_json::to_string(&slice).unwrap_or_else(|_| "[]".to_string());
    let mut headers = HeaderMap::new();
    if let Ok(total_val) = HeaderValue::from_str(&all.len().to_string()) {
        headers.insert("total-results", total_val);
    }
    headers.insert("content-type", HeaderValue::from_static("application/json"));
    (StatusCode::OK, headers, body).into_response()
}

fn filter_items(items: &[Value], params: &HashMap<String, String>) -> Vec<Value> {
    let q = params.get("q").map(|s| s.to_lowercase());
    let tag_filter = params.get("tag").map(|s| s.to_lowercase());
    items
        .iter()
        .filter(|item| {
            if let Some(ref query) = q {
                let text = serde_json::to_string(item).unwrap_or_default().to_lowercase();
                if !text.contains(query) {
                    return false;
                }
            }
            if let Some(ref tag) = tag_filter {
                let has_tag = item
                    .pointer("/data/tags")
                    .and_then(Value::as_array)
                    .is_some_and(|arr| {
                        arr.iter().any(|t| {
                            t.get("tag")
                                .and_then(Value::as_str)
                                .is_some_and(|s| s.to_lowercase() == *tag)
                        })
                    });
                if !has_tag {
                    return false;
                }
            }
            true
        })
        .cloned()
        .collect()
}

fn maybe_status_gate(state: &MockZoteroServerState, is_web: bool) -> Option<Response> {
    if is_web {
        state.web_request_count.fetch_add(1, Ordering::SeqCst);
        if state
            .transient_web_error
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| v.checked_sub(1))
            .is_ok()
        {
            return Some((StatusCode::SERVICE_UNAVAILABLE, "temporary outage").into_response());
        }
    } else if let Ok(guard) = state.local_status_override.lock() {
        if let Some(code) = *guard {
            return Some((code, "local api disabled").into_response());
        }
    }

    if state
        .return_304_once
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| v.checked_sub(1))
        .is_ok()
    {
        return Some(StatusCode::NOT_MODIFIED.into_response());
    }

    if state
        .rate_limit_remaining
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| v.checked_sub(1))
        .is_ok()
    {
        let mut headers = HeaderMap::new();
        headers.insert("retry-after", HeaderValue::from_static("0"));
        headers.insert("backoff", HeaderValue::from_static("0"));
        return Some((StatusCode::TOO_MANY_REQUESTS, headers, "rate limited").into_response());
    }
    None
}

async fn spawn_mock_server(
    state: MockZoteroServerState,
    is_web: bool,
) -> Result<(String, tokio::task::JoinHandle<()>), Box<dyn std::error::Error>> {
    let app = Router::new()
        .route(
            "/keys/{api_key}",
            get(
                move |State(st): State<MockZoteroServerState>, AxumPath(api_key): AxumPath<String>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let found = st
                        .valid_api_keys
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&api_key).cloned());
                    match found {
                        Some((uid, username)) => {
                            let body = json!({
                                "key": api_key,
                                "userID": uid,
                                "username": username,
                            })
                            .to_string();
                            (StatusCode::OK, body).into_response()
                        }
                        None => (StatusCode::FORBIDDEN, "Invalid key").into_response(),
                    }
                },
            ),
        )
        .route(
            "/users/{uid}/groups",
            get(
                move |State(st): State<MockZoteroServerState>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let groups = st.groups.lock().map(|g| g.clone()).unwrap_or_default();
                    paginated_json(&groups, &params)
                },
            ),
        )
        .route(
            "/users/{uid}/collections",
            get(
                move |State(st): State<MockZoteroServerState>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    if let Some(code) = st
                        .collections_status_override
                        .lock()
                        .ok()
                        .and_then(|m| m.get("user").copied())
                    {
                        return (code, "collections error").into_response();
                    }
                    let cols = st
                        .collections
                        .lock()
                        .ok()
                        .and_then(|m| m.get("user").cloned())
                        .unwrap_or_default();
                    paginated_json(&cols, &params)
                },
            ),
        )
        .route(
            "/groups/{gid}/collections",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath(gid): AxumPath<String>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let key = format!("group:{gid}");
                    if let Some(code) = st
                        .collections_status_override
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).copied())
                    {
                        return (code, "group collections error").into_response();
                    }
                    let cols = st
                        .collections
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).cloned())
                        .unwrap_or_default();
                    paginated_json(&cols, &params)
                },
            ),
        )
        .route(
            "/users/{uid}/tags",
            get(
                move |State(st): State<MockZoteroServerState>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let tags = st
                        .tags
                        .lock()
                        .ok()
                        .and_then(|m| m.get("user").cloned())
                        .unwrap_or_default();
                    paginated_json(&tags, &params)
                },
            ),
        )
        .route(
            "/groups/{gid}/tags",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath(gid): AxumPath<String>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let key = format!("group:{gid}");
                    let tags = st
                        .tags
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).cloned())
                        .unwrap_or_default();
                    paginated_json(&tags, &params)
                },
            ),
        )
        .route(
            "/users/{uid}/items/top",
            get(
                move |State(st): State<MockZoteroServerState>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    if let Some(lim) = params.get("limit").and_then(|s| s.parse::<usize>().ok()) {
                        if let Ok(mut guard) = st.last_items_limit.lock() {
                            *guard = Some(lim);
                        }
                    }
                    let items = st
                        .items
                        .lock()
                        .ok()
                        .and_then(|m| m.get("user").cloned())
                        .unwrap_or_default();
                    let filtered = filter_items(&items, &params);
                    paginated_json(&filtered, &params)
                },
            ),
        )
        .route(
            "/groups/{gid}/items/top",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath(gid): AxumPath<String>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let key = format!("group:{gid}");
                    let items = st
                        .items
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).cloned())
                        .unwrap_or_default();
                    let filtered = filter_items(&items, &params);
                    paginated_json(&filtered, &params)
                },
            ),
        )
        .route(
            "/users/{uid}/collections/{col}/items/top",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath((_uid, col)): AxumPath<(String, String)>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let items: Vec<Value> = st
                        .items
                        .lock()
                        .ok()
                        .and_then(|m| m.get("user").cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|item| {
                            item.pointer("/data/collections")
                                .and_then(Value::as_array)
                                .is_some_and(|arr| {
                                    arr.iter().any(|c| c.as_str() == Some(col.as_str()))
                                })
                        })
                        .collect();
                    let filtered = filter_items(&items, &params);
                    paginated_json(&filtered, &params)
                },
            ),
        )
        .route(
            "/groups/{gid}/collections/{col}/items/top",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath((gid, col)): AxumPath<(String, String)>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let key = format!("group:{gid}");
                    let items: Vec<Value> = st
                        .items
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|item| {
                            item.pointer("/data/collections")
                                .and_then(Value::as_array)
                                .is_some_and(|arr| {
                                    arr.iter().any(|c| c.as_str() == Some(col.as_str()))
                                })
                        })
                        .collect();
                    let filtered = filter_items(&items, &params);
                    paginated_json(&filtered, &params)
                },
            ),
        )
        .route(
            "/users/{uid}/items/{key}",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath((_uid, key)): AxumPath<(String, String)>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let found = st
                        .items
                        .lock()
                        .ok()
                        .and_then(|m| m.get("user").cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .find(|it| it.get("key").and_then(Value::as_str) == Some(key.as_str()));
                    match found {
                        Some(item) => (StatusCode::OK, item.to_string()).into_response(),
                        None => (StatusCode::NOT_FOUND, "not found").into_response(),
                    }
                },
            ),
        )
        .route(
            "/groups/{gid}/items/{key}",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath((gid, key)): AxumPath<(String, String)>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let lib = format!("group:{gid}");
                    let found = st
                        .items
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&lib).cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .find(|it| it.get("key").and_then(Value::as_str) == Some(key.as_str()));
                    match found {
                        Some(item) => (StatusCode::OK, item.to_string()).into_response(),
                        None => (StatusCode::NOT_FOUND, "not found").into_response(),
                    }
                },
            ),
        )
        .route(
            "/users/{uid}/items/{key}/children",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath((_uid, key)): AxumPath<(String, String)>,
                      Query(params): Query<HashMap<String, String>>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let children = st
                        .children
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).cloned())
                        .unwrap_or_default();
                    paginated_json(&children, &params)
                },
            ),
        )
        .route(
            "/users/{uid}/items/{key}/fulltext",
            get(
                move |State(st): State<MockZoteroServerState>,
                      AxumPath((_uid, key)): AxumPath<(String, String)>| async move {
                    if let Some(resp) = maybe_status_gate(&st, is_web) {
                        return resp;
                    }
                    let found = st
                        .fulltext
                        .lock()
                        .ok()
                        .and_then(|m| m.get(&key).cloned());
                    match found {
                        Some(content) => {
                            let body = json!({ "content": content, "indexedPages": 5, "totalPages": 5 }).to_string();
                            (StatusCode::OK, body).into_response()
                        }
                        None => (StatusCode::NOT_FOUND, "no fulltext").into_response(),
                    }
                },
            ),
        )
        .route(
            "/better-bibtex/json-rpc",
            post(
                move |State(st): State<MockZoteroServerState>, body: String| async move {
                    let ready = st.bbt_ready.lock().map(|r| *r).unwrap_or(false);
                    if !ready {
                        return (StatusCode::NOT_FOUND, "BBT not installed").into_response();
                    }
                    let req: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                    match method {
                        "api.ready" => {
                            let resp = json!({
                                "jsonrpc": "2.0",
                                "result": { "zotero": "7.0", "betterbibtex": "6.7" }
                            });
                            (StatusCode::OK, resp.to_string()).into_response()
                        }
                        "item.citationkey" => {
                            let keys: Vec<String> = req
                                .pointer("/params/0")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(Value::as_str)
                                        .map(String::from)
                                        .collect()
                                })
                                .unwrap_or_default();
                            let map = st.bbt_citekeys.lock().map(|m| m.clone()).unwrap_or_default();
                            let mut out = serde_json::Map::new();
                            for k in keys {
                                if let Some(v) = map.get(&k) {
                                    out.insert(k, Value::String(v.clone()));
                                }
                            }
                            let resp = json!({ "jsonrpc": "2.0", "result": out });
                            (StatusCode::OK, resp.to_string()).into_response()
                        }
                        "item.export" => {
                            let fail = st.bbt_export_fail.lock().map(|f| *f).unwrap_or(false);
                            if fail {
                                let resp = json!({
                                    "jsonrpc": "2.0",
                                    "error": { "code": -32000, "message": "export failed" }
                                });
                                return (StatusCode::OK, resp.to_string()).into_response();
                            }
                            let citekeys: Vec<String> = req
                                .pointer("/params/0")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(Value::as_str)
                                        .map(String::from)
                                        .collect()
                                })
                                .unwrap_or_default();
                            let exports = st.bbt_exports.lock().map(|m| m.clone()).unwrap_or_default();
                            let joined = citekeys
                                .iter()
                                .filter_map(|ck| exports.get(ck))
                                .cloned()
                                .collect::<Vec<_>>()
                                .join("\n\n");
                            let resp = json!({ "jsonrpc": "2.0", "result": joined });
                            (StatusCode::OK, resp.to_string()).into_response()
                        }
                        _ => (StatusCode::BAD_REQUEST, "unknown method").into_response(),
                    }
                },
            ),
        )
        .with_state(state);

    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok((format!("http://{addr}"), handle))
}

async fn unused_local_base() -> Result<String, Box<dyn std::error::Error>> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    drop(listener);
    Ok(format!("http://{addr}"))
}

fn make_test_service(
    temp: &TempDir,
    local_base: String,
    bbt_url: String,
    web_base: String,
) -> ServiceContext {
    let data_dir = temp.path().join("data");
    let cache_dir = temp.path().join("cache");
    let resource_dir = temp.path().join("resources");
    let zotero = Arc::new(ZoteroService::with_endpoints(
        data_dir.clone(),
        local_base,
        bbt_url,
        web_base,
    ));
    Arc::new(ServiceState {
        data_dir,
        cache_dir,
        resource_dir,
        reviewer_chat_storage: None,
        bound_project_storage: None,
        claude: Default::default(),
        codex: Default::default(),
        pi: Default::default(),
        antigravity: Default::default(),
        latex: Default::default(),
        verification: Default::default(),
        comments: Default::default(),
        project_files: Default::default(),
        questions: Default::default(),
        zotero,
    })
}

fn sample_item(
    key: &str,
    title: &str,
    author_last: &str,
    year: &str,
    tags: &[&str],
    collections: &[&str],
    bibtex: Option<&str>,
) -> Value {
    let tag_vals: Vec<Value> = tags.iter().map(|t| json!({ "tag": t })).collect();
    let mut obj = json!({
        "key": key,
        "data": {
            "key": key,
            "itemType": "journalArticle",
            "title": title,
            "creators": [{ "creatorType": "author", "firstName": "Ada", "lastName": author_last }],
            "date": year,
            "publicationTitle": "ICML",
            "DOI": format!("10.1000/{key}"),
            "tags": tag_vals,
            "collections": collections,
        },
        "meta": { "parsedDate": year },
        "links": {}
    });
    if let Some(bib) = bibtex {
        if let Some(map) = obj.as_object_mut() {
            map.insert("bibtex".to_string(), Value::String(bib.to_string()));
        }
    }
    obj
}

#[tokio::test]
async fn local_api_paginates_collections_groups_tags_and_items_beyond_100() -> TestResult {
    let state = MockZoteroServerState::default();

    // 135 user collections (spanning 2 pages of limit=100) including nested subcollection.
    let mut user_cols = Vec::new();
    for i in 0..135usize {
        let parent = if i == 1 {
            Value::String("COL_000".to_string())
        } else {
            Value::Bool(false)
        };
        user_cols.push(json!({
            "key": format!("COL_{i:03}"),
            "data": {
                "key": format!("COL_{i:03}"),
                "name": format!("Collection {i}"),
                "parentCollection": parent
            },
            "meta": { "numItems": 2 }
        }));
    }
    if let Ok(mut cols) = state.collections.lock() {
        cols.insert("user".to_string(), user_cols);
        cols.insert(
            "group:42".to_string(),
            vec![json!({
                "key": "GCOL1",
                "data": { "key": "GCOL1", "name": "Shared Papers", "parentCollection": false },
                "meta": { "numItems": 3 }
            })],
        );
    }
    if let Ok(mut groups) = state.groups.lock() {
        groups.push(json!({ "id": 42, "data": { "id": 42, "name": "Lab Group" } }));
    }
    if let Ok(mut tags) = state.tags.lock() {
        tags.insert(
            "user".to_string(),
            vec![
                json!({ "tag": "diffusion", "meta": { "numItems": 8 } }),
                json!({ "tag": "differential", "meta": { "numItems": 2 } }),
                json!({ "tag": "nlp", "meta": { "numItems": 5 } }),
            ],
        );
    }

    // 125 items across 2 pages.
    let mut user_items = Vec::new();
    for i in 0..125usize {
        let key = format!("ITEM{i:03}");
        let ck = format!("author2024_{i:03}");
        let bib = format!("@article{{{ck},\n  title = {{Paper {i}}}\n}}");
        user_items.push(sample_item(
            &key,
            &format!("Paper {i}"),
            "Author",
            "2024",
            &["diffusion"],
            &["COL_000"],
            Some(&bib),
        ));
    }
    if let Ok(mut items) = state.items.lock() {
        items.insert("user".to_string(), user_items);
    }

    let (base, handle) = spawn_mock_server(state, false).await?;
    let temp = TempDir::new()?;
    let project_dir = temp.path().join("paper");
    fs::create_dir_all(&project_dir)?;
    let project_root = project_dir.to_string_lossy().to_string();

    let service = make_test_service(
        &temp,
        base.clone(),
        format!("{base}/better-bibtex/json-rpc"),
        "http://127.0.0.1:9".to_string(),
    );

    let browse = service
        .zotero
        .browse(
            &service,
            ZoteroBrowseRequest {
                project_root: Some(project_root.clone()),
                library_id: None,
                collection_key: None,
                tag_prefix: Some("diff".to_string()),
                local_only: false,
            },
        )
        .await?;

    assert!(browse.status.connected);
    assert_eq!(browse.status.active_transport, ZoteroTransport::Local);
    assert_eq!(browse.status.local_status, ZoteroLocalStatus::Available);
    assert!(!browse.status.bbt_available);
    assert_eq!(browse.libraries.len(), 2);
    assert_eq!(browse.libraries[0].id, "user");
    assert_eq!(browse.libraries[1].id, "group:42");
    assert_eq!(browse.libraries[1].name, "Lab Group");
    assert_eq!(browse.collections.len(), 136);
    assert_eq!(browse.collections[0].parent_key, None);
    assert_eq!(browse.collections[1].parent_key.as_deref(), Some("COL_000"));
    assert_eq!(browse.tags.len(), 2);

    // Full paginated BibTeX merge pulls all 125 items across both pages.
    let merge = service
        .zotero
        .prepare_bib_merge(
            &service,
            &project_root,
            "",
            ZoteroBibMergeMode::Scope,
            None,
            false,
        )
        .await?;
    assert_eq!(merge.total_items, 125);
    assert_eq!(merge.added_count, 125);
    assert_eq!(merge.citekeys.len(), 125);
    assert!(merge.merged_bibtex.contains("@article{author2024_124,"));

    handle.abort();
    Ok(())
}

#[tokio::test]
async fn local_unavailable_falls_back_to_web_and_respects_local_only_guard() -> TestResult {
    let web_state = MockZoteroServerState::default();
    if let Ok(mut keys) = web_state.valid_api_keys.lock() {
        keys.insert("valid_web_key".to_string(), (777, "alice".to_string()));
    }
    if let Ok(mut cols) = web_state.collections.lock() {
        cols.insert(
            "user".to_string(),
            vec![json!({
                "key": "WEB1",
                "data": { "key": "WEB1", "name": "Cloud Col", "parentCollection": false },
                "meta": { "numItems": 1 }
            })],
        );
    }

    let (web_base, web_handle) = spawn_mock_server(web_state.clone(), true).await?;
    let closed_local = unused_local_base().await?;
    let temp = TempDir::new()?;
    let service = make_test_service(
        &temp,
        closed_local.clone(),
        format!("{closed_local}/better-bibtex/json-rpc"),
        web_base.clone(),
    );

    // 1. Not running & no Web API key -> disconnected, not_running.
    let status = service.zotero.status(false).await;
    assert!(!status.connected);
    assert_eq!(status.active_transport, ZoteroTransport::None);
    assert_eq!(status.local_status, ZoteroLocalStatus::NotRunning);

    // 2. Save Web API key -> validates against /keys/{key}, writes 0600 zotero.json.
    let saved_status = service
        .zotero
        .save_web_api_key(&service, "valid_web_key")
        .await?;
    assert!(saved_status.connected);
    assert_eq!(saved_status.active_transport, ZoteroTransport::Web);
    assert!(saved_status.web_configured);
    assert_eq!(saved_status.web_username.as_deref(), Some("alice"));
    assert_eq!(saved_status.web_user_id.as_deref(), Some("777"));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let meta = fs::metadata(temp.path().join("data/zotero.json"))?;
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
    }

    // 3. Normal browse falls back to Web API cleanly.
    let browse = service
        .zotero
        .browse(&service, ZoteroBrowseRequest::default())
        .await?;
    assert_eq!(browse.status.active_transport, ZoteroTransport::Web);
    assert_eq!(browse.collections.len(), 1);
    assert_eq!(browse.collections[0].name, "Cloud Col");

    // 4. Reviewer local_only = true STRICTLY blocks Web API calls even with saved key!
    let count_before = web_state.web_request_count.load(Ordering::SeqCst);
    let reviewer_status = service.zotero.status(true).await;
    assert!(!reviewer_status.connected);
    assert_eq!(reviewer_status.active_transport, ZoteroTransport::None);

    let blocked = service
        .zotero
        .browse(
            &service,
            ZoteroBrowseRequest {
                local_only: true,
                ..Default::default()
            },
        )
        .await;
    assert!(blocked.is_err());
    assert_eq!(
        web_state.web_request_count.load(Ordering::SeqCst),
        count_before,
        "local_only must never contact Web API"
    );

    // 5. Local API disabled (HTTP 403) reports local_api_disabled cleanly.
    let disabled_local_state = MockZoteroServerState::default();
    if let Ok(mut ov) = disabled_local_state.local_status_override.lock() {
        *ov = Some(StatusCode::FORBIDDEN);
    }
    let (disabled_base, disabled_handle) = spawn_mock_server(disabled_local_state, false).await?;
    let service_disabled = make_test_service(
        &temp,
        disabled_base.clone(),
        format!("{disabled_base}/better-bibtex/json-rpc"),
        web_base,
    );
    let st_disabled = service_disabled.zotero.status(false).await;
    assert!(!st_disabled.local_available);
    assert_eq!(st_disabled.local_status, ZoteroLocalStatus::LocalApiDisabled);
    assert_eq!(st_disabled.active_transport, ZoteroTransport::Web);

    web_handle.abort();
    disabled_handle.abort();
    Ok(())
}

#[tokio::test]
async fn bbt_auto_detection_citekey_priority_and_graceful_fallback() -> TestResult {
    let state = MockZoteroServerState::default();
    if let Ok(mut ready) = state.bbt_ready.lock() {
        *ready = true;
    }
    if let Ok(mut cks) = state.bbt_citekeys.lock() {
        cks.insert("ITEM1".to_string(), "bbtPreferred2024".to_string());
    }
    if let Ok(mut exports) = state.bbt_exports.lock() {
        exports.insert(
            "bbtPreferred2024".to_string(),
            "@inproceedings{bbtPreferred2024,\n  title = {Clean BBT Export}\n}".to_string(),
        );
    }

    let item1 = json!({
        "key": "ITEM1",
        "data": {
            "key": "ITEM1",
            "itemType": "conferencePaper",
            "title": "BBT Wins",
            "citationKey": "nativeKey1",
            "extra": "Citation Key: extraKey1",
            "creators": [{ "creatorType": "author", "lastName": "Vaswani" }],
            "date": "2017"
        },
        "bibtex": "@article{bibKey1,\n  title = {Native Bib}\n}"
    });
    let item2 = json!({
        "key": "ITEM2",
        "data": {
            "key": "ITEM2",
            "itemType": "journalArticle",
            "title": "Native Zotero 8 Key Wins",
            "citationKey": "zotero8Key",
            "extra": "Citation Key: extraKey2",
            "date": "2025"
        },
        "bibtex": "@article{bibKey2,\n  title = {Native Bib 2}\n}"
    });
    let item3 = json!({
        "key": "ITEM3",
        "data": {
            "key": "ITEM3",
            "itemType": "journalArticle",
            "title": "Extra Citation Key Wins",
            "extra": "DOI: 10.1/x\nCitation Key: pinnedExtra2023\nOther: y",
            "date": "2023"
        },
        "bibtex": "@article{bibKey3,\n  title = {Native Bib 3}\n}"
    });
    let item4 = json!({
        "key": "ITEM4",
        "data": {
            "key": "ITEM4",
            "itemType": "journalArticle",
            "title": "BibTeX Export Key Wins",
            "date": "2022"
        },
        "bibtex": "@article{fromBibtex2022,\n  title = {Native Bib 4}\n}"
    });
    let item5 = json!({
        "key": "ITEM5",
        "data": {
            "key": "ITEM5",
            "itemType": "journalArticle",
            "title": "Fallback Key Wins",
            "creators": [{ "creatorType": "author", "lastName": "Noether" }],
            "date": "1918"
        }
    });

    if let Ok(mut items) = state.items.lock() {
        items.insert("user".to_string(), vec![item1, item2, item3, item4, item5]);
    }

    let (base, handle) = spawn_mock_server(state.clone(), false).await?;
    let temp = TempDir::new()?;
    let service = make_test_service(
        &temp,
        base.clone(),
        format!("{base}/better-bibtex/json-rpc"),
        "http://127.0.0.1:9".to_string(),
    );

    let status = service.zotero.status(false).await;
    assert!(status.bbt_available);

    let search = service
        .zotero
        .search(&service, ZoteroSearchRequest::default())
        .await?;
    let keys: Vec<(&str, &str)> = search
        .items
        .iter()
        .map(|i| (i.key.as_str(), i.citekey.as_str()))
        .collect();
    assert_eq!(
        keys,
        vec![
            ("ITEM1", "bbtPreferred2024"),
            ("ITEM2", "zotero8Key"),
            ("ITEM3", "pinnedExtra2023"),
            ("ITEM4", "fromBibtex2022"),
            ("ITEM5", "noether1918_item5"),
        ]
    );

    // BBT export used for ITEM1.
    let details = service
        .zotero
        .get_items(
            &[ZoteroItemRef {
                library_id: "user".to_string(),
                key: "ITEM1".to_string(),
            }],
            false,
            false,
        )
        .await?;
    assert_eq!(details.len(), 1);
    assert!(details[0].bibtex.contains("Clean BBT Export"));

    // If BBT export errors, gracefully fall back to Zotero native BibTeX with BBT citekey.
    if let Ok(mut fail) = state.bbt_export_fail.lock() {
        *fail = true;
    }
    let fallback_details = service
        .zotero
        .get_items(
            &[ZoteroItemRef {
                library_id: "user".to_string(),
                key: "ITEM1".to_string(),
            }],
            false,
            false,
        )
        .await?;
    assert_eq!(fallback_details[0].summary.citekey, "bbtPreferred2024");
    assert!(fallback_details[0]
        .bibtex
        .starts_with("@article{bbtPreferred2024,"));
    assert!(fallback_details[0].bibtex.contains("Native Bib"));

    handle.abort();
    Ok(())
}

#[tokio::test]
async fn handles_429_retry_304_not_modified_and_preserves_creds_on_transient_errors() -> TestResult {
    let web_state = MockZoteroServerState::default();
    if let Ok(mut keys) = web_state.valid_api_keys.lock() {
        keys.insert("good_key".to_string(), (99, "researcher".to_string()));
    }
    if let Ok(mut cols) = web_state.collections.lock() {
        cols.insert(
            "user".to_string(),
            vec![json!({
                "key": "C1",
                "data": { "key": "C1", "name": "Survives 429", "parentCollection": false },
                "meta": { "numItems": 0 }
            })],
        );
    }

    let (web_base, handle) = spawn_mock_server(web_state.clone(), true).await?;
    let closed_local = unused_local_base().await?;
    let temp = TempDir::new()?;
    let service = make_test_service(
        &temp,
        closed_local.clone(),
        format!("{closed_local}/better-bibtex/json-rpc"),
        web_base,
    );

    // Reject invalid key without saving.
    let bad = service.zotero.save_web_api_key(&service, "bad_key").await;
    assert!(bad.is_err());
    assert!(!service.zotero.status(false).await.web_configured);

    // Save valid key.
    service.zotero.save_web_api_key(&service, "good_key").await?;

    // 429 with Retry-After: 0 succeeds transparently on retry.
    web_state.rate_limit_remaining.store(1, Ordering::SeqCst);
    let browse = service
        .zotero
        .browse(&service, ZoteroBrowseRequest::default())
        .await?;
    assert_eq!(browse.collections.len(), 1);
    assert_eq!(browse.collections[0].name, "Survives 429");

    // 304 Not Modified returns clean empty / NotModified instead of JSON error.
    let transport = ResolvedTransport::Web {
        api_key: "good_key".to_string(),
        user_id: "99".to_string(),
    };
    web_state.return_304_once.store(1, Ordering::SeqCst);
    let fetch = service
        .zotero
        .api_get(&transport, "users/99/collections", &[], Some(10))
        .await?;
    assert!(matches!(fetch, HttpFetch::NotModified));

    // Transient 503 failure does NOT clear saved Web API credentials.
    web_state.transient_web_error.store(5, Ordering::SeqCst);
    let err = service
        .zotero
        .api_get(&transport, "users/99/collections", &[], None)
        .await;
    assert!(err.is_err());
    let status_after = service.zotero.status(false).await;
    assert!(status_after.web_configured);
    assert_eq!(status_after.web_username.as_deref(), Some("researcher"));

    handle.abort();
    Ok(())
}

#[tokio::test]
async fn get_items_extracts_notes_pdf_annotations_and_caps_fulltext() -> TestResult {
    let state = MockZoteroServerState::default();
    let item = json!({
        "key": "PAPER1",
        "data": {
            "key": "PAPER1",
            "itemType": "journalArticle",
            "title": "Deep Attention",
            "abstractNote": "We introduce attention.",
            "creators": [{ "creatorType": "author", "firstName": "A.", "lastName": "Vaswani" }],
            "date": "2017",
            "tags": [{ "tag": "transformers" }]
        },
        "bibtex": "@article{vaswani2017,\n  title = {Deep Attention}\n}"
    });
    if let Ok(mut items) = state.items.lock() {
        items.insert("user".to_string(), vec![item]);
    }
    if let Ok(mut children) = state.children.lock() {
        children.insert(
            "PAPER1".to_string(),
            vec![
                json!({
                    "key": "NOTE1",
                    "data": {
                        "itemType": "note",
                        "note": "<p>Core <strong>theorem</strong> &amp; proof.</p><p>Second line</p>"
                    }
                }),
                json!({
                    "key": "PDF1",
                    "data": {
                        "itemType": "attachment",
                        "title": "Paper PDF",
                        "contentType": "application/pdf",
                        "filename": "vaswani2017.pdf"
                    }
                }),
            ],
        );
        children.insert(
            "PDF1".to_string(),
            vec![json!({
                "key": "ANN1",
                "data": {
                    "itemType": "annotation",
                    "annotationText": "Attention is all you need.",
                    "annotationComment": "Cite in Section 2",
                    "annotationPageLabel": "3",
                    "annotationColor": "#ffd400"
                }
            })],
        );
    }
    if let Ok(mut ft) = state.fulltext.lock() {
        ft.insert("PDF1".to_string(), "A".repeat(FULLTEXT_MAX_CHARS + 500));
    }

    let (base, handle) = spawn_mock_server(state, false).await?;
    let temp = TempDir::new()?;
    let service = make_test_service(
        &temp,
        base.clone(),
        format!("{base}/better-bibtex/json-rpc"),
        "http://127.0.0.1:9".to_string(),
    );

    let details = service
        .zotero
        .get_items(
            &[ZoteroItemRef {
                library_id: "user".to_string(),
                key: "PAPER1".to_string(),
            }],
            true,
            false,
        )
        .await?;

    assert_eq!(details.len(), 1);
    let d = &details[0];
    assert_eq!(d.abstract_text.as_deref(), Some("We introduce attention."));
    assert_eq!(d.summary.has_notes, Some(true));
    assert_eq!(d.summary.has_highlights, Some(true));
    assert!(d.summary.has_pdf);
    assert!(d.summary.num_children >= 2);
    assert_eq!(d.summary.pdf_attachment_key.as_deref(), Some("PDF1"));
    assert_eq!(d.notes, vec!["Core theorem & proof.\nSecond line"]);
    assert_eq!(d.annotations.len(), 1);
    assert_eq!(
        d.annotations[0].text.as_deref(),
        Some("Attention is all you need.")
    );
    assert_eq!(d.annotations[0].comment.as_deref(), Some("Cite in Section 2"));
    assert_eq!(d.annotations[0].page_label.as_deref(), Some("3"));
    assert!(d.fulltext_truncated);
    assert_eq!(
        d.fulltext.as_deref().map(|s| s.chars().count()),
        Some(FULLTEXT_MAX_CHARS)
    );

    handle.abort();
    Ok(())
}

#[tokio::test]
async fn scope_resolution_handles_nested_subcollections_tags_combinations_and_dedup() -> TestResult {
    let state = MockZoteroServerState::default();
    if let Ok(mut groups) = state.groups.lock() {
        groups.push(json!({ "id": 7, "data": { "id": 7, "name": "Coauthors" } }));
    }
    if let Ok(mut cols) = state.collections.lock() {
        cols.insert(
            "user".to_string(),
            vec![
                json!({ "key": "PARENT", "data": { "key": "PARENT", "name": "ML", "parentCollection": false }, "meta": { "numItems": 1 } }),
                json!({ "key": "CHILD", "data": { "key": "CHILD", "name": "Diffusion", "parentCollection": "PARENT" }, "meta": { "numItems": 1 } }),
                json!({ "key": "OTHER", "data": { "key": "OTHER", "name": "Unrelated", "parentCollection": false }, "meta": { "numItems": 1 } }),
            ],
        );
    }
    if let Ok(mut items) = state.items.lock() {
        items.insert(
            "user".to_string(),
            vec![
                // In both PARENT and CHILD -> must be deduplicated!
                sample_item(
                    "I_BOTH",
                    "Dual Paper",
                    "Alpha",
                    "2024",
                    &["ml", "icml"],
                    &["PARENT", "CHILD"],
                    Some("@article{alpha2024, title={Dual}}"),
                ),
                // Only in CHILD subcollection
                sample_item(
                    "I_CHILD",
                    "Subcollection Paper",
                    "Beta",
                    "2025",
                    &["diffusion"],
                    &["CHILD"],
                    Some("@article{beta2025, title={Sub}}"),
                ),
                // In OTHER collection
                sample_item(
                    "I_OTHER",
                    "Other Paper",
                    "Gamma",
                    "2023",
                    &["diffusion"],
                    &["OTHER"],
                    Some("@article{gamma2023, title={Other}}"),
                ),
                // Standalone note -> must be excluded!
                json!({ "key": "STANDALONE_NOTE", "data": { "key": "STANDALONE_NOTE", "itemType": "note", "collections": ["PARENT"] } }),
            ],
        );
        items.insert(
            "group:7".to_string(),
            vec![sample_item(
                "G_ITEM",
                "Group Paper",
                "Delta",
                "2024",
                &["ml"],
                &[],
                Some("@article{delta2024, title={Group}}"),
            )],
        );
    }

    let (base, handle) = spawn_mock_server(state, false).await?;
    let temp = TempDir::new()?;
    let project_dir = temp.path().join("scoped-paper");
    fs::create_dir_all(&project_dir)?;
    let project_root = project_dir.to_string_lossy().to_string();

    let service = make_test_service(
        &temp,
        base.clone(),
        format!("{base}/better-bibtex/json-rpc"),
        "http://127.0.0.1:9".to_string(),
    );

    // 1. Custom scope selecting PARENT collection + group:7 library -> includes CHILD + deduplicates I_BOTH.
    service
        .zotero
        .set_project_config(
            &service,
            &project_root,
            ZoteroProjectConfigPatch {
                enabled: Some(true),
                scope: Some(ZoteroProjectScope {
                    mode: ZoteroScopeMode::Custom,
                    libraries: vec!["group:7".to_string()],
                    collections: vec![ZoteroScopedCollection {
                        library_id: "user".to_string(),
                        key: "PARENT".to_string(),
                    }],
                    tags: vec![],
                }),
                ..Default::default()
            },
        )
        .await?;

    let res = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                project_root: Some(project_root.clone()),
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(res.effective_scope, ZoteroSearchScopeMode::Project);
    let found_keys: Vec<&str> = res.items.iter().map(|i| i.key.as_str()).collect();
    assert_eq!(found_keys, vec!["I_BOTH", "I_CHILD", "G_ITEM"]);

    // 2. Add scope tag filter ["diffusion"] -> intersects containers with tag OR.
    service
        .zotero
        .set_project_config(
            &service,
            &project_root,
            ZoteroProjectConfigPatch {
                scope: Some(ZoteroProjectScope {
                    mode: ZoteroScopeMode::Custom,
                    libraries: vec![],
                    collections: vec![ZoteroScopedCollection {
                        library_id: "user".to_string(),
                        key: "PARENT".to_string(),
                    }],
                    tags: vec!["diffusion".to_string()],
                }),
                ..Default::default()
            },
        )
        .await?;
    let res_tagged = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                project_root: Some(project_root.clone()),
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(
        res_tagged.items.iter().map(|i| i.key.as_str()).collect::<Vec<_>>(),
        vec!["I_CHILD"]
    );

    // 3. Tag-only custom scope searches across all libraries.
    service
        .zotero
        .set_project_config(
            &service,
            &project_root,
            ZoteroProjectConfigPatch {
                scope: Some(ZoteroProjectScope {
                    mode: ZoteroScopeMode::Custom,
                    libraries: vec![],
                    collections: vec![],
                    tags: vec!["ml".to_string()],
                }),
                ..Default::default()
            },
        )
        .await?;
    let res_tag_only = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                project_root: Some(project_root.clone()),
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(
        res_tag_only.items.iter().map(|i| i.key.as_str()).collect::<Vec<_>>(),
        vec!["I_BOTH", "G_ITEM"]
    );

    // 4. Request tags act as AND filter on top of scope.
    let res_and = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                project_root: Some(project_root.clone()),
                tags: vec!["icml".to_string()],
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(
        res_and.items.iter().map(|i| i.key.as_str()).collect::<Vec<_>>(),
        vec!["I_BOTH"]
    );

    // 5. Empty custom scope returns 0 items cleanly without error.
    service
        .zotero
        .set_project_config(
            &service,
            &project_root,
            ZoteroProjectConfigPatch {
                scope: Some(ZoteroProjectScope {
                    mode: ZoteroScopeMode::Custom,
                    libraries: vec![],
                    collections: vec![],
                    tags: vec![],
                }),
                ..Default::default()
            },
        )
        .await?;
    let res_empty = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                project_root: Some(project_root.clone()),
                ..Default::default()
            },
        )
        .await?;
    assert!(res_empty.items.is_empty());

    // 6. Explicit scope_mode: All overrides empty custom scope.
    let res_all = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                project_root: Some(project_root),
                scope_mode: Some(ZoteroSearchScopeMode::All),
                ..Default::default()
            },
        )
        .await?;
    assert_eq!(res_all.effective_scope, ZoteroSearchScopeMode::All);
    assert_eq!(res_all.items.len(), 4);

    handle.abort();
    Ok(())
}

#[tokio::test]
async fn project_config_survives_relocation_clear_key_preserves_project_and_legacy_migrates() -> TestResult {
    let temp = TempDir::new()?;
    let old_dir = temp.path().join("project-old");
    let new_dir = temp.path().join("project-new");
    let legacy_dir = temp.path().join("legacy-project");
    fs::create_dir_all(&old_dir)?;
    fs::write(old_dir.join("main.tex"), "\\documentclass{article}")?;
    fs::create_dir_all(&legacy_dir)?;

    let closed_local = unused_local_base().await?;
    let service = make_test_service(
        &temp,
        closed_local.clone(),
        format!("{closed_local}/better-bibtex/json-rpc"),
        "http://127.0.0.1:9".to_string(),
    );

    let old_canonical = fs::canonicalize(&old_dir)?;
    let old_str = old_canonical.to_string_lossy().to_string();
    let new_str = new_dir.to_string_lossy().to_string();
    let legacy_str = fs::canonicalize(&legacy_dir)?.to_string_lossy().to_string();

    // Save project config for old_dir.
    let mut key_map = HashMap::new();
    key_map.insert("user:ABC".to_string(), "smith2024".to_string());
    service
        .zotero
        .set_project_config(
            &service,
            &old_str,
            ZoteroProjectConfigPatch {
                enabled: Some(true),
                scope: Some(ZoteroProjectScope {
                    mode: ZoteroScopeMode::Custom,
                    libraries: vec![],
                    collections: vec![ZoteroScopedCollection {
                        library_id: "user".to_string(),
                        key: "COL9".to_string(),
                    }],
                    tags: vec!["survey".to_string()],
                }),
                target_bib_path: Some(Some("bib/refs.bib".to_string())),
                last_synced_at: None,
                item_key_map: Some(key_map),
            },
        )
        .await?;

    // Migrate legacy payload (Web API key + legacy_dir syncedCollections + nonexistent dir).
    let mut legacy_cols = HashMap::new();
    let mut legacy_key_map = HashMap::new();
    legacy_key_map.insert("OLDITEM".to_string(), "doe2020".to_string());
    legacy_cols.insert(
        "COL_LEG".to_string(),
        ZoteroLegacyCollectionInfo {
            collection_key: Some("COL_LEG".to_string()),
            name: "论文".to_string(),
            bib_file_name: ".bib".to_string(),
            key_map: legacy_key_map,
        },
    );
    let mut synced_map = HashMap::new();
    synced_map.insert(legacy_str.clone(), legacy_cols.clone());
    synced_map.insert(
        temp.path().join("does-not-exist").to_string_lossy().to_string(),
        legacy_cols,
    );

    let mig = service
        .zotero
        .migrate_legacy(
            &service,
            ZoteroLegacyMigrationPayload {
                api_key: Some("migrated_key".to_string()),
                user_id: Some("555".to_string()),
                username: Some("legacy_user".to_string()),
                synced_collections: synced_map,
            },
        )
        .await?;
    assert!(mig.migrated);

    // Check migrated global key and migrated project config.
    let status = service.zotero.status(false).await;
    assert!(status.web_configured);
    assert_eq!(status.web_username.as_deref(), Some("legacy_user"));

    let legacy_cfg = service.zotero.get_project_config(&service, &legacy_str)?;
    assert!(legacy_cfg.enabled);
    assert_eq!(legacy_cfg.scope.mode, ZoteroScopeMode::Custom);
    assert_eq!(legacy_cfg.scope.collections.len(), 1);
    assert_eq!(legacy_cfg.scope.collections[0].key, "COL_LEG");
    // Broken legacy ".bib" name safely repaired to "references.bib".
    assert_eq!(legacy_cfg.target_bib_path.as_deref(), Some("references.bib"));
    assert_eq!(
        legacy_cfg.item_key_map.get("user:OLDITEM").map(String::as_str),
        Some("doe2020")
    );

    // Clearing Web API key must NOT wipe per-project configs.
    let cleared = service.zotero.clear_web_api_key(&service).await?;
    assert!(!cleared.web_configured);
    assert!(service.zotero.get_project_config(&service, &old_str)?.enabled);
    assert!(service.zotero.get_project_config(&service, &legacy_str)?.enabled);

    // Relocate old_dir -> new_dir via project_storage::relocate_project and verify survival!
    fs::rename(&old_canonical, &new_dir)?;
    let outcome = relocate_project(&service, &old_str, &new_str, ProjectRole::Author, false)?;
    assert_eq!(outcome, Relocation::Moved);

    let relocated_cfg = service.zotero.get_project_config(&service, &new_str)?;
    assert!(relocated_cfg.enabled);
    assert_eq!(relocated_cfg.target_bib_path.as_deref(), Some("bib/refs.bib"));
    assert_eq!(relocated_cfg.scope.tags, vec!["survey"]);
    assert_eq!(
        relocated_cfg.item_key_map.get("user:ABC").map(String::as_str),
        Some("smith2024")
    );

    Ok(())
}

#[tokio::test]
async fn browse_propagates_primary_library_errors_and_degrades_secondary_groups() -> TestResult {
    let web_state = MockZoteroServerState::default();
    if let Ok(mut keys) = web_state.valid_api_keys.lock() {
        keys.insert("expired_or_failing".to_string(), (99, "alice".to_string()));
    }
    if let Ok(mut groups) = web_state.groups.lock() {
        groups.push(json!({ "id": 42, "data": { "id": 42, "name": "Shared Lab" } }));
    }
    if let Ok(mut cols) = web_state.collections.lock() {
        cols.insert(
            "user".to_string(),
            vec![json!({
                "key": "U1",
                "data": { "key": "U1", "name": "Mine", "parentCollection": false },
                "meta": { "numItems": 1 }
            })],
        );
    }

    let (web_base, handle) = spawn_mock_server(web_state.clone(), true).await?;
    let closed_local = unused_local_base().await?;
    let temp = TempDir::new()?;
    let service = make_test_service(
        &temp,
        closed_local.clone(),
        format!("{closed_local}/better-bibtex/json-rpc"),
        web_base,
    );
    service
        .zotero
        .save_web_api_key(&service, "expired_or_failing")
        .await?;

    // 1. Primary "user" library returns 401 -> browse MUST return Err, not empty Ok.
    if let Ok(mut ov) = web_state.collections_status_override.lock() {
        ov.insert("user".to_string(), StatusCode::UNAUTHORIZED);
    }
    let err_401 = service
        .zotero
        .browse(&service, ZoteroBrowseRequest::default())
        .await;
    assert!(err_401.is_err(), "expected 401 on primary user library to error");

    // 2. Primary "user" library returns 500 -> browse MUST return Err.
    if let Ok(mut ov) = web_state.collections_status_override.lock() {
        ov.insert("user".to_string(), StatusCode::INTERNAL_SERVER_ERROR);
    }
    let err_500 = service
        .zotero
        .browse(&service, ZoteroBrowseRequest::default())
        .await;
    assert!(err_500.is_err(), "expected 500 on primary user library to error");

    // 3. User succeeds, secondary group returns 500:
    //    - multi-library browse degrades gracefully and returns user collections.
    //    - explicit group:42 browse MUST propagate the error.
    if let Ok(mut ov) = web_state.collections_status_override.lock() {
        ov.remove("user");
        ov.insert("group:42".to_string(), StatusCode::INTERNAL_SERVER_ERROR);
    }
    let multi = service
        .zotero
        .browse(&service, ZoteroBrowseRequest::default())
        .await?;
    assert_eq!(multi.collections.len(), 1);
    assert_eq!(multi.collections[0].key, "U1");

    let explicit_group_err = service
        .zotero
        .browse(
            &service,
            ZoteroBrowseRequest {
                library_id: Some("group:42".to_string()),
                ..Default::default()
            },
        )
        .await;
    assert!(
        explicit_group_err.is_err(),
        "expected error when explicitly requested group library fails"
    );

    handle.abort();
    Ok(())
}

#[tokio::test]
async fn search_reports_num_children_omits_unknown_flags_and_tightens_fetch_limit() -> TestResult {
    let state = MockZoteroServerState::default();
    let mut user_items = Vec::new();
    for i in 0..80usize {
        let mut item = sample_item(
            &format!("K{i:03}"),
            &format!("Title {i}"),
            "Smith",
            "2024",
            &[],
            &[],
            Some(&format!("@article{{smith2024_{i}, title={{Title {i}}}}}")),
        );
        if i == 0 {
            if let Some(meta) = item.get_mut("meta").and_then(Value::as_object_mut) {
                meta.insert("numChildren".to_string(), json!(3));
            }
        }
        user_items.push(item);
    }
    if let Ok(mut items) = state.items.lock() {
        items.insert("user".to_string(), user_items);
    }

    let (base, handle) = spawn_mock_server(state.clone(), false).await?;
    let temp = TempDir::new()?;
    let service = make_test_service(
        &temp,
        base.clone(),
        format!("{base}/better-bibtex/json-rpc"),
        "http://127.0.0.1:9".to_string(),
    );

    let search = service
        .zotero
        .search(
            &service,
            ZoteroSearchRequest {
                limit: Some(25),
                ..Default::default()
            },
        )
        .await?;

    assert_eq!(search.items.len(), 25);
    assert_eq!(search.total_results, 80);

    // Search must tighten per-target fetch limit to limit + 10 (35), not 100.
    let requested_limit = state.last_items_limit.lock().ok().and_then(|g| *g);
    assert_eq!(requested_limit, Some(35));

    // Summary must report numChildren and omit unknown hasNotes/hasHighlights.
    let first = &search.items[0];
    assert_eq!(first.num_children, 3);
    assert_eq!(first.has_notes, None);
    assert_eq!(first.has_highlights, None);
    let serialized = serde_json::to_value(first)?;
    assert_eq!(serialized.get("numChildren"), Some(&json!(3)));
    assert!(serialized.get("hasNotes").is_none());
    assert!(serialized.get("hasHighlights").is_none());

    handle.abort();
    Ok(())
}
