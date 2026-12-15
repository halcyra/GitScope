const isImage = (path) => /\.(?:svg|a?png|jpe?g|jfif|gif|webp|avif|bmp|ico)$/i.test(path);
const isSvg = (path) => /\.svg$/i.test(path);
const showingImage = (f) => (isAsset(f.path) || isDrawable(f.path)) && !f.source && !f.annotate;
const imageOwners = new Map();

// Only the current and pinned details can be shown again without a new Git query.
function releaseImages() {
  const urls = [];
  for (const [url, d] of imageOwners) {
    if (d === view.d || d === pin.d) continue;
    imageOwners.delete(url);
    urls.push(url);
  }
  if (urls.length) post("releaseImages", { urls });
}

async function loadImage(d, i) {
  const f = d.files[i];
  if (f.image || f.imageBusy) return;
  f.imageBusy = true;
  try {
    f.image = await request("image", {
      path: d.repo.path,
      id: d.commit?.id,
      kind: f.kind,
      file: f.path,
    });
    imageOwners.set(f.image, d);
    releaseImages();
  } catch (e) {
    f.imageError = e.message;
  } finally {
    f.imageBusy = false;
    updateDetails(d, i);
  }
}

function imageFigure(f, i, side, label, url) {
  const caption = "<figcaption><span>" + label + '</span><span class="dimensions"></span></figcaption>';
  const header = "<figure>" + caption;
  if (isMedia(f.path)) {
    const tag = /\.(ogg|wav|mp3|m4a)$/i.test(f.path) ? "audio" : "video";
    return (
      header + "<" + tag + ' controls preload="metadata" src="' + esc(url) + '"></' + tag + "></figure>"
    );
  }
  if (isFont(f.path)) {
    const font = "sample" + i + side;
    return (
      '<figure class="font-preview" data-url="' +
      esc(url) +
      '" data-font="' +
      font +
      '">' +
      caption +
      '<div class="font-sample">Aa Bb Cc 0123<br>GitScope</div></figure>'
    );
  }
  return (
    header +
    '<div class="canvas" data-scroll="image' +
    i +
    side +
    '"><button class="zoom" title="' +
    t("Actual size") +
    '">' +
    '<img draggable="false" loading="lazy" decoding="async" alt="' +
    esc(f.path) +
    '" src="' +
    esc(url) +
    '">' +
    "</button></div></figure>"
  );
}
function imageHTML(f, i) {
  if (f.imageError) return empty(messageFor(f.imageError));
  if (!f.image) return empty(t("Loading…"));
  const figure = (side, label) => imageFigure(f, i, side, label, f.image + "/" + side);
  return (
    '<div class="images">' +
    (f.kind === "new" || f.extra ? "" : figure("before", t("Before"))) +
    figure("after", t("After")) +
    '<div class="image-failure">' +
    t("Cannot preview file (12 MiB limit)") +
    "</div></div>"
  );
}

document.addEventListener(
  "loadedmetadata",
  (e) => {
    const media = e.target;
    if (!media.matches(".images video,.images audio")) return;
    const figure = media.closest("figure");
    figure.classList.add("loaded");
    figure.querySelector(".dimensions").textContent =
      (media.videoWidth ? media.videoWidth + " × " + media.videoHeight + "  " : "") +
      (Number.isFinite(media.duration) ? media.duration.toFixed(1) + " s" : "");
  },
  true,
);

const activeFonts = new Map();
function syncFonts() {
  for (const [el, font] of activeFonts) {
    if (el.isConnected) continue;
    document.fonts.delete(font);
    activeFonts.delete(el);
  }
  for (const el of $$(".font-preview")) {
    if (activeFonts.has(el)) continue;
    const face = new FontFace(el.dataset.font, 'url("' + el.dataset.url + '")');
    activeFonts.set(el, face);
    face
      .load()
      .then(() => {
        if (!el.isConnected) return;
        document.fonts.add(face);
        el.querySelector(".font-sample").style.fontFamily = el.dataset.font;
        el.classList.add("loaded");
      })
      .catch(() => el.classList.add("missing"));
  }
}

// SVG stays in the image decoder. Never insert repository markup into the page.
document.addEventListener(
  "load",
  (e) => {
    const img = e.target;
    if (!img.matches(".zoom img")) return;
    const figure = img.closest("figure");
    figure.querySelector(".dimensions").textContent = img.naturalWidth + " × " + img.naturalHeight;
    figure.classList.add("loaded");
  },
  true,
);
document.addEventListener(
  "error",
  (e) => {
    if (e.target.matches(".zoom img,.images video,.images audio"))
      e.target.closest("figure").classList.add("missing");
  },
  true,
);
document.addEventListener("click", (e) => {
  const button = e.target.closest(".zoom");
  if (!button) return;
  const actual = button.classList.toggle("actual");
  button.title = actual ? t("Fit to panel") : t("Actual size");
});
