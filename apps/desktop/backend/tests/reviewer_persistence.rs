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
        self.wait_for(|message| message["id"] == id)
    }

    fn wait_for(&self, matches: impl Fn(&Value) -> bool) -> Value {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let message = self
                .output
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap();
            if matches(&message) {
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

fn stage<'a>(workflow: &'a Value, id: &str) -> &'a Value {
    workflow["steps"].as_array().unwrap().iter().find(|step| step["id"] == id).unwrap()
}

#[test]
fn history_commands_are_author_only() {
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
    let init = service.request(3, "author", "history_init", root.clone());
    assert!(init.get("result").is_some(), "{init}");
    assert!(git2::Repository::open(author_dir.join("history.git")).is_ok());
    let history_page = json!({"projectRoot": source, "limit": 10, "offset": 0});
    let author_initial = service.request(4, "author", "history_list", history_page.clone());
    assert_eq!(author_initial["result"].as_array().unwrap().len(), 1);
    let saved = service.request(5, "reviewer", "save_file_if_unchanged", json!({
        "projectRoot": source, "filePath": "notes.md", "expected": "initial\n", "content": "reviewer edit\n",
    }));
    assert_eq!(saved["result"]["written"], true, "{saved}");
    for (i, command) in [
        "history_init", "history_snapshot", "history_list", "history_restore", "history_clear",
    ].into_iter().enumerate() {
        let denied = service.request(i as u64 + 6, "reviewer", command, root.clone());
        assert_eq!(denied["error"], "This action is unavailable in Reviewer mode", "{command}: {denied}");
    }
    assert!(!reviewer_dir.join("history.git").exists());
    let author_after = service.request(11, "author", "history_list", history_page);
    assert_eq!(author_after["result"], author_initial["result"]);

    let saved = service.request(12, "author", "save_file_if_unchanged", json!({
        "projectRoot": source, "filePath": "notes.md", "expected": "reviewer edit\n", "content": "author edit\n",
    }));
    assert_eq!(saved["result"]["written"], true, "{saved}");
    let snapshot = service.request(13, "author", "history_snapshot", json!({
        "projectRoot": source, "message": "[manual] Save",
    }));
    assert_eq!(snapshot["result"]["message"], "[manual] Save", "{snapshot}");
    let file = service.request(14, "author", "history_file_at", json!({
        "projectRoot": source, "snapshotId": snapshot["result"]["id"], "filePath": "notes.md",
    }));
    assert_eq!(file["result"], "author edit\n", "{file}");
    let runtime = Path::new(registered["result"]["dataDir"].as_str().unwrap());
    assert!(!runtime.join("project-registry.json").exists());
}

#[test]
fn reviewer_text_comments_follow_saved_edits_without_project_history() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("review-source");
    std::fs::create_dir(&source).unwrap();
    let original = "Intro\nTarget words\n";
    let edited = "Preface\nIntro\nTarget edited words\n";
    std::fs::write(source.join("notes.md"), original).unwrap();
    std::fs::write(source.join("paper.pdf"), "%PDF-1.7\n").unwrap();
    std::fs::write(profile.path().join("outside.md"), original).unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let root = json!({"projectRoot":source});
    let registration = service.request(1, "reviewer", "__register_reviewer_context", root.clone());
    let project_id = registration["result"]["project"]["id"].as_str().unwrap();
    let patch = |id: &str, path: &str| json!({"filePath":path,"id":id,"before":null,"after":{
        "id":id,"text":"My note","from":6,"to":18,"line":2
    }});
    let command = |patch: Value| json!({"projectRoot":source,"patch":patch});
    let added = service.request(2, "reviewer", "update_project_comment", command(patch("note", "notes.md")));
    let note = &added["result"]["after"];
    assert!(note["anchorRevision"].is_string(), "{added}");
    let change = |before: &Value, after: &Value| json!({
        "filePath":"notes.md","id":"note","before":before,"after":after
    });
    let undo = service.request(3, "reviewer", "replay_project_comment", command(change(note, &Value::Null)));
    assert!(undo["result"]["after"].is_null() && undo.get("result").is_some(), "{undo}");
    let redo = service.request(4, "reviewer", "replay_project_comment", command(change(&Value::Null, note)));
    assert_eq!(redo["result"]["after"], *note, "{redo}");

    let second = service.request(5, "reviewer", "update_project_comment_anchored", json!({
        "projectRoot":source,"patch":patch("other", "notes.md"),"source":original
    }));
    let other = &second["result"]["after"];
    assert_eq!(other["anchorRevision"], note["anchorRevision"], "{second}");
    let anchored = [note, other].map(|before| {
        let mut after = before.clone();
        after["from"] = json!(14);
        after["to"] = json!(33);
        after["line"] = json!(3);
        json!({"filePath":"notes.md","id":before["id"],"before":before,"after":after})
    });
    let rebased = service.request(6, "reviewer", "update_project_comment_anchors", json!({
        "projectRoot":source,"patches":anchored,"source":edited
    }));
    assert_eq!(rebased["result"]["orphanedIds"], json!([]), "{rebased}");
    let saved = service.request(7, "reviewer", "save_file_if_unchanged", json!({
        "projectRoot":source,"filePath":"notes.md","expected":original,"content":edited
    }));
    assert_eq!(saved["result"]["written"], true, "{saved}");
    assert!(saved["result"].get("commentWarning").is_none(), "{saved}");
    assert!(!profile.path().join("data/projects").join(project_id).join("history.git").exists());

    let mut proposed = patch("proposed", "notes.md");
    proposed["after"]["proposal"] = json!({"id":"proposal","batchId":"batch","kind":"resolve",
        "revision":"revision","origin":{"provider":"codex","sessionId":"agent"}});
    for (id, input, message) in [
        (8, proposed, "without proposals"),
        (9, patch("outside", "../outside.md"), "invalid_path"),
        (10, patch("pdf", "paper.pdf"), "standalone PDF anchor"),
    ] {
        let denied = service.request(id, "reviewer", "update_project_comment", command(input));
        assert!(denied["error"].as_str().unwrap().contains(message), "{denied}");
    }

    drop(service);
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(11, "reviewer", "__register_reviewer_context", root.clone());
    assert_eq!(registered["result"]["project"]["id"], project_id, "{registered}");
    let reloaded = service.request(12, "reviewer", "read_project_comments_anchored", root);
    let notes = reloaded["result"]["files"]["notes.md"].as_array().unwrap();
    assert_eq!(notes.len(), 2, "{reloaded}");
    let note = notes.iter().find(|comment| comment["id"] == "note").unwrap();
    let from = note["from"].as_u64().unwrap() as usize;
    let to = note["to"].as_u64().unwrap() as usize;
    assert_eq!(&edited[from..to], "Target edited words");
    assert_eq!(note["anchorRevision"], reloaded["result"]["documents"]["notes.md"]);

    let deleted = service.request(13, "reviewer", "update_project_comment", command(change(note, &Value::Null)));
    assert_eq!(deleted["result"]["before"], *note, "{deleted}");
    let undo = service.request(14, "reviewer", "replay_project_comment", command(change(&Value::Null, note)));
    assert_eq!(undo["result"]["after"], *note, "{undo}");
    let redo = service.request(15, "reviewer", "replay_project_comment", command(change(note, &Value::Null)));
    assert_eq!(redo["result"]["before"], *note, "{redo}");
    assert!(redo["result"]["after"].is_null());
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
    let project = &registered["result"]["project"];
    let review_id = &project["review"]["id"];
    let bound = service.request(2, "reviewer", "set_review_files", json!({
        "projectRoot":source,"projectId":project["id"],"expectedRevision":0,"files":["paper.pdf"]
    }));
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
    let loaded = service.request(4, "reviewer", "reviewer_workflow_load", json!({"expectedReviewId":review_id}));
    assert_eq!(loaded["result"]["revision"], 0, "{loaded}");
    let added = service.request(5, "reviewer", "reviewer_workflow_update", json!({"expectedReviewId":review_id,"expectedRevision":0,"action":{"type":"addPoint","step":"summary","text":"My human summary."}}));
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
        json!({"expectedReviewId":review_id,"expectedRevision":1,"action":{"type":"submitPoint","pointId":point_id}}),
    );
    assert_eq!(submitted["result"]["summary"]["phase"], "discussion");
    let resolve = json!({"type":"resolvePoint","pointId":point_id,"resolution":"keptOriginal"});
    let premature = service.request(81, "reviewer", "reviewer_workflow_update", json!({"expectedReviewId":review_id,"expectedRevision":2,"action":resolve}));
    assert_eq!(premature["error"], "Check your summary before choosing its wording");
    let checked = service.request(
        82,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedReviewId":review_id,"expectedRevision":2,"action":{
            "type":"recordAgentResult",
            "pointId":point_id,
            "pointRevision":stage(&submitted["result"], "summary")["points"][0]["revision"],
            "response":"The summary captures the paper's goal.",
            "verdict":"answer"
        }}),
    );
    assert_eq!(checked["result"]["revision"], 3, "{checked}");
    let kept = service.request(
        8,
        "reviewer",
        "reviewer_workflow_update",
        json!({"expectedReviewId":review_id,"expectedRevision":3,"action":resolve}),
    );
    assert_eq!(kept["result"]["summary"]["phase"], "discussion", "{kept}");
    assert_eq!(
        stage(&kept["result"], "summary")["points"][0]["finalText"], "My human summary.",
        "{kept}"
    );
    let kept = service.request(83, "reviewer", "reviewer_workflow_update", json!({
        "expectedReviewId":review_id,"expectedRevision":kept["result"]["revision"],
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
    assert!(stage(&metadata, "summary")["points"][0]["originalText"].is_object());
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
    let restored = restarted.request(2, "reviewer", "reviewer_workflow_load", json!({"expectedReviewId":review_id}));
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
    let loaded = restarted.request(50, "reviewer", "reviewer_workflow_load", json!({"expectedReviewId":review_id}));
    assert_eq!(loaded["result"]["events"].as_array().unwrap().last().unwrap()["detail"]["response"], "A legacy response.");
    let shared = restarted.request(51, "reviewer", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(shared["result"], reviewer["result"]);

    // Only the fixture changes the current review pointer. The first window stays bound.
    let second_id = uuid::Uuid::new_v4().to_string();
    let second_root = reviewer_project.join("reviews").join(&second_id);
    std::fs::create_dir_all(second_root.join("comments")).unwrap();
    std::fs::write(second_root.join("comments/untouched"), "older data").unwrap();
    let mut second_review = project["review"].clone();
    second_review["id"] = json!(second_id);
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
    let workflow = restarted.request(53, "second-review", "reviewer_workflow_load", json!({"expectedReviewId":second_id}));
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
fn reviewer_rounds_switch_in_place_and_share_project_files() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("source");
    std::fs::create_dir(&source).unwrap();
    for file in ["paper.pdf", "appendix.pdf"] {
        std::fs::write(source.join(file), b"%PDF-1.7 sample").unwrap();
    }
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(1, "reviewer", "__register_reviewer_context", json!({"projectRoot":source}));
    let project = &registered["result"]["project"];
    let first = &project["review"]["id"];
    let project_id = &project["id"];
    let files = |service: &mut ServiceProcess, revision, files: &[&str]| {
        service.request(2, "reviewer", "set_review_files", json!({
            "projectRoot":source,"projectId":project_id,"expectedRevision":revision,"files":files
        }))
    };
    assert_eq!(files(&mut service, 0, &["paper.pdf"])["result"]["paths"], json!(["paper.pdf"]));
    let watched = service.request(3, "reviewer", "watch_project_files", json!({
        "projectRoot":source,"watchId":"original-watch"
    }));
    assert_eq!(watched["result"], Value::Null, "{watched}");
    let load = |service: &mut ServiceProcess, round: &Value| {
        let reply = service.request(7, "reviewer", "reviewer_workflow_load", json!({"expectedReviewId":round}));
        assert!(reply.get("result").is_some(), "{reply}");
        reply["result"].clone()
    };
    let update = |service: &mut ServiceProcess, action: Value| {
        let revision = load(service, first)["revision"].clone();
        let reply = service.request(8, "reviewer", "reviewer_workflow_update", json!({
            "expectedReviewId":first,"expectedRevision":revision,"action":action
        }));
        assert!(reply.get("result").is_some(), "{reply}");
        reply["result"].clone()
    };
    for step in ["summary", "strongPoints", "weakPoints", "questions", "feedback"] {
        update(&mut service, json!({"type":"addPoint","step":step,"text":format!("First round {step}")}));
    }
    let dimensions = json!([{"id":"overall","label":"Custom scale","min":1.0,"max":3.0,"step":0.5}]);
    update(&mut service, json!({"type":"configureAssessment","dimensions":dimensions}));
    let scores = json!([{"dimensionId":"overall","value":2.5,"rationale":"First round rationale"}]);
    update(&mut service, json!({"type":"setAssessment","scores":scores}));
    let discussion = update(&mut service, json!({"type":"view","step":"freeDiscussion"}));
    let conversation = &stage(&discussion, "freeDiscussion")["selectedConversationId"];
    let original = update(&mut service, json!({
        "type":"setConversationDraft","step":"freeDiscussion",
        "conversationId":conversation,"text":"A question that stays in this round"
    }));

    let action = |service: &mut ServiceProcess, round: &Value, action: Value| {
        service.request(4, "reviewer", "reviewer_rounds", json!({"projectRoot":source,"expectedReviewId":round,"action":action}))
    };
    let switch = |service: &mut ServiceProcess, from: &Value, action: Value| {
        service.request(5, "reviewer", "__switch_reviewer_round", json!({
            "expectedReviewId":from,"action":action
        }))
    };
    let create = |service: &mut ServiceProcess, from: &Value, name, carry_scales| {
        let reply = switch(service, from, json!({"type":"create","name":name,"carryScales":carry_scales}));
        assert!(reply.get("result").is_some(), "{reply}");
        reply["result"].clone()
    };

    let carried = create(&mut service, first, "Carried", true);
    let carried_id = &carried["project"]["review"]["id"];
    assert_ne!(carried["cacheDir"], registered["result"]["cacheDir"]);
    assert_eq!(carried["project"]["reviewFiles"]["paths"], json!(["paper.pdf"]));
    let workflow = load(&mut service, carried_id);
    assert_eq!(workflow["reviewId"], *carried_id);
    assert_eq!(workflow["dimensions"], dimensions);
    assert_eq!(workflow["viewingStep"], "summary");
    assert_eq!(workflow["events"], json!([]));
    assert_eq!(workflow["assessment"], json!([]));
    assert_eq!(stage(&workflow, "freeDiscussion")["conversations"], json!([]));

    let edited = files(&mut service, 1, &["appendix.pdf", "paper.pdf"]);
    assert_eq!(edited["result"]["paths"], json!(["appendix.pdf", "paper.pdf"]));
    assert_eq!(load(&mut service, carried_id)["mainPdf"], "appendix.pdf");
    let unscoped = service.request(6, "reviewer", "reviewer_workflow_load", json!({}));
    assert_eq!(unscoped["error"], "The active review round has changed", "{unscoped}");
    let stale = service.request(9, "reviewer", "reviewer_workflow_update", json!({
        "expectedReviewId":first,"expectedRevision":0,"action":{"type":"view","step":"freeDiscussion"}
    }));
    assert!(stale["error"].is_string(), "{stale}");
    assert_eq!(load(&mut service, carried_id)["viewingStep"], "summary");

    std::fs::write(source.join("watch-after-switch.md"), "watch survived").unwrap();
    let watched = service.wait_for(|message| message["event"] == "project-files-changed"
        && message["payload"]["paths"].as_array().is_some_and(|paths| paths.contains(&json!("watch-after-switch.md"))));
    assert_eq!(watched["windowId"], "reviewer");
    assert_eq!(watched["payload"]["watchId"], "original-watch");

    let same_round = switch(&mut service, carried_id, json!({"type":"open","id":carried_id}));
    assert_eq!(same_round["error"], "This review round is already open", "{same_round}");
    let empty = create(&mut service, carried_id, "Fresh scales", false);
    let empty_id = &empty["project"]["review"]["id"];
    assert_eq!(empty["project"]["reviewFiles"], edited["result"]);
    assert_ne!(load(&mut service, empty_id)["dimensions"], dimensions);
    assert!(action(&mut service, empty_id, json!({"type":"delete","ids":[first,empty_id]}))["error"].is_string());
    assert!(switch(&mut service, empty_id, json!({"type":"open","id":"../escaped"}))["error"].is_string());
    assert_eq!(load(&mut service, empty_id)["reviewId"], *empty_id);

    let carried_dir = Path::new(carried["dataDir"].as_str().unwrap()).parent().unwrap();
    let target_workflow = carried_dir.join("workflow.json");
    let bytes = std::fs::read(&target_workflow).unwrap();
    std::fs::write(&target_workflow, "broken target").unwrap();
    let failed = switch(&mut service, empty_id, json!({"type":"open","id":carried_id}));
    assert!(failed["error"].is_string(), "{failed}");
    assert_eq!(load(&mut service, empty_id)["reviewId"], *empty_id);
    let manifest = service.request(10, "reviewer", "open_reviewer_project", json!({"projectRoot":source}));
    assert_eq!(manifest["result"]["review"]["id"], *empty_id);
    std::fs::write(target_workflow, bytes).unwrap();

    assert_eq!(action(&mut service, empty_id, json!({"type":"rename","id":first,"name":"Renamed"}))["result"], Value::Null);
    let opened = switch(&mut service, empty_id, json!({"type":"open","id":first}));
    assert_eq!(opened["result"]["project"]["reviewFiles"], edited["result"], "{opened}");
    let mut expected = original;
    expected["mainPdf"] = json!("appendix.pdf");
    let retained = load(&mut service, first);
    assert_eq!(retained, expected);
    let trace = action(&mut service, first, json!({"type":"export","id":first,"trace":true}));
    assert!(trace["result"][1].as_str().is_some_and(|value| value.contains("I wrote the first draft of every section.")), "{trace}");

    assert_eq!(action(&mut service, first, json!({"type":"delete","ids":[carried_id,empty_id]}))["result"], Value::Null);
    let listed = action(&mut service, first, json!({"type":"list"}));
    assert_eq!(listed["result"].as_array().unwrap().len(), 1);
    assert_eq!(listed["result"][0]["name"], "Renamed");
    assert_eq!(listed["result"][0]["current"], true);
    assert!(!carried_dir.exists());
}

#[test]
fn registered_reviewers_reject_regular_chat_and_draft_commands() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("source");
    std::fs::create_dir(&source).unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(1, "reviewer", "__register_reviewer_context",
        json!({"projectRoot":source}));
    assert!(registered.get("result").is_some(), "{registered}");
    for (index, command) in [
        "execute_claude_code", "continue_claude_code", "resume_claude_code",
        "execute_codex_code", "resume_codex_code", "reconnect_codex_session",
        "execute_pi_code", "resume_pi_code", "execute_antigravity_code", "resume_antigravity_code",
        "compact_claude_session", "compact_codex_session", "compact_pi_session",
        "prepare_agent_workspace", "resume_agent_workspace", "apply_agent_workspace",
        "list_shared_sessions", "load_shared_session", "save_shared_session",
    ].into_iter().enumerate() {
        let response = service.request(index as u64 + 2, "reviewer", command,
            json!({"projectRoot":source,"sourceProjectPath":source}));
        assert_eq!(response["error"], "This action is unavailable in Reviewer mode", "{command}: {response}");
    }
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
    let binding = json!({"projectRoot": source, "projectId": project["id"], "expectedRevision": 0, "files": ["paper.pdf"]});
    let saved = first.request(2, "reviewer", "set_review_files", binding.clone());
    assert_eq!(saved["result"]["paths"], json!(["paper.pdf"]), "{saved}");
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
    assert_eq!(restored["result"]["reviewFiles"], saved["result"]);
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
fn host_registered_context_keeps_storage_separate_and_survives_restart() {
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
    let close = reopened.request(3, "reviewer", "__release_reviewer_context", json!({}));
    assert!(close.get("result").is_some());
}

#[test]
fn reviewer_git_commands_use_the_registered_worktree() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("paper");
    let unrelated = profile.path().join("unrelated");
    let remote = profile.path().join("remote.git");
    for path in [&source, &unrelated, &remote] {
        std::fs::create_dir(path).unwrap();
    }
    let git = |root: &Path, args: &[&str]| {
        let output = Command::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    };
    git(&remote, &["init", "--bare", "-b", "main"]);
    git(&unrelated, &["init", "-b", "main"]);

    let paper = source.join("paper.pdf");
    std::fs::write(&paper, b"%PDF-1.7\noriginal").unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let mut id = 0;
    let mut request = |window: &str, command: &str, args: Value| {
        id += 1;
        service.request(id, window, command, args)
    };
    let root = json!({"projectRoot": source});
    let registered = request("reviewer", "__register_reviewer_context", root.clone());
    assert!(registered.get("result").is_some(), "{registered}");
    for command in ["git_panel_status", "git_panel_changed_files"] {
        let reply = request("reviewer", command, root.clone());
        assert!(reply.get("result").is_some(), "{command}: {reply}");
    }
    let setup = request("reviewer", "git_project_complete_setup", root.clone());
    assert_eq!(setup["result"]["success"], true, "{setup}");
    git(&source, &["config", "user.name", "Review Test"]);
    git(&source, &["config", "user.email", "review@example.invalid"]);
    git(&source, &["config", "commit.gpgsign", "false"]);
    git(
        &source,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    let committed = request(
        "reviewer",
        "git_panel_commit_selected",
        json!({
            "projectRoot": source, "message": "Review fixture", "selectedFiles": ["paper.pdf"],
        }),
    );
    assert_eq!(committed["result"]["success"], true, "{committed}");
    for command in ["git_panel_push", "git_panel_pull"] {
        let reply = request("reviewer", command, root.clone());
        assert_eq!(reply["result"]["success"], true, "{command}: {reply}");
    }
    let history = request(
        "reviewer",
        "git_panel_history",
        json!({
            "projectRoot": source, "limit": 10,
        }),
    );
    assert_eq!(
        history["result"][0]["subject"], "Review fixture",
        "{history}"
    );

    git(&source, &["checkout", "-b", "revision"]);
    std::fs::remove_file(&paper).unwrap();
    git(&source, &["commit", "-am", "Remove reviewed paper"]);
    let checkout = request(
        "reviewer",
        "git_panel_checkout_branch",
        json!({
            "projectRoot": source, "branch": "main",
        }),
    );
    assert_eq!(checkout["result"]["success"], true, "{checkout}");
    assert_eq!(std::fs::read(&paper).unwrap(), b"%PDF-1.7\noriginal");
    std::fs::write(&paper, b"%PDF-1.7\nreplacement").unwrap();
    let reset = request(
        "reviewer",
        "git_panel_reset_selected",
        json!({
            "projectRoot": source, "selectedFiles": ["paper.pdf"], "untrackedFiles": [],
        }),
    );
    assert_eq!(reset["result"]["success"], true, "{reset}");
    assert_eq!(std::fs::read(&paper).unwrap(), b"%PDF-1.7\noriginal");
    let checkout = request(
        "reviewer",
        "git_panel_checkout_branch",
        json!({
            "projectRoot": source, "branch": "revision",
        }),
    );
    assert_eq!(checkout["result"]["success"], true, "{checkout}");
    assert!(!paper.exists());

    let conflict_commands = [
        "git_conflict_file_content",
        "git_panel_resolve_conflict",
        "git_panel_reopen_conflict",
        "git_panel_resolve_conflict_side",
    ];
    for command in [
        "git_panel_status",
        "git_panel_commit_selected",
        "git_panel_push",
        "git_panel_pull",
        "git_panel_history",
        "git_head_file_content",
    ]
    .into_iter()
    .chain(conflict_commands)
    {
        let denied = request("reviewer", command, json!({"projectRoot": unrelated}));
        assert!(
            denied["error"]
                .as_str()
                .unwrap()
                .contains("registered reviewer project"),
            "{command}: {denied}"
        );
    }
    for command in [
        "git_clone",
        "git_overleaf_clone",
        "git_overleaf_token_detect",
    ] {
        let denied = request("reviewer", command, root.clone());
        assert!(
            denied["error"]
                .as_str()
                .unwrap()
                .contains("unavailable in Reviewer"),
            "{command}: {denied}"
        );
    }

    let nested = source.join("nested");
    std::fs::create_dir(&nested).unwrap();
    let nested_root = json!({"projectRoot": nested});
    let registered = request("nested", "__register_reviewer_context", nested_root.clone());
    assert!(registered.get("result").is_some(), "{registered}");
    for command in ["git_panel_status"].into_iter().chain(conflict_commands) {
        let denied = request("nested", command, nested_root.clone());
        assert!(
            denied["error"]
                .as_str()
                .unwrap()
                .contains("Git worktree must match"),
            "{command}: {denied}"
        );
    }

    git(&source, &["checkout", "main"]);
    let notes = source.join("notes.md");
    std::fs::write(&notes, "Starting notes\n").unwrap();
    git(&source, &["add", "notes.md"]);
    git(&source, &["commit", "-m", "Add notes"]);
    git(&source, &["checkout", "-b", "incoming"]);
    std::fs::write(&notes, "Incoming notes\n").unwrap();
    std::fs::write(&paper, b"%PDF-1.7\n\0incoming").unwrap();
    git(&source, &["commit", "-am", "Incoming changes"]);
    git(&source, &["checkout", "main"]);
    std::fs::write(&notes, "Current notes\n").unwrap();
    std::fs::write(&paper, b"%PDF-1.7\n\0current").unwrap();
    git(&source, &["commit", "-am", "Current changes"]);
    let merge = Command::new("git")
        .current_dir(&source)
        .args(["merge", "--no-edit", "incoming"])
        .output()
        .unwrap();
    assert_eq!(merge.status.code(), Some(1), "{merge:?}");

    let notes_args = json!({"projectRoot": source, "filePath": "notes.md"});
    for reopen in [true, false] {
        let versions = request("reviewer", "git_conflict_file_content", notes_args.clone());
        assert_eq!(
            versions["result"]["current_content"], "Current notes\n",
            "{versions}"
        );
        assert_eq!(
            versions["result"]["incoming_content"], "Incoming notes\n",
            "{versions}"
        );
        let resolved = request(
            "reviewer",
            "git_panel_resolve_conflict",
            json!({
                "projectRoot": source, "filePath": "notes.md",
                "expectedVersion": versions["result"]["version"].as_str().unwrap(),
                "content": "Resolved notes\n",
            }),
        );
        assert_eq!(resolved["result"]["success"], true, "{resolved}");
        assert_eq!(std::fs::read_to_string(&notes).unwrap(), "Resolved notes\n");
        if reopen {
            let reopened = request("reviewer", "git_panel_reopen_conflict", notes_args.clone());
            assert_eq!(reopened["result"]["success"], true, "{reopened}");
        }
    }
    let overview = request("reviewer", "git_panel_conflicts", root.clone());
    let files = overview["result"]["files"].as_array().unwrap();
    assert_eq!(files.len(), 1, "{overview}");
    assert_eq!(files[0]["path"], "paper.pdf", "{overview}");
    let resolved = request(
        "reviewer",
        "git_panel_resolve_conflict_side",
        json!({
            "projectRoot": source, "filePath": "paper.pdf", "choice": "incoming",
            "expectedVersion": files[0]["version"].as_str().unwrap(),
        }),
    );
    assert!(resolved.get("result").is_some(), "{resolved}");
    assert_eq!(std::fs::read(&paper).unwrap(), b"%PDF-1.7\n\0incoming");
    let status = request("reviewer", "git_panel_status", root);
    assert_eq!(status["result"]["conflicted"], 0, "{status}");
    assert_eq!(status["result"]["operation"], "merge", "{status}");
}
