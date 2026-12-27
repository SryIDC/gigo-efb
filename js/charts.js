// A line chart with a crosshair, a readout and a table view. One y-axis, always.
import { h } from "./ui.js";
const NS = "http://www.w3.org/2000/svg", W = 720, H = 230, L = 62, R = 14, T = 12, B = 26;
const el = (tag, props = {}, ...children) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(props)) n.setAttribute(k, v); n.append(...children); return n; };
function ticks(min, max, count) {
  const raw = (max - min) / count || 1, power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= raw), out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-6; v += step) out.push(v);
  return out;
}
/**
 * series: [{ name, points: [[x, y]], plan }]. "plan" lines are drawn dashed and neutral, behind the main one.
 * marker: { x, y, label } draws a point of its own.
 */
export function lineChart({ title, series, xText, yText, xTicks = null, marker = null, reverse = false, height = H }) {
  const shown = series.filter(s => s.points.length > 1), all = shown.flatMap(s => s.points); if (!all.length) return h("div", { className: "empty" }, "Nothing to draw yet.");
  const xs = all.map(p => p[0]).concat(marker ? [marker.x] : []), ys = all.map(p => p[1]).concat(marker ? [marker.y] : []);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), low = Math.min(0, ...ys), high = Math.max(...ys) * 1.06 || 1;
  const X = v => { const f = (v - x0) / (x1 - x0 || 1); return L + (reverse ? 1 - f : f) * (W - L - R); }, Y = v => height - B - (v - low) / (high - low || 1) * (height - T - B);
  const svg = el("svg", { viewBox: `0 0 ${W} ${height}`, class: "chart", role: "img", "aria-label": title });
  for (const v of ticks(low, high, 4)) svg.append(el("line", { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: "grid" }), Object.assign(el("text", { x: L - 7, y: Y(v) + 4, "text-anchor": "end" }), { textContent: yText(v) }));
  for (const v of xTicks || ticks(x0, x1, 6)) svg.append(Object.assign(el("text", { x: X(v), y: height - 8, "text-anchor": "middle" }), { textContent: xText(v) }));
  for (const s of [...shown].sort((a, b) => !!b.plan - !!a.plan)) svg.append(el("path", { d: s.points.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join(""), class: s.plan ? "line plan" : "line" }));
  if (marker) svg.append(el("circle", { cx: X(marker.x), cy: Y(marker.y), r: 6, class: "marker" }), Object.assign(el("text", { x: X(marker.x) + (X(marker.x) > W - 90 ? -12 : 12), y: Y(marker.y) - 9, "text-anchor": X(marker.x) > W - 90 ? "end" : "start", class: "strong" }), { textContent: marker.label }));
  const cross = el("line", { y1: T, y2: height - B, class: "cross", visibility: "hidden" }), tip = h("div", { className: "chart-tip", hidden: true }), box = h("div", { className: "chart-box" }, svg, tip);
  svg.append(cross);
  const nearest = (points, x) => { let a = 0, b = points.length - 1; const up = points[b][0] >= points[0][0]; while (b - a > 1) { const m = (a + b) >> 1; if (points[m][0] < x === up) a = m; else b = m; } return Math.abs(points[a][0] - x) < Math.abs(points[b][0] - x) ? points[a] : points[b]; };
  svg.onpointermove = event => {
    const r = svg.getBoundingClientRect(), px = (event.clientX - r.left) / r.width * W, f = Math.max(0, Math.min(1, (px - L) / (W - L - R))), x = x0 + (reverse ? 1 - f : f) * (x1 - x0);
    cross.setAttribute("x1", X(x)); cross.setAttribute("x2", X(x)); cross.setAttribute("visibility", "visible");
    tip.hidden = false; tip.replaceChildren(h("small", {}, xText(x)), ...shown.map(s => h("div", {}, h("b", {}, yText(nearest(s.points, x)[1])), ` ${s.name}`)));
    tip.style.left = `${X(x) / W * 100}%`; tip.classList.toggle("left", X(x) > W * .6);
  };
  svg.onpointerleave = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); };
  const rows = Math.min(24, Math.max(...shown.map(s => s.points.length))), steps = Array.from({ length: rows }, (_, i) => x0 + (x1 - x0) * i / (rows - 1)); if (reverse) steps.reverse();
  return h("figure", { className: "chart-figure" },
    h("figcaption", {}, h("b", {}, title), shown.length > 1 && h("span", { className: "legend" }, ...shown.map(s => h("span", {}, h("i", { className: s.plan ? "plan" : "" }), s.name)))), box,
    h("details", {}, h("summary", {}, "Show as a table"), h("div", { className: "table" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, ""), ...shown.map(s => h("th", {}, s.name)))), h("tbody", {}, steps.map(x => h("tr", {}, h("td", {}, xText(x)), ...shown.map(s => h("td", {}, yText(nearest(s.points, x)[1]))))))))));
}
