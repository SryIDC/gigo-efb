// Primary flight display and navigation display, drawn on a canvas. Used on the desktop and in the
// game, so only drawing calls that a browser from 2016 has.
const RAD = Math.PI / 180;
const FONT = "Inter,Arial,sans-serif";
const C = { sky: "#1f7fd6", skyTop: "#0b4a94", ground: "#8a5a2b", groundLow: "#5c3a18", line: "#ffffff", own: "#ffd23c", tape: "rgba(18,22,27,.72)", box: "#050607", edge: "#8b949e", text: "#ffffff", dim: "#aeb8c2", set: "#4be3ff", good: "#4fdc8a", route: "#ff5de0", warn: "#ffb63d" };
const ok = v => typeof v === "number" && isFinite(v);
const wrap = d => ((d % 360) + 360) % 360;
const turn = (a, b) => wrap(b - a + 180) - 180;
const pad = (n, size) => { let s = String(Math.abs(Math.round(n))); while (s.length < size) s = "0" + s; return s; };

/** Makes a canvas as sharp as the screen and returns its size in CSS pixels, or null while it has none. */
let sharpness = 1;
/** For a page that is drawn enlarged: how many times. */
export const setSharpness = value => { sharpness = value; };
export function fitCanvas(canvas) {
  const w = canvas.clientWidth, h = canvas.clientHeight, r = (window.devicePixelRatio || 1) * sharpness;
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
  const g = canvas.getContext("2d");
  g.setTransform(r, 0, 0, r, 0, 0);
  return { g, w, h };
}
function label(g, text, x, y, size, colour, align, weight) {
  g.font = `${weight || 600} ${size}px ${FONT}`; g.textAlign = align || "center"; g.textBaseline = "middle"; g.fillStyle = colour || C.text; g.fillText(text, x, y);
}
function round(g, x, y, w, h, r) {
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

/** A moving scale with the value in a box. `side` is where the box points: 1 to the right, -1 to the left. */
function tape(g, { x, y, w, h, value, step, big, per, side, u, set, digits }) {
  g.save(); g.beginPath(); g.rect(x, y, w, h); g.clip();
  g.fillStyle = C.tape; g.fillRect(x, y, w, h);
  const mid = y + h / 2, edge = side > 0 ? x + w : x;
  if (ok(value)) {
    g.strokeStyle = C.dim; g.lineWidth = Math.max(1, u * 1.2);
    const span = h / 2 / per + step;
    for (let v = Math.ceil((value - span) / step) * step; v <= value + span; v += step) {
      if (v < 0 && digits !== "alt") continue;
      const at = mid - (v - value) * per, major = Math.round(v / step) % big === 0;
      g.beginPath(); g.moveTo(edge, at); g.lineTo(edge - side * u * (major ? 9 : 5), at); g.stroke();
      if (major) label(g, String(v), edge - side * u * 13, at, u * 12, C.text, side > 0 ? "right" : "left", 500);
    }
    if (ok(set)) {
      const at = Math.max(y + u * 4, Math.min(y + h - u * 4, mid - (set - value) * per));
      g.fillStyle = C.set; g.beginPath(); g.moveTo(edge, at - u * 8); g.lineTo(edge - side * u * 7, at - u * 8); g.lineTo(edge - side * u * 7, at - u * 4); g.lineTo(edge - side * u * 2, at); g.lineTo(edge - side * u * 7, at + u * 4); g.lineTo(edge - side * u * 7, at + u * 8); g.lineTo(edge, at + u * 8); g.closePath(); g.fill();
    }
  }
  g.restore();
  const bh = u * 28, bw = w - u * 8, bx = side > 0 ? x : x + u * 8;
  g.fillStyle = C.box; g.strokeStyle = C.edge; g.lineWidth = u;
  g.beginPath();
  if (side > 0) { g.moveTo(bx, mid - bh / 2); g.lineTo(bx + bw, mid - bh / 2); g.lineTo(bx + bw, mid - u * 5); g.lineTo(x + w - u, mid); g.lineTo(bx + bw, mid + u * 5); g.lineTo(bx + bw, mid + bh / 2); g.lineTo(bx, mid + bh / 2); }
  else { g.moveTo(bx + bw, mid - bh / 2); g.lineTo(bx, mid - bh / 2); g.lineTo(bx, mid - u * 5); g.lineTo(x + u, mid); g.lineTo(bx, mid + u * 5); g.lineTo(bx, mid + bh / 2); g.lineTo(bx + bw, mid + bh / 2); }
  g.closePath(); g.fill(); g.stroke();
  label(g, ok(value) ? String(digits === "alt" ? Math.round(value / 10) * 10 : Math.round(value)) : "---", bx + bw / 2, mid + u, u * 17, C.text, "center", 700);
}

/** d: pitch and bank in degrees (nose up and right wing down are positive), speeds, altitude, heading. */
export function drawPfd(g, w, h, d) {
  const u = Math.min(w / 380, h / 330), tapeW = u * 66, top = u * 4, bottom = u * 36;
  const cx = w / 2, bodyH = h - top - bottom, cy = top + bodyH / 2, live = d && ok(d.pitch) && ok(d.bank);
  g.clearRect(0, 0, w, h); g.fillStyle = "#07090b"; g.fillRect(0, 0, w, h);
  g.save(); g.beginPath(); g.rect(0, top, w, bodyH); g.clip();
  const perDeg = bodyH / 44;
  if (live) {
    g.translate(cx, cy); g.rotate(-d.bank * RAD);
    const shift = Math.max(-60, Math.min(60, d.pitch)) * perDeg, far = Math.max(w, h) * 2;
    let paint = g.createLinearGradient(0, shift - bodyH * 1.2, 0, shift); paint.addColorStop(0, C.skyTop); paint.addColorStop(1, C.sky);
    g.fillStyle = paint; g.fillRect(-far, shift - far, far * 2, far);
    paint = g.createLinearGradient(0, shift, 0, shift + bodyH * 1.2); paint.addColorStop(0, C.ground); paint.addColorStop(1, C.groundLow);
    g.fillStyle = paint; g.fillRect(-far, shift, far * 2, far);
    g.strokeStyle = C.line; g.lineWidth = u * 1.8; g.beginPath(); g.moveTo(-far, shift); g.lineTo(far, shift); g.stroke();
    // The ladder stops short of the bank scale.
    g.beginPath(); g.rect(-u * 80, -bodyH * .33, u * 160, bodyH * .72); g.clip();
    g.lineWidth = u * 1.5;
    for (let p = -90; p <= 90; p += 2.5) {
      const y = (d.pitch - p) * perDeg; if (!p || Math.abs(y) > bodyH * .45) continue;
      const half = p % 10 === 0 ? 34 : p % 5 === 0 ? 20 : 9;
      g.beginPath(); g.moveTo(-half * u, y); g.lineTo(half * u, y); g.stroke();
      if (p % 10 === 0) { label(g, String(Math.abs(p)), -44 * u, y, 11 * u, C.text, "right", 600); label(g, String(Math.abs(p)), 44 * u, y, 11 * u, C.text, "left", 600); }
    }
  } else label(g, "No attitude data", cx, cy - 40 * u, 15 * u, C.dim, "center", 500);
  g.restore();
  // Bank scale: fixed marks, moving pointer.
  const r = bodyH * .4;
  g.save(); g.translate(cx, cy); g.strokeStyle = C.line; g.fillStyle = C.line; g.lineWidth = u * 1.6;
  for (const a of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) { const long = a % 30 === 0 ? 11 : 6, s = Math.sin(a * RAD), c = -Math.cos(a * RAD); g.beginPath(); g.moveTo(s * r, c * r); g.lineTo(s * (r + long * u), c * (r + long * u)); g.stroke(); }
  g.beginPath(); g.moveTo(0, -r); g.lineTo(-6 * u, -r - 10 * u); g.lineTo(6 * u, -r - 10 * u); g.closePath(); g.fill();
  if (live) { g.rotate(-d.bank * RAD); g.fillStyle = Math.abs(d.bank) > 35 ? C.warn : C.line; g.beginPath(); g.moveTo(0, -r + 2 * u); g.lineTo(-6 * u, -r + 12 * u); g.lineTo(6 * u, -r + 12 * u); g.closePath(); g.fill(); }
  g.restore();
  // The aircraft: two wings and a dot.
  g.fillStyle = "#000"; g.strokeStyle = C.own; g.lineWidth = u * 1.8;
  for (const s of [-1, 1]) { g.beginPath(); g.moveTo(cx + s * 62 * u, cy - 3 * u); g.lineTo(cx + s * 24 * u, cy - 3 * u); g.lineTo(cx + s * 24 * u, cy + 11 * u); g.lineTo(cx + s * 30 * u, cy + 11 * u); g.lineTo(cx + s * 30 * u, cy + 3 * u); g.lineTo(cx + s * 62 * u, cy + 3 * u); g.closePath(); g.fill(); g.stroke(); }
  g.fillRect(cx - 3 * u, cy - 3 * u, 6 * u, 6 * u); g.strokeRect(cx - 3 * u, cy - 3 * u, 6 * u, 6 * u);
  if (!d) d = {};
  tape(g, { x: 0, y: top, w: tapeW, h: bodyH, value: d.indicatedAirspeedKt, step: 10, big: 2, per: bodyH / 110, side: 1, u, set: d.apSpeedKt > 40 ? d.apSpeedKt : null });
  tape(g, { x: w - tapeW - u * 22, y: top, w: tapeW, h: bodyH, value: d.indicatedAltitudeFt, step: 100, big: 2, per: bodyH / 1000, side: -1, u, set: d.apAltitudeFt > 0 ? d.apAltitudeFt : null, digits: "alt" });
  // Vertical speed: a needle on its own strip, compressed above 2,000 ft a minute.
  const vx = w - u * 18, vs = d.verticalSpeedFpm, place = v => cy - Math.max(-1, Math.min(1, Math.abs(v) <= 2000 ? v / 2000 * .7 : Math.sign(v) * (.7 + Math.min(1, (Math.abs(v) - 2000) / 4000) * .3))) * bodyH * .42;
  g.fillStyle = C.tape; g.fillRect(w - u * 20, top, u * 20, bodyH);
  for (const v of [-6000, -2000, -1000, 1000, 2000, 6000]) label(g, String(Math.abs(v) / 1000), vx + 4 * u, place(v), 10 * u, C.dim, "center", 500);
  g.strokeStyle = C.dim; g.lineWidth = u; g.beginPath(); g.moveTo(w - u * 20, cy); g.lineTo(w, cy); g.stroke();
  if (ok(vs)) { g.strokeStyle = C.good; g.lineWidth = u * 3; g.beginPath(); g.moveTo(w - u * 20, place(vs)); g.lineTo(w - u * 2, place(vs)); g.stroke(); }
  // Heading strip.
  const hy = h - bottom + 4 * u, hh = bottom - 6 * u, hdg = ok(d.headingMag) ? d.headingMag : d.headingTrue, per = w / 90;
  g.save(); g.beginPath(); g.rect(0, hy, w, hh); g.clip(); g.fillStyle = C.tape; g.fillRect(0, hy, w, hh);
  if (ok(hdg)) for (let a = Math.ceil((hdg - 48) / 5) * 5; a <= hdg + 48; a += 5) {
    const x = cx + (a - hdg) * per, major = wrap(a) % 10 === 0; g.strokeStyle = C.dim; g.lineWidth = u; g.beginPath(); g.moveTo(x, hy); g.lineTo(x, hy + (major ? 7 : 4) * u); g.stroke();
    if (wrap(a) % 30 === 0 || wrap(a) % 10 === 0 && w > 500) label(g, wrap(a) % 90 === 0 ? "NESW"[wrap(a) / 90] : pad(wrap(a) / 10, 2), x, hy + 17 * u, 11 * u, C.text, "center", 600);
  }
  if (ok(hdg) && ok(d.apHeading)) { const x = cx + Math.max(-44, Math.min(44, turn(hdg, d.apHeading))) * per; g.fillStyle = C.set; g.fillRect(x - 5 * u, hy, 10 * u, 5 * u); }
  g.restore();
  g.fillStyle = C.box; g.strokeStyle = C.edge; g.lineWidth = u; round(g, cx - 25 * u, hy - 1 * u, 50 * u, hh, 4 * u); g.fill(); g.stroke();
  label(g, ok(hdg) ? `${pad(wrap(Math.round(hdg)) || 360, 3)}°` : "---", cx, hy + hh / 2, 16 * u, C.text, "center", 700);
  // Selected altitude and altimeter setting, where the eye expects them.
  if (d.apAltitudeFt > 0) label(g, `${Math.round(d.apAltitudeFt)}`, w - u * 22 - tapeW / 2, top + 10 * u, 12 * u, C.set, "center", 700);
  const plate = (x, width) => { g.fillStyle = "rgba(5,6,7,.86)"; g.fillRect(x, top + bodyH - 21 * u, width, 21 * u); };
  if (ok(d.mach) && d.mach >= .4) plate(0, tapeW); if (ok(vs) && Math.abs(vs) >= 100) { plate(w - tapeW - u * 22, tapeW); label(g, `${vs > 0 ? "+" : "−"}${Math.abs(Math.round(vs / 50) * 50)}`, w - u * 22 - tapeW / 2, top + bodyH - 10 * u, 11 * u, C.good, "center", 600); }
  if (ok(d.qnhHpa) && d.qnhHpa > 0) label(g, `${Math.round(d.qnhHpa)} hPa`, w - u * 22 - tapeW - 6 * u, top + bodyH - 11 * u, 11 * u, C.set, "right", 600);
  if (ok(d.mach) && d.mach >= .4) label(g, `M ${d.mach.toFixed(2).slice(1)}`, tapeW / 2, top + bodyH - 10 * u, 12 * u, C.text, "center", 600);
  if (d.apMaster) label(g, "AP", cx, top + 10 * u, 12 * u, C.good, "center", 700);
}

/**
 * Compass rose with the route, heading up. `route` is [{ ident, lat, lon }], `traffic` the simulator's
 * aircraft, `rangeNm` the outer ring.
 */
export function drawNd(g, w, h, d, { route = [], traffic = [], rangeNm = 40 } = {}) {
  const u = Math.min(w, h) / 330, cx = w / 2, cy = h * .56, r = Math.min(w * .4, h * .365), hdg = d && (ok(d.headingTrue) ? d.headingTrue : null);
  const variation = d && ok(d.headingMag) && ok(d.headingTrue) ? turn(d.headingMag, d.headingTrue) : 0;
  g.clearRect(0, 0, w, h); g.fillStyle = "#07090b"; g.fillRect(0, 0, w, h);
  if (hdg === null || hdg === undefined) return label(g, "Waiting for the simulator", w / 2, h / 2, 15 * u, C.dim, "center", 500);
  g.save(); g.translate(cx, cy);
  g.strokeStyle = "#39424b"; g.lineWidth = u; g.beginPath(); g.arc(0, 0, r / 2, 0, 7); g.stroke(); label(g, String(rangeNm / 2), 0, -r / 2 - 8 * u, 10 * u, C.dim, "center", 500);
  g.strokeStyle = C.dim; g.lineWidth = u * 1.5; g.beginPath(); g.arc(0, 0, r, 0, 7); g.stroke();
  const mag = hdg - variation;
  for (let a = 0; a < 360; a += 5) {
    const t = (a - mag) * RAD, s = Math.sin(t), c = -Math.cos(t), long = a % 10 === 0 ? 9 : 5;
    g.strokeStyle = C.dim; g.lineWidth = u; g.beginPath(); g.moveTo(s * r, c * r); g.lineTo(s * (r + long * u), c * (r + long * u)); g.stroke();
    if (a % 30 === 0) label(g, a % 90 === 0 ? "NESW"[a / 90] : String(a / 10), s * (r + 18 * u), c * (r + 18 * u), 12 * u, C.text, "center", 600);
  }
  // Flat map around the aircraft: exact enough at these ranges.
  const cos = Math.cos(d.latitude * RAD), t = hdg * RAD, spot = p => {
    const e = ((p.lon - d.longitude + 540) % 360 - 180) * 60 * cos, n = (p.lat - d.latitude) * 60;
    return [(e * Math.cos(t) - n * Math.sin(t)) * r / rangeNm, -(n * Math.cos(t) + e * Math.sin(t)) * r / rangeNm];
  };
  g.save(); g.beginPath(); g.arc(0, 0, r - u, 0, 7); g.clip();
  if (route.length > 1) { g.strokeStyle = C.route; g.lineWidth = u * 2.2; g.beginPath(); route.forEach((p, i) => { const [x, y] = spot(p); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke(); }
  for (const p of route) { const [x, y] = spot(p); if (Math.hypot(x, y) > r) continue; g.fillStyle = C.line; g.beginPath(); g.moveTo(x, y - 4 * u); g.lineTo(x + 4 * u, y); g.lineTo(x, y + 4 * u); g.lineTo(x - 4 * u, y); g.closePath(); g.fill(); label(g, p.ident || "", x + 7 * u, y, 10 * u, C.text, "left", 500); }
  for (const a of traffic) {
    const [x, y] = spot({ lat: a.latitude, lon: a.longitude }); if (a.onGround || Math.hypot(x, y) > r) continue;
    const diff = ok(a.altitudeFt) && ok(d.altitudeFt) ? Math.round((a.altitudeFt - d.altitudeFt) / 100) : null, near = diff !== null && Math.abs(diff) < 12 && Math.hypot(x, y) < r * 6 / rangeNm;
    g.strokeStyle = g.fillStyle = near ? C.warn : C.line; g.lineWidth = u * 1.3; g.beginPath(); g.moveTo(x, y - 5 * u); g.lineTo(x + 5 * u, y); g.lineTo(x, y + 5 * u); g.lineTo(x - 5 * u, y); g.closePath(); if (near) g.fill(); else g.stroke();
    if (diff !== null) label(g, `${diff < 0 ? "−" : "+"}${pad(diff, 2)}`, x, y + (diff < 0 ? 12 : -12) * u, 10 * u, near ? C.warn : C.line, "center", 600);
  }
  g.restore();
  if (ok(d.trackTrue) && d.groundSpeedKt > 30) { const a = turn(hdg, d.trackTrue) * RAD; g.strokeStyle = C.good; g.lineWidth = u * 1.6; g.beginPath(); g.moveTo(Math.sin(a) * 14 * u, -Math.cos(a) * 14 * u); g.lineTo(Math.sin(a) * r, -Math.cos(a) * r); g.stroke(); }
  if (ok(d.apHeading)) { const a = turn(mag, d.apHeading) * RAD; g.save(); g.rotate(a); g.fillStyle = C.set; g.fillRect(-6 * u, -r - 2 * u, 12 * u, 6 * u); g.restore(); }
  g.fillStyle = C.own; g.beginPath(); g.moveTo(0, -11 * u); g.lineTo(8 * u, 9 * u); g.lineTo(0, 4 * u); g.lineTo(-8 * u, 9 * u); g.closePath(); g.fill();
  g.restore();
  // Ground speed, true airspeed and wind in the corner, with the arrow showing where it blows.
  label(g, `GS ${ok(d.groundSpeedKt) ? Math.round(d.groundSpeedKt) : "---"}   TAS ${ok(d.trueAirspeedKt) ? Math.round(d.trueAirspeedKt) : "---"}`, 10 * u, 14 * u, 12 * u, C.text, "left", 600);
  if (ok(d.windDir) && ok(d.windKt)) {
    label(g, `${pad(wrap(d.windDir - variation), 3)}° / ${Math.round(d.windKt)} kt`, 34 * u, 34 * u, 12 * u, C.text, "left", 500);
    if (d.windKt >= 1) { g.save(); g.translate(18 * u, 34 * u); g.rotate((d.windDir + 180 - hdg) * RAD); g.strokeStyle = C.set; g.lineWidth = u * 1.8; g.beginPath(); g.moveTo(0, 9 * u); g.lineTo(0, -9 * u); g.moveTo(-4 * u, -4 * u); g.lineTo(0, -9 * u); g.lineTo(4 * u, -4 * u); g.stroke(); g.restore(); }
  }
  const next = nextFix(route, d);
  if (next) { label(g, next.ident, w - 10 * u, 14 * u, 14 * u, C.route, "right", 700); label(g, `${next.nm < 10 ? next.nm.toFixed(1) : Math.round(next.nm)} NM   ${d.groundSpeedKt > 40 ? `${Math.max(0, Math.round(next.nm / d.groundSpeedKt * 60))} min` : ""}`, w - 10 * u, 34 * u, 12 * u, C.text, "right", 500); }
  label(g, `${rangeNm} NM`, w - 10 * u, h - 12 * u, 12 * u, C.dim, "right", 600);
}
/** The waypoint being flown to: the end of the leg the aircraft is nearest to and still has ahead. */
export function nextFix(route, d) {
  if (!d || !ok(d.latitude) || route.length < 2) return null;
  const cos = Math.cos(d.latitude * RAD), at = p => [((p.lon - d.longitude + 540) % 360 - 180) * 60 * cos, (p.lat - d.latitude) * 60];
  let best = null;
  for (let i = 1; i < route.length; i++) {
    const [ax, ay] = at(route[i - 1]), [bx, by] = at(route[i]), dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy || 1e-9;
    const f = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)), off = Math.hypot(ax + dx * f, ay + dy * f);
    if (!best || off <= best.off + .01) best = { off, ident: route[i].ident, nm: Math.hypot(bx, by), index: i };
  }
  return best;
}
