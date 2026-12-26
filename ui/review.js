function sameWorkspace(a, b) {
  const normalize = (p) =>
    String(p || "")
      .replaceAll("\\", "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  return normalize(a) === normalize(b);
}

const reviewLines = ".line,.annotation,.hunk";

function reviewAnchor() {
  const pane = $(".details");
  if (!pane || !pane.clientHeight) return null;
  const box = pane.getBoundingClientRect();
  const summary = pane.querySelector(".summary").getBoundingClientRect();
  const message = pane.querySelector(".commit-message[open]");
  if (message && message.getBoundingClientRect().bottom > box.top) {
    return { message: true, top: pane.scrollTop };
  }
  const y = Math.max(box.top, summary.bottom) + 5;
  const hit = document.elementFromPoint(box.left + 42, y);
  const row = hit?.closest(".file-entry");
  if (!row) return null;
  const line = hit.closest(reviewLines);
  const patch = row.querySelector(".patch");
  return {
    index: +row.dataset.index,
    top: box.top - row.getBoundingClientRect().top,
    left: patch?.scrollLeft || 0,
    line: line ? Array.prototype.indexOf.call(row.querySelectorAll(reviewLines), line) : -1,
    offset: line ? line.getBoundingClientRect().top - box.top : 0,
  };
}

const reviewKey = (f) => f.kind + "/" + f.path;

function finishReview(anchor) {
  const data = workspaceConfig();
  const d = current("d");
  if (settings.rememberReview !== false && d?.pendingReview) {
    data.review = d.pendingReview;
  } else if (settings.rememberReview !== false && d && !d.loading && (d.files.length || d.body)) {
    anchor ??= d.lastAnchor;
    const f = d.files[anchor?.index];
    data.path = d.repo.path;
    data.branch = d.reference;
    data.selected = d.commit?.id || "";
    data.working = !d.commit;
    const all = !!d.commit && !canExpand(d);
    data.review = {
      history: scrolls.h?.history?.[1] || 0,
      messageOpen: !!scrolls.d?.messageOpen,
      messageTop: anchor?.message ? anchor.top : 0,
      all,
      opened: all ? [] : d.files.filter((file) => file.open && !file.extra).map(reviewKey),
      anchor: f
        ? {
            ...anchor,
            path: f.path,
            kind: f.kind,
            extra: !!f.extra,
            source: !!f.source,
            blame: !!f.annotate,
            open: !!f.open,
          }
        : null,
    };
  }
  post("finish", { data });
}

async function resumeReview(d, review) {
  const a = review.anchor;
  if (!Array.isArray(review.opened)) return false;
  let index = a ? d.files.findIndex((f) => f.path === a.path && f.kind === a.kind) : -1;
  if (index < 0 && a?.extra && d.commit) {
    const paths = await request("tree", { path: d.repo.path, id: d.commit.id });
    if (current("d") !== d) return true;
    if (paths.includes(a.path)) {
      index = d.files.length;
      d.files.push(snapshotFile(a.path));
    }
  }
  if (a && index < 0) return false;
  if (d.body && review.messageOpen) {
    scrolls.d = { messageOpen: true, diff: [0, review.messageTop || 0] };
  }
  const expanded = new Set(review.opened);
  for (const f of d.files) {
    if (!f.extra && (review.all || expanded.has(reviewKey(f)))) {
      f.open = true;
      f.deferred = ++nextPreview;
    }
  }
  if (index >= 0) {
    const f = d.files[index];
    f.source = !!a.source;
    f.open = !!a.open;
    f.deferred = 0;
    d.resuming = true;
    try {
      if (f.open && a.blame && canBlame(f)) {
        await blame(d, index);
        while (current("d") === d && f.blame?.more && !f.blameError && f.blame.rows.length <= a.line) {
          const count = f.blame.rows.length;
          await blame(d, index, true);
          if (f.blame.rows.length === count) break;
        }
      } else if (f.open) await loadFile(d, index);
    } finally {
      d.resuming = false;
    }
    if (d !== current("d")) return true;
    scrolls.d.review = { ...a, index };
    d.lastAnchor = scrolls.d.review;
  }
  previous.delete("d");
  render();
  return true;
}

function positionReview(pane) {
  const a = scrolls.d.review;
  delete scrolls.d.review;
  if (a.message) {
    pane.scrollTop = a.top;
    return;
  }
  const selector = '.file-entry[data-index="' + a.index + '"]';
  if (!pane.querySelector(selector) && !child) focusFile(a.index);
  const row = pane.querySelector(selector);
  if (!row) return;
  const top = pane.getBoundingClientRect().top;
  const position = () => pane.scrollTop + row.getBoundingClientRect().top - top;
  pane.scrollTop = position() + Math.min(a.top, row.offsetHeight - 1);
  const line = a.line >= 0 && row.querySelectorAll(reviewLines)[a.line];
  if (line) pane.scrollTop += line.getBoundingClientRect().top - top - a.offset;
  const patch = row.querySelector(".patch");
  if (patch && a.left > 0) {
    const align = () => {
      if (!patch.isConnected) return;
      patch.scrollLeft = a.left;
      rememberScroll(patch);
    };
    align();
    if (Math.abs(patch.scrollLeft - a.left) > 1) requestAnimationFrame(() => requestAnimationFrame(align));
  }
  rememberScroll(pane);
  if (child) relay({ type: "scroll", key: frame, pos: scrolls.d });
}
