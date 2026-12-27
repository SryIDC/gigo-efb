// Turns the simulator's raw airport layout (electron/sim-facilities.cjs) into a map and a
// taxi graph. Geometry comes from the installed scenery, so the aircraft sits on the line it
// is really on. No page code in here.
import { move, runwayFrame, bearing, distanceM, pointOnLine, turnAngle } from "./geo.js";
import { cleanLabel, runwayEnds, finishGraph } from "./taxi-route.js";

const PATH = { taxi: 1, runway: 2, parking: 3, path: 4, closed: 5, vehicle: 6, road: 7, painted: 8 };
const HOLDS = { 2: "hold", 4: "ils", 5: "hold", 6: "ils" }; // 5 and 6 are not painted, but are still stopping places
const GATES = new Set([8, 9, 10, 15]), VEHICLE_SPOTS = new Set([12, 13]);
const median = list => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };

// ---------- self check ----------
// Taxi points are metres from the airport's reference point, but runways are given in degrees.
// The points along each runway must therefore land on its centreline. Microsoft's documents
// disagree with each other about the axes, so every reading is tried and the runways decide.
const round = radius => (from, east, north) => { const d = radius * Math.PI / 180, lat = from[1] + north / d; return [from[0] + east / (d * Math.cos(from[1] * Math.PI / 180)), lat]; };
const READINGS = {
  axes: { "x east": p => [p.x, p.z], "x north": p => [p.z, p.x] },
  scale: { wgs84: move, sphere: round(6371000), "equator sphere": round(6378137) },
  heading: { true: (h, magvar) => h, "magnetic +": (h, magvar) => h + magvar, "magnetic -": (h, magvar) => h - magvar }
};
export function calibrate(layout) {
  const samples = [];
  for (const path of layout.paths) {
    if (path.type !== PATH.runway) continue;
    const runway = layout.runways.find(r => r.ends.includes(path.runway));
    for (const i of [path.start, path.end]) if (runway && layout.points[i]) samples.push([layout.points[i], runway]);
  }
  const origin = [layout.lon, layout.lat];
  const error = (axes, scale, heading) => median(samples.map(([p, r]) => {
    const f = runwayFrame({ centre: [r.lon, r.lat], heading: READINGS.heading[heading](r.heading, layout.magvar || 0) }, READINGS.scale[scale](origin, ...READINGS.axes[axes](p)));
    return Math.hypot(f.across, Math.max(0, Math.abs(f.along) - r.length / 2 - 60));
  }));
  let best = { axes: "x east", scale: "wgs84", heading: "true" };
  best.errorM = samples.length > 1 ? error(best.axes, best.scale, best.heading) : null;
  if (best.errorM !== null) for (const axes in READINGS.axes) for (const scale in READINGS.scale) for (const heading in READINGS.heading) {
    const errorM = error(axes, scale, heading);
    // The normal reading stands unless another is clearly better, so noise cannot flip it.
    if (errorM < best.errorM - 0.3 && errorM < best.errorM * 0.6) best = { axes, scale, heading, errorM };
  }
  return { ...best, samples: samples.length };
}

// ---------- stands ----------
const LETTER = code => (code >= 12 && code <= 37 ? String.fromCharCode(53 + code) : "");
const COMPASS = ["", "", "N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export function standLabel(p) {
  return `${LETTER(p.name) || COMPASS[p.name] || ""}${p.number || ""}${LETTER(p.suffix)}` || "";
}

// ---------- map and graph ----------
const feature = (type, coordinates, properties) => ({ type: "Feature", properties, geometry: { type, coordinates } });

/** Joins short pieces of the same taxiway into long lines, so names and corners draw properly. */
function chains(edges, key) {
  const groups = new Map(), out = [];
  for (const e of edges) { const k = key(e); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  for (const list of groups.values()) {
    const at = new Map();
    for (const e of list) for (const n of [e.a, e.b]) { if (!at.has(n)) at.set(n, []); at.get(n).push(e); }
    const used = new Set();
    const walk = (start, edge) => {
      const nodes = [start];
      for (let n = start, e = edge; e && !used.has(e);) {
        used.add(e); n = e.a === n ? e.b : e.a; nodes.push(n);
        const next = at.get(n); e = next.length === 2 ? next.find(x => !used.has(x)) : null;
      }
      out.push({ nodes, edge });
    };
    for (const [n, es] of at) if (es.length !== 2) for (const e of es) if (!used.has(e)) walk(n, e);
    for (const e of list) if (!used.has(e)) walk(e.a, e); // closed loops
  }
  return out;
}

export function buildSimAirport(layout) {
  const calibration = calibrate(layout), origin = [layout.lon, layout.lat];
  const place = p => READINGS.scale[calibration.scale](origin, ...READINGS.axes[calibration.axes](p));
  const runways = layout.runways.filter(r => r.length > 0 && r.width > 0).map(r => {
    const heading = (READINGS.heading[calibration.heading](r.heading, layout.magvar || 0) + 360) % 360;
    return { name: r.ends.filter(Boolean).join("/"), ends: r.ends, centre: [r.lon, r.lat], heading, length: r.length, width: r.width, thresholds: r.thresholds || [0, 0] };
  });

  const nodes = layout.points.map(p => ({ coord: p ? place(p) : origin, edges: [], runways: new Set(), hold: p ? HOLDS[p.type] || "" : "" }));
  const firstStand = nodes.length, stands = [];
  layout.parking.forEach((p, i) => {
    nodes.push({ coord: p ? place(p) : origin, edges: [], runways: new Set(), hold: "" });
    if (p && !VEHICLE_SPOTS.has(p.type)) stands.push({ node: firstStand + i, coord: nodes.at(-1).coord, label: standLabel(p), heading: p.heading, radiusM: p.radius, gate: GATES.has(p.type) });
  });

  const edges = [], extras = [];
  for (const p of layout.paths) {
    const a = p.start, b = p.type === PATH.parking ? firstStand + p.end : p.end;
    if (!nodes[a] || !nodes[b] || a === b || (p.type !== PATH.parking && b >= firstStand)) continue;
    const name = p.type === PATH.runway ? "" : (layout.names[p.name] || "").trim();
    const width = p.width || (p.left + p.right) || 0;
    if ([PATH.closed, PATH.vehicle, PATH.road, PATH.painted].includes(p.type)) { extras.push({ a, b, kind: p.type === PATH.closed ? "closed" : p.type === PATH.painted ? "painted" : "service", width }); continue; }
    const runway = p.type === PATH.runway, strip = runway ? runways.find(r => r.ends.includes(p.runway)) : null;
    edges.push({ a, b, length: distanceM(nodes[a].coord, nodes[b].coord), runway, ends: runway ? strip?.ends || runwayEnds(p.runway) : [], labels: new Set(name ? [cleanLabel(name)] : []), name: runway ? strip?.name || p.runway : name,
      kind: p.type === PATH.parking ? "lead-in" : "taxi", width, shift: p.left && p.right ? (p.right - p.left) / 2 : 0 });
  }

  const graph = finishGraph({ nodes, edges, runways, stands });
  // One bar per holding point, across the taxiway it is on.
  graph.holds = nodes.slice(0, firstStand).flatMap((n, i) => {
    if (!n.hold || !n.edges.length) return [];
    const e = graph.edges[n.edges.find(x => graph.edges[x].name) ?? n.edges[0]], other = nodes[e.a === i ? e.b : e.a];
    return [{ node: i, coord: n.coord, label: "", ils: n.hold === "ils", heading: bearing(other.coord, n.coord), width: e.width || 23 }];
  });

  return { source: "simulator", name: layout.name, features: drawnFeatures(graph, extras), extras, graph, calibration };
}
function drawnFeatures(graph, extras) {
  const line = c => c.nodes.map(n => graph.nodes[n].coord), wide = v => Math.round(v * 2) / 2, features = [];
  for (const c of chains(graph.edges.filter(e => !e.runway), e => `${e.kind}|${e.name}|${wide(e.width)}|${e.shift}`)) {
    const lead = c.edge.kind === "lead-in";
    features.push(feature("LineString", line(c), { aeroway: lead ? "lead-in" : "taxiway", ref: c.edge.name, width: c.edge.width || (lead ? 8 : 20), shift: c.edge.shift }));
  }
  for (const c of chains(extras, e => `${e.kind}|${wide(e.width)}`)) features.push(feature("LineString", line(c), { aeroway: c.edge.kind, width: c.edge.width || 6 }));
  return features;
}
/**
 * Sceneries leave taxiways unnamed or give them made-up names, while controllers use the real
 * ones. Finds the mapped name of each taxiway and stand, only where exactly one clearly lies on
 * the same line. Returns how many were unnamed and how many differ.
 */
export function matchNames(airport, mapped) {
  const { nodes, edges, stands } = airport.graph, known = mapped.edges.filter(e => !e.runway && e.name && e.name.length <= 4);
  const count = { unnamed: 0, different: 0 };
  const note = (item, sim, real) => { item.sim = sim; item.real = real; if (!sim) count.unnamed++; else if (cleanLabel(sim) !== cleanLabel(real)) count.different++; };
  for (const e of edges) {
    if (e.runway || e.kind !== "taxi" || e.length < 15) continue;
    const a = nodes[e.a].coord, b = nodes[e.b].coord, middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], found = new Set();
    for (const m of known) {
      const p = mapped.nodes[m.a].coord, q = mapped.nodes[m.b].coord;
      if (Math.abs(p[1] - middle[1]) * 111000 > m.length + 20 || pointOnLine([p, q], middle).offM > 8) continue;
      const angle = Math.abs(turnAngle(m.bearing, e.bearing));
      if (angle < 20 || angle > 160) found.add(m.name);
    }
    if (found.size === 1) note(e, e.name, [...found][0]);
  }
  for (const s of stands) {
    const near = mapped.stands.filter(m => m.label && distanceM(m.coord, s.coord) < 12), names = new Set(near.map(m => cleanLabel(m.label)));
    if (names.size === 1) note(s, s.label, near[0].label);
  }
  return count;
}
/** Shows real names or the scenery's own. Either one fills in where the other has none. */
export function useNames(airport, real) {
  for (const e of airport.graph.edges) if (e.real) { e.name = real ? e.real : e.sim || e.real; e.labels = new Set([cleanLabel(e.name)]); }
  for (const s of airport.graph.stands) if (s.real) s.label = real ? s.real : s.sim || s.real;
  airport.features = drawnFeatures(airport.graph, airport.extras);
}

/** Largest difference between two sources over the runways they share, in metres. */
export function runwayDisagreement(a, b) {
  const gaps = a.flatMap(r => { const s = b.find(x => x.ends.some(e => r.ends.includes(e))); return s ? [Math.abs(runwayFrame(r, s.centre).across)] : []; });
  return gaps.length ? Math.max(...gaps) : null;
}
