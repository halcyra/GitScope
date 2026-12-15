// All geometry is independent of the Git selection and view data.
const panelNames = { h: "Commits", d: "Changes", o: "Activity" };
const panels = { ...panelNames };
const keys = Object.keys(panels);
const group = (...tabs) => ({ tabs, active: tabs[0] });
const split = (axis, ratio, a, b) => ({ axis, ratio, a, b });
function preset(name) {
  const h = group("h"),
    d = group("d"),
    o = group("o");
  let root = split("y", 0.7, split("x", 0.3, h, d), o);
  if (name === "cols") root = split("x", 0.26, h, split("x", 0.61, d, o));
  if (name === "review") root = split("x", 0.31, split("y", 0.61, h, o), d);
  if (name === "tabs") root = group(...keys);
  return { root, hidden: [], floating: [], max: null };
}
function findGroup(n, key) {
  return n.tabs ? (n.tabs.includes(key) ? n : null) : findGroup(n.a, key) || findGroup(n.b, key);
}
function mapTree(n, fn) {
  if (n.tabs) return fn(n);
  const a = mapTree(n.a, fn),
    b = mapTree(n.b, fn);
  return a && b ? { ...n, a, b } : a || b;
}
function showPanel(l, k) {
  l.hidden = l.hidden.filter((i) => i !== k);
  if (l.max && l.max !== k) l.max = null;
  findGroup(l.root, k).active = k;
}
// Hidden and detached tabs keep a slot. Project the tree for rendering only.
function visible(l) {
  function visit(n) {
    if (n.tabs) {
      const tabs = n.tabs.filter(
        (k) => !l.hidden.includes(k) && !l.floating.includes(k) && (!l.max || l.max === k),
      );
      if (!tabs.length) return null;
      return { tabs, active: tabs.includes(n.active) ? n.active : tabs[0] };
    }
    const a = visit(n.a),
      b = visit(n.b);
    return a && b ? { a, b, source: n } : a || b;
  }
  return visit(l.root);
}
// An outer drop wraps the remaining tree, even when the pointer is over
// the source panel itself. Use the same dimensions for preview and commit.
const outerShare = 0.3;
function outerDrop(rect, x, y) {
  const { left, top, width, height } = rect;
  const distances = [y - top, top + height - y, x - left, left + width - x];
  const nearest = Math.min(...distances);
  if (nearest < 0 || nearest > Math.min(38, width * 0.08, height * 0.08)) return null;
  const side = ["top", "bottom", "left", "right"][distances.indexOf(nearest)];
  const horizontal = side === "left" || side === "right";
  return {
    side,
    left: side === "right" ? left + width * (1 - outerShare) : left,
    top: side === "bottom" ? top + height * (1 - outerShare) : top,
    width: horizontal ? width * outerShare : width,
    height: horizontal ? height : height * outerShare,
  };
}
function dock(l, k, target, side) {
  l.max = null;
  l.floating = l.floating.filter((i) => i !== k);
  showPanel(l, k);
  if (!target || target === k) return;
  const outer = target === "workspace";
  const leaf = outer ? null : findGroup(l.root, target),
    from = findGroup(l.root, k);
  if (leaf === from && side === "center") {
    const arr = leaf.tabs;
    const at = arr.indexOf(target);
    arr.splice(arr.indexOf(k), 1);
    arr.splice(at, 0, k);
    return;
  }
  const rest = mapTree(l.root, (t) => {
    if (t !== from) return t;
    const tabs = t.tabs.filter((i) => i !== k);
    return tabs.length ? group(...tabs) : null;
  });
  const axis = ["left", "right"].includes(side) ? "x" : "y";
  const leading = side === "left" || side === "top";
  if (outer) {
    l.root = leading
      ? split(axis, outerShare, group(k), rest)
      : split(axis, 1 - outerShare, rest, group(k));
    return;
  }
  l.root = mapTree(rest, (t) => {
    if (!t.tabs.includes(target)) return t;
    if (side === "center") return { tabs: [...t.tabs, k], active: k };
    return leading ? split(axis, 0.5, group(k), t) : split(axis, 0.5, t, group(k));
  });
}
function valid(l) {
  try {
    const walk = (n) =>
      n.tabs
        ? n.tabs.includes(n.active)
          ? n.tabs
          : []
        : ["x", "y"].includes(n.axis) && n.ratio > 0 && n.ratio < 1
          ? [...walk(n.a), ...walk(n.b)]
          : [];
    return (
      [...walk(l.root)].sort().join("") === "dho" &&
      Array.isArray(l.hidden) &&
      Array.isArray(l.floating) &&
      [...l.hidden, ...l.floating].every((k) => keys.includes(k)) &&
      (!l.max || keys.includes(l.max))
    );
  } catch {
    return false;
  }
}
