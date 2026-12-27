// The planned route as a line you can measure along: where the aircraft is on it, and what the
// plan says for that place. Positions are { lat, lon }, distances nautical miles. No page code in here.
import { distanceNm } from "./radar-data.js";

const R = 3440.065, rad = Math.PI / 180, nm = (a, b) => distanceNm([a.lat, a.lon], [b.lat, b.lon]);
export function courseTo(a, b) {
  const y = Math.sin((b.lon - a.lon) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lon - a.lon) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}
const placed = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon);

/** Null without at least two placed points. Each point has atNm, its distance from the departure. */
export function buildRoute(ofp) {
  if (!placed(ofp?.origin) || !placed(ofp?.destination)) return null;
  const fixes = ofp.fixes.filter(placed), end = fixes.at(-1);
  // SimBrief's last entry is the destination itself, with the planned time and fuel for landing.
  const arrival = end?.ident === ofp.destination.icao ? fixes.pop() : null;
  const points = [
    { ident: ofp.origin.icao, lat: ofp.origin.lat, lon: ofp.origin.lon, altitudeFt: ofp.origin.elevationFt ?? 0, elapsedSec: 0, fuelOnBoard: ofp.fuel?.Takeoff ?? null },
    ...fixes.map(f => ({ ...f })),
    { ident: ofp.destination.icao, lat: ofp.destination.lat, lon: ofp.destination.lon, altitudeFt: ofp.destination.elevationFt ?? 0, elapsedSec: arrival?.elapsedSec ?? ofp.enrouteSec ?? null, fuelOnBoard: arrival?.fuelOnBoard ?? ofp.fuel?.Landing ?? null }
  ];
  let sum = 0;
  points.forEach((p, i) => { if (i) sum += nm(points[i - 1], p); p.atNm = sum; });
  return sum > 0 ? { points, totalNm: sum } : null;
}

/** The nearest place on the route. `near` is the last known distance along it, which settles routes that cross themselves. */
export function locate(route, at, near = null) {
  let best = null;
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1], b = route.points[i], length = b.atNm - a.atNm;
    const d = nm(a, at) / R, angle = (courseTo(a, at) - courseTo(a, b)) * rad;
    const across = Math.asin(Math.sin(d) * Math.sin(angle)), along = Math.atan2(Math.sin(d) * Math.cos(angle), Math.cos(d)) * R;
    const inside = Math.max(0, Math.min(length, along));
    const offNm = inside === along ? Math.abs(across) * R : nm(inside ? b : a, at);
    const alongNm = a.atNm + inside, cost = offNm + (near === null ? 0 : Math.min(20, Math.abs(alongNm - near) * .1));
    if (!best || cost < best.cost - 1e-9) best = { cost, offNm, alongNm, next: i };
  }
  return { offNm: best.offNm, alongNm: best.alongNm, remainingNm: route.totalNm - best.alongNm, next: route.points[best.next], nextNm: route.points[best.next].atNm - best.alongNm };
}

/** A planned value (altitudeFt, elapsedSec, fuelOnBoard) at a distance along the route, between the points that have one. */
export function plannedAt(route, atNm, key) {
  let before = null;
  for (const p of route.points) {
    if (!Number.isFinite(p[key])) continue;
    if (p.atNm >= atNm) return before && p.atNm > before.atNm ? before[key] + (p[key] - before[key]) * (atNm - before.atNm) / (p.atNm - before.atNm) : p[key];
    before = p;
  }
  return before ? before[key] : null;
}
/** The point on the great circle between the route's points. */
export function positionAt(route, atNm) {
  const x = Math.max(0, Math.min(route.totalNm, atNm)), i = Math.max(1, route.points.findIndex(p => p.atNm >= x - 1e-9)), a = route.points[i - 1], b = route.points[i];
  const length = (b.atNm - a.atNm) / R; if (length < 1e-9) return { lat: b.lat, lon: b.lon };
  const f = (x - a.atNm) / (b.atNm - a.atNm), A = Math.sin((1 - f) * length) / Math.sin(length), B = Math.sin(f * length) / Math.sin(length);
  const p = s => A * s(a) + B * s(b), X = p(q => Math.cos(q.lat * rad) * Math.cos(q.lon * rad)), Y = p(q => Math.cos(q.lat * rad) * Math.sin(q.lon * rad)), Z = p(q => Math.sin(q.lat * rad));
  return { lat: Math.atan2(Z, Math.hypot(X, Y)) / rad, lon: Math.atan2(Y, X) / rad };
}
/** Seconds left to the destination: from the plan's own timing, or from the ground speed without one. */
export function secondsLeft(route, alongNm, groundSpeedKt = null) {
  const end = route.points.at(-1).elapsedSec, now = plannedAt(route, alongNm, "elapsedSec"), left = route.totalNm - alongNm;
  if (Number.isFinite(end) && now !== null) return Math.max(0, end - now);
  return groundSpeedKt > 60 ? left / groundSpeedKt * 3600 : null;
}

/** Fuel against the plan, in the plan's units. Arrival fuel is what is on board now less what the plan still burns. */
export function fuelCheck(route, alongNm, onBoard) {
  const planned = plannedAt(route, alongNm, "fuelOnBoard"), end = route.points.at(-1).fuelOnBoard;
  if (planned === null || !Number.isFinite(end) || !Number.isFinite(onBoard)) return null;
  return { planned, difference: onBoard - planned, arrival: onBoard - (planned - end), plannedArrival: end };
}
