function highlight(s) {
  // Avoid tokenizing minified lines. Escape repository text on both paths.
  if (s.length > 8192) return esc(s);
  return s.replace(
    /(\/\/.*$|(?<=^|\s)#(?:\s.*$|!.*$|$))|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(fun|if|else|return|let|val|var|fn|const|class|import|use|pub|new|def|function|true|false|null|None|Some|Ok|Err|async|await|struct|enum|trait|export|from|impl|for|while|match|in)\b|\b([a-zA-Z_]\w*)(?=\()|\b(\d+(?:\.\d+)?)\b|([&<>"])/g,
    (m, cmt, str, kw, fn, num, ch) =>
      ch
        ? esc(ch)
        : '<span class="' +
          (cmt ? "cmt" : str ? "str" : kw ? "kw" : fn ? "fn" : "num") +
          '">' +
          esc(m) +
          "</span>",
  );
}
async function blame(d, i, more = false) {
  const f = d.files[i];
  if (!f || f.binary || f.blameBusy) return;
  if (!more) f.annotate = !f.annotate;
  if (!f.annotate) {
    updateDetails(d, i);
    if (f.patch === undefined) return loadPatch(d, i);
    return;
  }
  if (f.blame && !more) {
    updateDetails(d, i);
    return;
  }
  f.blameBusy = true;
  f.blameError = null;
  updateDetails(d, i);
  try {
    const res = await request("blame", {
      path: d.repo.path,
      id: d.commit?.id,
      file: f.path,
      kind: f.kind,
      skip: f.blame?.rows.length || 0,
    });
    if (more) res.rows = [...f.blame.rows, ...res.rows];
    f.blame = res;
  } catch (e) {
    f.blameError = e.message;
  }
  f.blameBusy = false;
  updateDetails(d, i);
}
function blameHTML(f, i) {
  if (f.blameError) return empty(messageFor(f.blameError));
  const b = f.blame;
  if (!b) return empty(t("Loading…"));
  if (!b.rows.length) return empty(t("Empty file"));
  return (
    (b.previous ? empty(t("Previous version of deleted file")) : "") +
    '<div class="patch" data-scroll="blame' +
    i +
    '"><div class="code">' +
    rowBlocks(
      b.rows.map((r, j) => {
        const date =
          r.date || (r.id && r.time ? new Date(r.time * 1000).toLocaleDateString("sv-SE") : "");
        const ref =
          "<span>" +
          esc(r.id.slice(0, 7) || t("Local")) +
          "</span>" +
          cut(r.id ? r.author : t("Uncommitted")) +
          "<time>" +
          esc(date) +
          "</time>";
        return (
          '<div class="annotation">' +
          (r.id
            ? btn("origin:" + i + "," + j, ref, r.title + "  " + r.id, "attr")
            : '<div class="attr">' + ref + "</div>") +
          "<span>" +
          r.line +
          "</span><code>" +
          highlight(r.code) +
          "</code></div>"
        );
      }),
    ) +
    "</div></div>" +
    (b.more ? btn("nextBlame:" + i, f.blameBusy ? t("Loading…") : t("Load more"), "", "load") : "")
  );
}
let treePaths = [],
  treeView;
async function chooseFile() {
  const d = current("d");
  if (!d?.commit) return notify(t("Select a commit"), true);
  treeView = d;
  try {
    const paths = d.treePaths ?? (await request("tree", { path: d.repo.path, id: d.commit.id }));
    if (treeView !== d || current("d") !== d) return;
    treePaths = d.treePaths = paths;
  } catch (e) {
    return notify(messageFor(e), true);
  }
  const anchor = $('[data-act="choose"]')?.offsetParent ? $('[data-act="choose"]') : $("#bar label");
  popup(
    "choose",
    anchor,
    '<input id="filename" placeholder="' + t("Search files") + '"><div id="matches"></div>',
  );
  const input = $("#filename");
  input.oninput = () => {
    const q = input.value.toLowerCase();
    const results = [];
    for (let i = 0; i < treePaths.length && results.length < 80; i++) {
      if (treePaths[i].toLowerCase().includes(q))
        results.push(item("inspect:" + i, treePaths[i], "file"));
    }
    $("#matches").innerHTML = results.join("") || empty(t("No matching files"));
  };
  input.oninput();
  input.focus();
}
function snapshotFile(path) {
  return {
    path,
    kind: "commit",
    extra: true,
    open: true,
    binary: /\.(ts|bin|so|dll|dat|class|dex)$/i.test(path),
  };
}
async function inspectFile(i) {
  const d = treeView,
    path = treePaths[i];
  if (!d || d !== current("d")) return;
  let at = d.files.findIndex((f) => f.path === path);
  if (at < 0) {
    at = d.files.length;
    d.files.push(snapshotFile(path));
  }
  const f = d.files[at];
  f.open = true;
  f.deferred = 0;
  f.annotate = false;
  showPanel(layout, "d");
  if (isDrawable(path)) f.source = false;
  if (wantsInfo(f)) {
    updateDetails(d);
    await loadInfo(d, at);
  } else if (isAsset(path)) {
    f.source = false;
    updateDetails(d);
    await loadImage(d, at);
  } else {
    await blame(d, at);
  }
  focusFile(at);
  save();
}
async function origin(d, k) {
  const [i, j] = k.split(","),
    r = d.files[i].blame.rows[j];
  if (pin.d) return notify(t("Unpin Changes first"), true);
  const h = view.h;
  const c = h.commits.find((c) => c.id === r.id) || {
    ...r,
    date: r.date || new Date(r.time * 1000).toISOString(),
    parents: [],
  };
  return selectCommit(h, c);
}

// A paired row contains both cells. Keep them together when skipping offscreen blocks.
function rowBlocks(rows) {
  if (rows.length < 160) return rows.join("");
  const blocks = [];
  for (let i = 0; i < rows.length; i += 80) {
    const part = rows.slice(i, i + 80);
    blocks.push(
      '<div class="line-block" style="--rows:' + part.length + '">' + part.join("") + "</div>",
    );
  }
  return blocks.join("");
}
function setDiffMode(d, index, paired) {
  const file = d.files[index];
  const changed = !!settings.side !== paired;
  if (!changed && !file.annotate && !showingImage(file)) return;
  const deferred = file.deferred;
  file.deferred = 0;
  file.annotate = false;
  file.source = true;
  settings.side = paired;
  // The mode is shared by open text diffs. Leave images and annotations mounted.
  if (layout.floating.includes("d")) updateDetails(d);
  else if (changed) {
    d.files.forEach((f, i) => {
      if (f.open && !f.deferred && !f.annotate && !f.binary && !showingImage(f)) updateDetails(d, i);
    });
  } else updateDetails(d, index);
  save();
  if (deferred || isSvg(file.path) || isDrawable(file.path)) return loadPatch(d, index);
}

function diffHTML(f, i) {
  if (f.annotate) return blameHTML(f, i);
  if (wantsInfo(f)) return infoHTML(f, i);
  if (showingImage(f)) return imageHTML(f, i);
  if (f.error) return empty(messageFor(f.error));
  if (f.patch === undefined) return empty(t("Loading…"));
  let a,
    b,
    lines = [],
    del = [],
    add = [];
  const side = settings.side;
  const cell = (n, sign, s, cls) =>
    '<div class="line ' +
    cls +
    '"><span>' +
    n +
    "</span><i>" +
    sign +
    "</i><code>" +
    highlight(s) +
    "</code></div>";
  const flush = () => {
    for (let j = 0; j < Math.max(del.length, add.length); j++)
      lines.push((del[j] || "<div></div>") + (add[j] || "<div></div>"));
    del = [];
    add = [];
  };
  for (let l of f.patch.split(/\r?\n/)) {
    if (l === "… Preview limited to 2 MB") {
      flush();
      lines.push('<div class="hunk">' + t("Preview limited to 2 MB") + "</div>");
      break;
    }
    const m = l.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
    if (m) {
      flush();
      a = +m[1];
      b = +m[2];
      lines.push('<div class="hunk">' + highlight(l) + "</div>");
      continue;
    }
    if (a === undefined || !l) continue;
    const sign = l[0],
      s = l.slice(1),
      minus = sign === "-",
      plus = sign === "+",
      old = plus ? "" : a++,
      now = minus ? "" : b++;
    if (!side)
      lines.push(
        '<div class="line ' +
          (minus ? "removed" : plus ? "added" : "") +
          '"><span>' +
          old +
          "</span><span>" +
          now +
          "</span><i>" +
          sign +
          "</i><code>" +
          highlight(s) +
          "</code></div>",
      );
    else if (minus) del.push(cell(old, sign, s, "removed"));
    else if (plus) add.push(cell(now, sign, s, "added"));
    else {
      flush();
      lines.push(cell(old, "", s, "") + cell(now, "", s, ""));
    }
    if (lines.length + del.length + add.length > 5000) {
      flush();
      lines.push('<div class="hunk">' + t("First 5,000 lines") + "</div>");
      break;
    }
  }
  flush();
  return lines.length
    ? '<div class="patch" data-scroll="patch' +
        i +
        '"><div class="code ' +
        (side ? "paired" : "") +
        '">' +
        rowBlocks(lines) +
        "</div></div>"
    : empty(t("No text changes"));
}
const stats = (a, b) => '<span class="stats"><span>+' + a + "</span><span>−" + b + "</span></span>";
// Preserve selections and requests that started before Git finished counting.
function mergeFileStats(rows, files) {
  const byPath = new Map(rows.map((f) => [f.path, f]));
  for (const [i, file] of files.entries()) {
    const row = byPath.get(file.path);
    if (!row) continue;
    byPath.delete(file.path);
    files[i] = Object.assign(row, file, { pending: false, extra: false });
  }
  for (const f of byPath.values()) if (f.extra) files.push(f);
  return files;
}
function canExpand(d) {
  return d.files.some((f) => !f.extra && !f.open);
}
function foldLabel(expand) {
  return expand ? t("Expand all") : t("Collapse all");
}
function foldButton(expand) {
  const label = foldLabel(expand);
  return btn(
    "foldAll",
    icon(expand ? "expand-all" : "collapse-all", 15) + "<span>" + label + "</span>",
    label,
    "fold-all",
  );
}

// Each lazy preview gets a unique ticket so stale requests from a floating
// window cannot open the same row number in a different commit.
let nextPreview = 0;
function setFilesOpen(d, open, start = 0) {
  for (let i = start; i < d.files.length; i++) {
    const f = d.files[i];
    if (f.extra || !!f.open === open) continue;
    f.open = open;
    f.deferred = open ? ++nextPreview : 0;
  }
}
function toggleAll(d) {
  if (!d) return;
  const expand = canExpand(d);
  if (d.loading) d.expandIncoming = expand;
  setFilesOpen(d, expand);
  if (expand && expandMountedFiles(d)) return;
  updateDetails(d);
}
function commitMessage(body) {
  if (!body) return "";
  const label = t("Commit message");
  const preview = body.slice(0, 300).split("\n", 1)[0];
  const open = scrolls.d?.messageOpen ? " open" : "";
  return (
    `<details class="commit-message"${open}>` +
    `<summary aria-label="${label}" title="${label}">` +
    icon("chevron-right", 14) +
    `<span class="cut">${esc(preview)}${preview.length < body.length ? "…" : ""}</span></summary>` +
    `<div>${esc(body)}</div></details>`
  );
}
function detailsHTML(d) {
  const c = d.commit,
    files = d.files;
  const meta = c
    ? cut(c.author) +
      "<span>" +
      c.id.slice(0, 7) +
      "</span>" +
      ib("copy", "copy", t("Copy hash"), 14) +
      localTime(c.date)
    : cut(d.repo.current || "HEAD") + "<span>" + t("Working tree") + "</span>";
  const totals =
    !d.loading && files.some((f) => !f.extra && !f.binary)
      ? stats(...["plus", "minus"].map((k) => files.reduce((s, f) => s + (f[k] || 0), 0)))
      : "";
  return (
    '<div class="details scroller" data-scroll="diff"><div class="byline meta">' +
    meta +
    "</div>" +
    commitMessage(d.body) +
    '<div class="summary">' +
    t("Changed files") +
    "<small>" +
    (d.loading ? "…" : files.filter((f) => !f.extra).length) +
    "</small>" +
    (files.some((f) => !f.extra) ? foldButton(canExpand(d)) : "") +
    totals +
    "</div>" +
    (files.length
      ? '<div class="files">' + chunkedList("d", Array.from(files.keys())) + "</div>"
      : empty(
          (d.error && messageFor(d.error)) ||
            (d.loading ? t("Loading…") : c ? t("No changes") : t("No local changes")),
        )) +
    "</div>"
  );
}

function canBlame(f) {
  return !f.binary && !isMetadata(f) && (!isAsset(f.path) || isSvg(f.path));
}
function fileHTML(f, i) {
  const header = fileHeader(f, i) + introductionHTML(f, i);
  if (!f.open) return header;
  if (f.deferred)
    return header + '<div class="empty" data-preview="' + f.deferred + '">' + t("Loading…") + "</div>";
  return header + diffHTML(f, i);
}

function statusLabel(f) {
  if (f.extra) return "";
  switch (f.status) {
    case "N":
      return t("New");
    case "M":
      return t("Modified");
    case "D":
      return t("Deleted");
    case "T":
      return t("Type changed");
    case "U":
      return t("Unmerged");
    default:
      return "";
  }
}
function fileMark(f) {
  const label = statusLabel(f);
  if (!label) return icon(isImage(f.path) || isDrawable(f.path) ? "image" : "file", 15);
  return (
    '<span class="file-status" data-status="' +
    f.status +
    '" title="' +
    esc(label) +
    '">' +
    f.status +
    "</span>"
  );
}
function fileTitle(f) {
  const label = statusLabel(f);
  return label ? label + "  " + f.path : f.path;
}

function fileHeader(f, i) {
  const image = isImage(f.path) || isDrawable(f.path);
  const preview = showingImage(f);
  const text = canBlame(f);
  const chip = {
    staged: [t("Staged"), "chip-staged"],
    local: [t("Unstaged"), "chip-local"],
    new: [t("Untracked"), "chip-new"],
  }[f.kind];
  return (
    '<div class="file ' +
    (text ? "" : "no-blame ") +
    (f.open ? "opened" : "") +
    '">' +
    btn(
      "file:" + i,
      icon(f.open ? "chevron-down" : "chevron-right", 14) +
        fileMark(f) +
        cut(f.path) +
        (chip ? '<small class="' + chip[1] + '">' + chip[0] + "</small>" : "") +
        (f.extra
          ? '<small class="chip-extra">' + t("Unchanged") + "</small>"
          : f.pending || f.binary || (isImage(f.path) && !isSvg(f.path))
            ? ""
            : stats(f.plus, f.minus)),
      fileTitle(f),
      "filebtn",
    ) +
    ib("introduction:" + i, "history", t("Find introduction"), 14) +
    (f.open && text
      ? '<div class="mode">' +
        (image ? btn("image:" + i, icon("image", 14), t("Preview"), preview ? "on" : "") : "") +
        (!f.extra
          ? btn(
              "unified:" + i,
              icon("align-left", 14),
              t("Unified"),
              settings.side || f.annotate || preview ? "" : "on",
            ) +
            btn(
              "paired:" + i,
              icon("columns-2", 14),
              t("Side by side"),
              settings.side && !f.annotate && !preview ? "on" : "",
            )
          : "") +
        btn(
          "blame:" + i,
          icon("scan-eye", 14) + "<span>" + t("Blame") + "</span>",
          f.annotate ? t("Hide blame") : t("Show blame"),
          "blame-btn" + (f.annotate ? " on" : ""),
        ) +
        "</div>"
      : "") +
    "</div>"
  );
}
