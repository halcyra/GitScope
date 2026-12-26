"use strict";
const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)],
  frame = document.body.dataset.frame,
  child = frame !== "main",
  isMac = navigator.platform.startsWith("Mac"),
  mod = isMac ? "⌘" : "Ctrl+";
const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const icon = (k, n = 18) =>
  '<svg width="' +
  n +
  '" height="' +
  n +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  paths[k] +
  "</svg>";
const btn = (a, html, title = "", cls = "") =>
  '<button class="' +
  cls +
  '" data-act="' +
  esc(a) +
  '" ' +
  (title ? 'title="' + esc(title) + '" aria-label="' + esc(title) + '"' : "") +
  ">" +
  html +
  "</button>";
const ib = (a, k, t, n = 18) => btn(a, icon(k, n), t, "tool");
const cut = (s) => '<span class="cut" title="' + esc(s) + '">' + esc(s) + "</span>";
const empty = (s) => '<div class="empty">' + esc(s) + "</div>";
const post = (cmd, props = {}) => window.ipc.postMessage(JSON.stringify({ cmd, ...props }));
const relay = (data) => post("relay", { data });
let seq = 0,
  pending = new Map();
function request(cmd, props = {}, progress) {
  return new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject, progress });
    post(cmd, { ...props, seq });
  });
}
let toastTimer;
function notify(s, isError = false) {
  const t = $("#toast");
  t.textContent = s;
  t.classList.toggle("toast-error", isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 4600 : 3200);
}
let layout = preset(),
  settings = {},
  repos = [],
  repo,
  branch,
  view = {},
  pin = {},
  navigation = [],
  cursor = -1,
  opening = 0;
let filter = "",
  query = "",
  scrolls = {},
  menuId = "";
const current = (k) => pin[k] || view[k];
const restoreKey = isMac ? "⇧⌘L" : "Ctrl+Shift+L";
let savedConfig, appliedTheme;
function syncRestoreButton() {
  const button = $("#bar .reset-layout");
  const r = layout.root;
  const standard =
    !settings.closed &&
    !settings.width &&
    !layout.max &&
    !layout.floating.length &&
    !layout.hidden.length &&
    r.axis === "y" &&
    r.ratio === 0.7 &&
    r.a.axis === "x" &&
    r.a.ratio === 0.3 &&
    r.a.a.active === "h" &&
    r.a.b.active === "d" &&
    r.b.active === "o";
  button.hidden = standard;
}
function workspaceConfig() {
  return {
    ...settings,
    layout,
    paths: repos.map((r) => r.path),
    path: repo?.path,
    branch: branch?.reference,
    selected: view.d?.commit?.id || "",
    working: !!view.d && !view.d.commit,
  };
}
function save() {
  if (child) return;
  syncRestoreButton();
  const snapshot = JSON.stringify({ cmd: "save", data: workspaceConfig() });
  if (snapshot !== savedConfig) {
    window.ipc.postMessage(snapshot);
    savedConfig = snapshot;
  }
}
function appearance(s) {
  const dark = s.theme === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.toggleAttribute("data-rt", !!s.opaque);
  document.body.classList.toggle("compact", !!s.compact);
  document.body.classList.toggle("satellite", child);
  if (!child) {
    if (appliedTheme !== dark) {
      post("theme", { dark });
      appliedTheme = dark;
    }
    sidebarWidth(s);
    document.body.classList.toggle("closed", !!s.closed);
  }
}
function sidebarWidth(s) {
  const width = s.closed
    ? 0
    : Math.min(
        innerWidth * 0.4,
        s.width || Math.round(Math.min(248, Math.max(198, innerWidth * 0.177))),
      );
  // Keep the width property off the diff subtree. Inheriting a changing
  // variable through thousands of lines forces needless style recalculation.
  $("aside").style.width = Math.max(0, width - 10) + "px";
  $("main").style.left = width + "px";
  $("#sideGrip").style.left = width - 4 + "px";
}
let importing = false,
  openError = "",
  windowsReady = false;
async function importFolders(paths) {
  if (!paths.length) return notify(t("Select a Git folder"));
  for (const path of paths) await openPath(path);
}
function welcome() {
  return (
    '<div class="welcome"><div class="folder-mark">' +
    icon("folder", 62) +
    icon("git-branch", 24) +
    "</div><h1>" +
    t("Open a Git repository") +
    "</h1>" +
    btn(
      "add",
      icon("folder-open", 16) + t("Open folder") + "<kbd>" + mod + "O</kbd>",
      t("Open folder"),
      "primary",
    ) +
    '<div role="status" class="' +
    (openError ? "failed" : "") +
    '">' +
    esc(importing ? t("Opening…") : openError ? messageFor(openError) : t("Or drop a folder here")) +
    "</div></div>"
  );
}
async function openPath(path, ref, id, working = false, remember = true, reuse = false, review = null) {
  const token = ++opening;
  openError = "";
  importing = true;
  if (!repo) render();
  try {
    // A branch preview reads an immutable tip from the current snapshot.
    // An explicit refresh or a different worktree always obtains fresh refs.
    const sameTree = reuse && repo?.path === path;
    const r = sameTree ? repo : await request("open", { path });
    if (token !== opening) return;
    const pos = repos.findIndex((x) => x.common === r.common || x.path === r.path || x.path === path);
    if (pos < 0) repos.unshift(r);
    else repos[pos] = r;
    repo = r;
    importing = false;
    if (!windowsReady) {
      windowsReady = true;
      for (const key of layout.floating) post("float", { key });
    }
    branch = r.branches.find((b) => b.reference === ref) ||
      r.branches.find((b) => b.name === r.current) || {
        name: r.current || "HEAD",
        tip: r.head,
        reference: "HEAD",
      };
    r.collapsed = false;
    if (branch.reference.startsWith("refs/remotes/")) r.showRemotes = true;
    const h = (view.h = { repo: r, branch, commits: [], loading: true });
    const o = sameTree ? view.o : (view.o = { repo: r, rows: [], selected: 0 });
    view.d = null;
    if (remember) {
      navigation.splice(++cursor);
      navigation.push({ path: r.path, ref: branch.reference, id, working });
    }
    if (!pin.h) {
      scrolls.h = {};
      filter = "";
      query = "";
      $("#search").value = "";
      syncSearchBar();
    }
    if (!sameTree && !pin.o) scrolls.o = {};
    render();
    if (r.head && !sameTree)
      request("operations", { path: r.path })
        .then((rows) => {
          o.rows = rows;
          if (o === current("o")) render();
        })
        .catch((e) => {
          o.error = e.message;
          if (o === current("o")) render();
        });
    await loadMore(h);
    if (token !== opening) return;
    let c = working ? null : h.commits.find((c) => c.id === id);
    if (!working && !c && id) {
      try {
        c = (await request("history", { path: r.path, id }))[0];
      } catch {}
    }
    if (token !== opening) return;
    if (!working && !c) c = h.commits[0];
    const resume = review && settings.path === r.path && (working || c?.id === id) ? review : null;
    if (resume?.history > 0 && !pin.h) {
      scrolls.h = { history: [0, resume.history] };
      previous.delete("h");
    }
    await selectCommit(h, c, false, null, resume);
  } catch (e) {
    if (token !== opening) return;
    importing = false;
    openError = e.message;
    if (repo) notify(messageFor(e), true);
    else render();
  }
}
async function loadMore(h) {
  h.loading = true;
  try {
    const items = !h.branch.tip
      ? []
      : await request("history", { path: h.repo.path, id: h.branch.tip, skip: h.commits.length });
    h.commits.push(...items);
    h.more = items.length === 200;
  } catch (e) {
    h.error = e.message;
  }
  h.loading = false;
  render();
}
async function selectCommit(h, c, remember = true, focusPath = null, review = null) {
  h.selected = c?.id;
  if (h === view.h && remember) {
    navigation.splice(++cursor);
    navigation.push({ path: h.repo.path, ref: h.branch.reference, id: c?.id, working: !c });
  }
  const cached = c && h.recent?.get(c.id);
  const d = (view.d = {
    repo: h.repo,
    reference: h.branch.reference,
    pendingReview: review,
    commit: c,
    body: cached?.body || "",
    files: cached ? cached.files.map((file) => ({ ...file })) : [],
    loading: !cached,
  });
  const cachedIndex = cached && focusPath ? d.files.findIndex((f) => f.path === focusPath) : -1;
  if (cachedIndex > 0) d.files[0].open = false;
  if (treeView && treeView !== current("d")) {
    treeView = null;
    treePaths = [];
    if (menuId === "choose") closeMenu();
  }
  if (!pin.d) scrolls.d = {};
  render();
  save();
  if (cached) {
    if (cachedIndex > 0) await toggleFile(d, cachedIndex);
    return;
  }
  let early;
  const firstRows = (paths) => {
    if (d !== current("d") || d.files.length || focusPath || review) return;
    d.files = paths.map(([path, status]) => ({ path, status, kind: "commit", pending: true }));
    early = toggleFile(d, 0);
  };
  try {
    const { files, body } = await request("files", { path: d.repo.path, id: c?.id }, firstRows);
    d.loading = false;
    if (d !== view.d && d !== pin.d) return;
    d.body = body;
    if (early || d.files.length) {
      const previousCount = d.files.length;
      d.files = mergeFileStats(d.files, files);
      if (d.expandIncoming) setFilesOpen(d, true, previousCount);
      render();
      for (const [i, f] of d.files.entries()) {
        if (f.open && !f.deferred && wantsInfo(f) && !f.info && !f.inspecting) loadInfo(d, i);
      }
      await early;
      if (early) rememberCommit(h, d);
      return;
    }
    d.files = files;
    if (review && settings.rememberReview !== false && (await resumeReview(d, review))) return;
    if (d.files.length) {
      const target = focusPath
        ? Math.max(
            0,
            d.files.findIndex((f) => f.path === focusPath),
          )
        : 0;
      await toggleFile(d, target);
      if (!target) rememberCommit(h, d);
      return;
    }
  } catch (e) {
    d.loading = false;
    d.files = d.files.filter((f) => !f.pending);
    d.error = e.message;
  } finally {
    d.pendingReview = null;
  }
  render();
}
async function toggleFile(d, index) {
  const f = d.files[index];
  if (!f) return;
  f.open = !f.open;
  f.deferred = 0;
  updateDetails(d, index);
  if (!f.open) return;
  return loadFile(d, index);
}
function loadFile(d, index) {
  const f = d.files[index];
  if (wantsInfo(f)) return loadInfo(d, index);
  if (showingImage(f)) return loadImage(d, index);
  if (!f.annotate) return loadPatch(d, index);
}
async function loadPatch(d, index) {
  const f = d.files[index];
  if (f.patch !== undefined || f.binary || f.busy) return;
  f.busy = true;
  f.error = null;
  try {
    f.patch = await request("patch", {
      path: d.repo.path,
      id: d.commit?.id,
      kind: f.kind,
      file: f.path,
    });
  } catch (e) {
    f.error = e.message;
  }
  f.busy = false;
  updateDetails(d, index);
}
function syncSearchBar() {
  const input = $("#search"),
    clearBtn = $('[data-act="clearSearch"]'),
    kbd = $("#bar label kbd");
  const has = !!input.value.trim();
  clearBtn.hidden = !has;
  kbd.hidden = has;
}
function toolbar() {
  previous.delete("nav");
  $("#bar").innerHTML =
    ib("sidebar", "panel-left", t("Toggle sidebar"), 17) +
    btn("add", icon("folder-open", 16) + t("Open folder"), t("Open folder") + "  " + mod + "O", "import") +
    "<i></i>" +
    ib("back", "chevron-left", t("Back"), 17) +
    ib("forward", "chevron-right", t("Forward"), 17) +
    '<i></i><div id="crumb"></div><div class="grow"></div><label>' +
    icon("search", 15) +
    '<input autocomplete="off" id="search" placeholder="' +
    t("Search commits or files") +
    '" aria-label="' +
    t("Search commits or files") +
    '"><button type="button" class="search-clear" data-act="clearSearch" title="' +
    esc(t("Clear search")) +
    '" aria-label="' +
    esc(t("Clear search")) +
    '" hidden>' +
    icon("circle-x", 14) +
    "</button><kbd>" +
    (isMac ? "⌘ K" : "Ctrl K") +
    "</kbd></label>" +
    ib("choose", "file-search", t("Browse files") + "  " + mod + "G", 17) +
    ib("refresh", "refresh-cw", t("Refresh") + "  " + mod + "R", 17) +
    btn(
      "restore",
      icon("standard", 16) + "<span>" + t("Reset layout") + "</span>",
      t("Reset layout") + "  " + restoreKey,
      "reset-layout",
    ) +
    ib("layout", "ellipsis", t("Layout"), 18) +
    btn(
      locale === "en" ? "lang:zh-CN" : "lang:en",
      locale === "en" ? "简体中文" : "English",
      t("Language"),
      "welcome-lang",
    );
  syncRestoreButton();
  $("#search").oninput = (e) => {
    query = e.target.value.trim().toLowerCase();
    syncSearchBar();
    render();
    searchResults(e.target);
  };
  $("#search").onfocus = (e) => searchResults(e.target);
  $("#workspace").innerHTML = t("Workspace") + ib("add", "plus", t("Open folder"), 16);
  $("#settings").innerHTML = btn("settings", icon("settings", 16) + t("Settings"));
  $("#search").value = query;
  syncSearchBar();
  $("#dropZone").textContent = t("Drop folders here");
}
function nav() {
  document.body.classList.toggle("no-project", !repo);
  $("#search").disabled = !repo;
  if (!repo) $("#crumb").innerHTML = "";
  else
    $("#crumb").innerHTML = btn(
      "branch",
      icon("git-branch", 15) +
        cut(repo.name) +
        '<span class="slash">/</span>' +
        cut(branch.name) +
        icon("chevron-down", 13),
      t("Browse branches"),
    );
  $('[data-act="back"]').disabled = cursor < 1;
  $('[data-act="forward"]').disabled = cursor >= navigation.length - 1;
  const list = $("#nav"),
    top = list.scrollTop;
  list.innerHTML = repos
    .map((r, i) => {
      const active = r === repo,
        expanded = active && !r.collapsed,
        count = r.working?.count || 0;
      let s =
        '<div class="repo-row">' +
        btn(
          "repo:" + i,
          icon(expanded ? "chevron-down" : "chevron-right", 13) +
            icon("folder", 16) +
            cut(r.name) +
            (active && count ? "<small>" + count + "</small>" : ""),
          r.path,
          "repo",
        ) +
        btn("forget:" + i, icon("x", 13), t("Remove from workspace"), "repo-close") +
        "</div>";
      if (expanded) {
        if (r.trees.length > 1)
          s += btn(
            "trees",
            icon("layers", 15) + cut(r.path.split(/[\\/]/).pop()) + icon("chevron-down", 13),
            t("Worktrees"),
            "sub",
          );
        const working = view.d && !view.d.commit && view.d.repo === repo;
        s += btn(
          "working",
          icon("pencil", 15) + t("Working changes") + (count ? "<small>" + count + "</small>" : ""),
          t("Working tree"),
          "sub" + (working ? " chosen" : ""),
        );
        const locals = [],
          remotes = [];
        r.branches.forEach((b, idx) => {
          if (b.reference.startsWith("refs/remotes/")) remotes.push({ b, idx });
          else locals.push({ b, idx });
        });
        const renderBranch = ({ b, idx }) =>
          btn(
            "branch:" + idx,
            icon("git-branch", 15) + cut(b.name) + (b.name === r.current ? icon("check", 15) : ""),
            b.reference + (b.name === r.current ? "  " + t("Current") : ""),
            "sub" + (!working && b === branch ? " chosen" : ""),
          );
        if (remotes.length && locals.length) {
          s += '<div class="nav-group"><div class="nav-group-btn">' + t("Local branches") + "</div>";
          s += locals.map(renderBranch).join("") + "</div>";
          const showRemotes =
            r.showRemotes ?? (remotes.length <= 6 || branch?.reference?.startsWith("refs/remotes/"));
          s +=
            '<div class="nav-group">' +
            btn(
              "toggleRemotes",
              icon(showRemotes ? "chevron-down" : "chevron-right", 12) +
                t("Remote branches") +
                "<small>" +
                remotes.length +
                "</small>",
              t("Remote branches"),
              "nav-group-btn",
            );
          if (showRemotes) s += remotes.map(renderBranch).join("");
          s += "</div>";
        } else {
          s += r.branches.map((_, idx) => renderBranch({ b: r.branches[idx], idx })).join("");
        }
      }
      return s;
    })
    .join("");
  list.scrollTop = top;
}
function resize(e, el, source) {
  e.preventDefault();
  const box = el.getBoundingClientRect(),
    x = source.axis === "x";
  const size = x ? box.width : box.height;
  const min = Math.min(0.39, (x ? 185 : 105) / size);
  track(
    e,
    (ev) => {
      source.ratio = Math.max(
        min,
        Math.min(1 - min, (x ? ev.clientX - box.x : ev.clientY - box.y) / size),
      );
      el.firstElementChild.style.flexBasis = source.ratio * 100 + "%";
    },
    save,
  );
}
function track(e, move, up, cancel = up) {
  const root = document.body;
  root.setPointerCapture(e.pointerId);
  // Coalesce high-frequency mouse input, but commit the last movement before release.
  let pendingMove, frameId;
  const flush = () => {
    frameId = null;
    move(pendingMove);
  };
  const done = (ev) => {
    root.onpointermove = root.onpointerup = root.onpointercancel = null;
    if (frameId != null) {
      cancelAnimationFrame(frameId);
      if (ev.type !== "pointercancel") flush();
    }
    root.classList.remove("tracking");
    if (ev.type === "pointercancel") cancel(ev);
    else up(ev);
  };
  root.onpointermove = (ev) => {
    pendingMove = ev;
    frameId ??= requestAnimationFrame(flush);
  };
  root.onpointerup = root.onpointercancel = done;
  root.classList.add("tracking");
}
let dest = null;
function preview(k, x, y) {
  const p = $("#preview");
  dest = null;
  const node = document.elementFromPoint(x, y);
  const outer = !node?.closest(".tab") && outerDrop($("main").getBoundingClientRect(), x, y);
  if (outer && keys.some((i) => i !== k && !layout.hidden.includes(i) && !layout.floating.includes(i))) {
    dest = { target: "workspace", side: outer.side };
    showPreview(
      p,
      outer,
      {
        bottom: t("Dock across bottom"),
        top: t("Dock across top"),
        left: t("Dock full height left"),
        right: t("Dock full height right"),
      }[outer.side],
    );
    return;
  }
  const el = node?.closest(".panel") || node?.closest(".blank");
  if (!el) return (p.hidden = true);
  let { left, top, width, height } = el.getBoundingClientRect();
  const target = node.closest(".tab")?.dataset.drag || el.dataset.key;
  const xx = (x - left) / width,
    yy = (y - top) / height;
  const near = Math.min(xx, yy, 1 - xx, 1 - yy);
  let side = "center";
  if (near < 0.26 && !node.closest(".tab") && target) {
    if (near === xx || near === 1 - xx) {
      width /= 2;
      if (xx > 0.5) left += width;
      side = xx > 0.5 ? "right" : "left";
    } else {
      height /= 2;
      if (yy > 0.5) top += height;
      side = yy > 0.5 ? "bottom" : "top";
    }
  }
  if (k === target && (el.classList.contains("single") || side === "center")) return (p.hidden = true);
  dest = { target: k === target ? el.querySelector(".tab:not(.active)")?.dataset.drag : target, side };
  const label = !target
    ? t("Dock")
    : {
        center: t("Group as tabs"),
        left: t("Dock left"),
        right: t("Dock right"),
        top: t("Dock above"),
        bottom: t("Dock below"),
      }[side];
  showPreview(p, { left, top, width, height }, label);
}
function showPreview(p, { left, top, width, height }, label) {
  Object.assign(p.style, {
    left: left + 3 + "px",
    top: top + 3 + "px",
    width: width - 6 + "px",
    height: height - 6 + "px",
  });
  p.hidden = false;
  if (p.textContent !== label) p.innerHTML = "<span>" + label + "</span>";
}
function drop(k, outside) {
  $("#preview").hidden = true;
  if (dest) {
    post("dismiss", { key: k });
    dock(layout, k, dest.target, dest.side);
    dest = null;
    render();
    save();
  } else if (outside && !layout.floating.includes(k)) act("float:" + k);
}
let suppress = false,
  lastTap;
document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  if (!e.target.closest("#menu,#bar label")) closeMenu();
  const handle = e.target.closest("[data-drag]");
  if (!handle || e.target.closest(".actions")) return;
  const k = handle.dataset.drag;
  let moving = false,
    ghostWidth = 0;
  const ghost = $("#ghost");
  const drag = (ev, end = false) => {
    if (child) relay({ type: "drag", key: k, x: ev.screenX, y: ev.screenY, end });
    else {
      preview(k, ev.clientX, ev.clientY);
      if (end)
        drop(
          k,
          ev.clientX < 0 || ev.clientY < 0 || ev.clientX >= innerWidth || ev.clientY >= innerHeight,
        );
    }
  };
  const stop = () => {
    ghost.hidden = true;
    suppress = moving;
    setTimeout(() => (suppress = false), 50);
  };
  const start = e.target.closest(".tab");
  track(
    e,
    (ev) => {
      if (!moving && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
      if (!moving) {
        moving = true;
        ghost.textContent = panels[k];
        ghost.hidden = false;
        ghostWidth = ghost.offsetWidth;
      }
      drag(ev);
      const x = Math.max(4, Math.min(innerWidth - ghostWidth - 6, ev.clientX + 12));
      const y = ev.clientY > innerHeight - 60 ? ev.clientY - 48 : ev.clientY + 12;
      ghost.style.transform = "translate(" + x + "px," + y + "px)";
    },
    (ev) => {
      if (moving) drag(ev, true);
      else if (start) act("tab:" + k);
      else if (lastTap?.k === k && performance.now() - lastTap.t < 350) {
        act("max:" + k);
        lastTap = null;
      } else lastTap = { k, t: performance.now() };
      stop();
    },
    () => {
      stop();
      dest = null;
      $("#preview").hidden = true;
      if (child) relay({ type: "cancel" });
    },
  );
});
function closeMenu() {
  menuId = "";
  $("#menu").hidden = true;
}
const item = (cmd, name, i, checked = false) =>
  btn(cmd, icon(i, 16) + cut(name) + (checked ? icon("check", 15) : ""));
function popup(id, anchor, html) {
  if (menuId === id && id !== "search") return closeMenu();
  menuId = id;
  const m = $("#menu"),
    r = anchor.getBoundingClientRect();
  $("#options").innerHTML = html;
  m.hidden = false;
  m.style.left =
    Math.max(8, Math.min(innerWidth - m.offsetWidth - 8, r.right - m.offsetWidth / 2)) + "px";
  m.style.top = Math.max(6, Math.min(innerHeight - m.offsetHeight - 6, r.bottom + 5)) + "px";
}
function searchResults(el) {
  if (!query) return closeMenu();
  const h = current("h"),
    d = current("d");
  const matches = [];
  for (const [i, f] of (d?.files || []).entries()) {
    if (matches.length === 40) break;
    if (f.path.toLowerCase().includes(query))
      matches.push(btn("hit:" + i, fileMark(f) + cut(f.path), fileTitle(f)));
  }
  for (const [i, c] of (h?.commits || []).entries()) {
    if (matches.length === 40) break;
    if ([c.title, c.id, c.author].join(" ").toLowerCase().includes(query))
      matches.push(item("commit:" + i, c.title, "git-commit-horizontal"));
  }
  popup(
    "search",
    el,
    "<small>" +
      t("Loaded commits and files") +
      "</small>" +
      (matches.join("") || empty(t("No matches"))),
  );
}
function menu(a, k, el) {
  let html = "";
  if (a === "layout") {
    html =
      btn(
        "preset:default",
        icon("standard", 16) + cut(t("Reset layout")) + "<kbd>" + restoreKey + "</kbd>",
      ) +
      "<hr><small>" +
      t("Panels") +
      "</small>" +
      keys
        .map((i) =>
          item(
            "show:" + i,
            panels[i],
            { h: "history", d: "file-code-2", o: "activity" }[i],
            !layout.hidden.includes(i),
          ),
        )
        .join("") +
      "<hr><small>" +
      t("Presets") +
      "</small>" +
      item("preset:review", t("Stack left"), "layout-panel-left") +
      item("preset:cols", t("Three columns"), "columns-2") +
      item("preset:tabs", t("Tabs"), "combine");
    if (settings.custom) html += item("preset:custom", t("My layout"), "layout-dashboard");
    html += item("store", t("Save layout"), "plus");
  } else if (a === "panel") {
    html =
      "<small>" +
      panels[k] +
      "</small>" +
      item("pin:" + k, (child ? settings.locked : pin[k]) ? t("Unpin") : t("Pin"), "pin") +
      item("max:" + k, layout.max === k ? t("Restore") : t("Maximize"), "maximize-2") +
      (child
        ? item("dock:" + k, t("Dock"), "corner-down-left")
        : item("float:" + k, t("Float"), "external-link")) +
      item("hide:" + k, t("Hide"), "panel-top-close");
  } else if (a === "filter") {
    html = [
      ["", t("All commits")],
      ["merge", t("Merges only")],
      ["plain", t("Exclude merges")],
    ]
      .map(([v, name]) => item("filterBy:" + v, name, "git-merge", filter === v))
      .join("");
  } else if (a === "settings") {
    html =
      item("add", t("Open folder"), "folder-open") +
      "<hr><small>" +
      t("Language") +
      "</small>" +
      [
        ["en", "English"],
        ["zh-CN", "简体中文"],
      ]
        .map(([id, name]) => btn("lang:" + id, cut(name) + (locale === id ? icon("check", 15) : "")))
        .join("") +
      "<hr>" +
      item("theme", t("Dark mode"), "moon", settings.theme === "dark") +
      item("opaque", t("Reduce transparency"), "layers", settings.opaque) +
      item("compact", t("Compact rows"), "rows-2", settings.compact) +
      item(
        "rememberReview",
        t("Remember review position"),
        "history",
        settings.rememberReview !== false,
      );
  } else if (a === "branch") {
    html =
      "<small>" +
      t("Browse branches") +
      "</small>" +
      (repo.branches.length ? "" : empty(t("No branches"))) +
      repo.branches.map((b, i) => item("branch:" + i, b.name, "git-branch", b === branch)).join("") +
      (repo.trees.length > 1 ? "<hr>" + item("trees", t("Worktrees"), "layers") : "");
  } else if (a === "trees") {
    html = repo.trees
      .map((t, i) =>
        item("tree:" + i, (t.branch || "HEAD") + "  " + t.path, "folder", t.path === repo.path),
      )
      .join("");
  }
  popup(a + k, el, html);
}
async function act(cmd, el) {
  const [a, k = ""] = cmd.split(":");
  if (["panel", "layout", "filter", "settings", "trees"].includes(a) || (a === "branch" && !k))
    return menu(a, k, el);
  closeMenu();

  if (child) {
    if (a === "max") return post("max");
    return relay({ type: "action", cmd });
  }
  const h = current("h"),
    d = current("d"),
    o = current("o");
  switch (a) {
    case "restore":
      return act("preset:default");
    case "add": {
      const path = await request("pick", { lang: locale });
      if (path) await openPath(path);
      return;
    }
    case "lang":
      settings.lang = k;
      setLanguage(k);
      toolbar();
      break;
    case "forget": {
      const [removed] = repos.splice(+k, 1);
      if (removed === repo) {
        ++opening;
        treeView = null;
        treePaths = [];
        repo = branch = null;
        view = {};
        pin = {};
        scrolls = {};
        filter = query = openError = "";
        importing = false;
        $("#search").value = "";
        syncSearchBar();
        for (const key of layout.floating) post("dismiss", { key });
        windowsReady = false;
      }
      navigation = [];
      cursor = -1;
      if (!repo && repos.length) {
        save();
        return openPath(repos[0].path);
      }
      break;
    }
    case "clearSearch":
      query = "";
      $("#search").value = "";
      syncSearchBar();
      closeMenu();
      break;
    case "toggleRemotes":
      if (repo) {
        const remotes = repo.branches.filter((b) => b.reference.startsWith("refs/remotes/"));
        const cur =
          repo.showRemotes ?? (remotes.length <= 6 || branch?.reference?.startsWith("refs/remotes/"));
        repo.showRemotes = !cur;
      }
      render();
      return;
    case "repo":
      if (repos[k] === repo) repo.collapsed = !repo.collapsed;
      else return openPath(repos[k].path);
      break;
    case "tree":
      return openPath(repo.trees[k].path);
    case "branch":
      return openPath(repo.path, repo.branches[k].reference, null, false, true, true);
    case "refresh":
      return openPath(repo.path, branch.reference, view.d?.commit?.id, !view.d?.commit);
    case "back":
    case "forward": {
      const pos = cursor + (a === "back" ? -1 : 1);
      const entry = navigation[pos];
      if (entry) {
        cursor = pos;
        return openPath(entry.path, entry.ref, entry.id, entry.working, false, true);
      }
      return;
    }
    case "working":
      showPanel(layout, "d");
      return selectCommit(view.h, null);
    case "commit":
      if (h.commits[k]) {
        showPanel(layout, "d");
        return selectCommit(h, h.commits[k]);
      }
      return;
    case "more":
      if (!h.loading) return loadMore(h);
      return;
    case "hit":
      showPanel(layout, "d");
      if (!d.files[k].open) await toggleFile(d, k);
      render();
      focusFile(+k);
      break;
    case "foldAll":
      return toggleAll(d);
    case "file":
      return toggleFile(d, k);
    case "introduction":
      return introduction(d, +k);
    case "openOrigin":
      return openIntroduction(d, +k);
    case "image":
      if (showingImage(d.files[k])) return;
      d.files[k].deferred = 0;
      d.files[k].source = d.files[k].annotate = false;
      updateDetails(d, k);
      return isDrawable(d.files[k].path) ? loadInfo(d, k) : loadImage(d, k);
    case "blame":
      if (!canBlame(d.files[k])) return notify(t("Blame unavailable"), true);
      d.files[k].deferred = 0;
      if (!d.files[k].open) await toggleFile(d, +k);
      return blame(d, +k);
    case "nextBlame":
      return blame(d, +k, true);
    case "choose":
      return chooseFile();
    case "inspect":
      return inspectFile(+k);
    case "origin":
      return origin(d, k);
    case "paired":
    case "unified":
      return setDiffMode(d, +k, a === "paired");
    case "copy": {
      const text = d?.commit?.id;
      if (!text) return;
      const box = document.createElement("textarea");
      box.value = text;
      document.body.append(box);
      box.select();
      const ok = document.execCommand("copy");
      box.remove();
      notify(ok ? t("Hash copied") : text);
      return;
    }
    case "op": {
      if (!o?.rows[k] || o.selected === +k) return;
      o.selected = +k;
      const charts = $(".charts");
      if (charts) {
        $(".events .selected")?.classList.remove("selected");
        $('[data-act="op:' + k + '"]')?.classList.add("selected");
        charts.innerHTML = comparison(o);
        return;
      }
      break;
    }
    case "filterBy":
      filter = k;
      break;
    case "pin":
      if (pin[k]) {
        delete pin[k];
        scrolls[k] = {};
        notify(t("Unpinned"));
      } else if (view[k]) {
        pin[k] = view[k];
        notify(t("Pinned"));
      }
      break;
    case "max":
      layout.max = layout.max === k ? null : k;
      break;
    case "show":
      if (layout.hidden.includes(k)) {
        showPanel(layout, k);
        break;
      }
      return act("hide:" + k);
    case "hide":
      layout.max = null;
      layout.hidden.push(k);
      layout.floating = layout.floating.filter((i) => i !== k);
      post("dismiss", { key: k });
      break;
    case "tab":
      showPanel(layout, k);
      break;
    case "float":
      layout.max = null;
      if (!layout.floating.includes(k)) layout.floating.push(k);
      post("float", { key: k });
      break;
    case "dock":
      post("dismiss", { key: k });
      dock(layout, k);
      break;
    case "store":
      settings.custom = structuredClone(layout);
      notify(t("Layout saved"));
      break;
    case "preset": {
      const next = k === "custom" ? structuredClone(settings.custom) : preset(k);
      for (const i of layout.floating) if (!next.floating.includes(i)) post("dismiss", { key: i });
      layout = next;
      for (const i of layout.floating) post("float", { key: i });
      if (k === "default") {
        settings.closed = false;
        settings.width = null;
        appearance(settings);
      }
      break;
    }
    case "sidebar":
      settings.closed = !settings.closed;
      appearance(settings);
      break;
    case "rememberReview":
      settings.rememberReview = settings.rememberReview === false;
      delete settings.review;
      break;
    case "theme":
    case "opaque":
    case "compact":
      if (a === "theme") settings.theme = settings.theme === "dark" ? "light" : "dark";
      else settings[a] = !settings[a];
      appearance(settings);
      break;
  }
  render();
  save();
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!suppress && el) act(el.dataset.act, el);
});
document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const entry = e.target.closest("#nav .repo");
  if (entry) {
    const index = entry.dataset.act.split(":")[1];
    popup("repo" + index, entry, item("forget:" + index, t("Remove from workspace"), "folder-minus"));
    return;
  }
  const file = e.target.closest(".file")?.querySelector(".filebtn");
  if (file) {
    const i = file.dataset.act.split(":")[1];
    const noBlame = file.closest(".file").classList.contains("no-blame");
    const anchor = { getBoundingClientRect: () => ({ right: e.clientX + 105, bottom: e.clientY }) };
    popup(
      "file" + i,
      anchor,
      item("introduction:" + i, t("Find introduction"), "history") +
        (noBlame
          ? ""
          : item(
              "blame:" + i,
              file.parentNode.querySelector(".blame-btn.on") ? t("Hide blame") : t("Show blame"),
              "scan-eye",
            )) +
        (!child ? item("choose", t("Browse files"), "file-search") : ""),
    );
    return;
  }
  const cap = e.target.closest(".caption");
  if (cap) menu("panel", cap.closest(".panel").dataset.key, cap);
});
document.addEventListener("keydown", (e) => {
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !$("#menu").hidden) {
    const opts = $$("#options button");
    if (opts.length) {
      e.preventDefault();
      const idx = opts.findIndex((b) => b.classList.contains("active-opt"));
      const next =
        e.key === "ArrowDown"
          ? idx < opts.length - 1
            ? idx + 1
            : 0
          : idx > 0
            ? idx - 1
            : opts.length - 1;
      opts.forEach((b, i) => b.classList.toggle("active-opt", i === next));
      opts[next].scrollIntoView({ block: "nearest" });
      return;
    }
  }
  if (e.key === "Escape") {
    if (menuId) {
      closeMenu();
      return;
    }
    if (!child) {
      if (query) {
        query = "";
        $("#search").value = "";
        syncSearchBar();
        render();
      } else if (layout.max) act("max:" + layout.max);
      $("#search").blur();
    }
  }
  if (e.ctrlKey || e.metaKey) {
    if (e.shiftKey && e.code === "KeyL" && !e.repeat) {
      e.preventDefault();
      act("restore");
      return;
    }
    if (child) return;
    const action = { k: "search", g: "choose", b: "sidebar", o: "add", r: "refresh" }[
      e.key.toLowerCase()
    ];
    if (action) {
      e.preventDefault();
      if (!repo && ["search", "choose", "refresh"].includes(action)) return;
      if (action === "search") $("#search").focus();
      else act(action);
    }
  }
  if (e.key === "Enter" && ["search", "choose"].includes(menuId))
    ($("#options button.active-opt") || $("#options button"))?.click();
});
window.onresize = () => {
  if (!child) sidebarWidth(settings);
  closeMenu();
};
async function init(config, start) {
  settings = config || {};
  const review = settings.rememberReview !== false ? settings.review : null;
  delete settings.review;
  setLanguage(settings.lang);
  if (valid(settings.layout)) layout = settings.layout;
  if (!valid(settings.custom)) delete settings.custom;
  const realPath = (p) => typeof p === "string" && !!p;
  if (!realPath(settings.path)) {
    delete settings.path;
    delete settings.selected;
    delete settings.branch;
    delete settings.working;
  }
  repos = (settings.paths || [])
    .filter(realPath)
    .map((path) => ({ name: path.split(/[\\/]/).pop(), path }));
  appearance(settings);
  toolbar();
  $("#sideGrip").onpointerdown = (e) =>
    track(
      e,
      (ev) => {
        settings.width = Math.max(174, Math.min(innerWidth * 0.4, ev.clientX));
        sidebarWidth(settings);
      },
      save,
    );
  render();
  const initial = start || settings.path || repos[0]?.path;
  const same = !start || (review && sameWorkspace(start, settings.path));
  if (initial)
    await openPath(
      initial,
      same ? settings.branch : null,
      same ? settings.selected : null,
      same && settings.working,
      true,
      false,
      same ? review : null,
    );
  else save();
}
window.receive = (m) => {
  if (m.error && m.type !== "result") {
    savedConfig = undefined;
    notify(m.error, true);
  }
  switch (m.type) {
    case "closing":
      if (child) return relay({ type: "finishReview", anchor: reviewAnchor() });
      return finishReview(reviewAnchor());
    case "finishReview":
      if (!child) finishReview(m.anchor);
      return;
    case "dragEnter":
      $("#dropZone").hidden = false;
      return;
    case "dragLeave":
      $("#dropZone").hidden = true;
      return;
    case "folders":
      $("#dropZone").hidden = true;
      return importFolders(m.paths);
    case "init":
      return init(m.config, m.start);
    case "paths":
      pending.get(m.seq)?.progress?.(m.paths);
      return;
    case "result": {
      const p = pending.get(m.seq);
      pending.delete(m.seq);
      if (m.error) p?.reject(new Error(m.error));
      else p?.resolve(m.value);
      return;
    }
    case "dock":
      return act("dock:" + m.key);
    case "ready":
      return paint(m.key);
    case "action":
      return act(m.cmd);
    case "previews":
      if (!child && layout.floating.includes("d")) queuePreviews(m.updates);
      return;
    case "fileRow": {
      if (frame !== "d") return;
      const row = $('.file-entry[data-index="' + m.index + '"]');
      if (row) {
        row.innerHTML = m.html;
        restore(row);
        syncFoldButton(m.expand);
      }
      return;
    }
    case "scroll":
      scrolls[m.key] = m.pos;
      break;
    case "drag":
      preview(
        m.key,
        m.x - screenX - Math.max(0, (outerWidth - innerWidth) / 2),
        m.y - screenY - Math.max(0, outerHeight - innerHeight - (outerWidth - innerWidth) / 2),
      );
      if (m.end) drop(m.key, false);
      break;
    case "cancel":
      dest = null;
      $("#preview").hidden = true;
      break;
    case "paint":
      resetPreviews();
      settings = m.settings;
      setLanguage(settings.lang);
      post("title", { title: panels[frame] + " — GitScope" });
      settings.locked = m.locked;
      filter = m.filter;
      appearance(settings);
      scrolls[frame] = m.pos;
      $("main").innerHTML = m.html;
      restore();
      break;
  }
};
if (child) appearance({});
post("ready");
