use super::{Git, Result};
use serde::Serialize;
use serde_json::{Value, json};
use std::{io::Write, process::Stdio};

#[derive(Default, Serialize)]
struct Annotation {
    id: String,
    line: usize,
    author: String,
    time: i64,
    title: String,
    code: String,
}
fn parse(text: &str) -> Vec<Annotation> {
    let mut rows = vec![];
    let mut row = Annotation::default();
    for s in text.lines() {
        if let Some(code) = s.strip_prefix('\t') {
            row.code = code.into();
            if row.id.bytes().all(|c| c == b'0') {
                row.id.clear();
                row.author = "Uncommitted".into();
                row.title = "Working changes".into()
            }
            rows.push(std::mem::take(&mut row));
        } else if let Some(v) = s.strip_prefix("author ") {
            row.author = v.into()
        } else if let Some(v) = s.strip_prefix("author-time ") {
            row.time = v.parse().unwrap_or_default()
        } else if let Some(v) = s.strip_prefix("summary ") {
            row.title = v.into()
        } else if row.id.is_empty() {
            let mut parts = s.split_whitespace();
            row.id = parts.next().unwrap_or_default().into();
            row.line = parts
                .nth(1)
                .and_then(|v| v.parse().ok())
                .unwrap_or_default()
        }
    }
    rows
}
const PAGE: usize = 400;
impl Git<'_> {
    pub(super) fn blame(&self, id: &str, kind: &str, path: &str, skip: usize) -> Result<Value> {
        let local = |s: &str| {
            let mut lines = s.lines().enumerate().skip(skip);
            let rows = lines.by_ref().take(PAGE).map(|(i, code)| {
                json!({"line":i+1,"code":code,"author":"Uncommitted","id":"","title":"Working changes"})
            }).collect::<Vec<_>>();
            json!({"rows":rows,"more":lines.next().is_some()})
        };
        if kind == "new" {
            return Ok(local(&self.untracked(path)?));
        }
        let mut source = id.to_owned();
        let mut index = None;
        let mut previous = false;
        if kind == "staged" {
            match self.run(&["show", "--no-textconv", &format!(":{path}")]) {
                Ok(data) => {
                    if self
                        .run(&["cat-file", "-e", &format!("HEAD:{path}")])
                        .is_err()
                    {
                        return Ok(local(&data));
                    }
                    index = Some(data)
                }
                Err(_) => {
                    source = "HEAD".into();
                    previous = true
                }
            }
        } else if kind == "commit"
            && self
                .run(&["cat-file", "-e", &format!("{id}:{path}")])
                .is_err()
        {
            source = format!("{id}^1");
            previous = true
        } else if kind == "local" {
            if !std::path::Path::new(self.0).join(path).exists() {
                source = "HEAD".into();
                previous = true
            } else if self
                .run(&["cat-file", "-e", &format!("HEAD:{path}")])
                .is_err()
            {
                return Ok(local(&self.untracked(path)?));
            }
        }
        let range = format!("{},+{}", skip + 1, PAGE + 1);
        let mut args = vec!["blame", "--no-textconv", "--line-porcelain", "-L", &range];
        if !source.is_empty() {
            args.push(&source)
        }
        if index.is_some() {
            // Annotate the index snapshot even when the working copy has newer edits.
            args.extend(["--contents", "-"])
        }
        args.extend(["--", path]);
        let text = if let Some(data) = index {
            let mut child = self
                .command()
                .args(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| e.to_string())?;
            let mut pipe = child.stdin.take().unwrap();
            let writer = std::thread::spawn(move || pipe.write_all(data.as_bytes()));
            let out = child.wait_with_output().map_err(|e| e.to_string())?;
            let written = writer.join().map_err(|_| "Cannot read index")?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).into_owned());
            }
            written.map_err(|e| e.to_string())?;
            String::from_utf8_lossy(&out.stdout).into_owned()
        } else {
            self.run(&args)?
        };
        if text.contains('\0') {
            return Err("Binary file".into());
        }
        let mut rows = parse(&text);
        let more = rows.len() > PAGE;
        rows.truncate(PAGE);
        Ok(json!({"rows":rows,"more":more,"previous":previous}))
    }
}
