// Cache only immutable Git results, scoped to this history. Never share expanded
// rows, annotations or image handles between two selections of the same commit.
function rememberCommit(history, detail) {
  const { commit, files, body } = detail;
  const patch = files[0]?.patch;
  if (!commit || patch == null || patch.length + body.length > 262144 || files.length > 4096) return;
  if (isAsset(files[0].path) || isDrawable(files[0].path) || isMetadata(files[0])) return;
  if (files.reduce((sum, file) => sum + file.path.length, 0) > 512 * 1024) return;
  const recent = (history.recent ??= new Map());
  const rows = files
    .filter((f) => !f.extra)
    .map(({ path, kind, status, binary, plus, minus }) => ({ path, kind, status, binary, plus, minus }));
  Object.assign(rows[0], { open: true, patch });
  recent.set(commit.id, { files: rows, body });
  // Bound both the number of commits and path records, even for bulk imports.
  let count = 0;
  for (const entry of recent.values()) count += entry.files.length;
  while (recent.size > 8 || count > 8192) {
    const oldest = recent.keys().next().value;
    count -= recent.get(oldest).files.length;
    recent.delete(oldest);
  }
}

// Git supplies ISO 8601 offsets. Convert the date and the time together across midnight.
function localTime(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const two = (n) => String(n).padStart(2, "0");
  const day = [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join("-");
  const minute = day + " " + two(d.getHours()) + ":" + two(d.getMinutes());
  const offset = -d.getTimezoneOffset();
  const zone =
    (offset < 0 ? "-" : "+") + two(Math.floor(Math.abs(offset) / 60)) + ":" + two(Math.abs(offset) % 60);
  return (
    '<time datetime="' +
    d.toISOString() +
    '" title="' +
    minute +
    ":" +
    two(d.getSeconds()) +
    " UTC" +
    zone +
    '">' +
    minute +
    "</time>"
  );
}

// Keep one lane per pending parent in topological order. Join an existing
// lane when a side branch reaches its merge base.
function commitGraph(list) {
  let pending = [];
  const palette = [
    "var(--tint)",
    "var(--sys-purple)",
    "var(--sys-teal)",
    "var(--sys-orange)",
    "var(--sys-pink)",
    "var(--sys-indigo)",
  ];
  const pos = (i) => 10 + Math.min(i, 6) * 12;
  const edge = (a, b, color, start, end) =>
    '<path stroke="' +
    palette[color % palette.length] +
    '" d="M' +
    pos(a) +
    " " +
    start +
    " C" +
    pos(a) +
    " " +
    (start + end) / 2 +
    " " +
    pos(b) +
    " " +
    (start + end) / 2 +
    " " +
    pos(b) +
    " " +
    end +
    '"/>';
  return list.map((c) => {
    let at = pending.indexOf(c.id);
    const before = pending.slice();
    if (at < 0) {
      at = pending.length;
      pending.push(c.id);
    }
    pending.splice(at, 1);
    let offset = at;
    for (const id of c.parents) if (!pending.includes(id)) pending.splice(offset++, 0, id);
    let svg = "";
    before.forEach((id, i) => {
      svg += edge(i, i, i, 0, 28);
      if (i !== at) svg += edge(i, pending.indexOf(id), i, 28, 56);
    });
    c.parents.forEach((id, i) => {
      const target = pending.indexOf(id);
      svg += edge(at, target, i ? target : at, 28, 56);
    });
    const width = Math.max(28, pos(Math.max(before.length, pending.length) - 1) + 10);
    return (
      '<svg class="graph" viewBox="0 0 ' +
      width +
      ' 56" preserveAspectRatio="xMidYMid meet" width="' +
      width +
      '" height="56" fill="none" stroke-width="1.75">' +
      svg +
      '<circle cx="' +
      pos(at) +
      '" cy="28" r="4.8" fill="' +
      palette[at % palette.length] +
      '" stroke="var(--surface)" stroke-width="1.4"/></svg>'
    );
  });
}
function commitRow(h, i) {
  const c = h.commits[i];
  const head = c.id === h.repo.head;
  return btn(
    "commit:" + i,
    h.graphs[i] +
      '<div class="desc"><div>' +
      cut(c.title || t("Untitled")) +
      (head ? '<b class="head">HEAD</b>' : "") +
      '</div><div class="meta">' +
      '<span class="hash">' +
      c.id.slice(0, 7) +
      "</span>" +
      cut(c.author) +
      localTime(c.date) +
      "</div></div>",
    c.title + "\n" + c.author + "  " + c.id.slice(0, 7),
    "commit" + (h.selected === c.id ? " selected" : ""),
  );
}
function historyHTML(h) {
  if (h.graphs?.length !== h.commits.length) h.graphs = commitGraph(h.commits);
  const indices = [];
  h.commits.forEach((c, i) => {
    if ((filter === "merge" && c.parents.length < 2) || (filter === "plain" && c.parents.length > 1))
      return;
    if (query && ![c.title, c.id, c.author].join(" ").toLowerCase().includes(query)) return;
    indices.push(i);
  });
  const list = chunkedList("h", indices);
  return (
    '<div class="history scroller" data-scroll="history">' +
    (list ||
      empty(
        (h.error && messageFor(h.error)) ||
          (h.loading ? t("Loading…") : query || filter ? t("No matching commits") : t("No commits")),
      )) +
    (h.more ? btn("more", h.loading ? t("Loading…") : t("Load more"), "", "load") : "") +
    "</div>"
  );
}
function lineage(row, after) {
  const parents = row.parents;
  const nodes = parents.slice(0, 3);
  const link = nodes
    .map((id, i) => {
      const y = 36 + 20 * (i - (nodes.length - 1) / 2);
      return (
        '<path d="M28 ' +
        y +
        "C90 " +
        y +
        ' 103 36 159 36" fill="none" stroke="var(--separator)" stroke-width="2"/><circle cx="28" cy="' +
        y +
        '" r="5" fill="var(--label-3)" stroke="var(--surface)" stroke-width="1.5"/>'
      );
    })
    .join("");
  return (
    '<div class="chart"><strong>' +
    (after ? t("After") : t("Before")) +
    '</strong><svg viewBox="0 0 192 72">' +
    link +
    '<circle cx="159" cy="36" r="6" fill="var(--tint)" stroke="var(--surface)" stroke-width="1.5"/></svg><div class="legend">' +
    (parents.length ? parents.map((id) => id.slice(0, 7)).join(" ") : t("Root commit")) +
    '</div><div class="legend blue">' +
    row.id.slice(0, 7) +
    "</div></div>"
  );
}
function chart(o, after) {
  const row = o.rows[o.selected + (after ? 0 : 1)];
  return row ? lineage(row, after) : empty(t("No earlier entry"));
}
function comparison(o) {
  return chart(o, false) + icon("arrow-right", 28) + chart(o, true);
}
function operationsHTML(o) {
  const names = {
    commit: t("Commit"),
    "commit (initial)": t("Initial commit"),
    "commit (amend)": t("Amend"),
    checkout: t("Switch"),
    merge: t("Merge"),
    reset: t("Reset"),
    rebase: t("Rebase"),
  };
  const list = o.rows
    .slice(0, 100)
    .map((r, i) => {
      const [action, ...rest] = r.title.split(": ");
      const name = Object.hasOwn(names, action) ? names[action] : action;
      const opIcon = /rebase/i.test(action)
        ? "git-pull-request"
        : /merge/i.test(action)
          ? "git-merge"
          : /reset/i.test(action)
            ? "rotate-ccw"
            : /checkout/i.test(action)
              ? "arrow-left-right"
              : action.startsWith("commit")
                ? "git-commit-horizontal"
                : "git-branch";
      return btn(
        "op:" + i,
        icon(opIcon, 16) +
          localTime(r.date) +
          "<b>" +
          cut(name) +
          "</b>" +
          cut(rest.join(": ") || r.id.slice(0, 7)),
        r.title,
        "op" + (o.selected === i ? " selected" : ""),
      );
    })
    .join("");
  return (
    '<div class="ops scroller" data-scroll="ops"><div class="events" data-scroll="events">' +
    (list || empty((o.error && messageFor(o.error)) || t("No activity"))) +
    "</div>" +
    (list ? '<div class="charts">' + comparison(o) + "</div>" : "") +
    "</div>"
  );
}
