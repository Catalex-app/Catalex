//! Exercise the public commands over the real service pipe and restart it.
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};

struct ServiceProcess {
    child: Child,
    input: ChildStdin,
    output: Receiver<Value>,
}

impl ServiceProcess {
    fn start(profile: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_catalex-desktop"))
            .env("CATALEX_DATA_DIR", profile.join("data"))
            .env("CATALEX_CACHE_DIR", profile.join("cache"))
            .env(
                "CATALEX_RESOURCE_DIR",
                Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, output) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let message = serde_json::from_str(&line.unwrap()).unwrap();
                if sender.send(message).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            input,
            output,
        }
    }

    fn request(&mut self, id: u64, window: &str, command: &str, args: Value) -> Value {
        writeln!(
            self.input,
            "{}",
            json!({"id": id, "windowId": window, "command": command, "args": args})
        )
        .unwrap();
        self.input.flush().unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let message = self
                .output
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap();
            if message["id"] == id {
                return message;
            }
        }
    }
}

impl Drop for ServiceProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn manual_checkpoints_and_ask_workspaces_use_the_registered_role_storage() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("paper");
    std::fs::create_dir(&source).unwrap();
    std::fs::write(source.join("notes.md"), "initial\n").unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let root = json!({"projectRoot": source});
    let registered = service.request(1, "reviewer", "__register_reviewer_context", root.clone());
    let reviewer_id = registered["result"]["project"]["id"].as_str().unwrap();
    let author = service.request(2, "author", "project_session_storage", root.clone());
    let author_id = author["result"]["projectId"].as_str().unwrap();
    assert_ne!(author_id, reviewer_id);
    let projects = profile.path().join("data/projects");
    let author_dir = projects.join(author_id);
    let reviewer_dir = projects.join(reviewer_id);
    for (id, role, directory) in [(3, "author", &author_dir), (4, "reviewer", &reviewer_dir)] {
        let init = service.request(id, role, "history_init", root.clone());
        assert!(init.get("result").is_some(), "{init}");
        assert!(git2::Repository::open(directory.join("history.git")).is_ok());
    }
    let history_page = json!({"projectRoot": source, "limit": 10, "offset": 0});
    let author_initial = service.request(5, "author", "history_list", history_page.clone());
    assert_eq!(author_initial["result"].as_array().unwrap().len(), 1);
    for (id, role, expected, content) in [
        (6, "reviewer", "initial\n", "reviewer edit\n"),
        (10, "author", "reviewer edit\n", "author edit\n"),
    ] {
        let saved = service.request(id, role, "save_file_if_unchanged", json!({
            "projectRoot": source, "filePath": "notes.md", "expected": expected, "content": content,
        }));
        assert_eq!(saved["result"]["written"], true, "{saved}");
        let snapshot = service.request(id + 1, role, "history_snapshot", json!({
            "projectRoot": source, "message": "[manual] Save",
        }));
        assert_eq!(snapshot["result"]["message"], "[manual] Save", "{snapshot}");
        let file = service.request(id + 2, role, "history_file_at", json!({
            "projectRoot": source, "snapshotId": snapshot["result"]["id"], "filePath": "notes.md",
        }));
        assert_eq!(file["result"], content, "{file}");
        if role == "reviewer" {
            let author_after = service.request(id + 3, "author", "history_list", history_page.clone());
            assert_eq!(author_after["result"], author_initial["result"]);
        }
    }
    let draft = service.request(14, "reviewer", "prepare_agent_workspace", json!({
        "projectRoot": source, "tabId": "ask", "sharedSessionId": null,
        "mode": "ask", "dirtyBuffers": [],
    }));
    let candidate = Path::new(draft["result"]["candidateRoot"].as_str().unwrap_or_else(|| panic!("{draft}")));
    assert!(candidate.starts_with(reviewer_dir.join("agent-workspaces")), "{draft}");
    assert!(candidate.join(".git").is_file());
    let runtime = Path::new(registered["result"]["dataDir"].as_str().unwrap());
    assert!(!runtime.join("project-registry.json").exists());
}

#[test]
fn had_decisions_and_isolated_pdf_comments_survive_restart() {
    use sha1::{Digest, Sha1};
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("review-source");
    let unrelated = profile.path().join("unrelated-source");
    std::fs::create_dir(&source).unwrap();
    std::fs::create_dir(&unrelated).unwrap();
    let pdf = b"%PDF-1.7\nactual paper";
    let unrelated_pdf = b"%PDF-1.7\nunrelated paper";
    std::fs::write(source.join("paper.pdf"), pdf).unwrap();
    std::fs::write(unrelated.join("paper.pdf"), unrelated_pdf).unwrap();
    let digest = format!("{:x}", Sha1::digest(pdf));
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(
        1,
        "reviewer",
        "__register_reviewer_context",
        json!({"projectRoot":source}),
    );
    let review_id = &registered["result"]["project"]["review"]["id"];
    let bound = service.request(2, "reviewer", "set_review_files", json!({"projectRoot":source,"reviewId":review_id,"expectedRevision":0,"files":["paper.pdf"]}));
    assert!(bound.get("result").is_some(), "{bound}");
    let denied = service.request(
        3,
        "author",
        "reviewer_workflow_load",
        json!({"projectRoot":source}),
    );
    assert!(denied["error"]
        .as_str()
        .unwrap()
        .contains("registered reviewer"));
    let loaded = service.request(4, "reviewer", "reviewer_workflow_load", json!({}));
    assert_eq!(loaded["result"]["revision"], 0, "{loaded}");
    let added = service.request(5, "reviewer", "reviewer_workflow_update", json!({"expectedRevision":0,"action":{"type":"addPoint","step":"summary","text":"My human summary."}}));
    assert_eq!(added["result"]["revision"], 1, "{added}");
    let point_id = &added["result"]["viewingPointId"];
    let comment = |text: &str| json!({"filePath":"paper.pdf","id":"same-id","before":null,"after":{
        "id":"same-id","text":text,"from":0,"to":0,"line":1,"color":"blue",
        "pdf":{"fingerprint":digest,"text":"actual paper","regions":[{"page":1,"x":15,"y":20,"width":45,"height":10}]}
    }});
    let denied = service.request(7, "reviewer", "update_project_comment", json!({"projectRoot":unrelated,"patch":comment("My note")}));
    assert!(denied["error"].as_str().unwrap().contains("registered reviewer project"));
    let saved = service.request(9, "reviewer", "update_project_comment", json!({"projectRoot":source,"patch":comment("My note")}));
    assert_eq!(saved["result"]["after"]["text"], "My note", "{saved}");
    let author = service.request(10, "author", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(author["result"], json!({}));
    let author = service.request(11, "author", "update_project_comment", json!({"projectRoot":source,"patch":comment("Author note")}));
    assert_eq!(author["result"]["after"]["text"], "Author note", "{author}");
    let author_storage = service.request(13, "author", "project_session_storage", json!({"projectRoot":source}));
    let reviewer = service.request(12, "reviewer", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(reviewer["result"]["paper.pdf"][0]["text"], "My note");
    assert_eq!(reviewer["result"]["paper.pdf"].as_array().unwrap().len(), 1);
    let submitted = service.request(
        80,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedRevision":1,"action":{"type":"submitPoint","pointId":point_id}}),
    );
    assert_eq!(submitted["result"]["summary"]["phase"], "discussion");
    let resolve = json!({"type":"resolvePoint","pointId":point_id,"resolution":"keptOriginal"});
    let premature = service.request(81, "reviewer", "reviewer_workflow_update", json!({"expectedRevision":2,"action":resolve}));
    assert_eq!(premature["error"], "Check your summary before choosing its wording");
    let checked = service.request(
        82,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedRevision":2,"action":{
            "type":"recordAgentResult",
            "pointId":point_id,
            "pointRevision":submitted["result"]["steps"][0]["points"][0]["revision"],
            "response":"The summary captures the paper's goal.",
            "verdict":"answer"
        }}),
    );
    assert_eq!(checked["result"]["revision"], 3, "{checked}");
    let kept = service.request(
        8,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedRevision":3,"action":resolve}),
    );
    assert_eq!(kept["result"]["summary"]["phase"], "discussion", "{kept}");
    assert_eq!(
        kept["result"]["steps"][0]["points"][0]["finalText"], "My human summary.",
        "{kept}"
    );
    let kept = service.request(83, "reviewer", "reviewer_workflow_update", json!({
        "expectedRevision":kept["result"]["revision"],
        "action":{"type":"setStageDone","pointId":point_id,"done":true}
    }));
    assert_eq!(kept["result"]["summary"]["phase"], "completed", "{kept}");
    drop(service);

    let projects = profile.path().join("data/projects");
    let author_project = projects.join(author_storage["result"]["projectId"].as_str().unwrap());
    let reviewer_project = projects.join(registered["result"]["project"]["id"].as_str().unwrap());
    let review_root = reviewer_project
        .join("reviews")
        .join(review_id.as_str().unwrap());
    assert_ne!(author_project, reviewer_project);
    assert!(author_project.join("comments/comments.polodb").is_dir());
    assert!(reviewer_project.join("comments/comments.polodb").is_dir());
    assert!(!review_root.join("comments").exists());
    assert!(!review_root
        .join("runtime-data/project-registry.json")
        .exists());
    assert!(!review_root.join("runtime-data/projects").exists());
    assert!(!review_root.join("history.git").exists());
    assert!(!reviewer_project.join("history.git").exists());
    let workflow_path = review_root.join("workflow.json");
    let metadata: Value = serde_json::from_slice(&std::fs::read(&workflow_path).unwrap()).unwrap();
    assert_eq!(metadata["version"], 2);
    assert!(metadata["steps"][0]["points"][0]["originalText"].is_object());
    assert!(std::fs::read_to_string(review_root.join("summary.md"))
        .unwrap()
        .contains("My human summary."));

    let mut restarted = ServiceProcess::start(profile.path());
    restarted.request(
        1,
        "reviewer",
        "__register_reviewer_context",
        json!({"projectRoot":source}),
    );
    let restored = restarted.request(2, "reviewer", "reviewer_workflow_load", json!({}));
    assert_eq!(restored["result"], kept["result"]);
    assert!(std::fs::read_to_string(review_root.join("summary.md"))
        .unwrap()
        .contains("My human summary."));
    let restored = restarted.request(4, "reviewer", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(restored["result"], reviewer["result"]);

    // Earlier reviews can still load source records with the old comment link.
    let mut workflow: Value = serde_json::from_slice(&std::fs::read(&workflow_path).unwrap()).unwrap();
    workflow["events"].as_array_mut().unwrap().push(json!({
        "id":uuid::Uuid::new_v4().to_string(), "at":"2026-08-01T00:00:00Z",
        "actor":"assistant", "kind":"agentExchange", "step":"summary", "pointId":null,
        "detail":{"requestId":uuid::Uuid::new_v4().to_string(), "response":"A legacy response.",
            "sources":[{"id":uuid::Uuid::new_v4().to_string(),"file":"paper.pdf","page":1,
                "quote":"actual paper","documentRevision":digest,"commentId":"legacy"}]}
    }));
    std::fs::write(&workflow_path, serde_json::to_vec(&workflow).unwrap()).unwrap();
    let loaded = restarted.request(50, "reviewer", "reviewer_workflow_load", json!({}));
    assert_eq!(loaded["result"]["events"].as_array().unwrap().last().unwrap()["detail"]["response"], "A legacy response.");
    let shared = restarted.request(51, "reviewer", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(shared["result"], reviewer["result"]);

    // Only the fixture changes the current review pointer. The first window stays bound.
    let second_id = uuid::Uuid::new_v4().to_string();
    let second_root = reviewer_project.join("reviews").join(&second_id);
    std::fs::create_dir_all(second_root.join("comments")).unwrap();
    std::fs::write(second_root.join("comments/untouched"), "older data").unwrap();
    let mut second_review = bound["result"].clone();
    second_review["id"] = json!(second_id);
    second_review["revision"] = json!(0);
    std::fs::write(
        second_root.join("review.json"),
        serde_json::to_vec(&second_review).unwrap(),
    )
    .unwrap();
    let manifest_path = reviewer_project.join("reviewer.json");
    let mut manifest: Value =
        serde_json::from_slice(&std::fs::read(&manifest_path).unwrap()).unwrap();
    manifest["currentReviewId"] = json!(second_id);
    manifest["reviewIds"].as_array_mut().unwrap().push(json!(second_id));
    std::fs::write(manifest_path, serde_json::to_vec(&manifest).unwrap()).unwrap();

    let second = restarted.request(
        52,
        "second-review",
        "__register_reviewer_context",
        json!({"projectRoot":source}),
    );
    assert_eq!(second["result"]["project"]["review"]["id"], second_id);
    let workflow = restarted.request(53, "second-review", "reviewer_workflow_load", json!({}));
    assert_eq!(workflow["result"]["revision"], 0);
    assert_eq!(workflow["result"]["events"], json!([]));
    let notes = restarted.request(
        54,
        "second-review",
        "read_project_comments",
        json!({"projectRoot":source}),
    );
    assert_eq!(notes["result"], shared["result"]);
    assert_eq!(
        std::fs::read_to_string(second_root.join("comments/untouched")).unwrap(),
        "older data"
    );
    assert!(!second_root.join("comments/comments.polodb").exists());

    restarted.request(5, "reviewer", "__release_reviewer_context", json!({}));
    let released = restarted.request(6, "reviewer", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(released["result"]["paper.pdf"][0]["text"], "Author note");
    assert_eq!(std::fs::read(source.join("paper.pdf")).unwrap(), pdf);
    assert_eq!(
        std::fs::read(unrelated.join("paper.pdf")).unwrap(),
        unrelated_pdf
    );
    assert_eq!(std::fs::read_dir(source).unwrap().count(), 1);
}

#[test]
fn reviewer_round_actions_persist_membership_and_carry_only_requested_data() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("source");
    std::fs::create_dir(&source).unwrap();
    std::fs::write(source.join("paper.pdf"), b"%PDF-1.7 sample").unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(1, "reviewer", "__register_reviewer_context", json!({"projectRoot":source}));
    let first = registered["result"]["project"]["review"]["id"].clone();
    service.request(2, "reviewer", "set_review_files", json!({
        "projectRoot":source,"reviewId":first,"expectedRevision":0,"files":["paper.pdf"]
    }));
    let configured = service.request(3, "reviewer", "reviewer_workflow_update", json!({
        "expectedRevision":0,"action":{"type":"addPoint","step":"summary","text":"A draft that stays in this round"}
    }));
    assert_eq!(configured["result"]["revision"], 1);

    let action = |service: &mut ServiceProcess, action: Value| {
        service.request(4, "reviewer", "reviewer_rounds", json!({"projectRoot":source,"action":action}))
    };
    let create = |service: &mut ServiceProcess, name, carry| {
        assert_eq!(action(service, json!({"type":"create","name":name,"carryFiles":carry,"carryScales":carry}))["result"], Value::Null);
        let listed = action(service, json!({"type":"list"}));
        let row = listed["result"].as_array().unwrap().last().unwrap();
        assert_eq!(row["current"], true);
        assert_eq!(row["done"], 0);
        row["id"].clone()
    };
    let reopen = |service: &mut ServiceProcess| {
        service.request(5, "reviewer", "__release_reviewer_context", json!({}));
        service.request(6, "reviewer", "__register_reviewer_context", json!({"projectRoot":source}))
    };

    let carried = create(&mut service, "Carried", true);
    let opened = reopen(&mut service);
    assert_eq!(opened["result"]["project"]["review"]["id"], carried);
    assert_eq!(opened["result"]["project"]["review"]["files"], json!(["paper.pdf"]));
    let workflow = service.request(7, "reviewer", "reviewer_workflow_load", json!({}));
    assert_eq!(workflow["result"]["dimensions"], configured["result"]["dimensions"]);
    assert_eq!(workflow["result"]["viewingStep"], "summary");
    assert_eq!(workflow["result"]["events"], json!([]));
    assert!(workflow["result"]["outputs"].is_null());
    let empty = create(&mut service, "Empty", false);
    let opened = reopen(&mut service);
    assert_eq!(opened["result"]["project"]["review"]["files"], json!([]));
    assert_eq!(opened["result"]["project"]["review"]["id"], empty);
    assert!(action(&mut service, json!({"type":"delete","ids":[first,empty]}))["error"].is_string());
    assert!(action(&mut service, json!({"type":"open","id":"../escaped"}))["error"].is_string());
    assert_eq!(action(&mut service, json!({"type":"rename","id":first,"name":"Renamed"}))["result"], Value::Null);
    assert_eq!(action(&mut service, json!({"type":"open","id":first}))["result"], Value::Null);
    reopen(&mut service);
    let retained = service.request(8, "reviewer", "reviewer_workflow_load", json!({}));
    assert_eq!(retained["result"], configured["result"]);
    assert_eq!(action(&mut service, json!({"type":"delete","ids":[carried,empty]}))["result"], Value::Null);
    let listed = action(&mut service, json!({"type":"list"}));
    assert_eq!(listed["result"].as_array().unwrap().len(), 1);
    assert_eq!(listed["result"][0]["name"], "Renamed");
    assert_eq!(listed["result"][0]["current"], true);
}

#[test]
fn registered_reviewers_require_scoped_workspaces_for_agent_execution() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("source");
    std::fs::create_dir(&source).unwrap();
    std::fs::write(source.join("paper.pdf"), b"%PDF-1.7 sample").unwrap();
    std::fs::write(source.join("notes.md"), "# Original\n").unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(
        1,
        "reviewer",
        "__register_reviewer_context",
        json!({"projectRoot":source}),
    );
    assert!(registered.get("result").is_some(), "{registered}");
    for (index, (command, expected)) in [
        ("execute_claude_code", "Missing source project"),
        ("continue_claude_code", "Missing source project"),
        ("resume_claude_code", "Missing source project"),
        ("execute_codex_code", "Missing source project"),
        ("resume_codex_code", "Missing source project"),
        ("execute_pi_code", "Missing source project"),
        ("resume_pi_code", "Missing source project"),
        ("execute_antigravity_code", "unavailable in Reviewer chats"),
        ("resume_antigravity_code", "unavailable in Reviewer chats"),
        ("reconnect_codex_session", "Invalid argument tabId"),
        ("compact_claude_session", "Invalid argument projectPath"),
        ("compact_codex_session", "Invalid argument projectPath"),
        ("compact_pi_session", "Invalid argument projectPath"),
        ("apply_agent_workspace", "Invalid argument projectRoot"),
    ]
    .into_iter()
    .enumerate()
    {
        let response = service.request(index as u64 + 2, "reviewer", command, json!({}));
        assert!(
            response["error"]
                .as_str()
                .is_some_and(|error| error.contains(expected)),
            "{command}: {response}"
        );
    }
    let review = &registered["result"]["project"]["review"];
    let selected = service.request(19, "reviewer", "set_review_files", json!({
        "projectRoot":source,
        "reviewId":review["id"],
        "expectedRevision":review["revision"],
        "files":["paper.pdf"],
    }));
    assert!(selected.get("result").is_some(), "{selected}");
    let edit = service.request(
        20,
        "reviewer",
        "prepare_agent_workspace",
        json!({"projectRoot":source, "tabId":"tab", "mode":"edit", "dirtyBuffers":[]}),
    );
    let draft = &edit["result"];
    assert_eq!(draft["mode"], "edit", "{edit}");
    assert_eq!(draft["projectRole"], "reviewer", "{edit}");
    let session_id = &draft["sessionId"];
    let candidate = std::path::Path::new(draft["candidateRoot"].as_str().unwrap());
    std::fs::write(candidate.join("notes.md"), "# Accepted\n").unwrap();
    std::fs::write(candidate.join("paper.pdf"), b"%PDF-1.7 proposal").unwrap();
    let fingerprint = service.request(22, "reviewer", "reviewer_freeform_fingerprints", json!({}));
    assert_eq!(fingerprint["result"][0][0], "paper.pdf", "{fingerprint}");
    assert_eq!(fingerprint["result"][0][1].as_str().unwrap().len(), 40);
    let author = service.request(23, "author", "list_agent_workspaces", json!({"projectRoot":source}));
    assert_eq!(author["result"], json!([]), "{author}");
    let preview = service.request(24, "reviewer", "preview_agent_workspace", json!({"projectRoot":source,"sessionId":session_id}));
    assert_eq!(preview["result"]["protectedPaths"], json!(["paper.pdf"]), "{preview}");
    let decisions: Vec<_> = preview["result"]["changes"].as_array().unwrap().iter().map(|change| {
        json!({"changeId":change["id"], "accept":change["filePath"] == "notes.md"})
    }).collect();
    assert_eq!(decisions.len(), 2, "{preview}");
    let applied = service.request(25, "reviewer", "apply_agent_workspace", json!({"projectRoot":source, "sessionId":session_id, "decisions":decisions,"expectedSourceRevision":preview["result"]["sourceRevision"]}));
    assert_eq!(applied["result"]["applied"], true, "{applied}");
    assert_eq!(std::fs::read_to_string(source.join("notes.md")).unwrap(), "# Accepted\n");
    assert_eq!(std::fs::read(source.join("paper.pdf")).unwrap(), b"%PDF-1.7 sample");
    let foreign = service.request(
        21,
        "reviewer",
        "execute_codex_code",
        json!({"sourceProjectPath":profile.path()}),
    );
    assert_eq!(
        foreign["error"],
        "Chat storage requires the registered reviewer project"
    );
    // The context still supports ordinary reviewer-safe reads after denials.
    let questions = service.request(50, "reviewer", "list_agent_questions", json!({}));
    assert_eq!(questions["result"], json!([]), "{questions}");
    let cancelled = service.request(
        51,
        "reviewer",
        "reviewer_agent_cancel",
        json!({"requestId":"no-active-turn"}),
    );
    assert!(cancelled.get("result").is_some(), "{cancelled}");
    // After releasing the role, the generic dispatcher is restored. Missing
    // arguments fail validation; no provider is launched by this assertion.
    service.request(52, "reviewer", "__release_reviewer_context", json!({}));
    let author = service.request(53, "reviewer", "resume_claude_code", json!({}));
    assert!(author["error"]
        .as_str()
        .unwrap()
        .contains("Invalid argument projectPath"));
}

#[test]
fn review_identity_and_pdf_survive_process_restart_and_window_conflicts() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("paper folder");
    std::fs::create_dir(&source).unwrap();
    std::fs::write(source.join("paper.pdf"), b"%PDF-1.7\nfixture").unwrap();
    let mut first = ServiceProcess::start(profile.path());
    let opened = first.request(
        1,
        "reviewer",
        "open_reviewer_project",
        json!({"projectRoot": source}),
    );
    let project = &opened["result"];
    assert!(project["id"].is_string(), "{opened}");
    let review_id = &project["review"]["id"];
    let binding = json!({"projectRoot": source, "reviewId": review_id, "expectedRevision": 0, "files": ["paper.pdf"]});
    let saved = first.request(2, "reviewer", "set_review_files", binding.clone());
    assert_eq!(saved["result"]["mainPdf"], "paper.pdf", "{saved}");
    let stale = first.request(3, "other-window", "set_review_files", binding);
    assert!(stale["error"].as_str().unwrap().contains("another window"));
    // An abrupt stop after acknowledgement must not lose the saved binding.
    drop(first);
    let mut second = ServiceProcess::start(profile.path());
    let restored = second.request(
        1,
        "reopened",
        "open_reviewer_project",
        json!({"projectRoot": source}),
    );
    assert_eq!(restored["result"]["id"], project["id"]);
    assert_eq!(restored["result"]["review"], saved["result"]);
    let author = second.request(
        2,
        "author",
        "list_shared_sessions",
        json!({"projectPath": source}),
    );
    assert_eq!(author["result"], json!([]));
    assert_eq!(std::fs::read_dir(source).unwrap().count(), 1);
}

#[test]
fn host_registered_context_keeps_sessions_separate_and_survives_restart() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("paper");
    std::fs::create_dir(&source).unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(
        1,
        "reviewer",
        "__register_reviewer_context",
        json!({"projectRoot": source}),
    );
    assert!(registered["result"]["dataDir"].is_string(), "{registered}");
    let rebound = service.request(
        2,
        "reviewer",
        "__register_reviewer_context",
        json!({"projectRoot": source}),
    );
    assert!(rebound["error"]
        .as_str()
        .unwrap()
        .contains("already registered"));
    let save = |title: &str| json!({"projectPath": source, "sharedSessionId": "same-id", "title": title, "lastProvider": "claude", "providerSessionIds": {}, "messages": []});
    for (id, window, title) in [
        (3, "author", "Author discussion"),
        (4, "reviewer", "Review discussion"),
    ] {
        let result = service.request(id, window, "save_shared_session", save(title));
        assert!(result.get("result").is_some(), "{result}");
    }
    let root = json!({"projectPath": source, "reviewerProjectRoot": "spoofed-context"});
    let author = service.request(5, "author", "list_shared_sessions", root.clone());
    let reviewer = service.request(6, "reviewer", "list_shared_sessions", root.clone());
    assert_eq!(author["result"][0]["title"], "Author discussion");
    assert_eq!(reviewer["result"][0]["title"], "Review discussion");
    let author_storage = service.request(
        7,
        "author",
        "project_session_storage",
        json!({"projectRoot": source}),
    );
    let reviewer_storage = service.request(
        8,
        "reviewer",
        "project_session_storage",
        json!({"projectRoot": source}),
    );
    assert_ne!(
        author_storage["result"]["sessionsDir"],
        reviewer_storage["result"]["sessionsDir"]
    );
    drop(service);
    let mut reopened = ServiceProcess::start(profile.path());
    let registered_again = reopened.request(
        1,
        "reviewer",
        "__register_reviewer_context",
        json!({"projectRoot": source}),
    );
    assert_eq!(registered_again["result"], registered["result"]);
    let restored = reopened.request(2, "reviewer", "list_shared_sessions", root);
    assert_eq!(restored["result"][0]["title"], "Review discussion");
    let close = reopened.request(3, "reviewer", "__release_reviewer_context", json!({}));
    assert!(close.get("result").is_some());
}
