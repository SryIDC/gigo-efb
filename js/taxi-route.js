// Taxi clearance parsing and routing over OpenStreetMap centrelines. No map or page
// code in here, so all of it can be tested.

export function distanceM(a, b) {
  const x = (a[0] - b[0]) * 111320 * Math.cos((a[1] + b[1]) * Math.PI / 360), y = (a[1] - b[1]) * 111320;
  return Math.hypot(x, y);
}

// ---------- clearance text ----------
const FILLER = new Set(["VIA", "TO", "TAXI", "TAXIWAY", "TAXIWAYS", "TWY", "TAXILANE", "RUNWAY", "RWY", "THEN", "AND", "HOLDING", "POINT", "HOLD", "SHORT", "OF"]);
const RUNWAY = /^\d{1,2}[LRC]?(?:\/\d{1,2}[LRC]?)?$/;
const runwayEnd = text => text.replace(/^(\d)(?=[LRC]?$)/, "0$1");
/** "18L/36R" to ["18L", "36R"]. */
export const runwayEnds = value => String(value || "").toUpperCase().replace(/^(?:RUNWAY|RWY)\s*/, "").split("/").map(s => runwayEnd(s.trim())).filter(s => /^\d{2}[LRC]?$/.test(s));

/** "Taxi via H, K, M hold short RWY 18L" to { tokens: ["H", "K", "M"], hold: "18L" }. */
export function parseClearance(value) {
  const words = String(value || "").toUpperCase().replace(/([A-Z0-9])-(?=[A-Z0-9])/g, "$1 ").split(/[\s,;>→]+/).map(w => w.replace(/[^A-Z0-9/]/g, "")).filter(Boolean);
  const tokens = [];
  let hold = "", holding = false;
  for (const word of words) {
    if (word === "SHORT") holding = true;
    if (FILLER.has(word)) continue;
    const token = RUNWAY.test(word) ? word.split("/").map(runwayEnd).join("/") : word;
    if (holding) { hold = token; holding = false; }
    else if (tokens.at(-1) !== token) tokens.push(token); // A clearance can come back to a taxiway: A, B, A.
  }
  return { tokens, hold };
}
export const isRunwayToken = token => RUNWAY.test(String(token || ""));

// ---------- OpenStreetMap to GeoJSON ----------
const POLYGONS = new Set(["apron", "runway", "taxiway", "taxilane", "terminal", "parking_position"]);
export function surfaceFeatures(elements) {
  const features = new Map();
  const shape = (geometry, polygon) => {
    const line = geometry.map(p => [p.lon, p.lat]);
    const closed = line.length >= 4 && line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1];
    return closed && polygon ? { type: "Polygon", coordinates: [line] } : { type: "LineString", coordinates: line };
  };
  for (const el of elements || []) {
    const tags = el.tags || {}, kind = String(tags.aeroway || "").toLowerCase();
    const properties = { ...tags, aeroway: kind, osm_id: el.id, osm_type: el.type, feature_class: tags.parking ? "parking-area" : kind };
    if (el.type === "way" && el.geometry?.length > 1) {
      features.set(`way/${el.id}`, { type: "Feature", properties, geometry: shape(el.geometry, POLYGONS.has(kind) || !!tags.parking) });
    } else if (el.type === "node" && Number.isFinite(el.lon) && Number.isFinite(el.lat)) {
      features.set(`node/${el.id}`, { type: "Feature", properties, geometry: { type: "Point", coordinates: [el.lon, el.lat] } });
    } else if (el.type === "relation") {
      for (const member of el.members || []) {
        // Each member is its own shape. A way that is also returned directly is kept once.
        const key = `way/${member.ref}`;
        if (member.type !== "way" || member.role === "inner" || !(member.geometry?.length > 1) || features.has(key)) continue;
        features.set(key, { type: "Feature", properties: { ...properties, member_id: member.ref }, geometry: shape(member.geometry, true) });
      }
    }
  }
  return [...features.values()];
}

// ---------- graph ----------
const SNAP_M = 6;
const cleanLabel = value => String(value || "").toUpperCase().replace(/^(?:TAXIWAY|TAXILANE|TWY)\s*/, "").replace(/[^A-Z0-9]/g, "");
function taxiLabels(p) {
  return new Set([p.ref, p.local_ref, p.name].filter(Boolean).flatMap(v => String(v).split(/[;/]/)).map(cleanLabel).filter(Boolean));
}

export function buildTaxiGraph(features) {
  const nodes = [], edges = [], holds = [], grid = new Map();
  const first = features.find(f => f.geometry?.type === "LineString")?.geometry.coordinates[0] || [0, 0];
  const cellLat = SNAP_M / 111320, cellLon = SNAP_M / (111320 * Math.max(0.01, Math.cos(first[1] * Math.PI / 180)));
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
    const p = f.properties || {}, kind = p.aeroway;
    if (kind === "holding_position" && f.geometry?.type === "Point") holds.push({ coord: f.geometry.coordinates, label: p.ref || p.name || "" });
    if (!["taxiway", "taxilane", "runway"].includes(kind) || f.geometry?.type !== "LineString") continue;
    const runway = kind === "runway";
    const ends = runway ? runwayEnds(p.ref || p.name) : [], labels = runway ? new Set() : taxiLabels(p), name = String(p.ref || p.local_ref || p.name || "").trim();
    const line = f.geometry.coordinates;
    let from = nodeFor(line[0]);
    for (let i = 1; i < line.length; i++) {
      const to = nodeFor(line[i]);
      if (to === from) continue;
      const edge = { a: from, b: to, length: distanceM(nodes[from].coord, nodes[to].coord), runway, ends, labels, name };
      const index = edges.push(edge) - 1;
      nodes[from].edges.push(index); nodes[to].edges.push(index);
      if (runway) for (const n of [from, to]) nodes[n].runways.add(p.ref || name || "runway");
      from = to;
    }
  }
  return { nodes, edges, holds };
}

/** Matches a cleared name to edges: a runway by either end, a taxiway by its exact label. */
function matcher(graph, token) {
  const ends = isRunwayToken(token) ? runwayEnds(token) : [];
  if (ends.length && graph.edges.some(e => e.runway && ends.some(x => e.ends.includes(x)))) {
    return { runway: true, test: e => e.runway && ends.some(x => e.ends.includes(x)) };
  }
  const label = cleanLabel(token);
  return graph.edges.some(e => e.labels.has(label)) ? { runway: false, test: e => e.labels.has(label) } : null;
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

const OFF_ROUTE = 8;        // leaving the cleared taxiway costs this much more than staying on it
const MAX_GAP_M = 300;      // more than this off the clearance means the pieces do not connect
const START_RANGE_M = 300;

/** Point `back` metres before the end of a line, and the line cut there. */
function cutBack(line, back) {
  const out = line.slice();
  while (out.length > 1) {
    const end = out.at(-1), before = out.at(-2), d = distanceM(end, before);
    if (d >= back) {
      const f = d ? back / d : 0;
      out[out.length - 1] = [end[0] + (before[0] - end[0]) * f, end[1] + (before[1] - end[1]) * f];
      return out;
    }
    back -= d; out.pop();
  }
  return line.slice(0, 2);
}

/**
 * Finds the shortest path that uses the cleared taxiways in the order given.
 * `position` is [lon, lat] of the aircraft, or null to start at the end of the first taxiway.
 * Returns { error } or { line, legs, lengthM, hold, crossings, offRouteM, fromAircraft }.
 */
export function planTaxiRoute(graph, clearance, position = null) {
  const names = [...clearance.tokens];
  if (!graph.edges.some(e => !e.runway)) return { error: "This airport has no mapped taxiway centrelines, so no route can be drawn." };
  const steps = [];
  for (const token of names) {
    const match = matcher(graph, token);
    if (!match) return { error: `${isRunwayToken(token) ? "Runway" : "Taxiway"} ${token} is not in the map data for this airport.` };
    steps.push({ token, ...match });
  }
  // A clearance that ends with a runway goes up to it, not along it.
  let hold = clearance.hold ? { token: clearance.hold, ...matcher(graph, clearance.hold) } : null;
  if (hold && !hold.test) return { error: `Hold-short point ${clearance.hold} is not in the map data for this airport.` };
  if (steps.length > 1 && steps.at(-1).runway) { const last = steps.pop(); hold ??= last; }
  if (!steps.length || steps.every(s => s.runway)) return { error: "Enter at least one taxiway." };

  const n = steps.length, layers = n + 1, { nodes, edges } = graph;
  const touching = test => { const set = new Set(); edges.forEach(e => { if (test(e)) { set.add(e.a); set.add(e.b); } }); return set; };
  /** Dead ends of a taxiway, seen on its own. */
  const tips = (test, except) => {
    const degree = new Map();
    edges.forEach(e => { if (test(e)) for (const v of [e.a, e.b]) degree.set(v, (degree.get(v) || 0) + 1); });
    const found = [...degree].filter(([v, d]) => d === 1 && !except.has(v)).map(([v]) => v);
    return found.length ? found : [...degree.keys()].filter(v => !except.has(v));
  };

  let start = -1;
  if (position) {
    let best = START_RANGE_M;
    nodes.forEach((node, i) => {
      if (!node.edges.some(e => !edges[e].runway)) return;
      const d = distanceM(position, node.coord);
      if (d < best) { best = d; start = i; }
    });
  }

  const cost = new Float64Array(nodes.length * layers).fill(Infinity), from = new Int32Array(cost.length).fill(-1), via = new Int32Array(cost.length).fill(-1);
  const heap = new Heap();
  const seed = (node, layer) => { cost[node * layers + layer] = 0; heap.push(0, node * layers + layer); };
  if (start >= 0) seed(start, 0);
  else for (const node of tips(steps[0].test, steps[1] ? touching(steps[1].test) : hold ? touching(hold.test) : new Set())) seed(node, 1);

  let goals;
  if (hold) goals = touching(hold.test);
  else {
    // Without a limit the route ends where the last taxiway ends or first meets a runway.
    const entry = n > 1 ? touching(steps[n - 2].test) : new Set(start >= 0 ? [start] : []);
    goals = new Set(tips(steps[n - 1].test, entry));
    for (const node of touching(steps[n - 1].test)) if (nodes[node].runways.size) goals.add(node);
  }

  let end = -1;
  while (heap.items.length) {
    const [c, state] = heap.pop();
    if (c > cost[state]) continue;
    const node = Math.floor(state / layers), layer = state % layers;
    if (layer === n && goals.has(node) && via[state] >= 0) { end = state; break; }
    for (const index of nodes[node].edges) {
      const e = edges[index], other = e.a === node ? e.b : e.a;
      const relax = (nextLayer, price) => {
        const next = other * layers + nextLayer, total = c + price;
        if (total < cost[next]) { cost[next] = total; from[next] = state; via[next] = index; heap.push(total, next); }
      };
      if (layer < n && steps[layer].test(e)) relax(layer + 1, e.length);
      if (layer > 0 && steps[layer - 1].test(e)) relax(layer, e.length);
      // Short unnamed links between taxiways are common in the data. Runways are never used as a shortcut.
      else if (!e.runway) relax(layer, e.length * (layer === 0 ? (e.name ? 2 : 1) : OFF_ROUTE));
    }
  }
  if (end < 0) return { error: `The taxiways ${names.join(", ")} do not connect in that order in the map data.` };

  const states = [];
  for (let s = end; s >= 0; s = from[s]) states.unshift(s);
  let offRouteM = 0;
  const path = states.map((state, i) => {
    const layer = state % layers, e = i ? edges[via[state]] : null;
    if (e && layer > 0 && !steps[layer - 1].test(e)) offRouteM += e.length;
    return { node: Math.floor(state / layers), layer };
  });
  if (offRouteM > MAX_GAP_M) return { error: `The taxiways ${names.join(", ")} do not connect in that order in the map data.` };

  let line = path.map(p => nodes[p.node].coord);
  const crossings = [...new Set(path.slice(1, -1).flatMap(p => [...nodes[p.node].runways]))].filter(r => !steps.some(s => s.runway && runwayEnds(s.token).some(x => runwayEnds(r).includes(x))));
  let holdPoint = null;
  if (hold) {
    // Prefer a mapped holding position near the end of the route, otherwise stop short by a set distance.
    const target = line.at(-1);
    const mapped = graph.holds.map(x => ({ ...x, d: distanceM(x.coord, target) })).filter(x => x.d > 5 && x.d < 250 && pointOnLine(line, x.coord).offM < 15).sort((a, b) => b.d - a.d)[0];
    const total = lineLength(line);
    line = cutBack(line, Math.min(mapped ? total - pointOnLine(line, mapped.coord).alongM : hold.runway ? 90 : 40, total * 0.9));
    holdPoint = { coord: line.at(-1), token: hold.token, runway: hold.runway, mapped: !!mapped, label: mapped?.label || "" };
  }
  // Where each cleared taxiway begins, in metres from the start.
  const legs = [];
  let along = 0;
  path.forEach((p, i) => {
    if (i) along += distanceM(nodes[path[i - 1].node].coord, nodes[p.node].coord);
    const before = i ? distanceM(nodes[path[i - 1].node].coord, nodes[p.node].coord) : 0;
    if (p.layer && legs.at(-1)?.layer !== p.layer) legs.push({ layer: p.layer, token: steps[p.layer - 1].token, fromM: along - before });
  });
  return { line, legs: legs.map(({ token, fromM }) => ({ token, fromM })), lengthM: lineLength(line), hold: holdPoint, crossings, offRouteM, fromAircraft: start >= 0 };
}

// ---------- progress along a route ----------
const lineLength = line => line.reduce((sum, p, i) => (i ? sum + distanceM(line[i - 1], p) : 0), 0);
export function pointOnLine(line, point) {
  const kx = 111320 * Math.cos(point[1] * Math.PI / 180), ky = 111320;
  let best = { offM: Infinity, alongM: 0 }, along = 0;
  for (let i = 1; i < line.length; i++) {
    const ax = (line[i - 1][0] - point[0]) * kx, ay = (line[i - 1][1] - point[1]) * ky, bx = (line[i][0] - point[0]) * kx, by = (line[i][1] - point[1]) * ky;
    const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
    const t = length ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (length * length))) : 0;
    const off = Math.hypot(ax + dx * t, ay + dy * t);
    if (off < best.offM) best = { offM: off, alongM: along + length * t };
    along += length;
  }
  return best;
}
/** What the pilot needs next: the current leg, the next turn and the distance to each. */
export function taxiProgress(route, position) {
  const { offM, alongM } = pointOnLine(route.line, position);
  const next = route.legs.find(leg => leg.fromM > alongM + 5);
  return { offM, alongM, next: next?.token || "", nextM: next ? next.fromM - alongM : null, remainingM: Math.max(0, route.lengthM - alongM) };
}
/** Name of the taxiway or runway under the aircraft, or "". */
export function surfaceAt(graph, position, rangeM = 30) {
  let best = rangeM, name = "";
  for (const e of graph.edges) {
    if (!e.name) continue;
    const { offM } = pointOnLine([graph.nodes[e.a].coord, graph.nodes[e.b].coord], position);
    if (offM < best) { best = offM; name = e.runway ? `RWY ${e.name}` : e.name.replace(/^Taxi(?:way|lane)\s+/i, ""); }
  }
  return name;
}
