// Taxi clearance parsing, the taxi graph and routing. No map or page code in here.
import { distanceM, bearing, turnAngle, onRunway, runwayFrame, pointOnLine, alongLine, slice, lineLength, metresPerDegree } from "./geo.js";
export { distanceM, pointOnLine };

// ---------- clearance text ----------
const FILLER = new Set(["VIA", "TO", "TAXI", "TAXIWAY", "TAXIWAYS", "TWY", "TAXILANE", "RUNWAY", "RWY", "THEN", "AND", "HOLDING", "POINT", "POSITION", "HOLD", "SHORT", "OF", "AT", "THE", "FROM", "ON", "CROSS", "CLEARED", "INTO", "ONTO", "FULL", "LENGTH", "CONTINUE", "JOIN"]);
const STAND_WORDS = new Set(["GATE", "STAND", "PARKING", "SPOT", "BAY", "DOCK"]);
const RUNWAY = /^\d{1,2}[LRC]?(?:\/\d{1,2}[LRC]?)?$/;
const LETTERS = { ALPHA: "A", ALFA: "A", BRAVO: "B", CHARLIE: "C", DELTA: "D", ECHO: "E", FOXTROT: "F", GOLF: "G", HOTEL: "H", INDIA: "I", JULIET: "J", JULIETT: "J", KILO: "K", LIMA: "L", MIKE: "M", NOVEMBER: "N", OSCAR: "O", PAPA: "P", QUEBEC: "Q", ROMEO: "R", SIERRA: "S", TANGO: "T", UNIFORM: "U", VICTOR: "V", WHISKEY: "W", WHISKY: "W", XRAY: "X", YANKEE: "Y", ZULU: "Z" };
const DIGITS = { ZERO: "0", ONE: "1", TWO: "2", THREE: "3", TREE: "3", FOUR: "4", FOWER: "4", FIVE: "5", FIFE: "5", SIX: "6", SEVEN: "7", EIGHT: "8", NINE: "9", NINER: "9" };
const SIDES = { LEFT: "L", RIGHT: "R", CENTER: "C", CENTRE: "C" };
const runwayEnd = text => text.replace(/^(\d)(?=[LRC]?$)/, "0$1");
export const cleanLabel = value => String(value || "").toUpperCase().replace(/^(?:TAXIWAY|TAXILANE|TWY)\s*/, "").replace(/[^A-Z0-9]/g, "");
/** "18L/36R" to ["18L", "36R"]. */
export const runwayEnds = value => String(value || "").toUpperCase().replace(/^(?:RUNWAY|RWY)\s*/, "").split("/").map(s => runwayEnd(s.trim())).filter(s => /^\d{2}[LRC]?$/.test(s));
export const isRunwayToken = token => RUNWAY.test(String(token || ""));
export const isStandWord = word => STAND_WORDS.has(String(word || "").toUpperCase());

/** Spoken words to names: "alpha one, runway one eight left" to "A1 , RUNWAY 18L". */
function spokenToWritten(words) {
  const out = [];
  let spoken = "";
  for (const word of words) {
    if (LETTERS[word]) { spoken = "letter"; out.push(LETTERS[word]); }
    else if (spoken === "letter" && /^\d{1,2}$/.test(word)) { out[out.length - 1] += word; spoken = ""; } // "Alpha 1"
    else if (DIGITS[word]) { if (spoken) out[out.length - 1] += DIGITS[word]; else out.push(DIGITS[word]); spoken = "digit"; }
    else if (SIDES[word] && /^\d{1,2}$/.test(out.at(-1) || "")) { out[out.length - 1] += SIDES[word]; spoken = ""; }
    else { out.push(word); spoken = ""; }
    if (word.endsWith(",")) spoken = "";
  }
  return out;
}
/**
 * "Taxi via H, K, M, cross runway 09, hold short RWY 18L" to
 * { tokens: ["H", "K", "M"], hold: "18L", cross: ["09"], from: "", to: "" }.
 * `from` and `to` are stands named before and after the taxiways.
 */
export function parseClearance(value) {
  const words = spokenToWritten(String(value || "").toUpperCase().replace(/X-RAY/g, "XRAY").replace(/([A-Z0-9])-(?=[A-Z0-9])/g, "$1 ").replace(/([,;])/g, " $1 ").split(/[\s>→]+/).map(w => w.replace(/[^A-Z0-9/,;]/g, "")).filter(Boolean)).filter(w => !/^[,;]$/.test(w));
  const out = { tokens: [], hold: "", cross: [], from: "", to: "" };
  let mode = "";
  for (const word of words) {
    if (word === "SHORT" || word === "HOLDING") mode = "hold";
    else if (word === "CROSS" || word === "CROSSING") mode = "cross";
    else if (STAND_WORDS.has(word)) mode = "stand";
    else if (["VIA", "THEN", "TAXI"].includes(word)) mode = "";
    if (FILLER.has(word) || STAND_WORDS.has(word) || word === "CROSSING") continue;
    const token = RUNWAY.test(word) && mode !== "stand" ? word.split("/").map(runwayEnd).join("/") : word;
    if (mode === "hold") {
      // "Holding point B1, runway 07" names the point and the runway. The point is the exact one.
      if (!out.hold || isRunwayToken(out.hold)) out.hold = token;
      if (!isRunwayToken(token)) { mode = "hold-runway"; continue; }
    } else if (mode === "hold-runway" && isRunwayToken(token)) { /* the runway that point belongs to */ }
    else if (mode === "cross") { if (isRunwayToken(token)) out.cross.push(token); else if (out.tokens.at(-1) !== token) out.tokens.push(token); }
    else if (mode === "stand") { if (out.tokens.length) out.to = token; else out.from = token; }
    else if (out.tokens.at(-1) !== token) out.tokens.push(token); // A clearance can come back to a taxiway: A, B, A.
    mode = "";
  }
  return out;
}
/** Finds a taxi clearance in an ATC message, or null. Only the part that names the way is used. */
export function clearanceFromMessage(message) {
  const text = String(message || "").toUpperCase().replace(/\bAT\b(?=\s+(?:PILOT|YOUR))/g, "");
  const via = text.match(/\bVIA\b([^.]*)/);
  if (!via || !/\bTAXI\b|\bHOLD|\bRUNWAY\b|\bRWY\b|\bSTAND\b|\bGATE\b/.test(text)) return null;
  const way = parseClearance(via[1].split(/\b(?:CONTACT|QNH|MONITOR|INFORMATION|SQUAWK|CAUTION|GIVE WAY|FOLLOW|READBACK|READ BACK|ADVISE)\b/)[0]);
  const before = parseClearance(text.slice(0, via.index).match(/\b(?:HOLD(?:ING)?\s+(?:SHORT|POINT|POSITION)|RUNWAY|RWY|STAND|GATE|PARKING)\b.*$/)?.[0] || "");
  const tokens = way.tokens.filter(t => isRunwayToken(t) || /^(?:[A-Z]{1,3}\d{0,2}[A-Z]?|LINK\d*)$/.test(t));
  if (!tokens.length) return null;
  return { tokens, cross: [...before.cross, ...way.cross], from: "", hold: way.hold || before.hold || before.tokens.find(isRunwayToken) || "", to: way.to || before.from || before.to };
}

// ---------- OpenStreetMap to GeoJSON ----------
const POLYGONS = new Set(["apron", "runway", "taxiway", "taxilane", "terminal", "parking_position"]);
/** What to ask OpenStreetMap for around an airport. */
export function surfaceQuery(centre) {
  // Airport boundaries are often missing or mis-tagged, so search around the coordinates.
  const around = `around:6500,${centre[1].toFixed(5)},${centre[0].toFixed(5)}`;
  return `[out:json][timeout:60];(way(${around})["aeroway"~"^(runway|taxiway|taxilane|apron|holding_position|terminal|parking_position)$"];node(${around})["aeroway"~"^(parking_position|gate|holding_position)$"];relation(${around})["aeroway"~"^(runway|taxiway|taxilane|apron|terminal|parking_position)$"];);out geom;`;
}
export function surfaceFeatures(elements) {
  const features = new Map();
  const shape = (geometry, polygon) => {
    const line = geometry.map(p => [p.lon, p.lat]);
    const closed = line.length >= 4 && line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1];
    return closed && polygon ? { type: "Polygon", coordinates: [line] } : { type: "LineString", coordinates: line };
  };
  for (const el of elements || []) {
    const tags = el.tags || {}, kind = String(tags.aeroway || "").toLowerCase(), width = parseFloat(tags.width);
    const properties = { ref: tags.ref || tags.local_ref || tags.gate || "", name: tags.name || "", aeroway: tags.parking ? "parking-area" : kind };
    if (kind === "taxiway" || kind === "taxilane") properties.width = width > 4 && width < 100 ? width : kind === "taxilane" ? 15 : 22;
    if (kind === "runway") properties.width = width > 5 && width < 120 ? width : 45;
    if (el.type === "way" && el.geometry?.length > 1) {
      // A closed taxiway is a loop unless it is marked as an area.
      const area = POLYGONS.has(kind) && (!/^(taxiway|taxilane|runway)$/.test(kind) || tags.area === "yes");
      features.set(`way/${el.id}`, { type: "Feature", properties, geometry: shape(el.geometry, area || !!tags.parking) });
    } else if (el.type === "node" && Number.isFinite(el.lon) && Number.isFinite(el.lat)) {
      features.set(`node/${el.id}`, { type: "Feature", properties, geometry: { type: "Point", coordinates: [el.lon, el.lat] } });
    } else if (el.type === "relation") {
      for (const member of el.members || []) {
        // Each member is its own shape. A way that is also returned directly is kept once.
        const key = `way/${member.ref}`;
        if (member.type !== "way" || member.role === "inner" || !(member.geometry?.length > 1) || features.has(key)) continue;
        features.set(key, { type: "Feature", properties, geometry: shape(member.geometry, true) });
      }
    }
  }
  return [...features.values()];
}

// ---------- graph ----------
const SNAP_M = 6;
const taxiLabels = p => new Set([p.ref, p.name].filter(Boolean).flatMap(v => String(v).split(/[;/]/)).map(cleanLabel).filter(Boolean));

/** One rectangle per runway from its mapped centreline, which is often split into several pieces. */
function mappedRunways(features) {
  const parts = new Map();
  for (const f of features) {
    if (f.properties.aeroway !== "runway" || f.geometry.type !== "LineString") continue;
    const name = String(f.properties.ref || f.properties.name || "").trim(), key = name || `#${parts.size}`;
    const part = parts.get(key) || { name, points: [], width: 0 };
    part.points.push(...f.geometry.coordinates); part.width = Math.max(part.width, f.properties.width || 45);
    parts.set(key, part);
  }
  return [...parts.values()].map(({ name, points, width }) => {
    const far = from => points.reduce((best, p) => (distanceM(from, p) > distanceM(from, best) ? p : best), from);
    let a = far(points[0]), b = far(a);
    const ends = runwayEnds(name);
    // The first name belongs to the end where that heading starts.
    if (ends[0] && Math.abs(turnAngle(bearing(a, b), parseInt(ends[0], 10) * 10)) > 90) [a, b] = [b, a];
    return { name, ends, centre: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], heading: bearing(a, b), length: distanceM(a, b), width, thresholds: [0, 0] };
  });
}

export function buildTaxiGraph(features) {
  const nodes = [], edges = [], grid = new Map(), holds = [], stands = [], leadIns = [];
  const first = features.find(f => f.geometry?.type === "LineString")?.geometry.coordinates[0] || [0, 0];
  const [mx, my] = metresPerDegree(first[1]), cellLat = SNAP_M / my, cellLon = SNAP_M / mx;
  // A grid lookup instead of comparing every point with every other point.
  function nodeFor(coord) {
    const cx = Math.floor(coord[0] / cellLon), cy = Math.floor(coord[1] / cellLat);
    let best = -1, bestDistance = SNAP_M;
    for (let x = cx - 1; x <= cx + 1; x++) for (let y = cy - 1; y <= cy + 1; y++) {
      for (const i of grid.get(`${x}:${y}`) || []) {
        const d = distanceM(nodes[i].coord, coord);
        if (d < bestDistance) { bestDistance = d; best = i; }
      }
    }
    if (best >= 0) return best;
    const key = `${cx}:${cy}`, index = nodes.push({ coord, edges: [], runways: new Set() }) - 1;
    if (grid.has(key)) grid.get(key).push(index); else grid.set(key, [index]);
    return index;
  }
  for (const f of features) {
    const p = f.properties || {}, kind = p.aeroway, point = f.geometry?.type === "Point";
    // A stand drawn as a line is its lead-in line: it says exactly where to turn and where to stop.
    if (kind === "parking_position" && f.geometry?.type === "LineString") { leadIns.push([f.geometry.coordinates, p.ref || p.name || ""]); continue; }
    if (kind === "holding_position" && point) holds.push({ coord: f.geometry.coordinates, label: p.ref || p.name || "", ils: false });
    if ((kind === "parking_position" || kind === "gate") && point && (p.ref || p.name)) stands.push({ node: -1, coord: f.geometry.coordinates, label: p.ref || p.name, gate: kind === "gate" });
    if (!["taxiway", "taxilane", "runway"].includes(kind) || f.geometry?.type !== "LineString") continue;
    const runway = kind === "runway", ends = runway ? runwayEnds(p.ref || p.name) : [], labels = runway ? new Set() : taxiLabels(p), name = String(p.ref || p.name || "").trim();
    const line = f.geometry.coordinates;
    let from = nodeFor(line[0]);
    for (let i = 1; i < line.length; i++) {
      const to = nodeFor(line[i]);
      if (to === from) continue;
      edges.push({ a: from, b: to, length: distanceM(nodes[from].coord, nodes[to].coord), runway, ends, labels, name, kind: "taxi", width: p.width || 0, shift: 0 });
      from = to;
    }
  }
  const joined = i => edges.some(e => e.a === i || e.b === i);
  for (const [line, label] of leadIns) {
    const ids = line.map(nodeFor);
    // It ends at the stand, so the end that touches a taxiway is the start.
    if (joined(ids.at(-1)) && !joined(ids[0])) ids.reverse();
    const last = ids.at(-1), before = ids.findLast(i => i !== last);
    if (before === undefined) continue;
    for (let i = 1; i < ids.length; i++) if (ids[i] !== ids[i - 1]) edges.push({ a: ids[i - 1], b: ids[i], length: distanceM(nodes[ids[i - 1]].coord, nodes[ids[i]].coord), runway: false, ends: [], labels: new Set(), name: "", kind: "lead-in", width: 0, shift: 0 });
    const old = stands.findIndex(s => label && cleanLabel(s.label) === cleanLabel(label) && distanceM(s.coord, nodes[last].coord) < 80);
    if (old >= 0) stands.splice(old, 1); // the same stand as a bare point, which is less exact
    stands.push({ node: last, coord: nodes[last].coord, label, heading: bearing(nodes[before].coord, nodes[last].coord), radiusM: 0, gate: false });
  }
  const graph = finishGraph({ nodes, edges, runways: mappedRunways(features), stands });
  // A bar needs the direction of the taxiway it lies across.
  graph.holds = holds.map(hold => {
    let best = 25, on = null;
    for (const e of graph.edges) { if (e.runway) continue; const at = pointOnLine([nodes[e.a].coord, nodes[e.b].coord], hold.coord); if (at.offM < best) { best = at.offM; on = { heading: at.heading, width: e.width || 22 }; } }
    return on ? { ...hold, ...on } : hold;
  });
  return graph;
}

/** Splits taxiways where they cross a runway, marks what lies on a runway, and links everything up. */
export function finishGraph({ nodes, edges, runways, stands }) {
  const done = [];
  for (const e of edges) {
    let pieces = [e];
    if (!e.runway) for (const r of runways) pieces = pieces.flatMap(p => {
      const a = runwayFrame(r, nodes[p.a].coord), b = runwayFrame(r, nodes[p.b].coord);
      if (a.across * b.across >= 0 || onRunway(r, nodes[p.a].coord) || onRunway(r, nodes[p.b].coord)) return [p];
      const f = a.across / (a.across - b.across);
      if (Math.abs(a.along + (b.along - a.along) * f) > r.length / 2) return [p];
      const from = nodes[p.a].coord, to = nodes[p.b].coord;
      const middle = nodes.push({ coord: [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f], edges: [], runways: new Set(), hold: "" }) - 1;
      return [{ ...p, b: middle, length: p.length * f }, { ...p, a: middle, length: p.length * (1 - f) }];
    });
    done.push(...pieces);
  }
  done.forEach((e, i) => { nodes[e.a].edges.push(i); nodes[e.b].edges.push(i); e.bearing = bearing(nodes[e.a].coord, nodes[e.b].coord); });
  for (const n of nodes) if (n.edges.length) for (const r of runways) if (onRunway(r, n.coord, 1)) n.runways.add(r.name || "runway");
  return { nodes, edges: done, runways, stands, holds: [] };
}

/** Matches a cleared name to edges: a runway by either end, a taxiway by its exact label. */
function matcher(graph, token) {
  const ends = isRunwayToken(token) ? runwayEnds(token) : [];
  if (ends.length && graph.runways.some(r => ends.some(x => r.ends.includes(x)))) return { runway: true, strip: graph.runways.find(r => ends.some(x => r.ends.includes(x))), test: e => e.runway && ends.some(x => e.ends.includes(x)) };
  const label = cleanLabel(token);
  return graph.edges.some(e => e.labels.has(label)) ? { runway: false, test: e => e.labels.has(label) } : null;
}
export function findStands(graph, name) {
  const wanted = cleanLabel(name).replace(/^(?:GATE|STAND|PARKING)/, "");
  const exact = graph.stands.filter(s => cleanLabel(s.label) === wanted);
  return exact.length ? exact : graph.stands.filter(s => cleanLabel(s.label).replace(/^\D+/, "") === wanted);
}

class Heap {
  items = [];
  push(cost, value) {
    const a = this.items; let i = a.push([cost, value]) - 1;
    while (i && a[(i - 1) >> 1][0] > a[i][0]) { const p = (i - 1) >> 1; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.items, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        let c = 2 * i + 1;
        if (c >= a.length) break;
        if (c + 1 < a.length && a[c + 1][0] < a[c][0]) c++;
        if (a[c][0] >= a[i][0]) break;
        [a[c], a[i]] = [a[i], a[c]]; i = c;
      }
    }
    return top;
  }
}

const OFF_ROUTE = 8;          // leaving the cleared taxiway costs this much more than staying on it
const MAX_GAP_M = 300;        // more than this off the clearance means the pieces do not connect
const START_RANGE_M = 300;
const HOLD_BACK_M = 90, HOLD_BACK_TAXIWAY_M = 40; // used only where no holding point is known
/** An airliner cannot turn back on itself, so sharp corners cost extra distance. */
const cornerCost = angle => (angle > 135 ? 600 : angle > 105 ? 80 : 0);

/**
 * Finds the best way to follow a clearance. `aircraft` is { coord, heading }, a [lon, lat]
 * pair, or null to start at the end of the first taxiway.
 * Returns { error } or { line, legs, lengthM, hold, crossings, offRouteM, from, stand }.
 */
export function planTaxiRoute(graph, clearance, aircraft = null) {
  const names = [...clearance.tokens], { nodes, edges, runways } = graph;
  const plane = Array.isArray(aircraft) ? { coord: aircraft, heading: null } : aircraft;
  if (!edges.some(e => !e.runway)) return { error: "This airport has no taxiway centrelines in the data, so no route can be drawn." };
  const missing = token => ({ error: `${isRunwayToken(token) ? "Runway" : "Taxiway"} ${token} is not in the data for this airport.` });
  const steps = [];
  for (const token of names) {
    const match = matcher(graph, token);
    if (!match) return missing(token);
    steps.push({ token, ...match });
  }
  let limit = null; // where the clearance stops
  if (clearance.hold) {
    const match = matcher(graph, clearance.hold), point = graph.holds.find(x => x.label && cleanLabel(x.label) === cleanLabel(clearance.hold));
    if (!match && !point) return { error: `Hold-short point ${clearance.hold} is not in the data for this airport.` };
    limit = { token: clearance.hold, ...match, point };
  }
  // A clearance that ends with a runway goes up to it, not along it.
  if (steps.length > 1 && steps.at(-1).runway) { const last = steps.pop(); limit ??= last; }
  const goals = clearance.to && !limit ? findStands(graph, clearance.to) : [];
  if (clearance.to && !limit && !goals.length) return { error: `Stand ${clearance.to} is not in the data for this airport.` };
  if (!steps.length || steps.every(s => s.runway)) return { error: "Enter at least one taxiway." };

  // States are "on this piece, in this direction, this far into the clearance".
  const n = steps.length, layers = n + (goals.length ? 2 : 1);
  const head = d => (d & 1 ? edges[d >> 1].a : edges[d >> 1].b), tail = d => (d & 1 ? edges[d >> 1].b : edges[d >> 1].a);
  const course = d => (d & 1 ? (edges[d >> 1].bearing + 180) % 360 : edges[d >> 1].bearing);
  const touching = test => { const set = new Set(); edges.forEach(e => { if (test(e)) { set.add(e.a); set.add(e.b); } }); return set; };
  /** Dead ends of a taxiway, seen on its own. */
  const tips = (test, except) => {
    const degree = new Map();
    edges.forEach(e => { if (test(e)) for (const v of [e.a, e.b]) degree.set(v, (degree.get(v) || 0) + 1); });
    const found = [...degree].filter(([v, d]) => d === 1 && !except.has(v)).map(([v]) => v);
    return found.length ? found : [...degree.keys()].filter(v => !except.has(v));
  };

  // ---------- where it starts ----------
  const cost = new Float64Array(edges.length * 2 * layers).fill(Infinity), from = new Int32Array(cost.length).fill(-1), heap = new Heap(), starts = new Map();
  const seed = (d, layer, price, point) => { const s = d * layers + layer; if (price < cost[s]) { cost[s] = price; from[s] = -1; starts.set(s, point); heap.push(price, s); } };
  let origin = "taxiway", fromRunway = false, startStand = null;
  const near = plane && graph.stands.find(s => distanceM(s.coord, plane.coord) < Math.max(15, s.radiusM || 0));
  const wantedStart = clearance.from ? findStands(graph, clearance.from)[0] : null;
  const startAt = plane ? plane.coord : wantedStart?.coord || null;
  if (clearance.from && !plane && !wantedStart) return { error: `Stand ${clearance.from} is not in the data for this airport.` };
  if (startAt) {
    startStand = plane ? near : wantedStart;
    fromRunway = !startStand && runways.some(r => onRunway(r, startAt));
    const found = [];
    edges.forEach((e, i) => {
      if (e.runway && !fromRunway) return;
      const at = pointOnLine([nodes[e.a].coord, nodes[e.b].coord], startAt);
      if (at.offM < START_RANGE_M) found.push({ i, ...at });
    });
    found.sort((a, b) => a.offM - b.offM);
    for (const f of found.filter(x => x.offM < found[0].offM + 8).slice(0, 8)) for (const back of [0, 1]) {
      const d = f.i * 2 + back, e = edges[f.i], rest = back ? f.alongM : e.length - f.alongM;
      // Pushed back or parked, the nose can point anywhere. On a taxiway it shows which way we go.
      const against = plane?.heading !== null && plane?.heading !== undefined && !startStand && Math.abs(turnAngle(plane.heading, course(d))) > 100 ? 400 : 0;
      const point = alongLine([nodes[e.a].coord, nodes[e.b].coord], f.alongM).coord;
      seed(d, 0, rest + f.offM * 3 + against, point);
      if (steps[0].test(e)) seed(d, 1, rest + f.offM * 3 + against, point);
    }
    if (starts.size) origin = plane ? "aircraft" : "stand";
  }
  if (!starts.size) {
    const except = steps[1] ? touching(steps[1].test) : limit?.test ? touching(limit.test) : new Set();
    for (const v of tips(steps[0].test, except)) for (const i of nodes[v].edges) if (steps[0].test(edges[i])) seed(i * 2 + (edges[i].a === v ? 0 : 1), 1, edges[i].length, nodes[v].coord);
  }

  // ---------- where it ends ----------
  const onStrip = strip => new Set(nodes.flatMap((v, i) => (v.edges.length && onRunway(strip, v.coord, 1) ? [i] : [])));
  let ends;
  if (goals.length) {
    ends = new Set(goals.map(s => s.node).filter(i => i >= 0));
    if (!ends.size) for (const s of goals) { // OpenStreetMap stands are not joined to a taxiway
      let best = 150, at = -1;
      nodes.forEach((v, i) => { if (!v.edges.length) return; const d = distanceM(v.coord, s.coord); if (d < best) { best = d; at = i; } });
      if (at >= 0) ends.add(at);
    }
  } else if (limit?.point) {
    let best = 60, at = -1;
    nodes.forEach((v, i) => { if (v.edges.length) { const d = distanceM(v.coord, limit.point.coord); if (d < best) { best = d; at = i; } } });
    ends = new Set(at >= 0 ? [at] : []);
  } else if (limit) ends = limit.strip ? onStrip(limit.strip) : touching(limit.test);
  else {
    // Without a limit the route ends where the last taxiway ends or first meets a runway.
    ends = new Set(tips(steps[n - 1].test, n > 1 ? touching(steps[n - 2].test) : new Set()));
    for (const v of touching(steps[n - 1].test)) if (nodes[v].runways.size) ends.add(v);
  }

  // ---------- search ----------
  let last = -1;
  while (heap.items.length) {
    const [c, state] = heap.pop();
    if (c > cost[state]) continue;
    const d = Math.floor(state / layers), layer = state % layers, v = head(d);
    if (layer >= n && ends.has(v)) { last = state; break; }
    for (const i of nodes[v].edges) {
      if (i === d >> 1) continue; // no turning round on the spot
      const e = edges[i], next = i * 2 + (e.a === v ? 0 : 1), corner = cornerCost(Math.abs(turnAngle(course(d), course(next))));
      const relax = (to, price) => { const s = next * layers + to, total = c + price + corner; if (total < cost[s]) { cost[s] = total; from[s] = state; heap.push(total, s); } };
      if (layer < n && steps[layer].test(e)) relax(layer + 1, e.length);
      if (layer === 0) { if (!e.runway || fromRunway) relax(0, e.length * (e.name && !e.runway ? 2 : 1)); }
      else if (layer <= n) {
        if (steps[layer - 1].test(e)) relax(layer, e.length);
        // Short unnamed links between taxiways are common. Runways are never used as a shortcut.
        else if (!e.runway) relax(layer, e.length * OFF_ROUTE);
        if (layer === n && goals.length && !e.runway) relax(n + 1, e.length * (e.name ? 2 : 1));
      } else if (!e.runway) relax(layer, e.length * (e.name ? 2 : 1));
    }
  }
  const apart = { error: `${names.join(", ")} ${names.length > 1 ? "do" : "does"} not connect in that order in the data for this airport.` };
  if (last < 0) return apart;
  const states = [];
  for (let s = last; s >= 0; s = from[s]) states.unshift(s);
  let offRouteM = 0;
  const path = [{ coord: starts.get(states[0]), layer: states[0] % layers, node: -1 }];
  for (const s of states) {
    const d = Math.floor(s / layers), layer = s % layers, e = edges[d >> 1];
    if (layer >= 1 && layer <= n && !steps[layer - 1].test(e)) offRouteM += e.length;
    path.push({ coord: nodes[head(d)].coord, layer, node: head(d) });
  }
  if (offRouteM > MAX_GAP_M) return apart;

  // ---------- distances, stops and crossings ----------
  let line = path.map(p => p.coord), total = 0;
  const at = line.map((p, i) => (total += i ? distanceM(line[i - 1], p) : 0));
  const legs = [];
  path.forEach((p, i) => { if (i && p.layer >= 1 && p.layer <= n && legs.at(-1)?.layer !== p.layer) legs.push({ layer: p.layer, token: steps[p.layer - 1].token, fromM: at[i - 1] }); });
  /** Holding point nearest before this distance along the route, painted ones for CAT II/III last. */
  const holdBefore = (stopM, strip) => graph.holds.map(x => ({ ...x, ...(({ offM, alongM }) => ({ offM, alongM }))(pointOnLine(line, x.coord)) }))
    .filter(x => x.offM < 8 && x.alongM < stopM - 1 && x.alongM > stopM - 450 && (!strip || !onRunway(strip, x.coord))).sort((a, b) => a.ils - b.ils || b.alongM - a.alongM)[0];
  const stopFor = (enterM, strip, token) => {
    const mapped = holdBefore(enterM, strip);
    const alongM = mapped ? mapped.alongM : Math.max(enterM * 0.1, enterM - (strip ? HOLD_BACK_M : HOLD_BACK_TAXIWAY_M));
    const spot = alongLine(line, alongM);
    return { token, alongM, coord: spot.coord, heading: spot.heading, runway: !!strip, mapped: !!mapped, label: mapped?.label || "", width: mapped?.width || 25 };
  };
  const cleared = new Set([...(clearance.cross || []), ...steps.filter(s => s.runway).map(s => s.token)].flatMap(runwayEnds));
  const crossings = [];
  let inside = new Set(fromRunway ? runways.filter(r => onRunway(r, line[0])).map(r => r.name) : []);
  for (let i = 1; i < path.length; i++) {
    const now = new Set(runways.filter(r => onRunway(r, line[i], 1)).map(r => r.name)), final = i === path.length - 1;
    for (const r of runways) if (now.has(r.name) && !inside.has(r.name) && !final) crossings.push({ name: r.name, enterM: at[i], cleared: r.ends.some(x => cleared.has(x)), ...stopFor(at[i], r, r.name) });
    inside = now;
  }
  let hold = null;
  const endStrip = limit?.strip || (!goals.length && !limit ? runways.find(r => onRunway(r, line.at(-1), 1)) : null);
  if (limit?.point) { const spot = alongLine(line, total); hold = { token: limit.token, alongM: total, coord: limit.point.coord, heading: spot.heading, runway: false, mapped: true, label: limit.point.label, width: limit.point.width || 25 }; }
  else if (limit || endStrip) {
    // Even without "hold short", a route that reaches a runway stops before it.
    hold = { ...stopFor(total, endStrip, limit?.token || endStrip.name), implied: !limit };
    line = slice(line, 0, hold.alongM);
  }
  const stand = goals.find(s => s.node === path.at(-1).node) || goals[0] || null;
  return { line, legs: legs.map(({ token, fromM }) => ({ token, fromM })), lengthM: lineLength(line), hold, crossings: crossings.filter(c => !hold || c.alongM < hold.alongM - 1), offRouteM, from: origin, fromStand: startStand?.label || "", stand };
}

/** Distance left to a stand's stopping point and metres off its line, for the last part of parking. */
export function parkingGuidance(stand, position, heading) {
  if (!stand || !Number.isFinite(stand.heading)) return null;
  const { along, across } = runwayFrame({ centre: stand.coord, heading: stand.heading }, position);
  if (Math.abs(turnAngle(stand.heading, heading)) > 60 || along > 8 || along < -120 || Math.abs(across) > 25) return null;
  return { stand, toGoM: -along, side: across };
}
/** The stand being parked at: the cleared one, or the one straight ahead. */
export function standAhead(graph, position, heading, cleared = null) {
  if (cleared) return parkingGuidance(cleared, position, heading);
  let best = null;
  for (const s of graph.stands) {
    if (distanceM(s.coord, position) > 70) continue;
    const g = parkingGuidance(s, position, heading);
    if (g && Math.abs(g.side) < 6 && Math.abs(turnAngle(s.heading, heading)) < 25 && (!best || g.toGoM < best.toGoM)) best = g;
  }
  return best;
}

// ---------- progress along a route ----------
/** What the pilot needs next: position on the route, the next turn, and the next place to stop. */
export function taxiProgress(route, position, lastM = null) {
  const { offM, alongM, side } = pointOnLine(route.line, position, lastM);
  const next = route.legs.find(leg => leg.fromM > alongM + 5);
  let turn = "";
  if (next) {
    const angle = turnAngle(alongLine(route.line, next.fromM - 15).heading, alongLine(route.line, next.fromM + 25).heading);
    turn = angle > 25 ? "right" : angle < -25 ? "left" : "straight";
  }
  const stops = [...route.crossings.filter(c => !c.cleared), ...(route.hold ? [route.hold] : [])].filter(s => s.alongM > alongM - 5).sort((a, b) => a.alongM - b.alongM);
  // Past the end of the route: cleared onto the runway, or parked.
  const done = alongM > route.lengthM - 2 && offM > 15;
  return { offM, alongM, side, done, next: next?.token || "", nextM: next ? next.fromM - alongM : null, turn, stop: stops[0] || null, stopM: stops[0] ? Math.max(0, stops[0].alongM - alongM) : null, remainingM: Math.max(0, route.lengthM - alongM) };
}
/**
 * Runway, taxiway or stand under the aircraft, and metres off its centreline: positive to the
 * right as seen from the cockpit when a heading is given.
 */
export function surfaceAt(graph, position, facing = null, rangeM = 30) {
  const seen = (side, course) => (facing !== null && Math.abs(turnAngle(course, facing)) > 90 ? -side : side);
  const runway = graph.runways.find(r => onRunway(r, position));
  if (runway) return { name: `RWY ${runway.name}`, kind: "runway", side: seen(runwayFrame(runway, position).across, runway.heading) };
  const stand = graph.stands.find(s => distanceM(s.coord, position) < 12);
  const [mx, my] = metresPerDegree(position[1]), dx = rangeM / mx, dy = rangeM / my;
  let best = null;
  for (const e of graph.edges) {
    if (e.runway) continue;
    const a = graph.nodes[e.a].coord, b = graph.nodes[e.b].coord;
    if (Math.min(a[0], b[0]) - dx > position[0] || Math.max(a[0], b[0]) + dx < position[0] || Math.min(a[1], b[1]) - dy > position[1] || Math.max(a[1], b[1]) + dy < position[1]) continue;
    const at = pointOnLine([a, b], position);
    // A named taxiway wins over an unnamed link that passes just as close.
    if (at.offM < rangeM && (!best || at.offM + (e.name ? 0 : 8) < best.score)) best = { score: at.offM + (e.name ? 0 : 8), name: e.name.replace(/^Taxi(?:way|lane)\s+/i, ""), side: seen(at.side, at.heading) };
  }
  if (stand && (!best || best.score > 3 || !best.name)) return { name: stand.label ? `Stand ${stand.label}` : "Stand", kind: "stand", side: best?.side ?? 0 };
  return best ? { name: best.name || "Taxi lane", kind: "taxiway", side: best.side } : { name: "", kind: "", side: 0 };
}
