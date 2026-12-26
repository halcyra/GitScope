// Keep real heights for the scroll bar, but defer DOM and SVG construction until
// a chunk approaches the viewport. Reserve space for pending previews.
const blockSize = 32;
function listRows(key, indices) {
  const v = current(key);
  if (key === "h") return indices.map((i) => commitRow(v, i)).join("");
  return indices
    .map((i) => '<div class="file-entry" data-index="' + i + '">' + fileHTML(v.files[i], i) + "</div>")
    .join("");
}
function chunkedList(key, indices) {
  if (indices.length <= 80 || layout.floating.includes(key)) return listRows(key, indices);
  const v = current(key);
  const rows = [];
  for (let start = 0; start < indices.length; start += blockSize) {
    const block = indices.slice(start, start + blockSize);
    const mounted =
      !start ||
      block.some((i) =>
        key === "h"
          ? v.commits[i].id === v.selected
          : (v.files[i].open && !v.files[i].deferred) || v.files[i].originOpen,
      );
    const waiting = key === "d" && !mounted ? block.filter((i) => v.files[i].deferred).length : 0;
    rows.push(
      mounted
        ? listRows(key, block)
        : '<div data-chunk="' +
            key +
            '" data-items="' +
            block.join(",") +
            '" style="--count:' +
            block.length +
            (waiting ? ";--waiting:" + waiting : "") +
            '"></div>',
    );
  }
  return rows.join("");
}
let rowObserver;
function mountChunk(el) {
  if (!el.isConnected) return;
  rowObserver?.unobserve(el);
  const template = document.createElement("template");
  template.innerHTML = listRows(el.dataset.chunk, el.dataset.items.split(",").map(Number));
  const rows = el.dataset.chunk === "d" ? Array.from(template.content.children) : [];
  el.replaceWith(template.content);
  for (const row of rows) watchPreviews(row);
}

// Expand every row immediately but fetch only previews near the viewport.
// The main window owns the concurrency limit, including detached panels.
let previewObserver,
  activePreviews = 0;
const waitingPreviews = new Map();
function watchPreviews(root) {
  const placeholders = root.querySelectorAll("[data-preview]");
  if (!placeholders.length) return;
  previewObserver ??= new IntersectionObserver(
    (entries) => {
      const updates = [];
      for (const { target, isIntersecting } of entries) {
        const row = target.closest(".file-entry");
        if (!row || !target.isConnected) continue;
        updates.push([+target.dataset.preview, +row.dataset.index, isIntersecting]);
      }
      if (child) relay({ type: "previews", updates });
      else queuePreviews(updates);
    },
    { root: $(".details"), rootMargin: "480px 0px" },
  );
  for (const el of placeholders) previewObserver.observe(el);
}
function queuePreviews(updates) {
  for (const [ticket, index, visible] of updates) {
    if (visible) waitingPreviews.set(ticket, index);
    else waitingPreviews.delete(ticket);
  }
  drainPreviews();
}
function drainPreviews() {
  const d = current("d");
  for (const [ticket, index] of waitingPreviews) {
    if (activePreviews >= 3) break;
    waitingPreviews.delete(ticket);
    const f = d?.files[index];
    if (!f?.open || f.deferred !== ticket) continue;
    f.deferred = 0;
    activePreviews++;
    updateDetails(d, index);
    Promise.resolve(loadFile(d, index)).finally(() => {
      activePreviews--;
      drainPreviews();
    });
  }
}
function resetPreviews() {
  previewObserver?.disconnect();
  previewObserver = null;
  waitingPreviews.clear();
}
function watchChunks() {
  rowObserver?.disconnect();
  const chunks = $$("[data-chunk]");
  if (!chunks.length) return;
  rowObserver ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) mountChunk(e.target);
    },
    { rootMargin: "450px 0px" },
  );
  for (const el of chunks) rowObserver.observe(el);
}
function panel(n) {
  const k = n.active,
    v = current(k),
    single = n.tabs.length === 1;
  const title = single && k === "d" && v ? v.commit?.title || t("Working changes") : panels[k];
  const content = !v
    ? empty(t("Loading…"))
    : { h: historyHTML, d: detailsHTML, o: operationsHTML }[k](v);
  const tabs = single
    ? '<div class="title" data-drag="' + k + '">' + cut(title) + "</div>"
    : n.tabs
        .map(
          (i) =>
            '<button data-drag="' +
            i +
            '" data-act="tab:' +
            i +
            '" class="tab ' +
            (k === i ? "active" : "") +
            '">' +
            panels[i] +
            "</button>",
        )
        .join("");
  const detached = layout.floating.includes(k);
  return (
    '<section data-key="' +
    k +
    '" class="panel ' +
    (single ? "single" : "multi") +
    '"><div class="caption" data-drag="' +
    k +
    '">' +
    tabs +
    '<div class="grow"></div><div class="actions">' +
    (k === "h" ? ib("filter", "list-filter", t("Filter commits"), 16) : "") +
    (pin[k] ? ib("pin:" + k, "pin-off", t("Unpin"), 16) : "") +
    (layout.max === k ? ib("max:" + k, "minimize-2", t("Restore"), 16) : "") +
    (detached ? ib("dock:" + k, "corner-down-left", t("Dock"), 16) : "") +
    ib("panel:" + k, "ellipsis", t("Panel options"), 16) +
    "</div></div>" +
    (k === "d" && !single
      ? '<div class="subtitle">' + cut(v?.commit?.title || t("Working changes")) + "</div>"
      : "") +
    content +
    "</section>"
  );
}
function tree(n) {
  if (!n)
    return (
      '<div class="empty blank">' + btn("layout", icon("layout-dashboard") + t("Show panels")) + "</div>"
    );
  if (n.tabs) return '<div data-key="' + n.active + '"></div>';
  return (
    '<div class="split ' +
    n.source.axis +
    '" >' +
    tree(n.a) +
    '<div class="grip"></div>' +
    tree(n.b) +
    "</div>"
  );
}
function rememberScroll(el) {
  const k = el.closest(".panel")?.dataset.key;
  if (!k || !el.dataset.scroll) return;
  (scrolls[k] ??= {})[el.dataset.scroll] = [el.scrollLeft, el.scrollTop];
}
function restore(root = document) {
  watchPreviews(root);
  if (activeFonts.size || root.querySelector(".font-preview")) syncFonts();
  root.querySelectorAll("[data-scroll]").forEach((el) => {
    const pos = scrolls[el.closest(".panel").dataset.key]?.[el.dataset.scroll];
    if (pos) {
      el.scrollLeft = pos[0];
      el.scrollTop = pos[1];
    }
  });
  const details = root.querySelector(".details");
  if (details && scrolls.d?.review) positionReview(details);
}
document.addEventListener(
  "toggle",
  (e) => {
    if (!e.target.matches("details.commit-message") || !e.target.isConnected) return;
    const pos = (scrolls.d ??= {});
    if (pos.messageOpen === e.target.open) return;
    pos.messageOpen = e.target.open;
    if (child) relay({ type: "scroll", key: frame, pos });
  },
  true,
);
document.addEventListener(
  "scroll",
  (e) => {
    if (!e.target.dataset?.scroll) return;
    rememberScroll(e.target);
    if (child) relay({ type: "scroll", key: frame, pos: scrolls[frame] });
  },
  true,
);
// Retain at most one folded text diff per live selection. The weak key lets the
// whole subtree go when the selection is discarded, independently of Git caches.
const foldedDiff = new WeakMap();
function renderFile(row, d, index) {
  const file = d.files[index];
  if (file.patch && !file.deferred && !file.annotate && !showingImage(file)) {
    if (!file.open) {
      const patch = row.querySelector(".patch");
      if (patch?.querySelector(".line-block")) {
        foldedDiff.set(d, { file, patch, side: settings.side, locale });
      }
    } else {
      const saved = foldedDiff.get(d);
      if (saved?.file === file) {
        foldedDiff.delete(d);
        if (saved.side === settings.side && saved.locale === locale) {
          row.innerHTML = fileHeader(file, index) + introductionHTML(file, index);
          row.append(saved.patch);
          return;
        }
      }
    }
  }
  row.innerHTML = fileHTML(file, index);
}
function focusFile(index) {
  const chunk = $$('[data-chunk="d"]').find((el) => el.dataset.items.split(",").includes(String(index)));
  if (chunk) mountChunk(chunk);
  $('.file-entry[data-index="' + index + '"]')?.scrollIntoView({ block: "start" });
}
// Keep open media and scrolled diffs mounted when expanding their siblings.
function expandMountedFiles(d) {
  const files = $(".details .files");
  if (!files || previous.get("d")?.[0] !== d) return false;
  for (const chunk of files.querySelectorAll('[data-chunk="d"]')) {
    const count = chunk.dataset.items.split(",").filter((i) => d.files[i].deferred).length;
    chunk.style.setProperty("--waiting", count);
  }
  for (const row of files.querySelectorAll(".file-entry")) {
    const i = +row.dataset.index;
    if (!d.files[i].deferred || row.querySelector("[data-preview]")) continue;
    renderFile(row, d, i);
    watchPreviews(row);
  }
  syncFoldButton(false);
  return true;
}
function syncFoldButton(expand) {
  const button = $(".fold-all");
  if (button && button.title !== foldLabel(expand)) button.outerHTML = foldButton(expand);
}
let detachedFiles;
function updateDetails(d, index) {
  if (d !== current("d") || d.resuming) return;
  // Keep siblings (including decoded images and scrolled diffs) mounted.
  const row = index != null && $('.file-entry[data-index="' + index + '"]');
  if (row && previous.get("d")?.[0] === d) {
    renderFile(row, d, index);
    restore(row);
    syncFoldButton(canExpand(d));
    return;
  }
  if (
    index != null &&
    layout.floating.includes("d") &&
    detachedFiles === d.files &&
    !d.files[index].extra
  ) {
    post("paint", {
      key: "d",
      data: { type: "fileRow", index, html: fileHTML(d.files[index], index), expand: canExpand(d) },
    });
    return;
  }
  d.version = (d.version || 0) + 1;
  render();
}

// Only compare small, stable inputs. Never stringify a patch, a commit list or
// an entire repository to decide whether to update a panel.
const previous = new Map();
function changed(key, inputs) {
  const old = previous.get(key);
  if (old && old.length === inputs.length && inputs.every((value, i) => value === old[i])) return false;
  previous.set(key, inputs);
  return true;
}
function needsPanel(k, detached) {
  const v = current(k);
  const inputs = [v, locale, !!pin[k], v?.error, v?.loading];
  if (detached) inputs.push(settings.theme, settings.compact, settings.opaque);
  if (k === "h") inputs.push(query, filter, detached && v?.selected, v?.commits.length);
  if (k === "d") inputs.push(detached && settings.side, v?.files, v?.version);
  // The main window updates the selected row and chart in place.
  if (k === "o") inputs.push(v?.rows, detached && v?.selected);
  return changed(k, inputs);
}
function render() {
  if (child) return;
  releaseImages();
  const main = $("main");
  if (
    changed("nav", [
      repo,
      branch,
      locale,
      repo?.collapsed,
      repo?.showRemotes,
      repos.length,
      cursor < 1,
      cursor >= navigation.length - 1,
      view.d?.repo === repo && !view.d?.commit,
    ])
  )
    nav();
  if (!repo) {
    resetPreviews();
    detachedFiles = null;
    main.innerHTML = welcome();
    rowObserver?.disconnect();
    if (activeFonts.size) syncFonts();
    previous.clear();
    return;
  }
  const n = visible(layout);
  // Dragging a splitter already updates its flex basis. Rebind handlers only
  // for a new tree or a change in the visible tabs, splits or panel controls.
  const structure = JSON.stringify(layout, (key, value) => (key === "ratio" ? undefined : value));
  const rebuild = changed("layout", [layout.root, structure, locale]);
  if (rebuild) {
    const details = current("d");
    if (details && previous.get("d")?.[0] === details && settings.rememberReview !== false) {
      const anchor = reviewAnchor();
      if (anchor) {
        details.lastAnchor = anchor;
        if (layout.floating.includes("d")) scrolls.d = { ...scrolls.d, review: anchor };
      }
    }
    resetPreviews();
    detachedFiles = null;
    main.innerHTML = tree(n);
    if (activeFonts.size) syncFonts();
    for (const k of keys) previous.delete(k);
  }
  const updated = [];
  function visit(el, node) {
    if (!node) return;
    if (node.tabs) {
      const k = node.active;
      if (needsPanel(k, false)) {
        if (k === "d") resetPreviews();
        const template = document.createElement("template");
        template.innerHTML = panel(node);
        const replacement = template.content.firstElementChild;
        replacement.style.flexBasis = el.style.flexBasis;
        el.replaceWith(replacement);
        updated.push(replacement);
        if (k === "h") previous.set("selection", [current("h"), current("h")?.selected]);
      } else if (k === "h") {
        const h = current("h");
        if (changed("selection", [h, h?.selected])) {
          el.querySelector(".commit.selected")?.classList.remove("selected");
          const index = h?.commits.findIndex((c) => c.id === h.selected);
          const chunk = [...el.querySelectorAll('[data-chunk="h"]')].find((el) =>
            el.dataset.items.split(",").includes(String(index)),
          );
          if (chunk) mountChunk(chunk);
          el.querySelector('[data-act="commit:' + index + '"]')?.classList.add("selected");
        }
      }
      return;
    }
    const [a, grip, b] = el.children;
    if (rebuild) {
      a.style.flexBasis = node.source.ratio * 100 + "%";
      grip.onpointerdown = (e) => resize(e, el, node.source);
      grip.ondblclick = () => {
        node.source.ratio = 0.5;
        el.firstElementChild.style.flexBasis = "50%";
        save();
      };
    }
    visit(a, node.a);
    visit(b, node.b);
  }
  visit(main.firstElementChild, n);
  if (rebuild || updated.length) watchChunks();
  updated.forEach(restore);
  for (const k of layout.floating) if (needsPanel(k, true)) paint(k);
}
function paint(k) {
  if (k === "d") {
    resetPreviews();
    detachedFiles = current("d")?.files;
  }
  const { lang, theme, compact, opaque } = settings;
  post("paint", {
    key: k,
    data: {
      type: "paint",
      html: panel(group(k)),
      settings: { lang, theme, compact, opaque },
      locked: !!pin[k],
      pos: scrolls[k],
      filter,
    },
  });
}
