const isDrawable = (path) => /(?:^|\/)res\/drawable[^/]*\/[^/]+\.xml$/i.test(path);
const isMedia = (path) => /\.(mp4|m4a|webm|mp3|wav|ogg)$/i.test(path);
const isFont = (path) => /\.(ttf|otf|woff2?)$/i.test(path);
const isAsset = (path) => isImage(path) || isMedia(path) || isFont(path);
const isMetadata = (f) =>
  !isAsset(f.path) &&
  (f.binary ||
    /\.(p12|pfx|pk8|key|der|pem|cer|crt|jks|keystore|br|gzip|gz|jar|apk|aar|zip)$/i.test(f.path));
const wantsInfo = (f) => isMetadata(f) || (isDrawable(f.path) && !f.source && !f.annotate);

async function loadInfo(d, i) {
  const f = d.files[i];
  if (f.info || f.inspecting) return;
  f.inspecting = true;
  try {
    f.info = await request("inspect", {
      path: d.repo.path,
      id: d.commit?.id,
      file: f.path,
      kind: f.kind,
      extra: f.extra,
    });
    if (f.extra && /\.ts$/i.test(f.path) && f.info.after?.text) {
      f.binary = false;
      f.source = true;
    }
    if (isDrawable(f.path)) {
      for (const side of ["before", "after"]) {
        const v = f.info[side];
        if (v?.xml) {
          v.vector = drawable(v.xml);
          delete v.xml;
        }
      }
      if (!f.info.before?.vector && !f.info.after?.vector) f.source = true;
    }
  } catch (e) {
    f.inspectError = messageFor(e);
    if (isDrawable(f.path)) f.source = true;
  } finally {
    f.inspecting = false;
    updateDetails(d, i);
  }
  if (f.source && !f.annotate && !f.binary) {
    if (f.extra) await blame(d, i);
    else await loadPatch(d, i);
  }
}

// Android path data is compatible with SVG. Rebuild from a small allowlist;
// no XML node, external URL or event attribute is copied to the document.
function drawable(xml) {
  if (/<!DOCTYPE/i.test(xml)) return "";
  const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
  if (root.localName !== "vector") return "";
  const attr = (el, name) => el.getAttribute("android:" + name);
  const n = (el, name, fallback = 0) => {
    const raw = attr(el, name);
    return raw !== null && Number.isFinite(+raw) ? +raw : fallback;
  };
  const w = n(root, "viewportWidth"),
    h = n(root, "viewportHeight");
  if (w <= 0 || h <= 0) return "";
  const color = (raw, def) => {
    if (!raw) return def;
    if (raw === "@android:color/transparent") return "none";
    if (/^#[\da-f]{8}$/i.test(raw)) return "#" + raw.slice(3) + raw.slice(1, 3);
    if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(raw)) return raw;
    return "#3576dc";
  };
  function paths(el, depth) {
    if (depth > 16) return "";
    let out = "";
    for (const node of el.children) {
      if (node.localName === "group") {
        const x = n(node, "pivotX"),
          y = n(node, "pivotY");
        const transform =
          "translate(" +
          (x + n(node, "translateX")) +
          " " +
          (y + n(node, "translateY")) +
          ") rotate(" +
          n(node, "rotation") +
          ") scale(" +
          n(node, "scaleX", 1) +
          " " +
          n(node, "scaleY", 1) +
          ") translate(" +
          -x +
          " " +
          -y +
          ")";
        out += '<g transform="' + transform + '">' + paths(node, depth + 1) + "</g>";
      } else if (node.localName === "path") {
        const d = attr(node, "pathData");
        if (!d || !/^[MmLlHhVvCcSsQqTtAaZzEe0-9.,+\s-]+$/.test(d)) continue;
        const paint = (key) => color(attr(node, key), "none");
        const cap = attr(node, "strokeLineCap") === "round" ? "round" : "butt";
        const join = attr(node, "strokeLineJoin") === "round" ? "round" : "miter";
        const rule = attr(node, "fillType") === "evenOdd" ? "evenodd" : "nonzero";
        out +=
          '<path d="' +
          d +
          '" fill="' +
          paint("fillColor") +
          '" stroke="' +
          paint("strokeColor") +
          '" stroke-width="' +
          n(node, "strokeWidth") +
          '" stroke-linecap="' +
          cap +
          '" stroke-linejoin="' +
          join +
          '" fill-rule="' +
          rule +
          '"/>';
      }
    }
    return out;
  }
  const content = paths(root, 0);
  if (!content) return "";
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
        w +
        '" height="' +
        h +
        '" viewBox="0 0 ' +
        w +
        " " +
        h +
        '">' +
        content +
        "</svg>",
    )
  );
}

function infoHTML(f, i) {
  if (f.inspectError) return empty(f.inspectError);
  if (!f.info) return empty(t("Loading…"));
  const labels = {
    subject: t("Subject"),
    issuer: t("Issuer"),
    start: t("Valid from"),
    end: t("Valid until"),
    serial: t("Serial number"),
    key: t("Public key"),
    signature: t("Signature"),
    sections: t("Sections"),
    mac: "MAC",
    packets: t("Packets"),
    pids: "PID",
    entries: t("Entries"),
    sha256: "SHA-256",
  };
  const parts = ["before", "after"].map((side) => {
    const info = f.info[side];
    if (!info) return "";
    const title = side === "before" ? t("Before") : t("After");
    if (info.vector) return imageFigure(f, i, side, title, info.vector);
    const rows = Object.entries(labels)
      .filter(([k]) => info[k] != null)
      .map(([k, label]) => "<dt>" + label + "</dt><dd>" + esc(info[k]) + "</dd>")
      .join("");
    return (
      '<section class="binary-info"><div class="binary-head">' +
      title +
      "<b>" +
      esc(info.format) +
      "</b><span>" +
      info.bytes.toLocaleString(locale) +
      " B</span></div><dl>" +
      rows +
      "</dl>" +
      (info.private ? "<p>" + t("Key material hidden") + "</p>" : "") +
      (info.sample ? '<pre data-scroll="sample' + i + side + '">' + esc(info.sample) + "</pre>" : "") +
      "</section>"
    );
  });
  return '<div class="images inspection">' + parts.join("") + "</div>";
}

// Keep the media element and any in-progress playback intact during lookup.
function updateIntroduction(d, i) {
  if (d !== current("d")) return;
  const row = $('.file-entry[data-index="' + i + '"]');
  if (!row || previous.get("d")?.[0] !== d) return updateDetails(d, i);
  row.querySelector(".intro")?.remove();
  row.querySelector(".file").insertAdjacentHTML("afterend", introductionHTML(d.files[i], i));
}
async function introduction(d, i) {
  const f = d.files[i];
  if (!f) return;
  f.originOpen = !f.originOpen;
  if (f.originOpen && f.intro === undefined && !f.finding) {
    f.finding = true;
    f.originError = null;
    updateIntroduction(d, i);
    try {
      const id = d.commit?.id || d.repo.head;
      f.intro =
        !id || f.kind === "new"
          ? null
          : await request("introduction", { path: d.repo.path, id, file: f.path, kind: f.kind });
    } catch (e) {
      f.originError = messageFor(e);
    } finally {
      f.finding = false;
    }
  }
  updateIntroduction(d, i);
}
function introductionHTML(f, i) {
  if (!f.originOpen) return "";
  const intro = f.intro;
  const body = intro
    ? btn(
        "openOrigin:" + i,
        "<span>" +
          intro.id.slice(0, 8) +
          "</span>" +
          cut(intro.title) +
          cut(intro.author) +
          localTime(intro.date),
        t("Open commit") + "\n" + intro.path,
        "intro-link",
      )
    : esc(f.finding ? t("Searching…") : f.originError || t("No introduction found"));
  return (
    '<div class="intro"><div>' +
    t("Introduced in") +
    "</div>" +
    body +
    (intro && intro.path !== f.path ? cut(intro.path) : "") +
    "</div>"
  );
}
async function openIntroduction(d, i) {
  const intro = d.files[i]?.intro;
  if (!intro) return;
  if (pin.d) return notify(t("Unpin Changes first"), true);
  const h = [view.h, pin.h].find((h) => h?.repo === d.repo);
  if (!h) return notify(t("Select a commit"), true);
  showPanel(layout, "d");
  await selectCommit(h, intro, true, intro.path);
  if (view.d?.commit?.id !== intro.id) return;
  const index = view.d.files.findIndex((f) => f.path === intro.path);
  if (index >= 0) focusFile(index);
  $(".commit.selected")?.scrollIntoView({ block: "nearest" });
}
