use super::{Git, Result, valid_id};
use serde_json::Value;
use std::{io::Read, path::Path};

const MAX_BYTES: usize = 12 * 1024 * 1024;

fn mime(path: &str) -> Option<&'static str> {
    Some(
        match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "svg" => "image/svg+xml",
            "png" | "apng" => "image/png",
            "jpg" | "jpeg" | "jfif" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "avif" => "image/avif",
            "bmp" => "image/bmp",
            "ico" => "image/x-icon",
            "m4a" => "audio/mp4",
            "mp4" => "video/mp4",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            "webm" => "video/webm",
            "ogg" => "audio/ogg",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            _ => return None,
        },
    )
}

pub fn read_image(req: &Value, before: bool) -> Result<(&'static str, Vec<u8>)> {
    let mime = mime(req["file"].as_str().unwrap_or_default()).ok_or("Unsupported asset")?;
    Ok((mime, snapshot(req, before)?))
}

// Follow the same pair of snapshots as git diff. In particular, a local change
// compares the index to disk, which may differ from both HEAD and the viewed branch.
pub(super) fn snapshot(req: &Value, before: bool) -> Result<Vec<u8>> {
    let get = |k: &str| req[k].as_str().unwrap_or_default();
    let g = Git(get("path"));
    let file = get("file");
    let id = get("id");
    let object = match (get("kind"), before) {
        ("commit", _) if valid_id(id) => {
            let parent = if before { "^1" } else { "" };
            Some(format!("{id}{parent}:{file}"))
        }
        ("staged", true) => Some(format!("HEAD:{file}")),
        ("staged", false) | ("local", true) => Some(format!(":0:{file}")),
        ("new" | "local", false) => None,
        _ => return Err("Preview unavailable".into()),
    };
    let data = if let Some(spec) = object {
        g.bounded_output(&["cat-file", "blob", &spec], MAX_BYTES)?
    } else {
        let root = Path::new(g.0).canonicalize().map_err(|e| e.to_string())?;
        let mut data = Vec::new();
        Git::local_file(&root, file, MAX_BYTES as u64)?
            .take(MAX_BYTES as u64 + 1)
            .read_to_end(&mut data)
            .map_err(|e| e.to_string())?;
        data
    };
    if data.len() > MAX_BYTES {
        return Err("Preview unavailable".into());
    }
    Ok(data)
}
