#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod git;
mod preview;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};
use tao::{
    dpi::{LogicalSize, PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Window, WindowBuilder, WindowId},
};
use wry::{WebContext, WebView, WebViewBuilder};

const HTML: &str = concat!(
    include_str!("../ui/shell.html"),
    "<style>",
    include_str!("../ui/glass/tokens.css"),
    include_str!("../ui/style.css"),
    "</style><script>",
    include_str!("../ui/icons.js"),
    "\n",
    include_str!("../ui/dock.js"),
    "\n",
    include_str!("../ui/i18n.js"),
    "\n",
    include_str!("../ui/history.js"),
    "\n",
    include_str!("../ui/preview.js"),
    "\n",
    include_str!("../ui/files.js"),
    "\n",
    include_str!("../ui/changes.js"),
    "\n",
    include_str!("../ui/render.js"),
    "\n",
    include_str!("../ui/review.js"),
    "\n",
    include_str!("../ui/app.js"),
    "</script></body></html>"
);
enum Message {
    Call(WindowId, Value),
    Reply(Value),
}
struct Frame {
    view: WebView,
    window: Window,
    key: String,
}
#[cfg(windows)]
fn set_dark_titlebar(window: &Window, dark: bool) {
    use tao::platform::windows::WindowExtWindows;
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attr: u32, value: *const i32, size: u32) -> i32;
    }
    let val = i32::from(dark);
    let hwnd = window.hwnd();
    // SAFETY: Tao owns the live HWND. DWM reads a 32-bit BOOL synchronously.
    // Older Windows builds use attribute 19 for immersive dark mode.
    unsafe {
        if DwmSetWindowAttribute(hwnd, 20, &val, 4) != 0 {
            let _ = DwmSetWindowAttribute(hwnd, 19, &val, 4);
        }
    }
}
#[cfg(not(windows))]
fn set_dark_titlebar(_: &Window, _: bool) {}

impl Frame {
    fn send(&self, v: &Value) {
        let _ = self.view.evaluate_script(&format!("window.receive?.({v})"));
    }
    fn make(
        key: &str,
        el: &EventLoopWindowTarget<Message>,
        proxy: EventLoopProxy<Message>,
        ctx: &mut WebContext,
        state: &Value,
        previews: &preview::Catalog,
        dark: bool,
    ) -> Result<Self, String> {
        let geometry = &state["geometry"];
        let zh = state["config"]["lang"] == "zh-CN";
        let (label, w, h): (&str, f64, f64) = match key {
            "h" => (
                if zh {
                    "提交历史 — GitScope"
                } else {
                    "Commits — GitScope"
                },
                430.,
                610.,
            ),
            "d" => (
                if zh {
                    "变更详情 — GitScope"
                } else {
                    "Changes — GitScope"
                },
                780.,
                580.,
            ),
            "o" => (
                if zh {
                    "操作记录 — GitScope"
                } else {
                    "Activity — GitScope"
                },
                920.,
                360.,
            ),
            _ => ("GitScope", 1280., 780.),
        };
        let main = key == "main";
        let mut builder = WindowBuilder::new()
            .with_title(label)
            .with_decorations(true)
            .with_inner_size(LogicalSize::new(w, h))
            .with_min_inner_size(if main {
                LogicalSize::new(760., 490.)
            } else {
                LogicalSize::new(310., 200.)
            })
            .with_visible(false);
        #[cfg(windows)]
        {
            use tao::platform::windows::{IconExtWindows, WindowBuilderExtWindows};
            let icon = tao::window::Icon::from_resource(1, Some(PhysicalSize::new(64, 64))).ok();
            builder = builder
                .with_window_icon(icon.clone())
                .with_taskbar_icon(icon);
        }
        if let Some([x, y, w, h]) = serde_json::from_value::<[i32; 4]>(geometry[key].clone()).ok()
            && el.available_monitors().any(|m| {
                let p = m.position();
                let s = m.size();
                x >= p.x - 8
                    && y >= p.y - 8
                    && x < p.x + s.width as i32 - 140
                    && y < p.y + s.height as i32 - 80
            })
        {
            builder = builder
                .with_position(PhysicalPosition::new(x, y))
                .with_inner_size(PhysicalSize::new(w as u32, h as u32));
        } else if main && let Some(m) = el.primary_monitor() {
            let s = m.size().to_logical::<f64>(m.scale_factor());
            builder = builder.with_inner_size(LogicalSize::new(
                w.min(s.width - 60.),
                h.min(s.height - 95.),
            ));
        }
        let window = builder.build(el).map_err(|e| e.to_string())?;
        set_dark_titlebar(&window, dark);
        let wid = window.id();
        let initial = std::sync::atomic::AtomicBool::new(true);
        let drops = proxy.clone();
        let images = previews.clone();
        let view = WebViewBuilder::new_with_web_context(ctx)
            .with_html(HTML.replace("__FRAME__", key))
            .with_asynchronous_custom_protocol("gsimage".into(), move |_, req, reply| {
                let range = req
                    .headers()
                    .get("Range")
                    .and_then(|value| value.to_str().ok());
                images.serve(req.uri().path(), range, reply);
            })
            .with_drag_drop_handler(move |event| {
                let message = match event {
                    wry::DragDropEvent::Enter { .. } => json!({"type":"dragEnter"}),
                    wry::DragDropEvent::Leave => json!({"type":"dragLeave"}),
                    wry::DragDropEvent::Drop { paths, .. } => {
                        let folders: Vec<_> = paths.into_iter().filter(|p| p.is_dir()).collect();
                        json!({"type":"folders","paths":folders})
                    }
                    _ => return true,
                };
                let _ = drops.send_event(Message::Reply(message));
                true
            })
            .with_navigation_handler(move |url| {
                url == "about:blank"
                    || (url.starts_with("data:text/html")
                        && initial.swap(false, std::sync::atomic::Ordering::Relaxed))
            })
            .with_ipc_handler(move |req| {
                if let Ok(v) = serde_json::from_str(req.body()) {
                    let _ = proxy.send_event(Message::Call(wid, v));
                }
            })
            .build(&window)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            window,
            view,
            key: key.into(),
        })
    }
}
fn save(path: &std::path::Path, data: &Value) -> std::io::Result<()> {
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    fs::write(&tmp, data.to_string())?;
    fs::rename(tmp, path)
}
fn main() {
    let base = std::env::var_os("GITSCOPE_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::data_local_dir()
                .unwrap_or_else(std::env::temp_dir)
                .join("GitScope")
        });
    let _ = fs::create_dir_all(&base);
    let config = base.join("workspace.json");
    let mut state: Value = fs::read(&config)
        .ok()
        .and_then(|s| serde_json::from_slice(&s).ok())
        .filter(Value::is_object)
        .unwrap_or(json!({}));
    let mut ctx = WebContext::new(Some(base.join("webview")));
    let el = EventLoopBuilder::<Message>::with_user_event().build();
    let proxy = el.create_proxy();
    let mut dark = state["config"]["theme"].as_str() == Some("dark");
    let previews = preview::Catalog::default();
    let root = Frame::make(
        "main",
        &el,
        proxy.clone(),
        &mut ctx,
        &state,
        &previews,
        dark,
    )
    .expect("WebView");
    let main = root.window.id();
    let mut frames = HashMap::from([(main, root)]);
    let start = std::env::args().nth(1);
    let mut closing: Option<Instant> = None;
    el.run(move |event, target, flow| {
        if closing.is_some_and(|deadline| Instant::now() >= deadline) {
            let _ = save(&config, &state);
            *flow = ControlFlow::Exit;
            return;
        }
        *flow = closing.map_or(ControlFlow::Wait, ControlFlow::WaitUntil);
        let mut close = None;
        match event {
            Event::WindowEvent {
                window_id: id,
                event,
                ..
            } => match event {
                WindowEvent::CloseRequested => close = Some(id),
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    if let Some(f) = frames.get(&id) {
                        let w = &f.window;
                        if !w.is_maximized()
                            && !w.is_minimized()
                            && let Ok(p) = w.outer_position()
                        {
                            let s = w.inner_size();
                            if s.width > 200 && s.height > 120 {
                                state["geometry"][&f.key] = json!([p.x, p.y, s.width, s.height]);
                            }
                        }
                    }
                }
                _ => {}
            },
            Event::UserEvent(Message::Reply(v)) => frames[&main].send(&v),
            Event::UserEvent(Message::Call(id, msg)) => {
                let Some(f) = frames.get(&id) else { return };
                let w = &f.window;
                let key = msg["key"].as_str().unwrap_or_default();
                match msg["cmd"].as_str().unwrap_or_default() {
                    "ready" => {
                        w.set_visible(true);
                        if id == main {
                            f.send(&json!({"type":"init","config":state["config"],"start":start}))
                        } else {
                            frames[&main].send(&json!({"type":"ready","key":f.key}))
                        }
                    }
                    "title" => {
                        if let Some(s) = msg["title"].as_str() {
                            w.set_title(s);
                        }
                    }
                    "max" => w.set_maximized(!w.is_maximized()),
                    "close" => close = Some(id),
                    "relay" => frames[&main].send(&msg["data"]),
                    _ if id != main => {}
                    "finish" if closing.is_some() => {
                        if msg["data"].is_object() {
                            state["config"] = msg["data"].clone();
                        }
                        let _ = save(&config, &state);
                        *flow = ControlFlow::Exit;
                    }
                    "image" => {
                        let seq = msg["seq"].as_u64().unwrap_or_default();
                        let url = previews.register(seq, msg);
                        f.send(&json!({"type":"result", "seq":seq, "value":url}));
                    }
                    "releaseImages" => previews.release(&msg["urls"]),
                    "theme" => {
                        if let Some(d) = msg["dark"].as_bool() {
                            dark = d;
                            for frame in frames.values() {
                                set_dark_titlebar(&frame.window, dark);
                            }
                        }
                    }
                    "save" => {
                        state["config"] = msg["data"].clone();
                        if let Err(e) = save(&config, &state) {
                            f.send(&json!({"type":"error","error":e.to_string()}))
                        }
                    }
                    "float" if matches!(key, "h" | "d" | "o") => {
                        if let Some(existing) = frames.values().find(|v| v.key == key) {
                            existing.window.set_focus()
                        } else {
                            match Frame::make(
                                key,
                                target,
                                proxy.clone(),
                                &mut ctx,
                                &state,
                                &previews,
                                dark,
                            ) {
                                Ok(win) => {
                                    frames.insert(win.window.id(), win);
                                }
                                Err(e) => f.send(&json!({"type":"dock","key":key,"error":e})),
                            }
                        }
                    }
                    "paint" | "dismiss" => {
                        if let Some(other) = frames.values().find(|v| v.key == key && key != "main")
                        {
                            if msg["cmd"] == "paint" {
                                other.send(&msg["data"])
                            } else {
                                frames.remove(&other.window.id());
                            }
                        }
                    }
                    _ => {
                        let p = proxy.clone();
                        std::thread::spawn(move || {
                            let result = if msg["cmd"] == "pick" {
                                Ok(json!(
                                    rfd::FileDialog::new()
                                        .set_title(if msg["lang"] == "zh-CN" {
                                            "打开文件夹"
                                        } else {
                                            "Open folder"
                                        })
                                        .pick_folder()
                                ))
                            } else {
                                git::query(&msg, |paths| {
                                    let _ = p.send_event(Message::Reply(
                                        json!({"type":"paths","seq":msg["seq"],"paths":paths}),
                                    ));
                                })
                            };
                            let mut reply = json!({"type":"result","seq":msg["seq"]});
                            match result {
                                Ok(v) => reply["value"] = v,
                                Err(e) => reply["error"] = json!(e),
                            }
                            let _ = p.send_event(Message::Reply(reply));
                        });
                    }
                }
            }
            _ => {}
        }
        if let Some(id) = close {
            if id == main {
                if closing.is_none() {
                    let deadline = Instant::now() + Duration::from_millis(1500);
                    closing = Some(deadline);
                    *flow = ControlFlow::WaitUntil(deadline);
                    let details = frames
                        .values()
                        .find(|v| v.key == "d")
                        .unwrap_or(&frames[&main]);
                    details.send(&json!({"type":"closing"}));
                }
            } else if let Some(f) = frames.remove(&id) {
                frames[&main].send(&json!({"type":"dock","key":f.key}));
            }
        }
    });
}
