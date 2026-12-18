//! Exercise the compiled service's JSON lines with the same fixtures as the
//! renderer and Main. No real project, user profile, or TeX installation.
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc::{self, Receiver},
    time::{Duration, Instant},
};

fn fixture(name: &str) -> Value {
    let fixtures: Value =
        serde_json::from_str(include_str!("../../src/shared/ipc-contracts.fixtures.json")).unwrap();
    fixtures[name].clone()
}

struct Service {
    child: Child,
    lines: Receiver<Value>,
    events: Vec<Value>,
    id: u64,
}

impl Service {
    fn start(profile: &Path) -> Self {
        let mut command = Command::new(env!("CARGO_BIN_EXE_catalex-desktop"));
        #[cfg(unix)]
        command.env("PATH", format!("{}:/usr/bin:/bin", profile.display()));
        let mut child = command
            .current_dir(profile)
            .env("CATALEX_DATA_DIR", profile.join("data"))
            .env("CATALEX_CACHE_DIR", profile.join("cache"))
            .env(
                "CATALEX_RESOURCE_DIR",
                Path::new(env!("CARGO_MANIFEST_DIR")).join("resources"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = child.stdout.take().unwrap();
        let (tx, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(output).lines() {
                if tx
                    .send(serde_json::from_str(&line.unwrap()).unwrap())
                    .is_err()
                {
                    break;
                }
            }
        });
        Self {
            child,
            lines,
            events: vec![],
            id: 0,
        }
    }

    // One outstanding request. Events can precede the reply and must not be
    // mistaken for it, even when the reply is an empty array or null.
    fn call(&mut self, window: &str, command: &str, args: Value) -> Result<Value, Value> {
        self.id += 1;
        let id = self.id;
        writeln!(self.child.stdin.as_mut().unwrap(), "{}", json!({
            "id": id, "windowId": window, "command": command, "args": args, "binaryResponse": false
        })).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let reply = self
                .lines
                .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                .unwrap_or_else(|error| panic!("{command}: {error}"));
            if reply.get("event").is_some() {
                self.events.push(reply);
                continue;
            }
            assert_eq!(reply["id"], id, "{command}: {reply}");
            assert_eq!(reply.as_object().unwrap().len(), 2, "{command}: {reply}");
            if let Some(error) = reply.get("error") {
                return Err(error.clone());
            }
            return Ok(reply.get("result").expect("missing result").clone());
        }
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn guarded_save_and_rename_move_the_document_and_its_anchored_comments() {
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().canonicalize().unwrap();
    let project = root.join("Paper with spaces");
    fs::create_dir_all(project.join("draft")).unwrap();
    let mut service = Service::start(&root);
    let mut save = fixture("save");
    let source = project.join("draft/main.tex");
    fs::write(&source, save["args"]["expected"].as_str().unwrap()).unwrap();
    save["args"]["projectRoot"] = json!(project);
    let command = save["command"].as_str().unwrap();
    assert_eq!(
        service.call("main", command, save["args"].clone()).unwrap(),
        save["result"]
    );
    let text = save["args"]["content"].as_str().unwrap();
    let mut stale = save["args"].clone();
    stale["content"] = json!("stale write");
    assert_eq!(
        service.call("other", command, stale).unwrap(),
        json!({"written": false, "current": text})
    );
    assert_eq!(fs::read_to_string(&source).unwrap(), text);

    let patch = json!({"filePath":"draft/main.tex", "id":"note", "before":null,
        "after":{"id":"note","text":"Check this", "from":0, "to":5, "line":1}});
    let mut saved = patch.clone();
    let revision = format!("{:x}", Sha1::digest(text));
    saved["after"]["anchorRevision"] = json!(revision);
    saved["after"]["number"] = json!(1);
    saved["after"]["resolved"] = json!(false);
    assert_eq!(
        service
            .call(
                "main",
                "update_project_comment_anchored",
                json!({"projectRoot":project, "patch":patch, "source":text})
            )
            .unwrap(),
        saved
    );
    assert_eq!(
        service.events,
        [json!({
            "event":"catalex-comments-changed", "storageContext":root.join("data"),
            "payload":{"projectRoot":project, "patch":saved}
        })]
    );

    let mut rename = fixture("rename");
    rename["args"]["projectRoot"] = json!(project);
    let command = rename["command"].as_str().unwrap();
    assert_eq!(
        service
            .call(
                "main",
                command,
                json!({"projectRoot":project, "changes":[]})
            )
            .unwrap_err(),
        "Invalid argument change: invalid type: null, expected struct CommentPathChange"
    );
    let mut collision = rename["args"].clone();
    collision["change"]["newPath"] = json!("occupied");
    fs::create_dir(project.join("occupied")).unwrap();
    assert_eq!(
        service.call("main", command, collision).unwrap_err(),
        "Rename must stay inside the project and use an unused target path"
    );
    assert!(source.exists());
    assert_eq!(
        service
            .call(
                "main",
                "read_project_comments",
                json!({"projectRoot":project})
            )
            .unwrap(),
        json!({"draft/main.tex":[saved["after"]]})
    );
    assert_eq!(
        service
            .call("main", command, rename["args"].clone())
            .unwrap(),
        rename["result"]
    );
    assert!(!source.exists());
    assert_eq!(
        fs::read_to_string(project.join("paper/main.tex")).unwrap(),
        text
    );
    assert_eq!(
        service
            .call(
                "other",
                "read_project_comments_anchored",
                json!({"projectRoot":project, "includeDisconnected":true})
            )
            .unwrap(),
        json!({
            "files":{"paper/main.tex":[saved["after"]]}, "sources":{(revision.clone()):text},
            "documents":{"paper/main.tex":revision}, "counters":[1,0],
            "orphanedPaths":[], "orphanedIds":[], "pathChanges":[], "disconnected":{}
        })
    );
}

#[test]
fn sessions_are_scoped_to_the_registered_review_round() {
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().canonicalize().unwrap();
    let project = root.join("paper");
    fs::create_dir(&project).unwrap();
    let args = json!({"projectRoot":project});
    let mut service = Service::start(&root);
    let author = service
        .call("main", "project_session_storage", args.clone())
        .unwrap();
    let id = author["projectId"].as_str().unwrap();
    uuid::Uuid::parse_str(id).unwrap();
    let projects = root.join("data/projects");
    assert_eq!(
        author,
        json!({"projectId":id, "sessionsDir":projects.join(id).join("sessions")})
    );
    let context = service
        .call("reviewer", "__register_reviewer_context", args.clone())
        .unwrap();
    let review = &context["project"]["review"];
    let reviewer_id = context["project"]["id"].as_str().unwrap();
    assert_ne!(reviewer_id, id);
    assert_eq!(context["project"]["role"], "reviewer");
    assert_eq!(review["reviewerProjectId"], reviewer_id);
    assert_eq!(context["projectRoot"], json!(project));
    let round = projects
        .join(reviewer_id)
        .join("reviews")
        .join(review["id"].as_str().unwrap());
    assert_eq!(context["agentProjectRoot"], json!(round.join("project")));
    assert_eq!(
        service
            .call("reviewer", "project_session_storage", args.clone())
            .unwrap_err(),
        "Chat storage requires the registered review round"
    );
    assert_eq!(
        service
            .call(
                "reviewer",
                "project_session_storage",
                json!({"projectRoot":context["agentProjectRoot"]})
            )
            .unwrap(),
        json!({"projectId":reviewer_id, "sessionsDir":round.join("sessions")})
    );
    assert_eq!(
        service
            .call("reviewer", "__release_reviewer_context", json!({}))
            .unwrap(),
        Value::Null
    );
    assert_eq!(
        service
            .call("reviewer", "project_session_storage", args)
            .unwrap(),
        author
    );
}

#[test]
fn snapshot_compilation_distinguishes_wire_errors_from_compile_failures() {
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().canonicalize().unwrap();
    let project = root.join("project");
    fs::create_dir(&project).unwrap();
    let mut service = Service::start(&root);
    let compile = fixture("compile");
    let command = compile["command"].as_str().unwrap();
    let mut args = compile["args"].clone();
    args["projectDir"] = json!(project);
    assert_eq!(
        service.call("main", command, args.clone()).unwrap_err(),
        "Invalid argument snapshotPath: invalid type: null, expected a string"
    );
    args["snapshotPath"] = json!(42);
    assert_eq!(
        service.call("main", command, args.clone()).unwrap_err(),
        "Invalid argument snapshotPath: invalid type: integer `42`, expected a string"
    );
    args["snapshotPath"] = json!(root.join("preview.pdf"));
    args["rootFolder"] = json!("..");
    assert_eq!(
        service.call("main", command, args).unwrap_err(),
        compile["error"]
    );
    assert!(!root.join("preview.pdf").exists());
}

#[cfg(unix)]
#[test]
fn snapshot_bytes_go_to_main_and_diagnostics_go_to_the_requesting_window() {
    use std::os::unix::fs::PermissionsExt;
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().canonicalize().unwrap();
    let project = root.join("project");
    fs::create_dir_all(project.join("paper")).unwrap();
    fs::write(project.join("paper/main.tex"), "document").unwrap();
    let compiler = root.join("latexmk");
    fs::write(
        &compiler,
        "#!/bin/sh\ntest -f main.tex || exit 1\nprintf '%s' '%PDF-fixture' > main.pdf\n",
    )
    .unwrap();
    fs::set_permissions(&compiler, fs::Permissions::from_mode(0o755)).unwrap();
    let mut service = Service::start(&root);
    let mut compile = fixture("compile");
    let snapshot = root.join("preview.pdf");
    compile["args"]["projectDir"] = json!(project);
    compile["args"]["snapshotPath"] = json!(snapshot);
    assert_eq!(
        service
            .call(
                "editor",
                compile["command"].as_str().unwrap(),
                compile["args"].clone()
            )
            .unwrap(),
        json!([])
    );
    assert_eq!(
        service.events,
        [json!({"event":"__channel:12", "windowId":"editor", "payload":[]})]
    );
    assert_eq!(fs::read(&snapshot).unwrap(), b"%PDF-fixture");
    fs::write(&snapshot, b"%PDF-edited").unwrap();
    let fixture = fixture("compiledPdf");
    let command = fixture["command"].as_str().unwrap();
    let destination = root.join("render.pdf");
    let mut args = json!({"projectDir": project, "snapshotPath": destination});
    assert_eq!(
        service.call("other", command, args.clone()).unwrap(),
        Value::Null
    );
    assert!(!destination.exists());
    args["requestId"] = fixture["args"]["requestId"].clone();
    assert_eq!(
        service.call("editor", command, args.clone()).unwrap(),
        Value::Null
    );
    assert!(!destination.exists());
    args.as_object_mut().unwrap().remove("requestId");
    assert_eq!(service.call("editor", command, args).unwrap(), json!(true));
    assert_eq!(fs::read(destination).unwrap(), b"%PDF-fixture");
    assert_eq!(
        service
            .call("editor", "get_compiled_pdf", json!({"projectDir":project}))
            .unwrap(),
        json!(b"%PDF-fixture")
    );
    assert_eq!(
        service.call("editor", "__close_window", json!({})).unwrap(),
        Value::Null
    );
}

#[test]
fn native_file_change_event_retains_watch_and_window_identity() {
    let profile = tempfile::tempdir().unwrap();
    let root = profile.path().canonicalize().unwrap();
    let project = root.join("project");
    fs::create_dir(&project).unwrap();
    let mut service = Service::start(&root);
    assert_eq!(
        service
            .call(
                "editor",
                "watch_project_files",
                json!({"projectRoot":project, "watchId":"watch-1"})
            )
            .unwrap(),
        Value::Null
    );
    fs::write(project.join("notes.md"), "change").unwrap();
    let event = service.lines.recv_timeout(Duration::from_secs(10)).unwrap();
    // Watch backends can coalesce create/modify and report a full rescan.
    let payload = &event["payload"];
    let paths = payload["paths"].as_array().unwrap();
    let rescan = payload["rescan"].as_bool().unwrap();
    assert!(paths.iter().all(Value::is_string));
    assert!(rescan || paths.contains(&json!("notes.md")), "{event}");
    assert_eq!(
        event,
        json!({"event":"project-files-changed", "windowId":"editor",
        "payload":{"projectRoot":project, "watchId":"watch-1", "paths":paths, "rescan":rescan}})
    );
    assert_eq!(
        service
            .call(
                "editor",
                "unwatch_project_files",
                json!({"watchId":"watch-1"})
            )
            .unwrap(),
        Value::Null
    );
}
