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
        Self::start_with_stderr(profile, Stdio::inherit())
    }

    fn start_with_stderr(profile: &Path, stderr: Stdio) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_catalex-desktop"))
            .env("CATALEX_DATA_DIR", profile.join("data"))
            .env("CATALEX_CACHE_DIR", profile.join("cache"))
            .env(
                "CATALEX_RESOURCE_DIR",
                Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr)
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
        self.send(id, window, command, args);
        self.wait_for(|message| message["id"] == id)
    }

    fn send(&mut self, id: u64, window: &str, command: &str, args: Value) {
        writeln!(
            self.input,
            "{}",
            json!({"id": id, "windowId": window, "command": command, "args": args})
        )
        .unwrap();
        self.input.flush().unwrap();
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
fn reviewer_workflow_and_isolated_pdf_comments_survive_restart() {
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
    let added = service.request(5, "reviewer", "reviewer_workflow_update", json!({"expectedReviewId":review_id,"expectedRevision":0,"action":{"type":"setStageText","step":"summary","text":"My human summary.","expected":""}}));
    assert_eq!(added["result"]["revision"], 1, "{added}");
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
    let saved = service.request(81, "reviewer", "save_shared_session", json!({
        "projectPath":registered["result"]["agentProjectRoot"],
        "sharedSessionId":"summary-chat", "title":"Chat 1", "lastProvider":"codex",
        "providerSessionIds":{}, "reviewStage":"summary", "messages":[
            {"type":"user","message":{"content":[{"type":"text","text":"Check my draft"}]}},
            {"type":"assistant","message":{"content":[{"type":"text","text":"The summary captures the paper's goal."}]}}
        ]
    }));
    assert_eq!(saved["result"]["shared_session_id"], "summary-chat", "{saved}");
    let after_chat = service.request(82, "reviewer", "reviewer_workflow_load", json!({"expectedReviewId":review_id}));
    assert_eq!(after_chat["result"], added["result"]);
    let kept = service.request(83, "reviewer", "reviewer_workflow_update", json!({
        "expectedReviewId":review_id,"expectedRevision":added["result"]["revision"],
        "action":{"type":"setStageDone","step":"summary","done":true}
    }));
    assert_eq!(stage(&kept["result"], "summary"), &json!({
        "id":"summary", "text":"My human summary.", "done":true
    }), "{kept}");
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
    assert_eq!(metadata["version"], 1);
    assert_eq!(stage(&metadata, "summary"), &json!({"id":"summary","done":true}));
    assert!(std::fs::read_to_string(review_root.join("project/summary.md"))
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
    assert!(std::fs::read_to_string(review_root.join("project/summary.md"))
        .unwrap()
        .contains("My human summary."));
    let restored = restarted.request(4, "reviewer", "read_project_comments", json!({"projectRoot":source}));
    assert_eq!(restored["result"], reviewer["result"]);

    let restored = restarted.request(50, "reviewer", "load_shared_session", json!({
        "projectPath":registered["result"]["agentProjectRoot"], "sharedSessionId":"summary-chat"
    }));
    assert_eq!(restored["result"]["reviewStage"], "summary");
    assert_eq!(restored["result"]["messages"][1]["message"]["content"][0]["text"], "The summary captures the paper's goal.");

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
    assert_eq!(notes["result"], reviewer["result"]);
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
        update(&mut service, json!({"type":"setStageText","step":step,"text":format!("First round {step}"),"expected":""}));
    }
    let dimensions = json!([{"id":"overall","label":"Custom scale","min":1.0,"max":3.0,"step":0.5}]);
    update(&mut service, json!({"type":"configureAssessment","dimensions":dimensions}));
    let scores = json!([{"dimensionId":"overall","value":2.5,"rationale":"First round rationale"}]);
    update(&mut service, json!({"type":"setAssessment","scores":scores}));
    let first_root = &registered["result"]["agentProjectRoot"];
    let saved = service.request(15, "reviewer", "save_shared_session", json!({
        "projectPath": first_root,
        "sharedSessionId": "first-discussion",
        "title": "Chat 1",
        "lastProvider": "codex",
        "providerSessionIds": {},
        "reviewStage": "freeDiscussion",
        "messages": [
            {"type":"user","sentAt":1767225600000i64,"provider":"codex","message":{"content":[{"type":"text","text":"How was it evaluated?"}]}},
            {"type":"user","message":{"content":[{"type":"tool_result","content":"Unrelated tool output."}]}},
            {"type":"assistant","message":{"content":[{"type":"text","text":"It uses three datasets."}]}},
            {"type":"user","subtype":"question_answer","message":{"content":[{"type":"text","text":"Show the validation."}]}},
            {"type":"assistant","roundCompletedAt":1767225601000i64,"message":{"content":[{"type":"text","text":"See page four."}]}},
            {"type":"result","result":"See page four."},
            {"type":"user","sentAt":1767225602000i64,"message":{"content":[{"type":"text","text":"What about the baseline?"}]}},
            {"type":"result","result":"It uses the reference model."},
            {"type":"user","sentAt":1767225603000i64,"message":{"content":[{"type":"text","text":"What are its limitations?"}]}}
        ]
    }));
    assert_eq!(saved["result"]["shared_session_id"], "first-discussion", "{saved}");
    for (id, review_stage, model, prompt, reply) in [
        ("unmarked", Value::Null, "ignored", "Outside the stage chats", "Ignored reply"),
        ("summary-chat", json!("summary"), "summary-model", "Check my draft", "The scope is clear."),
        ("strengths-chat", json!("strongPoints"), "strengths-model", "Explain this strength", "The paper compares three datasets."),
    ] {
        let saved = service.request(16, "reviewer", "save_shared_session", json!({
            "projectPath":first_root, "sharedSessionId":id, "title":"Chat 1",
            "lastProvider":"codex", "providerSessionIds":{}, "reviewStage":review_stage,
            "messages":[
                {"type":"user","model":model,"message":{"content":[{"type":"text","text":prompt}]}},
                {"type":"assistant","message":{"content":[{"type":"text","text":reply}]}}
            ]
        }));
        assert_eq!(saved["result"]["shared_session_id"], id, "{saved}");
    }
    let original = update(&mut service, json!({"type":"view","step":"trace"}));
    let trace = &original["outputs"]["trace"];
    assert_eq!(trace["free_discussion"], "Free Discussion: 1 chat · 2 exchanges");
    assert_eq!(trace["overview"], json!(["5 of 5", "4", "0 of 0", "0%"]));
    assert_eq!(trace["word_count"], "0 of 15 words");
    assert_eq!(trace["models"], json!(["Codex", "codex/summary-model", "codex/strengths-model"]));
    assert_eq!(trace["stages"][0], json!({
        "label":"Summary", "first":"Reviewer", "chats":1, "consultations":1, "models":["codex/summary-model"],
        "wording":"0 of 0", "word_count":"0 of 3 words", "accepted":[], "declined":[]
    }));
    assert_eq!(trace["stages"][1], json!({
        "label":"Strong Points", "first":"Reviewer", "chats":1, "consultations":1, "models":["codex/strengths-model"],
        "wording":"0 of 0", "word_count":"0 of 3 words", "accepted":[], "declined":[]
    }));
    assert_eq!(trace["stages"][2]["chats"], 0);
    assert_eq!(trace["record"], json!([
        ["Free Discussion · Chat 1 · 2026-01-01T00:00:01.000Z", "Reviewer\nHow was it evaluated?", "Assistant\nIt uses three datasets.",
            "Reviewer\nShow the validation.", "Assistant\nSee page four."],
        ["Free Discussion · Chat 1 · 2026-01-01T00:00:02.000Z", "Reviewer\nWhat about the baseline?", "Assistant\nIt uses the reference model."],
        ["Free Discussion · Chat 1 · 2026-01-01T00:00:03.000Z", "Reviewer\nWhat are its limitations?"],
        ["Summary · Chat 1", "Reviewer\nCheck my draft", "Assistant\nThe scope is clear."],
        ["Strong Points · Chat 1", "Reviewer\nExplain this strength", "Assistant\nThe paper compares three datasets."],
    ]));
    assert_eq!(original["events"].as_array().unwrap().iter().filter(|event| event["kind"] == "stageFirstDraft").count(), 5);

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
    assert_eq!(workflow["steps"].as_array().unwrap().len(), 6);
    assert!(workflow["steps"].as_array().unwrap().iter().all(|stage| stage["text"] == "" && stage["done"] == false));
    let historical_trace = action(&mut service, carried_id, json!({"type":"export","id":first,"trace":true}));
    let historical_markdown = historical_trace["result"][1].as_str().unwrap();
    assert!(historical_markdown.contains("Free Discussion: 1 chat · 2 exchanges"));
    assert!(historical_markdown.contains("See page four."));
    assert!(historical_markdown.contains("## Summary\n\n- First draft: Reviewer\n- 1 chat · 1 exchange\n- Models: codex/summary-model"));
    assert!(historical_markdown.contains("### Strong Points · Chat 1\n\n> Reviewer\n> Explain this strength"));
    assert!(historical_markdown.contains("- Suggestions accepted: 0 of 0"));
    assert!(!historical_markdown.contains("Requests across the review"));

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

#[cfg(unix)]
#[test]
fn antigravity_compact_resumes_checks_commands_and_handles_stop() {
    use std::os::unix::fs::PermissionsExt;
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path();
    let fake = root.join("agy");
    std::fs::write(&fake, r#"#!/bin/sh
while IFS= read -r line; do
  case "$line" in
    *'"method":"initialize"'*)
      echo '{"id":1,"result":{"protocolVersion":1,"agentCapabilities":{"mcpCapabilities":{"http":true},"sessionCapabilities":{"resume":{}}}}}' ;;
    *'"method":"session/resume"'*)
      case "$line" in *'"sessionId":"session"'*) ;; *) exit 1;; esac
      commands='[{"name":"compact"}]'
      case "$PWD" in */old) commands='[{"name":"help"}]';; esac
      reply='{"id":2,"result":{"configOptions":[]}}'
      case "$PWD" in */early) ;; *) echo "$reply";; esac
      echo '{"method":"session/update","params":{"sessionId":"session","update":{"sessionUpdate":"available_commands_update","availableCommands":'"$commands"'}}}'
      case "$PWD" in */early) echo "$reply";; esac ;;
    *'"method":"session/prompt"'*)
      touch prompted
      case "$line" in *'"text":"/compact"'*) ;; *) exit 2;; esac
      case "$PWD" in
        */error) echo '{"id":3,"error":{"code":-32602,"message":"private detail"}}' ;;
        */cancel) continue ;;
        *) echo '{"method":"session/update","params":{"sessionId":"session","update":{"sessionUpdate":"usage_update","used":500,"size":2000}}}'
           echo '{"id":3,"result":{"stopReason":"end_turn"}}' ;;
      esac ;;
    *'"method":"session/cancel"'*) touch cancelled; exit 0 ;;
    *) exit 3 ;;
  esac
done
"#).unwrap();
    std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut service = ServiceProcess::start(root);
    for scenario in ["success", "early", "old", "cancel", "error"] {
        let path = root.join(scenario);
        std::fs::create_dir(&path).unwrap();
        let mut args = json!({
            "binaryPath":fake, "projectPath":path, "sourceProjectPath":path,
            "runtimeSessionKey":"runtime", "sessionId":"session", "tabId":"tab"
        });
        if scenario == "early" {
            // Trailing instructions belong to the renderer's queued follow-up.
            args["prompt"] = json!("Keep the color");
        }
        service.send(1, "author", "compact_antigravity_session", args.clone());
        let event = |name: &str| service.wait_for(|row| row["event"] == name)["payload"].clone();
        match scenario {
            "old" => {
                assert!(event("antigravity-error")["data"].as_str().unwrap().contains("Update Antigravity CLI"));
                assert!(!path.join("prompted").exists());
            }
            "cancel" => {
                event("antigravity-session");
                let busy = service.request(2, "author", "compact_antigravity_session", args);
                assert!(busy["error"].as_str().unwrap().contains("active turn"));
                service.send(3, "author", "cancel_antigravity_execution", json!({"tabId":"tab"}));
            }
            "error" => {
                assert_eq!(event("antigravity-error")["data"],
                    "Antigravity could not complete session/prompt (ACP error -32602).");
            }
            _ => assert_eq!(event("antigravity-usage")["tokens"], 500),
        }
        assert_eq!(service.wait_for(|row| row["event"] == "antigravity-complete")["payload"]["success"],
            matches!(scenario, "success" | "early"), "{scenario}");
        if scenario == "cancel" {
            assert!(path.join("cancelled").exists());
        }
    }
}

#[test]
fn registered_reviewers_reject_compaction_commands() {
    let profile = tempfile::tempdir().unwrap();
    let source = profile.path().join("source");
    std::fs::create_dir(&source).unwrap();
    let mut service = ServiceProcess::start(profile.path());
    let registered = service.request(1, "reviewer", "__register_reviewer_context",
        json!({"projectRoot":source}));
    assert!(registered.get("result").is_some(), "{registered}");
    for (index, command) in [
        "compact_claude_session", "compact_codex_session", "compact_pi_session", "compact_antigravity_session",
    ].into_iter().enumerate() {
        let response = service.request(index as u64 + 2, "reviewer", command,
            json!({"projectRoot":source,"sourceProjectPath":source}));
        assert_eq!(response["error"], "This action is unavailable in Reviewer mode", "{command}: {response}");
    }
}

mod reviewer_workspace {
    use super::*;
    use sha1::{Digest, Sha1};
    use std::{collections::BTreeMap, fs, path::PathBuf};

    const PAPER_LINE: &str = "The blue lantern has seven windows.";
    const SUMMARY: &str = "First line.\nKeep this line.\nLast line.";
    const ADDED_LINE: &str = "Codex drafted this line.";

    fn dummy_pdf(line: &str) -> Vec<u8> {
        let stream = format!("BT /F1 18 Tf 72 720 Td ({line}) Tj ET\n");
        let mut pdf = b"%PDF-1.4\n%\xff\xff\xff\xff\n".to_vec();
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".into(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
            format!("<< /Length {} >>\nstream\n{stream}endstream", stream.len()),
        ];
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            write!(pdf, "{} 0 obj\n{object}\nendobj\n", index + 1).unwrap();
        }
        let xref = pdf.len();
        pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
        for offset in offsets {
            writeln!(pdf, "{offset:010} 00000 n ").unwrap();
        }
        write!(pdf, "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").unwrap();
        pdf
    }

    struct Fixture {
        service: ServiceProcess,
        source: PathBuf,
        unrelated: PathBuf,
        round: PathBuf,
        review_id: Value,
        next_id: u64,
        profile: tempfile::TempDir,
    }

    impl Fixture {
        fn start(stderr: Stdio) -> Self {
            let profile = tempfile::tempdir().unwrap();
            let root = profile.path().canonicalize().unwrap();
            let source = root.join("review-source");
            fs::create_dir(&source).unwrap();
            fs::write(source.join("paper.pdf"), dummy_pdf(PAPER_LINE)).unwrap();
            fs::write(source.join("notes.md"), "Private notes.\n").unwrap();
            fs::write(source.join("unselected.pdf"), dummy_pdf("Unselected evidence.")).unwrap();
            let unrelated = root.join("unrelated-project");
            fs::create_dir(&unrelated).unwrap();
            fs::write(unrelated.join("foreign.txt"), "Unrelated content.\n").unwrap();

            let mut service = ServiceProcess::start_with_stderr(&root, stderr);
            let registered = service.request(1, "reviewer", "__register_reviewer_context", json!({
                "projectRoot": source,
            }));
            let project = &registered["result"]["project"];
            assert_eq!(project["role"], "reviewer");
            let round = round_path(&registered["result"]);
            let review_id = project["review"]["id"].clone();
            let mut fixture = Self { service, source, unrelated, round, review_id, next_id: 2, profile };
            let selected = fixture.call("set_review_files", json!({
                "projectRoot": fixture.source, "projectId": project["id"],
                "expectedRevision": 0, "files": ["paper.pdf"],
            }));
            assert_eq!(selected["paths"], json!(["paper.pdf"]));
            fixture.call("reviewer_workflow_update", json!({
                "expectedReviewId": fixture.review_id, "expectedRevision": 0,
                "action": {"type": "setStageText", "step": "summary", "text": SUMMARY, "expected": ""},
            }));
            fixture
        }

        fn next_id(&mut self) -> u64 {
            let id = self.next_id;
            self.next_id += 1;
            id
        }

        fn request(&mut self, command: &str, args: Value) -> Value {
            let id = self.next_id();
            self.service.request(id, "reviewer", command, args)
        }

        fn call(&mut self, command: &str, args: Value) -> Value {
            let reply = self.request(command, args);
            reply.get("result").unwrap_or_else(|| panic!("{command} failed")).clone()
        }

        fn sync(&mut self) {
            let digest = format!("{:x}", Sha1::digest(fs::read(self.source.join("paper.pdf")).unwrap()));
            self.call("reviewer_agent_sync_papers", json!({
                "expectedReviewId": self.review_id,
                "projectRoot": self.unrelated,
                "paperFiles": [{
                    "file": "paper.pdf", "documentRevision": digest,
                    "pages": [{"page": 1, "text": PAPER_LINE}],
                }],
            }));
        }

        fn prepare(&mut self, tab_id: &str) -> Value {
            self.call("prepare_agent_workspace", json!({
                "projectRoot": self.unrelated, "tabId": tab_id, "mode": "edit", "dirtyBuffers": [],
            }))
        }

        fn reconcile(&mut self, draft: &Value) -> Value {
            self.call("reconcile_agent_workspace", json!({
                "sessionId": draft["sessionId"], "outcome": "success",
            }))
        }

        fn apply(&mut self, draft: &Value, accept: &str) -> Value {
            let preview = self.call("preview_agent_workspace", json!({"sessionId": draft["sessionId"]}));
            let decisions: Vec<_> = preview["changes"].as_array().unwrap().iter().map(|change| {
                json!({
                    "changeId": change["id"], "proposalRevision": change["proposalRevision"],
                    "accept": change["filePath"] == accept,
                })
            }).collect();
            self.request("apply_agent_workspace", json!({
                "sessionId": draft["sessionId"], "decisions": decisions,
                "expectedSourceRevision": preview["sourceRevision"],
                "expectedProjectRevision": preview["projectRevision"],
            }))
        }

        fn discard(&mut self, draft: &Value) {
            self.call("discard_agent_workspace", json!({"sessionId": draft["sessionId"]}));
            assert!(!candidate(draft).parent().unwrap().exists());
        }
    }

    fn round_path(scope: &Value) -> PathBuf {
        Path::new(scope["dataDir"].as_str().unwrap()).parent().unwrap().to_path_buf()
    }

    fn candidate(draft: &Value) -> &Path {
        Path::new(draft["candidateRoot"].as_str().unwrap())
    }

    fn filenames(path: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(path).unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }

    fn file_bytes(path: &Path) -> BTreeMap<String, Vec<u8>> {
        filenames(path).into_iter().map(|name| {
            let bytes = fs::read(path.join(&name)).unwrap();
            (name, bytes)
        }).collect()
    }

    fn assert_round_draft(round: &Path, draft: &Value) {
        assert_eq!(draft["projectRole"], "reviewer");
        assert_eq!(draft["projectRoot"], json!(round.join("project")));
        assert_eq!(candidate(draft).parent().unwrap().parent().unwrap(), round.join("agent-workspaces"));
        let repo = git2::Repository::open(round.join("history.git")).unwrap();
        let baseline = git2::Oid::from_str(draft["baselineCommit"].as_str().unwrap()).unwrap();
        assert!(repo.find_commit(baseline).is_ok());
    }

    #[test]
    fn reviewer_rounds_keep_saved_chats_in_round_storage() {
        let profile = tempfile::tempdir().unwrap();
        let source = profile.path().join("source");
        fs::create_dir(&source).unwrap();
        let mut service = ServiceProcess::start(profile.path());
        let mut id = 0;
        let mut request = |command: &str, args: Value| {
            id += 1;
            service.request(id, "reviewer", command, args)
        };
        let first = request("__register_reviewer_context", json!({"projectRoot": source}));
        let first = first.get("result").unwrap();
        let data = profile.path().join("data");
        let registry_before = fs::read(data.join("project-registry.json")).unwrap();
        let projects_before = filenames(&data.join("projects"));
        let reviewer_dir = Path::new(first["projectDataDir"].as_str().unwrap());
        let project_before = filenames(reviewer_dir);
        let project_root = &first["agentProjectRoot"];
        assert_eq!(project_root, &json!(round_path(first).canonicalize().unwrap().join("project")));
        assert_eq!(request("list_agent_workspaces", json!({"projectRoot":project_root}))["result"], json!([]));

        let save_args = |root: &Value, id: &str, stage: &str, title: &str| {
            json!({
                "projectPath": root,
                "sharedSessionId": id,
                "title": title,
                "lastProvider": "codex",
                "providerSessionIds": {},
                "reviewStage": stage,
                "messages": [{"type":"user","message":{"content":[{"type":"text","text":title}]}}],
            })
        };
        let write_chats = |request: &mut dyn FnMut(&str, Value) -> Value, scope: &Value, title: &str, chats: &[(&str, &str)]| {
            let root = &scope["agentProjectRoot"];
            let round = Path::new(root.as_str().unwrap()).parent().unwrap();
            let storage = request("project_session_storage", json!({"projectRoot":root}));
            assert_eq!(storage["result"]["sessionsDir"], json!(round.join("sessions")), "{storage}");
            // Electron owns the checkpoint format. Verify the service supplies
            // the directory for its checkpoint writer alongside the shared record.
            let checkpoints = round.join("sessions/checkpoints");
            fs::create_dir_all(&checkpoints).unwrap();
            fs::write(checkpoints.join("fixture.json"), title).unwrap();
            for &(id, stage) in chats {
                let saved = request("save_shared_session", save_args(root, id, stage, title));
                assert_eq!(saved["result"]["shared_session_id"], id, "{saved}");
            }
            let listed = request("list_shared_sessions", json!({"projectPath":root}));
            let sessions = listed["result"].as_array().unwrap();
            assert_eq!(sessions.len(), chats.len());
            println!("{title} round entries: {:?}", filenames(round));
            println!("{title} sessions entries: {:?}", filenames(&round.join("sessions")));
            println!("{title} checkpoint entries: {:?}", filenames(&checkpoints));
            for &(id, stage) in chats {
                let entry = sessions.iter().find(|entry| entry["shared_session_id"] == id).unwrap();
                assert_eq!(entry["title"], title);
                assert_eq!(entry["reviewStage"], stage);
                let raw: Value = serde_json::from_slice(&fs::read(round.join(format!("sessions/{id}.json"))).unwrap()).unwrap();
                assert_eq!(raw["reviewStage"], stage);
                println!("{title} sessions/{id}.json reviewStage: {}", raw["reviewStage"]);
            }
            checkpoints
        };
        let first_checkpoints = write_chats(&mut request, first, "First", &[("summary-chat", "summary"), ("strengths-chat", "strongPoints")]);
        let second = request("__switch_reviewer_round", json!({
            "expectedReviewId": first["project"]["review"]["id"],
            "action": {"type":"create","name":"Second","carryScales":false},
        }));
        let second = second.get("result").unwrap();
        let second_root = &second["agentProjectRoot"];
        assert_ne!(second_root, project_root);
        for root in [project_root, second_root] {
            let files = file_bytes(Path::new(root.as_str().unwrap()));
            assert_eq!(files.keys().map(String::as_str).collect::<Vec<_>>(), [
                "feedback.md", "other-comments.md", "questions.md",
                "strong-points.md", "summary.md", "weak-points.md",
            ]);
            assert!(files.values().all(Vec::is_empty));
        }
        assert_eq!(request("list_shared_sessions", json!({"projectPath":second_root}))["result"], json!([]));
        assert!(request("save_shared_session", save_args(project_root, "summary-chat", "summary", "Stale"))["error"].is_string());
        assert!(request("project_session_storage", json!({"projectRoot":source}))["error"].is_string());
        let escape = save_args(second_root, "../escaped", "summary", "Escaped");
        assert_eq!(request("save_shared_session", escape)["error"], "Invalid shared session ID");
        write_chats(&mut request, second, "Second", &[("summary-chat", "summary")]);
        assert_eq!(request("load_shared_session", json!({"projectPath":second_root,"sharedSessionId":"summary-chat"}))["result"]["title"], "Second");

        let back = request("__switch_reviewer_round", json!({
            "expectedReviewId": second["project"]["review"]["id"],
            "action": {"type":"open","id":first["project"]["review"]["id"]},
        }));
        assert_eq!(back["result"]["agentProjectRoot"], *project_root, "{back}");
        let restored = request("load_shared_session", json!({"projectPath":project_root,"sharedSessionId":"summary-chat"}));
        assert_eq!(restored["result"]["title"], "First");
        assert_eq!(restored["result"]["reviewStage"], "summary");
        let restored = request("load_shared_session", json!({"projectPath":project_root,"sharedSessionId":"strengths-chat"}));
        assert_eq!(restored["result"]["reviewStage"], "strongPoints");
        assert_eq!(fs::read_to_string(first_checkpoints.join("fixture.json")).unwrap(), "First");
        assert_eq!(fs::read(data.join("project-registry.json")).unwrap(), registry_before);
        assert_eq!(filenames(&data.join("projects")), projects_before);
        assert_eq!(filenames(reviewer_dir), project_before);
        assert!(filenames(&source).is_empty());
    }

    #[test]
    fn reviewer_stage_draft_settlement_updates_workflow_revision() {
        let mut fixture = Fixture::start(Stdio::inherit());
        fixture.sync();
        let project = fixture.round.join("project");
        let paper = fs::read(project.join("paper.pdf")).unwrap();
        let done = fixture.call("reviewer_workflow_update", json!({
            "expectedReviewId": fixture.review_id, "expectedRevision": 1,
            "action": {"type": "setStageDone", "step": "summary", "done": true},
        }));
        let before = stage(&done, "summary")["text"].as_str().unwrap();
        let draft = fixture.prepare("stage-settlement");
        let edited = "Accepted wording from the draft.\n";
        fs::write(candidate(&draft).join("summary.md"), edited).unwrap();
        fs::write(candidate(&draft).join("paper.pdf"), dummy_pdf("Draft-only paper")).unwrap();
        fixture.reconcile(&draft);
        let accepted = fixture.apply(&draft, "summary.md");
        assert_eq!(accepted["result"]["changedPaths"], json!(["summary.md"]));
        assert!(accepted["result"]["remainingPreview"].is_null());
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), edited);
        assert_eq!(fs::read(project.join("paper.pdf")).unwrap(), paper);

        let settled = fixture.call("reviewer_workflow_update", json!({
            "expectedReviewId": fixture.review_id, "expectedRevision": done["revision"],
            "action": {"type": "stageProposalSettled", "step": "summary", "outcome": "accepted",
                "before": before, "proposed": "Accepted wording from the draft.",
                "textChanged": true, "previouslyEmpty": false},
        }));
        assert_eq!(settled["revision"], 3);
        assert_eq!(stage(&settled, "summary")["text"], edited);
        assert_eq!(stage(&settled, "summary")["done"], false);
        let event = settled["events"].as_array().unwrap().last().unwrap();
        assert_eq!(event["kind"], "stageProposalSettled");
        assert_eq!(event["step"], "summary");
        assert_eq!(event["actor"], "assistant");
        assert_eq!(event["detail"], json!({
            "outcome": "accepted", "before": before,
            "proposed": "Accepted wording from the draft.", "after": edited,
        }));
        let next = fixture.call("reviewer_workflow_update", json!({
            "expectedReviewId": fixture.review_id, "expectedRevision": settled["revision"],
            "action": {"type": "setStageText", "step": "summary", "text": "Later typing", "expected": edited},
        }));
        assert_eq!(stage(&next, "summary")["text"], "Later typing");
        fixture.discard(&draft);

        let first = fixture.prepare("first-stage-draft");
        fs::write(candidate(&first).join("strong-points.md"), "First strength.\n").unwrap();
        fixture.reconcile(&first);
        let accepted = fixture.apply(&first, "strong-points.md");
        assert_eq!(accepted["result"]["changedPaths"], json!(["strong-points.md"]));
        let first_draft = fixture.call("reviewer_workflow_update", json!({
            "expectedReviewId": fixture.review_id, "expectedRevision": next["revision"],
            "action": {"type": "stageProposalSettled", "step": "strongPoints", "outcome": "accepted",
                "before": "", "proposed": "First strength.\n",
                "textChanged": true, "previouslyEmpty": true},
        }));
        let trace = fixture.call("reviewer_workflow_update", json!({
            "expectedReviewId": fixture.review_id, "expectedRevision": first_draft["revision"],
            "action": {"type": "view", "step": "trace"},
        }));
        assert_eq!(trace["outputs"]["trace"]["stages"][1]["first"], "Assistant");
        fixture.discard(&first);
    }

    #[test]
    fn reviewer_stage_overlap_accepts_agent_text_or_keeps_reviewer_text() {
        let mut fixture = Fixture::start(Stdio::inherit());
        let project = fixture.round.join("project");
        let mut revision = json!(1);
        for accept in [false, true] {
            let draft = fixture.prepare("overlap");
            let reviewer = if accept { "Second reviewer wording.\n" } else { "Reviewer wording.\n" };
            let agent = "Agent wording.\n";
            let expected = fs::read_to_string(project.join("summary.md")).unwrap();
            let edited = fixture.call("reviewer_workflow_update", json!({
                "expectedReviewId": fixture.review_id, "expectedRevision": revision,
                "action": {"type": "setStageText", "step": "summary", "text": reviewer, "expected": expected},
            }));
            revision = edited["revision"].clone();
            fs::write(candidate(&draft).join("summary.md"), agent).unwrap();
            fixture.reconcile(&draft);
            let preview = fixture.call("preview_agent_workspace", json!({"sessionId": draft["sessionId"]}));
            let change = &preview["changes"][0];
            assert_eq!(preview["conflicts"][0]["filePath"], "summary.md");
            let mut decision = json!({
                "changeId": change["id"], "proposalRevision": change["proposalRevision"], "accept": accept,
            });
            if accept {
                decision["resolvedConflict"] = json!(true);
                decision["content"] = json!(agent);
            }
            let result = fixture.call("apply_agent_workspace", json!({
                "sessionId": draft["sessionId"], "decisions": [decision],
                "expectedSourceRevision": preview["sourceRevision"],
                "expectedProjectRevision": preview["projectRevision"],
            }));
            assert_eq!(result["applied"], true);
            assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), if accept { agent } else { reviewer });
            fixture.discard(&draft);
        }
    }

    #[test]
    fn reviewer_workspace_round_trip() {
        let mut fixture = Fixture::start(Stdio::inherit());
        let round = fixture.round.clone();
        let project = round.join("project");
        let data = fixture.profile.path().join("data");
        let projects = data.join("projects");
        let registry = data.join("project-registry.json");
        let reviewer_storage = round.parent().unwrap().parent().unwrap();
        let source_before = file_bytes(&fixture.source);
        let unrelated_before = file_bytes(&fixture.unrelated);
        let registry_before = fs::read(&registry).unwrap();
        let projects_before = filenames(&projects);
        let reviewer_storage_before = filenames(reviewer_storage);
        assert!(!round.join("history.git").exists());

        fixture.sync();
        let draft = fixture.prepare("round-trip");
        assert_round_draft(&round, &draft);
        let foreign_cwd = fixture.request("execute_codex_code", json!({
            "projectPath": fixture.unrelated, "tabId": "round-trip",
        }));
        assert_eq!(foreign_cwd["error"], "invalid_project: draft does not belong to this source project");
        let copy = candidate(&draft);
        assert_eq!(filenames(copy), [
            ".git", "feedback.md", "other-comments.md", "paper.pdf", "paper.pdf.txt",
            "questions.md", "strong-points.md", "summary.md", "weak-points.md",
        ]);
        assert_eq!(fs::read(copy.join("paper.pdf")).unwrap(), source_before["paper.pdf"]);
        assert_eq!(fs::read_to_string(copy.join("paper.pdf.txt")).unwrap(), format!("[Page 1]\n{PAPER_LINE}\n\n"));
        assert_eq!(fs::read_to_string(copy.join("summary.md")).unwrap(), SUMMARY);

        let edited = SUMMARY.replace("First line.", "Edited first line.");
        fs::write(copy.join("summary.md"), &edited).unwrap();
        fs::write(copy.join("paper.pdf"), dummy_pdf("Changed draft PDF.")).unwrap();
        fs::write(copy.join("added.md"), "Draft-only file.\n").unwrap();
        let reconciled = fixture.reconcile(&draft);
        let mut changed: Vec<_> = reconciled["changes"].as_array().unwrap().iter()
            .map(|change| change["filePath"].as_str().unwrap()).collect();
        changed.sort_unstable();
        assert_eq!(changed, ["added.md", "paper.pdf", "summary.md"]);
        for forbidden in ["paper.pdf", "added.md"] {
            let reply = fixture.apply(&draft, forbidden);
            assert!(reply["error"].as_str().is_some_and(|error| error.contains(forbidden)), "{reply}");
            assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), SUMMARY);
        }
        let accepted = fixture.apply(&draft, "summary.md");
        assert_eq!(accepted["result"]["applied"], true, "{accepted}");
        assert_eq!(accepted["result"]["changedPaths"], json!(["summary.md"]));
        assert!(accepted["result"]["remainingPreview"].is_null());
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), edited);
        fixture.sync();
        let loaded = fixture.call("reviewer_workflow_load", json!({
            "expectedReviewId": fixture.review_id
        }));
        assert_eq!(stage(&loaded, "summary")["text"], edited);
        let review = fixture.call("reviewer_workflow_update", json!({
            "expectedReviewId": fixture.review_id, "expectedRevision": loaded["revision"],
            "action": {"type": "view", "step": "review"},
        }));
        assert!(review["outputs"]["review"].as_str().unwrap().contains(&edited));
        assert_eq!(review["outputs"]["trace"]["stages"][0]["first"], "Reviewer");

        assert_eq!(fs::read(project.join("paper.pdf")).unwrap(), source_before["paper.pdf"]);
        assert!(!project.join("added.md").exists());

        let discard = fixture.prepare("discard");
        fs::write(candidate(&discard).join("summary.md"), "Discard this.\n").unwrap();
        fixture.discard(&discard);
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), edited);

        let first = fixture.prepare("first");
        let second = fixture.prepare("second");
        assert_ne!(candidate(&first), candidate(&second));
        let first_edit = edited.replace("Edited first line.", "Parallel first line.");
        let second_edit = edited.replace("Last line.", "Parallel last line.");
        for (draft, text) in [(&first, &first_edit), (&second, &second_edit)] {
            assert_eq!(fs::read_to_string(candidate(draft).join("summary.md")).unwrap(), edited);
            fs::write(candidate(draft).join("summary.md"), text).unwrap();
            fixture.reconcile(draft);
        }
        for draft in [&first, &second] {
            let applied = fixture.apply(draft, "summary.md");
            assert_eq!(applied["result"]["applied"], true, "{applied}");
            assert_eq!(applied["result"]["changedPaths"], json!(["summary.md"]));
        }
        let combined = first_edit.replace("Last line.", "Parallel last line.");
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), combined);

        let next = fixture.call("__switch_reviewer_round", json!({
            "expectedReviewId": fixture.review_id,
            "action": {"type": "create", "name": "Second round", "carryScales": false},
        }));
        fixture.round = round_path(&next);
        fixture.review_id = next["project"]["review"]["id"].clone();
        assert_ne!(fixture.round, round);
        fixture.sync();
        let next_draft = fixture.prepare("first");
        assert_round_draft(&fixture.round, &next_draft);
        assert!(fixture.request("preview_agent_workspace", json!({
            "projectRoot": project, "sessionId": first["sessionId"],
        }))["error"].is_string());
        assert_eq!(fs::read_to_string(project.join("summary.md")).unwrap(), combined);
        assert_eq!(fs::read_to_string(fixture.round.join("project/summary.md")).unwrap(), "");

        assert_eq!(file_bytes(&fixture.source), source_before);
        assert_eq!(file_bytes(&fixture.unrelated), unrelated_before);
        assert_eq!(fs::read(registry).unwrap(), registry_before);
        assert_eq!(filenames(&projects), projects_before);
        assert_eq!(filenames(reviewer_storage), reviewer_storage_before);
        for (label, path) in [("first", &round), ("second", &fixture.round)] {
            let root_entries = filenames(path);
            let project_entries = filenames(&path.join("project"));
            assert!(root_entries.iter().all(|name| !name.ends_with(".md")));
            assert_eq!(project_entries.iter().filter(|name| name.ends_with(".md")).count(), 6);
            println!("{label} reviews/<round> entries: {root_entries:?}");
            println!("{label} reviews/<round>/project entries: {project_entries:?}");
        }

    }

    #[test]
    #[ignore = "makes one real Codex turn on generated fixture files"]
    fn reviewer_workspace_codex_turn() {
        // Provider diagnostics can include credentials from inherited configuration.
        let mut fixture = Fixture::start(Stdio::null());
        fixture.sync();
        let draft = fixture.prepare("reviewer-codex");
        let id = fixture.next_id();
        let prompt = format!(
            "Use the Catalex Workspace standalone PDF tool to read page 1 of paper.pdf and reply with its first line. \
             For this test use the PDF tool directly. Propose one change to my review draft by appending exactly \
             this line to summary.md: {ADDED_LINE} \
             In your reply, give a plain 'Catalex tools:' line listing the complete short tool names available \
             from Catalex Workspace, separated by commas, and a 'File rule:' line summarizing what files the \
             review instructions allow changing and when."
        );
        fixture.service.send(id, "reviewer", "execute_codex_code", json!({
            "projectPath": candidate(&draft), "sourceProjectPath": fixture.unrelated,
            "runtimeSessionKey": "reviewer-codex-fixture", "tabId": "reviewer-codex", "prompt": prompt,
            "model": "gpt-5.6-luna", "reasoningEffort": "low",
        }));

        let deadline = Instant::now() + Duration::from_secs(150);
        let mut accepted = false;
        let mut completed = None;
        let mut pdf_tool_id = None;
        let mut pdf_read = false;
        let mut response = String::new();
        while let Ok(message) = fixture.service.output.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            if message["id"] == id {
                accepted = message.get("result").is_some_and(Value::is_null);
                if !accepted {
                    break;
                }
            }
            let payload = &message["payload"];
            match message["event"].as_str() {
                Some("catalex-agent-pdf-request") => {
                    if payload["path"] != json!(fixture.round.join("project/paper.pdf"))
                        || payload["pages"] != json!([1])
                    {
                        break;
                    }
                    let reply_id = fixture.next_id();
                    fixture.service.send(reply_id, "reviewer", "resolve_agent_pdf_request", json!({
                        "requestId": payload["requestId"],
                        "result": {
                            "fingerprint": payload["fingerprint"], "pageCount": 1,
                            "pages": [{"page": 1, "text": PAPER_LINE}],
                        },
                    }));
                }
                Some("codex-activity") if payload["kind"] == "tool_started"
                    && payload["name"] == "mcp__catalex__read_pdf" => {
                    pdf_tool_id = payload["item_id"].as_str().map(str::to_owned);
                }
                Some("codex-activity") if payload["kind"] == "tool_completed"
                    && pdf_tool_id.as_deref().is_some_and(|id| payload["item_id"] == id) => {
                    pdf_read = payload["is_error"] == false
                        && payload["content"].as_str().is_some_and(|text| text.contains(PAPER_LINE));
                }
                Some("codex-final") => {
                    if let Some(text) = payload["data"].as_str() {
                        response.push_str(text);
                        response.push('\n');
                    }
                }
                Some("codex-complete") => completed = payload["success"].as_bool(),
                _ => {}
            }
            if accepted && completed.is_some() {
                break;
            }
        }
        fixture.call("__close_window", json!({}));
        assert!(accepted, "Codex did not accept the turn");
        assert!(completed == Some(true), "Codex did not finish successfully");
        assert!(pdf_read && response.contains(PAPER_LINE), "Codex did not read and report the generated PDF line");

        let reply_line = |label: &str| {
            response.lines().find_map(|line| {
                line.trim().trim_start_matches(['*', '-', ' ']).strip_prefix(label)
            }).unwrap_or_default().to_ascii_lowercase()
        };
        let tool_line = reply_line("Catalex tools:");
        let mut reported: Vec<_> = tool_line.split(',').map(|name| {
            let name = name.trim_matches(|character: char| {
                character.is_whitespace() || matches!(character, '\x60' | '*' | '.')
            });
            name.strip_prefix("mcp__catalex__").unwrap_or(name)
        }).collect();
        reported.sort_unstable();
        assert!(reported == ["ask_user", "read_pdf", "view_pdf"], "Codex did not report the three Reviewer app tools");
        let rule = reply_line("File rule:");
        assert!(rule.contains("stage") && rule.contains("paper")
            && (rule.contains("wording") || rule.contains("ask") || rule.contains("request"))
            && (rule.contains("never") || rule.contains("not") || rule.contains("leave")),
            "Codex did not report the Reviewer file editing instructions");

        let result = fixture.reconcile(&draft);
        let changes = result["changes"].as_array().unwrap();
        assert_eq!(changes.len(), 1);
        assert!(changes[0]["filePath"] == "summary.md");
        let expected = format!("{SUMMARY}\n{ADDED_LINE}");
        assert!(changes[0]["newContent"].as_str().is_some_and(|text| text.trim_end() == expected));
        assert_eq!(fs::read_to_string(fixture.round.join("project/summary.md")).unwrap(), SUMMARY);
        println!("Codex: successful turn, read_pdf returned the generated first line, reported ask_user, read_pdf and view_pdf, and described the stage wording and paper editing rules.");
        println!("Reconcile: summary.md had the requested one-line draft edit.");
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
        json!({"projectRoot": registered["result"]["agentProjectRoot"]}),
    );
    assert!(reviewer_storage["result"]["sessionsDir"].is_string(), "{reviewer_storage}");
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
