use serde::Serialize;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
    thread,
};

type Result<T> = std::result::Result<T, String>;
const PREVIEW_BYTES: usize = 2_000_000;
const UNTRACKED_BYTES: u64 = 1 << 20;

#[derive(Serialize)]
struct Repository {
    name: String,
    common: String,
    path: String,
    head: String,
    current: String,
    trees: Vec<Worktree>,
    branches: Vec<Branch>,
    working: WorkingChanges,
}
#[derive(Serialize, Default)]
struct Worktree {
    path: String,
    branch: String,
}
#[derive(Serialize)]
struct Branch {
    name: String,
    reference: String,
    tip: String,
}
#[derive(Serialize)]
struct Commit {
    id: String,
    parents: Vec<String>,
    author: String,
    date: String,
    title: String,
}
#[derive(Serialize)]
struct WorkingChanges {
    count: usize,
}
#[derive(Serialize)]
struct Changes {
    body: String,
    files: Vec<FileChange>,
}
#[derive(Serialize)]
struct FileChange {
    path: String,
    kind: String,
    status: char,
    plus: usize,
    minus: usize,
    binary: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    patch: Option<String>,
}

struct Git<'a>(&'a str);
impl Git<'_> {
    fn command(&self) -> Command {
        let mut c = Command::new("git");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x08000000);
        }
        c.current_dir(self.0)
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("LC_ALL", "C")
            .env("GIT_NO_LAZY_FETCH", "1")
            .args([
                "--no-optional-locks",
                "--no-pager",
                "--literal-pathspecs",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "color.ui=false",
                "-c",
                "i18n.logOutputEncoding=UTF-8",
            ]);
        c
    }
    fn run(&self, args: &[&str]) -> Result<String> {
        let out = self.command().args(args).output().map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "Git not found".to_string()
            } else {
                e.to_string()
            }
        })?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().into());
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    }
    fn line(&self, args: &[&str]) -> Result<String> {
        Ok(self.run(args)?.trim_end_matches(['\r', '\n']).into())
    }
    fn repository(&self) -> Result<Repository> {
        // Resolve nested folders once. Use the worktree root for every subsequent path.
        let paths = self.line(&[
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-common-dir",
        ])?;
        let (path, common) = paths.split_once('\n').ok_or("Invalid path")?;
        let path = path.trim_end_matches('\r').to_owned();
        let g = Git(&path);
        // The status walk can overlap the two independent ref queries.
        let (trees, branches, (head, current, working)) = thread::scope(|scope| -> Result<_> {
            let status = scope.spawn(|| g.status());
            let trees = scope.spawn(|| g.worktrees());
            let branches = g.branches()?;
            Ok((
                trees.join().map_err(|_| "Git failed")??,
                branches,
                status.join().map_err(|_| "Git failed")??,
            ))
        })?;
        let name = Path::new(trees.first().map(|t| &t.path).unwrap_or(&path))
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        Ok(Repository {
            name,
            common: common.to_owned(),
            path,
            head,
            current,
            trees,
            branches,
            working,
        })
    }
    fn worktrees(&self) -> Result<Vec<Worktree>> {
        let mut trees = Vec::new();
        for record in self
            .run(&["worktree", "list", "--porcelain", "-z"])?
            .split("\0\0")
        {
            let mut t = Worktree::default();
            for f in record.split('\0') {
                if let Some(p) = f.strip_prefix("worktree ") {
                    t.path = p.into()
                }
                if let Some(b) = f.strip_prefix("branch refs/heads/") {
                    t.branch = b.into()
                }
            }
            if !t.path.is_empty() {
                trees.push(t)
            }
        }
        Ok(trees)
    }
    fn branches(&self) -> Result<Vec<Branch>> {
        Ok(self
            .run(&[
                "for-each-ref",
                "--format=%(refname)%00%(objectname)%00%(symref)",
                "refs/heads",
                "refs/remotes",
            ])?
            .lines()
            .filter_map(|s| {
                let mut i = s.split('\0');
                let r = i.next()?;
                let tip = i.next()?.into();
                if !i.next()?.is_empty() {
                    return None;
                }
                Some(Branch {
                    name: r
                        .strip_prefix("refs/heads/")
                        .or_else(|| r.strip_prefix("refs/remotes/"))?
                        .into(),
                    reference: r.into(),
                    tip,
                })
            })
            .collect())
    }
    fn status(&self) -> Result<(String, String, WorkingChanges)> {
        let raw = self.run(&[
            "status",
            "--porcelain=v2",
            "--branch",
            "--no-ahead-behind",
            "--no-renames",
            "-z",
            "-uall",
        ])?;
        let (mut head, mut current, mut count) = (String::new(), String::new(), 0);
        // With renames disabled, one NUL-delimited non-header record equals one path.
        for record in raw.split_terminator('\0') {
            if let Some(id) = record.strip_prefix("# branch.oid ") {
                if id != "(initial)" {
                    head = id.into()
                }
            } else if let Some(name) = record.strip_prefix("# branch.head ") {
                if name != "(detached)" {
                    current = name.into()
                }
            } else if !record.starts_with("# ") {
                count += 1
            }
        }
        Ok((head, current, WorkingChanges { count }))
    }
    fn history(&self, id: &str, skip: usize) -> Result<Vec<Commit>> {
        let raw = self.run(&[
            "log",
            "--topo-order",
            "--no-show-signature",
            "-n",
            "200",
            &format!("--skip={skip}"),
            "--format=%H%x00%P%x00%an%x00%aI%x00%s",
            id,
            "--",
        ])?;
        Ok(raw
            .lines()
            .filter_map(|l| {
                let mut i = l.splitn(5, '\0');
                Some(Commit {
                    id: i.next()?.into(),
                    parents: i.next()?.split_whitespace().map(String::from).collect(),
                    author: i.next()?.into(),
                    date: i.next()?.into(),
                    title: i.next()?.into(),
                })
            })
            .collect())
    }
    fn introduction(&self, id: &str, file: &str) -> Result<Value> {
        if id.is_empty() || file.is_empty() {
            return Ok(Value::Null);
        }
        // The newest addition on this lineage distinguishes a re-created path
        // from an older, unrelated file. Keep the name used at that commit.
        let raw = self.run(&[
            "log",
            "--follow",
            "--find-renames",
            "--diff-filter=A",
            "--root",
            "--no-show-signature",
            "--no-ext-diff",
            "--no-textconv",
            "-1",
            "-z",
            "--name-only",
            "--format=%H%x00%P%x00%an%x00%aI%x00%s",
            id,
            "--",
            file,
        ])?;
        let mut fields = raw.split('\0');
        let hash = fields.next().unwrap_or_default();
        if !valid_id(hash) {
            return Ok(Value::Null);
        }
        let parents = fields
            .next()
            .unwrap_or_default()
            .split_whitespace()
            .collect::<Vec<_>>();
        let author = fields.next().unwrap_or_default();
        let date = fields.next().unwrap_or_default();
        let title = fields.next().unwrap_or_default();
        let name = fields
            .next()
            .unwrap_or_default()
            .trim_start_matches(['\r', '\n']);
        Ok(
            json!({"id":hash,"parents":parents,"author":author,"date":date,"title":title,
            "path":if name.is_empty(){file}else{name}}),
        )
    }
    fn operations(&self) -> Result<Vec<Value>> {
        let raw = self.run(&[
            "log",
            "-g",
            "--no-show-signature",
            "-n",
            "101",
            "--date=iso-strict",
            "--format=%H%x00%P%x00%gd%x00%gs",
            "HEAD",
            "--",
        ])?;
        Ok(raw
            .lines()
            .filter_map(|line| {
                let mut fields = line.splitn(4, '\0');
                let id = fields.next()?;
                let parents = fields.next()?.split_whitespace().collect::<Vec<_>>();
                let date = fields.next()?.rsplit("@{").next()?.trim_end_matches('}');
                let title = fields.next()?;
                Some(json!({"id":id,"parents":parents,"date":date,"title":title}))
            })
            .collect())
    }
    fn bounded_output(&self, args: &[&str], limit: usize) -> Result<Vec<u8>> {
        self.read_output(args, limit, None).map(|(bytes, ..)| bytes)
    }
    // Read one extra byte to detect truncation. Drain stderr concurrently so a
    // noisy Git process cannot block while we wait for its output.
    fn read_output(
        &self,
        args: &[&str],
        limit: usize,
        progress: Option<&mut PathProgress<'_>>,
    ) -> Result<(Vec<u8>, Vec<char>, String)> {
        let mut child = self
            .command()
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut errors = child.stderr.take().unwrap();
        let reader = thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = errors.read_to_end(&mut bytes);
            bytes
        });
        let mut bytes = Vec::new();
        let stdout = child.stdout.take().unwrap();
        let mut statuses = Vec::new();
        let mut body = String::new();
        let read = if let Some(progress) = progress {
            let mut stream = BufReader::new(stdout);
            (|| {
                body = read_body(&mut stream)?;
                statuses = read_paths(&mut stream, Some(progress))?;
                stream.take((limit + 1) as u64).read_to_end(&mut bytes)
            })()
        } else {
            stdout.take((limit + 1) as u64).read_to_end(&mut bytes)
        };
        let truncated = bytes.len() > limit;
        if truncated || read.is_err() {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let stderr = reader.join().map_err(|_| "Git failed")?;
        read.map_err(|e| e.to_string())?;
        if !truncated && !status.success() {
            return Err(String::from_utf8_lossy(&stderr).trim().into());
        }
        Ok((bytes, statuses, body))
    }
    fn diff_args<'a>(id: &'a str, kind: &str) -> Result<Vec<&'a str>> {
        let mut args = match kind {
            "commit" => vec![
                "show",
                "--no-show-signature",
                "--diff-merges=first-parent",
                "--root",
                id,
            ],
            "staged" => vec!["diff", "--cached"],
            "local" => vec!["diff"],
            _ => return Err("Unknown change type".into()),
        };
        args.extend([
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
        ]);
        Ok(args)
    }
    fn diff(&self, id: &str, kind: &str, path: Option<&str>) -> Result<String> {
        let mut args = Self::diff_args(id, kind)?;
        if kind == "commit" {
            args.push("--format=");
        }
        if let Some(p) = path {
            args.extend(["--patch", "--", p]);
            let bytes = self.bounded_output(&args, PREVIEW_BYTES)?;
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        } else {
            args.extend(["--raw", "--numstat", "-z", "--"]);
            self.run(&args)
        }
    }
    fn diff_stats(&self, id: &str, kind: &str) -> Result<Vec<FileChange>> {
        let raw = self.diff(id, kind, None)?;
        let mut stream = raw.as_bytes();
        let statuses = read_paths(&mut stream, None).map_err(|e| e.to_string())?;
        Ok(Self::parse_stats(
            &String::from_utf8_lossy(stream),
            kind,
            &statuses,
        ))
    }
    fn parse_stats(raw: &str, kind: &str, statuses: &[char]) -> Vec<FileChange> {
        let mut files = Vec::new();
        for (index, row) in raw.split_terminator('\0').enumerate() {
            let mut i = row.splitn(3, '\t');
            if let (Some(a), Some(d), Some(p)) = (i.next(), i.next(), i.next()) {
                files.push(FileChange {
                    path: p.into(),
                    kind: kind.into(),
                    status: statuses.get(index).copied().unwrap_or('?'),
                    plus: a.parse().unwrap_or(0),
                    minus: d.parse().unwrap_or(0),
                    binary: a == "-",
                    patch: None,
                })
            }
        }
        files
    }
    // Git emits the NUL-delimited stats before the patch stream. Consume a bounded
    // prefix so a large commit never materializes all its patches in the WebView.
    fn changes(&self, id: &str, progress: &mut PathProgress<'_>) -> Result<Changes> {
        if id.is_empty() {
            return Ok(Changes {
                body: String::new(),
                files: self.working_files()?,
            });
        }
        const PREFIX: usize = 256 * 1024;
        let mut args = Self::diff_args(id, "commit")?;
        args.extend(["--format=%b", "--raw", "--numstat", "-z", "--patch", "--"]);
        let (bytes, statuses, body) = self.read_output(&args, PREFIX, Some(progress))?;
        if bytes.is_empty() {
            return Ok(Changes {
                body,
                files: vec![],
            });
        }
        let raw = String::from_utf8_lossy(&bytes);
        let Some((stats, patches)) = raw.split_once("\0\0") else {
            return Ok(Changes {
                body,
                files: self.diff_stats(id, "commit")?,
            });
        };
        let mut files = Self::parse_stats(stats, "commit", &statuses);
        if let Some(first) = files.first_mut()
            && !first.binary
            && !inspect::protected(&first.path)
        {
            let patch = patches
                .split_once("\ndiff --git ")
                .map(|(first, _)| first)
                .or_else(|| (bytes.len() <= PREFIX).then_some(patches));
            if let Some(p) = patch.filter(|s| s.starts_with("diff --git ")) {
                first.patch = Some(p.to_owned());
            }
        }
        Ok(Changes { body, files })
    }
    fn working_files(&self) -> Result<Vec<FileChange>> {
        thread::scope(|scope| {
            let index = scope.spawn(|| self.diff_stats("", "staged"));
            let local = scope.spawn(|| self.diff_stats("", "local"));
            let new = self.new_files()?;
            let mut files = index.join().map_err(|_| "Git failed")??;
            files.extend(local.join().map_err(|_| "Git failed")??);
            files.extend(new);
            Ok(files)
        })
    }
    fn new_files(&self) -> Result<Vec<FileChange>> {
        let list = self.run(&["ls-files", "-o", "--exclude-standard", "-z"])?;
        let paths: Vec<_> = list.split_terminator('\0').collect();
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let root = Path::new(self.0)
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let stats = |chunk: &[&str]| {
            chunk
                .iter()
                .map(|&p| {
                    let data = if inspect::protected(p) {
                        None
                    } else {
                        Self::read_untracked(&root, p).ok()
                    };
                    FileChange {
                        path: p.into(),
                        kind: "new".into(),
                        status: 'N',
                        plus: data.as_ref().map_or(0, |s| s.lines().count()),
                        minus: 0,
                        binary: data.is_none(),
                        patch: None,
                    }
                })
                .collect::<Vec<_>>()
        };
        // At most four readers. Join chunks in Git order so the first preview stays stable.
        if paths.len() <= 64 {
            return Ok(stats(&paths));
        }
        thread::scope(|scope| {
            let workers: Vec<_> = paths
                .chunks(paths.len().div_ceil(4))
                .map(|chunk| scope.spawn(move || stats(chunk)))
                .collect();
            let mut files = Vec::with_capacity(paths.len());
            for worker in workers {
                files.extend(worker.join().map_err(|_| "File read failed")?);
            }
            Ok(files)
        })
    }
    fn untracked(&self, p: &str) -> Result<String> {
        let root = Path::new(self.0)
            .canonicalize()
            .map_err(|e| e.to_string())?;
        Self::read_untracked(&root, p)
    }
    fn read_untracked(root: &Path, p: &str) -> Result<String> {
        let file = Self::local_file(root, p, UNTRACKED_BYTES)?;
        let mut s = String::new();
        file.take(UNTRACKED_BYTES)
            .read_to_string(&mut s)
            .map_err(|e| e.to_string())?;
        if s.contains('\0') {
            return Err("Binary file".into());
        }
        Ok(s)
    }
    fn local_file(root: &Path, p: &str, limit: u64) -> Result<std::fs::File> {
        if !Path::new(p)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
        {
            return Err("Invalid path".into());
        }
        let file = root.join(p);
        let meta = file.symlink_metadata().map_err(|e| e.to_string())?;
        if !meta.is_file()
            || meta.len() > limit
            || !file
                .canonicalize()
                .map_err(|e| e.to_string())?
                .starts_with(root)
        {
            return Err("Preview unavailable".into());
        }
        std::fs::File::open(file).map_err(|e| e.to_string())
    }
}
type PathProgress<'a> = dyn FnMut(Vec<(String, char)>) + 'a;

fn read_body(stream: &mut impl BufRead) -> std::io::Result<String> {
    let mut bytes = Vec::new();
    stream
        .by_ref()
        .take(PREVIEW_BYTES as u64 + 1)
        .read_until(0, &mut bytes)?;
    if bytes.last() == Some(&0) {
        bytes.pop();
    } else if bytes.len() > PREVIEW_BYTES {
        stream.skip_until(0)?;
        bytes.truncate(PREVIEW_BYTES);
        bytes.extend_from_slice("…".as_bytes());
    }
    if stream.fill_buf()?.first() == Some(&b'\n') {
        stream.consume(1);
    }
    Ok(String::from_utf8_lossy(&bytes).trim_end().to_owned())
}

// With --no-renames, Git emits one raw header/path pair per numstat row in
// the same order. Keep the status even when both counts are zero or binary.
fn read_paths(
    stream: &mut impl BufRead,
    mut progress: Option<&mut PathProgress<'_>>,
) -> std::io::Result<Vec<char>> {
    let mut paths = Vec::new();
    let mut path = Vec::new();
    let mut header = Vec::new();
    let mut statuses = Vec::new();
    while stream.fill_buf()?.first() == Some(&b':') {
        header.clear();
        stream.read_until(0, &mut header)?;
        let status = match header.rsplit(|&b| b == b' ').next().and_then(|s| s.first()) {
            Some(b'A') => 'N',
            Some(&code) => char::from(code),
            None => '?',
        };
        statuses.push(status);
        if progress.is_some() && statuses.len() <= 96 {
            path.clear();
            stream.read_until(0, &mut path)?;
            if path.pop() == Some(0) {
                paths.push((String::from_utf8_lossy(&path).into_owned(), status));
            }
        } else {
            stream.skip_until(0)?;
            if statuses.len() == 320
                && let Some(send) = progress.take()
            {
                send(std::mem::take(&mut paths));
            }
        }
    }
    Ok(statuses)
}

mod blame;
mod image;
mod inspect;
pub use image::read_image;
fn valid_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|b| b.is_ascii_hexdigit())
}
pub fn query(req: &Value, mut progress: impl FnMut(Vec<(String, char)>)) -> Result<Value> {
    let get = |k: &str| req[k].as_str().unwrap_or_default();
    let g = Git(get("path"));
    let id = get("id");
    if !id.is_empty() && !valid_id(id) {
        return Err("Invalid commit".into());
    }
    Ok(match get("cmd") {
        "open" => {
            if !Path::new(g.0).is_dir() {
                return Err("Folder unavailable".into());
            }
            json!(g.repository()?)
        }
        "history" if !id.is_empty() => {
            json!(g.history(id, req["skip"].as_u64().unwrap_or_default() as usize)?)
        }
        "operations" => json!(g.operations()?),
        "introduction" => {
            let file = get("file");
            // A newly staged file can reuse a path deleted long ago. There is
            // no introducing commit for it until the new version is committed.
            if get("kind") == "new"
                || (matches!(get("kind"), "staged" | "local")
                    && (id.is_empty()
                        || g.run(&["cat-file", "-e", &format!("{id}:{file}")]).is_err()))
            {
                Value::Null
            } else {
                g.introduction(id, file)?
            }
        }
        "inspect" => inspect::describe(req)?,
        "files" => json!(g.changes(id, &mut progress)?),
        "blame" | "patch" if inspect::protected(get("file")) => {
            return Err("Preview unavailable".into());
        }
        "blame" => g.blame(
            id,
            get("kind"),
            get("file"),
            req["skip"].as_u64().unwrap_or_default().min(100_000_000) as usize,
        )?,
        "tree" if !id.is_empty() => json!(
            g.run(&["ls-tree", "-r", "--name-only", "-z", id])?
                .split_terminator('\0')
                .collect::<Vec<_>>()
        ),
        "patch" => {
            let p = get("file");
            let kind = get("kind");
            let mut s = if kind == "new" {
                let data = g.untracked(p)?;
                format!(
                    "@@ -0,0 +1,{} @@\n{}",
                    data.lines().count(),
                    data.lines().map(|l| format!("+{l}\n")).collect::<String>()
                )
            } else {
                g.diff(id, kind, Some(p))?
            };
            if s.len() > PREVIEW_BYTES {
                let mut n = PREVIEW_BYTES;
                while !s.is_char_boundary(n) {
                    n -= 1
                }
                s.truncate(n);
                s.push_str("\n… Preview limited to 2 MB")
            }
            json!(s)
        }
        _ => return Err("Unknown request".into()),
    })
}

#[cfg(test)]
mod tests;
