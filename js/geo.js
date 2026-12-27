// Ground distances and directions around an airport, on the WGS84 ellipsoid. Points are
// [lon, lat]. A round Earth is up to 0.6 % off, which is 18 m at the far end of a big airport.
const A = 6378137, E2 = 0.00669437999014, RAD = Math.PI / 180;
let lastLat = NaN, lastScale = null;
/** Metres per degree of longitude and of latitude at this latitude. */
export function metresPerDegree(lat) {
  const key = Math.round(lat * 1e4) / 1e4;
  if (key !== lastLat) {
    const s = Math.sin(key * RAD), w = 1 - E2 * s * s;
    lastScale = [A * Math.cos(key * RAD) / Math.sqrt(w) * RAD, A * (1 - E2) / (w * Math.sqrt(w)) * RAD];
    lastLat = key;
  }
  return lastScale;
}
/** Metres east and north from one point to another. */
export function offset(from, to) {
  const [mx, my] = metresPerDegree((from[1] + to[1]) / 2);
  return [(((to[0] - from[0] + 540) % 360) - 180) * mx, (to[1] - from[1]) * my];
}
export function distanceM(a, b) { const [x, y] = offset(a, b); return Math.hypot(x, y); }
export const bearing = (a, b) => { const [x, y] = offset(a, b); return (Math.atan2(x, y) / RAD + 360) % 360; };
/** Signed turn from one heading to another, -180 to 180; right is positive. */
export const turnAngle = (from, to) => ((to - from + 540) % 360 + 360) % 360 - 180;
/** The point this many metres east and north. */
export function move(from, east, north) {
  const lat = from[1] + north / metresPerDegree(from[1])[1];
  return [from[0] + east / metresPerDegree((from[1] + lat) / 2)[0], lat];
}
export const ahead = (from, heading, metres) => move(from, Math.sin(heading * RAD) * metres, Math.cos(heading * RAD) * metres);

/** Position in a runway's own axes: metres from its middle, along its heading and to the right. */
export function runwayFrame(runway, point) {
  const [x, y] = offset(runway.centre, point), s = Math.sin(runway.heading * RAD), c = Math.cos(runway.heading * RAD);
  return { along: x * s + y * c, across: x * c - y * s };
}
export function onRunway(runway, point, margin = 0) {
  const { along, across } = runwayFrame(runway, point);
  return Math.abs(along) <= runway.length / 2 + margin && Math.abs(across) <= runway.width / 2 + margin;
}
/** The four corners, closed, of a rectangle around a point. */
export function rectangle(centre, heading, length, width) {
  const s = Math.sin(heading * RAD), c = Math.cos(heading * RAD);
  return [[1, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => { const l = a * length / 2, w = b * width / 2; return move(centre, l * s + w * c, l * c - w * s); });
}

export const lineLength = line => line.reduce((sum, p, i) => (i ? sum + distanceM(line[i - 1], p) : 0), 0);
/**
 * Nearest place on a line: distance off it (right of its direction is positive in `side`),
 * and metres along it. `near` is where we were a moment ago. It settles which pass is meant
 * when a route uses the same taxiway twice.
 */
export function pointOnLine(line, point, near = null) {
  const [mx, my] = metresPerDegree(point[1]);
  let best = null, bestScore = Infinity, along = 0;
  for (let i = 1; i < line.length; i++) {
    const ax = (line[i - 1][0] - point[0]) * mx, ay = (line[i - 1][1] - point[1]) * my, dx = (line[i][0] - line[i - 1][0]) * mx, dy = (line[i][1] - line[i - 1][1]) * my;
    const length = Math.hypot(dx, dy), t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (length * length))) : 0;
    const x = ax + dx * t, y = ay + dy * t, offM = Math.hypot(x, y), alongM = along + length * t;
    const jump = near === null ? 0 : alongM < near ? near - alongM : Math.max(0, alongM - near - 60);
    const score = offM + jump * 0.2;
    // The line runs (dx, dy); the aircraft is at (-x, -y) from the nearest point.
    if (score < bestScore) { bestScore = score; best = { offM, alongM, side: Math.sign(dx * y - dy * x) * offM, heading: (Math.atan2(dx, dy) / RAD + 360) % 360, segment: i }; }
    along += length;
  }
  return best || { offM: Infinity, alongM: 0, side: 0, heading: 0, segment: 0 };
}
/** Point and direction this many metres along a line. */
export function alongLine(line, metres) {
  let left = Math.max(0, metres);
  for (let i = 1; i < line.length; i++) {
    const d = distanceM(line[i - 1], line[i]);
    if (left <= d || i === line.length - 1) {
      const f = d ? Math.min(1, left / d) : 0, a = line[i - 1], b = line[i];
      return { coord: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading: bearing(a, b), segment: i };
    }
    left -= d;
  }
  return { coord: line[0], heading: 0, segment: 1 };
}
/** The same line with its corners rounded off, for drawing only. */
export function roundCorners(line, radius) {
  const out = [line[0]];
  for (let i = 1; i < line.length - 1; i++) {
    const [a, b, c] = [line[i - 1], line[i], line[i + 1]], before = distanceM(a, b), after = distanceM(b, c);
    if (!before || !after) continue;
    const angle = Math.abs(turnAngle(bearing(a, b), bearing(b, c)));
    if (angle < 12) { out.push(b); continue; }
    const cut = Math.min(radius * Math.tan(Math.min(angle, 150) * RAD / 2), before / 2, after / 2), at = (p, f) => [b[0] + (p[0] - b[0]) * f, b[1] + (p[1] - b[1]) * f];
    const p = at(a, cut / before), q = at(c, cut / after);
    for (let k = 0; k <= 10; k++) { const t = k / 10, u = 1 - t; out.push([u * u * p[0] + 2 * u * t * b[0] + t * t * q[0], u * u * p[1] + 2 * u * t * b[1] + t * t * q[1]]); }
  }
  out.push(line.at(-1));
  return out;
}
/** Part of a line between two distances along it. */
export function slice(line, fromM, toM) {
  const a = alongLine(line, fromM), b = alongLine(line, Math.max(fromM, toM));
  return [a.coord, ...line.slice(a.segment, b.segment), b.coord];
}
