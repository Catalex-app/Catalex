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
fn had_decisions_and_evidence_survive_restart_with_host_bound_source() {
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
    let anchor = json!({"documentRevision":digest,"filePath":"paper.pdf","page":1,"rects":[{"x":0.1,"y":0.1,"width":0.2,"height":0.03}],"quote":"actual paper","kind":"human","text":"My note","pointId":point_id});
    // Ordinary request arguments cannot select a different source folder.
    let evidence = service.request(6, "reviewer", "reviewer_evidence_update", json!({"projectRoot":unrelated,"expectedRevision":0,"action":{"type":"add","anchor":anchor}}));
    assert_eq!(
        evidence["result"]["anchors"][0]["quote"], "actual paper",
        "{evidence}"
    );
    let id = &evidence["result"]["anchors"][0]["id"];
    let attached = service.request(7, "reviewer", "reviewer_workflow_update", json!({"expectedRevision":1,"action":{"type":"attachEvidence","pointId":point_id,"evidenceIds":[id]}}));
    assert_eq!(attached["result"]["revision"], 2, "{attached}");
    let submitted = service.request(
        80,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedRevision":2,"action":{"type":"submitPoint","pointId":point_id}}),
    );
    assert_eq!(submitted["result"]["summary"]["phase"], "discussion");
    let resolve = json!({"type":"resolvePoint","pointId":point_id,"resolution":"keptOriginal"});
    let premature = service.request(81, "reviewer", "reviewer_workflow_update", json!({"expectedRevision":3,"action":resolve}));
    assert_eq!(premature["error"], "Check your summary before choosing its wording");
    let checked = service.request(
        82,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedRevision":3,"action":{
            "type":"recordAgentResult",
            "pointId":point_id,
            "pointRevision":submitted["result"]["steps"][0]["points"][0]["revision"],
            "response":"The summary captures the paper's goal.",
            "verdict":"answer"
        }}),
    );
    assert_eq!(checked["result"]["revision"], 4, "{checked}");
    let kept = service.request(
        8,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedRevision":4,"action":resolve}),
    );
    assert_eq!(kept["result"]["summary"]["phase"], "completed", "{kept}");
    assert_eq!(
        kept["result"]["steps"][0]["points"][0]["finalText"], "My human summary.",
        "{kept}"
    );
    drop(service);

    let review_root = profile
        .path()
        .join("data/projects")
        .join(registered["result"]["project"]["id"].as_str().unwrap())
        .join("reviews")
        .join(review_id.as_str().unwrap());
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
    let restored_evidence = restarted.request(
        3,
        "reviewer",
        "reviewer_evidence_load",
        json!({"projectRoot":unrelated}),
    );
    assert_eq!(restored_evidence["result"], evidence["result"]);
    restarted.request(4, "reviewer", "__release_reviewer_context", json!({}));
    let released = restarted.request(
        5,
        "reviewer",
        "reviewer_evidence_load",
        json!({"projectRoot":source}),
    );
    assert!(released["error"]
        .as_str()
        .unwrap()
        .contains("registered reviewer"));
    assert_eq!(std::fs::read(source.join("paper.pdf")).unwrap(), pdf);
    assert_eq!(
        std::fs::read(unrelated.join("paper.pdf")).unwrap(),
        unrelated_pdf
    );
    assert_eq!(std::fs::read_dir(source).unwrap().count(), 1);
}

#[test]
fn registered_reviewers_require_scoped_workspaces_for_agent_execution() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("source");
    std::fs::create_dir(&source).unwrap();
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
        ("reconnect_codex_session", "unavailable in Reviewer chats"),
        ("compact_claude_session", "unavailable in Reviewer chats"),
        ("compact_codex_session", "unavailable in Reviewer chats"),
        ("compact_pi_session", "unavailable in Reviewer chats"),
        ("apply_agent_workspace", "unavailable in Reviewer chats"),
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
    let edit = service.request(
        20,
        "reviewer",
        "prepare_agent_workspace",
        json!({"projectRoot":source, "mode":"edit"}),
    );
    assert_eq!(edit["error"], "Reviewer chats use Ask mode");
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
