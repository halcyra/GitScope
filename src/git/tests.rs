use super::*;
use std::{
    fs,
    sync::atomic::{AtomicUsize, Ordering},
};
fn query(req: &Value) -> Result<Value> {
    super::query(req, |_| {})
}
struct Sandbox(std::path::PathBuf);
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn sandbox() -> Sandbox {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let root = loop {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("gitscope-{}-{id}", std::process::id()));
        match fs::create_dir(&dir) {
            Ok(()) => break dir,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => panic!("Could not create test directory: {e}"),
        }
    };
    let g = Git(root.to_str().unwrap());
    g.run(&["init", "-q", "-b", "main"]).unwrap();
    g.run(&["config", "user.name", "GitScope Test"]).unwrap();
    g.run(&["config", "user.email", "test@example.invalid"])
        .unwrap();
    g.run(&["config", "commit.gpgsign", "false"]).unwrap();
    Sandbox(root)
}

#[test]
fn commit_body_is_separate_from_paths_and_patches() {
    let dir = sandbox();
    let g = Git(dir.0.to_str().unwrap());
    let body = "第一段 <tag> & text\n\n:second\n    indented\n\ndiff --git example";
    fs::write(dir.0.join("test.txt"), "hello\n").unwrap();
    g.run(&["add", "."]).unwrap();
    g.run(&["commit", "-m", "subject", "-m", body]).unwrap();
    let id = g.line(&["rev-parse", "HEAD"]).unwrap();
    let result = query(&json!({"cmd":"files","path":g.0,"id":id})).unwrap();
    assert_eq!(result["body"], body);
    assert_eq!(result["files"][0]["status"], "N");
    assert!(
        result["files"][0]["patch"]
            .as_str()
            .unwrap()
            .starts_with("diff --git ")
    );
    g.run(&["commit", "--allow-empty", "-m", "empty", "-m", body])
        .unwrap();
    let empty = g.changes("HEAD", &mut |_| {}).unwrap();
    assert!(empty.files.is_empty());
    assert_eq!(empty.body, body);
    g.run(&["commit", "--allow-empty", "-m", "title only"])
        .unwrap();
    assert!(g.changes("HEAD", &mut |_| {}).unwrap().body.is_empty());
    assert!(g.changes("", &mut |_| {}).unwrap().body.is_empty());
}

#[test]
fn truncating_a_commit_body_keeps_the_file_stream_aligned() {
    let mut data = vec![b'a'; PREVIEW_BYTES + 10];
    data.extend_from_slice(b"\0\n:100644");
    let mut stream = data.as_slice();
    let body = read_body(&mut stream).unwrap();
    assert!(body.ends_with('…'));
    assert_eq!(stream, b":100644");
    assert_eq!(read_body(&mut &b" \t\r\n\0"[..]).unwrap(), "");
}

#[test]
fn large_commits_emit_early_paths_and_complete_stats() {
    let dir = sandbox();
    let root = &dir.0;
    let g = Git(root.to_str().unwrap());
    for i in 0..325 {
        fs::write(root.join(format!("file {i:03}.txt")), "line\n").unwrap();
    }
    g.run(&["add", "."]).unwrap();
    g.run(&["commit", "-m", "bulk add"]).unwrap();
    let id = g.line(&["rev-parse", "HEAD"]).unwrap();
    let mut updates = Vec::new();
    let files = g
        .changes(&id, &mut |paths| updates.push(paths))
        .unwrap()
        .files;
    assert_eq!(updates.len(), 1);
    assert_eq!(updates[0].len(), 96);
    assert_eq!(files.len(), 325);
    assert_eq!(files[0].plus, 1);
    assert!(files[0].patch.as_ref().unwrap().contains("+line"));
    for (file, (path, status)) in files.iter().zip(&updates[0]) {
        assert_eq!(&file.path, path);
        assert_eq!(*status, 'N');
        assert_eq!(file.status, *status);
    }
}

#[test]
fn status_is_independent_of_counts_and_staging() {
    let dir = sandbox();
    let root = &dir.0;
    let g = Git(root.to_str().unwrap());
    let run = |args: &[&str]| g.line(args).unwrap();
    fs::write(root.join("gone.txt"), "").unwrap();
    fs::write(root.join("keep.txt"), "first\n").unwrap();
    fs::write(root.join("asset.bin"), [0, 1]).unwrap();
    run(&["add", "."]);
    run(&["commit", "-m", "initial"]);
    let initial = run(&["rev-parse", "HEAD"]);
    assert!(
        g.changes(&initial, &mut |_| {})
            .unwrap()
            .files
            .iter()
            .all(|f| f.status == 'N')
    );
    fs::remove_file(root.join("gone.txt")).unwrap();
    fs::write(root.join("keep.txt"), "first\nsecond\n").unwrap();
    fs::write(root.join("asset.bin"), [0, 2]).unwrap();
    fs::write(root.join("空 白.txt"), "").unwrap();
    run(&["add", "."]);
    fs::write(root.join("空 白.txt"), "changed\n").unwrap();
    fs::remove_file(root.join("asset.bin")).unwrap();
    fs::write(root.join("untracked"), "").unwrap();
    let check = |files: &[FileChange], kind: &str, path: &str, status: char| {
        let file = files
            .iter()
            .find(|f| f.kind == kind && f.path == path)
            .unwrap();
        assert_eq!(file.status, status, "{kind} {path}");
    };
    let working = g.working_files().unwrap();
    check(&working, "new", "untracked", 'N');
    check(&working, "local", "空 白.txt", 'M');
    check(&working, "local", "asset.bin", 'D');
    run(&["commit", "-m", "mixed"]);
    let head = run(&["rev-parse", "HEAD"]);
    let commit = g.changes(&head, &mut |_| {}).unwrap().files;
    let fallback = g.diff_stats(&head, "commit").unwrap();
    for (files, kind) in [
        (&working, "staged"),
        (&commit, "commit"),
        (&fallback, "commit"),
    ] {
        check(files, kind, "gone.txt", 'D');
        check(files, kind, "keep.txt", 'M');
        check(files, kind, "asset.bin", 'M');
        check(files, kind, "空 白.txt", 'N');
    }
}

#[test]
fn introduction_tracks_renames_and_stops_at_recreation() {
    let dir = sandbox();
    let root = &dir.0;
    let g = Git(root.to_str().unwrap());
    let run = |args: &[&str]| g.line(args).unwrap();
    let old = "旧 名.txt";
    let new = "renamed.txt";
    fs::write(root.join(old), "initial text\n").unwrap();
    run(&["add", old]);
    run(&["commit", "-m", "add original"]);
    let initial = run(&["rev-parse", "HEAD"]);
    run(&["mv", old, new]);
    run(&["commit", "-m", "rename"]);
    let renamed = run(&["rev-parse", "HEAD"]);
    let origin = g.introduction(&renamed, new).unwrap();
    assert_eq!(origin["id"], initial);
    assert_eq!(origin["path"], old);
    assert_eq!(origin["title"], "add original");
    run(&["rm", new]);
    run(&["commit", "-m", "delete"]);
    let deleted = run(&["rev-parse", "HEAD"]);
    assert_eq!(g.introduction(&deleted, new).unwrap()["id"], initial);
    fs::write(root.join(new), "different\n").unwrap();
    fs::write(root.join("z.txt"), "second patch only\n").unwrap();
    run(&["add", "."]);
    assert!(
        query(&json!({"cmd":"introduction","path":root,"id":deleted,"file":new,"kind":"staged"}))
            .unwrap()
            .is_null()
    );
    run(&["commit", "-m", "recreate"]);
    let recreated = run(&["rev-parse", "HEAD"]);
    assert_eq!(g.introduction(&recreated, new).unwrap()["id"], recreated);
    assert!(g.introduction(&initial, new).unwrap().is_null());
    let files = g.changes(&recreated, &mut |_| {}).unwrap().files;
    let first = files[0].patch.as_ref().unwrap();
    assert!(first.contains("+different"));
    assert!(!first.contains("second patch"));
    assert!(files[1].patch.is_none());
}

#[test]
fn key_previews_never_send_raw_bytes_or_patches() {
    let dir = sandbox();
    let root = &dir.0;
    let g = Git(root.to_str().unwrap());
    let file = "example.PK8";
    fs::write(root.join(file), "dummy-key-data").unwrap();
    g.run(&["add", file]).unwrap();
    g.run(&["commit", "-m", "fixture"]).unwrap();
    let id = g.line(&["rev-parse", "HEAD"]).unwrap();
    let mut req = json!({"path":root,"file":file,"kind":"commit","id":id,"cmd":"inspect"});
    let info = query(&req).unwrap();
    assert_eq!(info["after"]["private"], true);
    assert_eq!(info["after"]["sha256"].as_str().unwrap().len(), 64);
    assert!(!info.to_string().contains("dummy-key-data"));
    assert!(
        g.changes(&id, &mut |_| {}).unwrap().files[0]
            .patch
            .is_none()
    );
    for cmd in ["patch", "blame"] {
        req["cmd"] = json!(cmd);
        assert!(query(&req).is_err());
    }
}

#[test]
fn image_sources_follow_git_versions() {
    let dir = sandbox();
    let root = &dir.0;
    let g = Git(root.to_str().unwrap());
    let file = "图 标.SVG";
    let write =
        |value: &str| fs::write(root.join(file), format!("<svg width='{value}'/>")).unwrap();
    let stage = || g.run(&["add", file]).unwrap();
    let preview = |kind: &str, id: &str, before: bool| {
        read_image(
            &json!({"path":root,"kind":kind,"id":id,"file":file}),
            before,
        )
    };
    write("10");
    assert!(preview("new", "", true).is_err());
    assert_eq!(preview("new", "", false).unwrap().0, "image/svg+xml");
    stage();
    g.run(&["commit", "-m", "initial"]).unwrap();
    write("20");
    stage();
    g.run(&["commit", "-m", "second"]).unwrap();
    let id = g.line(&["rev-parse", "HEAD"]).unwrap();
    write("30");
    stage();
    write("40");
    for (kind, rev, old, new) in [
        ("commit", id.as_str(), 10, 20),
        ("staged", "", 20, 30),
        ("local", "", 30, 40),
    ] {
        for (before, width) in [(true, old), (false, new)] {
            assert_eq!(
                preview(kind, rev, before).unwrap().1,
                format!("<svg width='{width}'/>").as_bytes()
            );
        }
    }
    assert!(preview("commit", "--all", false).is_err());
    fs::remove_file(root.join(file)).unwrap();
    assert!(preview("local", "", false).is_err());
    assert!(preview("local", "", true).is_ok());
    let png = "new.png";
    let req = json!({"path":root,"kind":"new","file":png});
    let bytes = b"\x89PNG\0\xff";
    fs::write(root.join(png), bytes).unwrap();
    assert_eq!(read_image(&req, false).unwrap().1, bytes);
    fs::File::create(root.join(png))
        .unwrap()
        .set_len(12 * 1024 * 1024 + 1)
        .unwrap();
    assert!(read_image(&req, false).is_err());
    for name in ["../new.png", "config.txt"] {
        assert!(read_image(&json!({"path":root,"kind":"new","file":name}), false).is_err());
    }
}

#[test]
fn browse_and_blame_do_not_switch_worktrees() {
    let dir = sandbox();
    let root = &dir.0;
    let g = Git(root.to_str().unwrap());
    let run = |args: &[&str]| g.run(args).unwrap();
    let empty = g.repository().unwrap();
    assert_eq!(empty.current, "main");
    assert!(empty.head.is_empty());
    assert!(g.working_files().unwrap().is_empty());
    let file = "含 空格.txt";
    let write = |s| fs::write(root.join(file), s).unwrap();
    write("一\n二\n");
    run(&["add", "."]);
    run(&["commit", "-m", "first"]);
    run(&["branch", "other"]);
    run(&["worktree", "add", "-q", "linked", "other"]);
    let first = g.line(&["rev-parse", "HEAD"]).unwrap();
    write("一\n二\n三\n");
    run(&["commit", "-am", "second"]);
    let head = g.line(&["rev-parse", "HEAD"]).unwrap();
    write("一\n二\n三\n四\n");
    run(&["add", file]);
    write("一\n二\n三\n四\n五\n");
    fs::write(root.join("new.txt"), "new").unwrap();
    let status = run(&["status", "--porcelain"]);
    let repo = g.repository().unwrap();
    let nested = root.join("项目 子目录");
    fs::create_dir(&nested).unwrap();
    let opened = query(&json!({"cmd":"open","path":nested})).unwrap();
    assert_eq!(opened["path"], repo.path);
    assert_eq!(opened["head"], head);
    // The linked worktree inside the root may itself be listed as untracked.
    assert_eq!(opened["working"]["count"], status.lines().count());
    assert_eq!(opened["working"]["count"], repo.working.count);
    assert!(query(&json!({"cmd":"open","path":root.join("missing")})).is_err());
    assert_eq!(repo.trees.len(), 2);
    assert_eq!(repo.current, "main");
    let other = repo.branches.iter().find(|b| b.name == "other").unwrap();
    assert_eq!(g.history(&other.tip, 0).unwrap()[0].title, "first");
    assert_eq!(g.changes(&first, &mut |_| {}).unwrap().files[0].plus, 2);
    assert_eq!(g.changes(&head, &mut |_| {}).unwrap().files[0].path, file);
    let changes = g.working_files().unwrap();
    assert!(
        changes
            .iter()
            .any(|f| f.kind == "new" && f.path == "new.txt")
    );
    for kind in ["staged", "local"] {
        assert!(changes.iter().any(|f| f.kind == kind && f.plus == 1))
    }
    assert!(g.operations().unwrap().len() >= 2);
    assert!(g.diff(&head, "commit", Some(file)).unwrap().contains("+三"));
    let blame = |id, kind| {
        g.blame(id, kind, file, 0).unwrap()["rows"]
            .as_array()
            .unwrap()
            .clone()
    };
    assert_eq!(blame(&first, "commit").len(), 2);
    let lines = blame(&head, "commit");
    assert_eq!(lines[0]["id"], first);
    assert_eq!(lines[2]["id"], head);
    assert_eq!(lines[0]["code"], "一");
    let staged = blame("", "staged");
    assert_eq!(staged.len(), 4);
    assert_eq!(staged[3]["id"], "");
    assert_eq!(blame("", "local").len(), 5);
    assert_eq!(g.repository().unwrap().current, "main");
    assert_eq!(g.repository().unwrap().head, head);
    assert_eq!(run(&["status", "--porcelain"]), status);
    assert!(g.untracked("../other").is_err());
    assert!(query(&json!({"cmd":"history","id":"--all"})).is_err());
    write(&"多".repeat(800_000));
    let preview = query(&json!({"cmd":"patch","path":root,"file":file,"kind":"local"})).unwrap();
    let preview = preview.as_str().unwrap();
    assert!(preview.ends_with("Preview limited to 2 MB"));
    assert!(!preview.contains('\u{fffd}'));
    assert!(preview.len() <= PREVIEW_BYTES + 40);
    run(&["worktree", "add", "--detach", "-q", "detached", "HEAD"]);
    let detached = query(&json!({"cmd":"open","path":root.join("detached")})).unwrap();
    assert_eq!(detached["current"], "");
    assert_eq!(detached["head"], head);
    let batch = root.join("batch");
    fs::create_dir(&batch).unwrap();
    for i in 0..101 {
        fs::write(batch.join(format!("{i:03}.txt")), "row\n".repeat(i)).unwrap();
    }
    let files: Vec<_> = g
        .new_files()
        .unwrap()
        .into_iter()
        .filter(|f| f.path.starts_with("batch/"))
        .collect();
    assert_eq!(files.len(), 101);
    for (i, file) in files.iter().enumerate() {
        assert_eq!(file.path, format!("batch/{i:03}.txt"));
        assert_eq!(file.plus, i);
        assert!(!file.binary);
    }
}
