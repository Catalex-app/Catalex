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
    let binding = json!({"projectRoot": source, "reviewId": review_id, "expectedRevision": 0, "mainPdf": "paper.pdf"});
    let saved = first.request(2, "reviewer", "select_review_main_pdf", binding.clone());
    assert_eq!(saved["result"]["mainPdf"], "paper.pdf", "{saved}");
    let stale = first.request(3, "other-window", "select_review_main_pdf", binding);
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
