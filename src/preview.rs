use crate::git;
use serde_json::Value;
use std::{cell::RefCell, collections::HashMap, rc::Rc, thread};
use wry::{RequestAsyncResponder, http::Response};

#[cfg(windows)]
const PREFIX: &str = "http://gsimage.localhost/";
#[cfg(not(windows))]
const PREFIX: &str = "gsimage://localhost/";

// WebView2 seeks by requesting one inclusive byte range at a time.
fn byte_range(spec: &str, size: usize) -> Option<(usize, usize)> {
    let (start, end) = spec.strip_prefix("bytes=")?.split_once('-')?;
    let last = size.checked_sub(1)?;
    if start.is_empty() {
        let count = end.parse::<usize>().ok()?;
        return (count > 0).then_some((size.saturating_sub(count), last));
    }
    let start = start.parse::<usize>().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        end.parse::<usize>().ok()?.min(last)
    };
    (start <= end).then_some((start, end))
}

// Floating windows share numeric handles. No filesystem path appears in the URL.
#[derive(Clone, Default)]
pub struct Catalog(Rc<RefCell<HashMap<u64, Value>>>);

impl Catalog {
    pub fn register(&self, seq: u64, request: Value) -> String {
        self.0.borrow_mut().insert(seq, request);
        format!("{PREFIX}{seq}")
    }
    pub fn release(&self, urls: &Value) {
        if let Some(urls) = urls.as_array() {
            let mut entries = self.0.borrow_mut();
            for url in urls.iter().filter_map(Value::as_str) {
                if let Some(id) = url.strip_prefix(PREFIX).and_then(|s| s.parse::<u64>().ok()) {
                    entries.remove(&id);
                }
            }
        }
    }
    fn lookup(&self, path: &str) -> Option<(Value, bool)> {
        let (number, side) = path.strip_prefix('/')?.split_once('/')?;
        let before = match side {
            "before" => true,
            "after" => false,
            _ => return None,
        };
        Some((
            self.0.borrow().get(&number.parse::<u64>().ok()?)?.clone(),
            before,
        ))
    }
    pub fn serve(&self, path: &str, range: Option<&str>, responder: RequestAsyncResponder) {
        let missing = || {
            Response::builder()
                .status(404)
                .body(Vec::<u8>::new())
                .unwrap()
        };
        let Some((request, before)) = self.lookup(path) else {
            return responder.respond(missing());
        };
        let range = range.map(str::to_owned);
        thread::spawn(move || {
            let response = match git::read_image(&request, before) {
                Ok((mime, mut bytes)) => {
                    let mut builder = Response::builder().header("Accept-Ranges", "bytes");
                    if let Some(spec) = range {
                        let size = bytes.len();
                        let Some((start, end)) = byte_range(&spec, size) else {
                            return responder.respond(
                                builder
                                    .status(416)
                                    .header("Content-Range", format!("bytes */{size}"))
                                    .body(Vec::<u8>::new())
                                    .unwrap(),
                            );
                        };
                        builder = builder
                            .status(206)
                            .header("Content-Range", format!("bytes {start}-{end}/{size}"));
                        bytes.truncate(end + 1);
                        bytes.drain(..start);
                    }
                    builder
                        .header("Content-Type", mime)
                        .header("Access-Control-Allow-Origin", "*")
                        .header("Content-Length", bytes.len())
                        .header("X-Content-Type-Options", "nosniff")
                        .header(
                            "Content-Security-Policy",
                            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                        )
                        .header("Cache-Control", "no-store")
                        .body(bytes)
                        .unwrap()
                }
                Err(_) => missing(),
            };
            responder.respond(response);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bounded_seek_ranges() {
        assert_eq!(byte_range("bytes=0-", 8), Some((0, 7)));
        assert_eq!(byte_range("bytes=4-100", 8), Some((4, 7)));
        assert_eq!(byte_range("bytes=-2", 8), Some((6, 7)));
        assert_eq!(byte_range("bytes=3-3", 8), Some((3, 3)));
        for spec in [
            "bytes=8-",
            "bytes=4-3",
            "bytes=-0",
            "bytes=0-2,4-7",
            "bytes=-",
        ] {
            assert_eq!(byte_range(spec, 8), None);
        }
        assert_eq!(byte_range("bytes=0-", 0), None);
    }

    #[test]
    fn only_registered_versions_are_accessible() {
        let catalog = Catalog::default();
        let url = catalog.register(1, json!({"file":"x.png"}));
        assert_eq!(
            catalog.lookup("/1/before"),
            Some((json!({"file":"x.png"}), true))
        );
        assert!(catalog.lookup("/1/../../file").is_none());
        assert!(catalog.lookup("/2/after").is_none());
        catalog.release(&json!([url]));
        assert!(catalog.lookup("/1/after").is_none());
    }
}
