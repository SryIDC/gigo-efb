// The airport moving map for the game's browser: one canvas, drawn from the same geometry and the same
// route planner as the desktop version.
import { ahead, distanceM, metresPerDegree, rectangle, roundCorners, slice, turnAngle } from "../../js/geo.js";
import { buildTaxiGraph, surfaceFeatures, planTaxiRoute, taxiProgress, surfaceAt, standAhead, parseClearance, cleanLabel } from "../../js/taxi-route.js";
import { buildSimAirport, matchNames, useNames, runwayDisagreement } from "../../js/sim-airport.js";
import { createTaxiAlerts } from "../../js/taxi-alerts.js";
import { fitCanvas } from "../../js/instruments.js";

const NEON = { cyan: "#00f0ff", green: "#39ff14", orange: "#ff8a00", violet: "#b26bff" };
const C = { back: "#0d141b", apron: "#25323f", terminal: "#4c5d6e", taxi: "#4a545f", edge: "#0a0f15", centre: "#e8c14a", runway: "#1f252c", paint: "#f2f6fa", name: "#ffe08a", stand: "#9db2c4", service: "#2c3843", own: "#ff4fd8" };
const PLANE = "M0-58C5-58 9-48 9-36L9-14 58 18 58 28 9 12 7 40 22 52 22 58 0 53-22 58-22 52-7 40-9 12-58 28-58 18-9-14-9-36C-9-48-5-58 0-58Z";
const isGround = f => /^(apron|terminal|parking-area)$/.test(f.properties.aeroway);

/** One airport from what the desktop app sends: the simulator's layout, the mapped surface, or both. */
export function assembleAirport({ icao, name, layout, elements }, realNames) {
  const mapped = elements ? surfaceFeatures(elements) : [], sim = layout ? buildSimAirport(layout) : null;
  if (sim && sim.graph.edges.some(e => !e.runway)) {
    const osm = buildTaxiGraph(mapped), gap = runwayDisagreement(sim.graph.runways, osm.runways), fits = gap === null || gap < 15;
    const airport = { ...sim, icao, name: name || sim.name, source: "simulator", ground: fits ? mapped.filter(isGround) : [] };
    if (fits) { matchNames(airport, osm); useNames(airport, realNames); }
    return airport;
  }
  if (!mapped.length) return null;
  return { icao, name, source: "osm", features: mapped.filter(f => !isGround(f)), ground: mapped.filter(isGround), graph: buildTaxiGraph(mapped) };
}

export function createAirportMap(canvas, { onHud = () => {}, onAlert = () => {} } = {}) {
  const alerts = createTaxiAlerts();
  let airport = null, box = null, plan = null, route = null, routeM = 0, progress = null, live = null, traffic = [], error = "";
  const view = { at: [0, 0], scale: .6, turn: 0, follow: true, trackUp: true }; // scale is pixels per metre
  let options = { neon: "cyan", feet: false }, dirty = true, checkedAt = 0, lines = [], taxiways = [], drawnFor = null;

  const here = () => (live ? [live.longitude, live.latitude] : null);
  const near = at => !!at && !!box && at[0] > box[0] - .03 && at[0] < box[2] + .03 && at[1] > box[1] - .03 && at[1] < box[3] + .03;
  const distance = m => { const v = options.feet ? m / .3048 : m, step = v > 1000 ? 50 : v > 100 ? 10 : v > 30 ? 5 : 1; return `${Math.round(v / step) * step} ${options.feet ? "ft" : "m"}`; };

  function bounds(a) {
    const b = [Infinity, Infinity, -Infinity, -Infinity], add = c => { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); };
    for (const n of a.graph.nodes) if (n.edges.length) add(n.coord);
    for (const r of a.graph.runways) rectangle(r.centre, r.heading, r.length, r.width).forEach(add);
    return b;
  }
  /** Sorts the shapes once, with the area each one covers, so that a picture only goes through what is on it. */
  function sort(a) {
    const extent = f => {
      if (f.extent) return; const b = (f.extent = [Infinity, Infinity, -Infinity, -Infinity]);
      const add = c => { if (typeof c[0] === "number") { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(add); };
      add(f.geometry.coordinates);
    };
    if (a) { a.features.forEach(extent); a.ground.forEach(extent); }
    lines = a ? a.features.filter(f => f.geometry.type === "LineString") : []; taxiways = lines.filter(f => /^taxi(way|lane)$/.test(f.properties.aeroway));
  }
  function draw() {
    const fit = fitCanvas(canvas); if (!fit) return;
    const { g, w, h } = fit;
    g.fillStyle = C.back; g.fillRect(0, 0, w, h);
    if (!airport) return;
    const own = here(), follow = view.follow && near(own);
    if (follow) { view.at = own; view.turn = view.trackUp ? live.headingTrue : 0; }
    const [mx, my] = metresPerDegree(view.at[1]), k = view.scale, cos = Math.cos(view.turn * Math.PI / 180), sin = Math.sin(view.turn * Math.PI / 180);
    // With the nose up there is more to see ahead than behind.
    const cx = w / 2, cy = follow && view.trackUp ? h * .62 : h / 2;
    const px = c => { const e = (c[0] - view.at[0]) * mx * k, n = (c[1] - view.at[1]) * my * k; return [cx + e * cos - n * sin, cy - (n * cos + e * sin)]; };
    const reach = Math.hypot(w, Math.max(cy, h - cy) * 2) / 2 / k + 80, west = view.at[0] - reach / mx, east = view.at[0] + reach / mx, south = view.at[1] - reach / my, north = view.at[1] + reach / my;
    const inView = f => f.extent[0] < east && f.extent[2] > west && f.extent[1] < north && f.extent[3] > south;
    const seen = (p, room) => p[0] > -room && p[0] < w + room && p[1] > -room && p[1] < h + room;
    const trace = (line, close) => { line.forEach((c, i) => { const p = px(c); if (i) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); }); if (close) g.closePath(); };
    const area = (f, colour) => { const polygons = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.type === "MultiPolygon" ? f.geometry.coordinates : []; g.fillStyle = colour; for (const rings of polygons) { g.beginPath(); for (const ring of rings) trace(ring, true); g.fill("evenodd"); } };
    const stroke = (line, colour, width, alpha, dash) => { g.globalAlpha = alpha === undefined ? 1 : alpha; g.strokeStyle = colour; g.lineWidth = width; g.setLineDash(dash || []); g.beginPath(); trace(line); g.stroke(); g.globalAlpha = 1; };
    const text = (value, p, size, colour, halo) => { g.font = `700 ${size}px Inter,Arial,sans-serif`; g.textAlign = "center"; g.textBaseline = "middle"; if (halo) { g.lineWidth = 3.5; g.strokeStyle = halo; g.strokeText(value, p[0], p[1]); } g.fillStyle = colour; g.fillText(value, p[0], p[1]); };
    g.lineCap = g.lineJoin = "round";

    for (const f of airport.ground) if (inView(f)) area(f, f.properties.aeroway === "terminal" ? C.terminal : C.apron);
    const close = lines.filter(inView), taxi = taxiways.filter(inView), wide = f => f.properties.width || 20;
    for (const f of close) if (f.properties.aeroway === "service") stroke(f.geometry.coordinates, C.service, Math.max(1, wide(f) * k));
    for (const f of taxi) stroke(f.geometry.coordinates, C.edge, Math.max(3, (wide(f) + 3) * k));
    for (const f of airport.features) if (f.geometry.type !== "LineString" && /^taxi(way|lane)$/.test(f.properties.aeroway) && inView(f)) area(f, C.taxi);
    for (const f of taxi) stroke(f.geometry.coordinates, C.taxi, Math.max(2, wide(f) * k));
    for (const f of close) if (f.properties.aeroway === "closed") stroke(f.geometry.coordinates, "#8a3b3b", Math.max(1.5, wide(f) * k * .5), 1, [6, 6]);
    for (const r of airport.graph.runways) {
      g.fillStyle = C.runway; g.beginPath(); trace(rectangle(r.centre, r.heading, r.length, r.width), true); g.fill();
      g.strokeStyle = C.paint; g.setLineDash([]); g.lineWidth = Math.max(1, .9 * k); g.stroke();
      const half = r.length / 2, first = -half + r.thresholds[0], second = half - r.thresholds[1], spot = (along, off) => ahead(ahead(r.centre, r.heading, along), r.heading + 90, off);
      if (k > .12) for (let x = first + 80; x < second - 80; x += 60) stroke([spot(x, 0), spot(x + 30, 0)], C.paint, Math.max(1, .9 * k));
      for (const [edge, inward, name] of [[first, 1, r.ends[0]], [second, -1, r.ends[1]]]) {
        if (k > .25) for (let i = 0; i < 8; i++) stroke([spot(edge + inward * 6, (i - 3.5) * r.width / 9), spot(edge + inward * 36, (i - 3.5) * r.width / 9)], C.paint, Math.max(1, r.width / 18 * k));
        if (!name) continue;
        const p = px(spot(edge + inward * 62, 0));
        if (k > .35 && seen(p, 60)) { g.save(); g.translate(p[0], p[1]); g.rotate((r.heading + (inward > 0 ? 0 : 180) - view.turn) * Math.PI / 180); text(name, [0, 0], Math.max(10, 13 * k), C.paint); g.restore(); }
        else if (k <= .35) text(name, px(spot(edge - inward * 90, 0)), 13, C.paint, C.back);
      }
    }
    for (const f of close) if (/^(lead-in|parking_position)$/.test(f.properties.aeroway) && k > .3) stroke(f.geometry.coordinates, C.centre, Math.max(.6, .35 * k), .75);
    for (const f of taxi) stroke(f.geometry.coordinates, C.centre, Math.max(.8, .45 * k));
    if (k > .12) for (const x of airport.graph.holds) if (isFinite(x.heading)) stroke([ahead(x.coord, x.heading - 90, (x.width || 23) / 2), ahead(x.coord, x.heading + 90, (x.width || 23) / 2)], x.ils ? C.centre : "#ff5b4d", Math.max(1.6, 1.8 * k));

    if (route) {
      const neon = NEON[options.neon] || NEON.cyan, left = slice(route.line, Math.min(routeM, route.lengthM - 1), route.lengthM);
      if (routeM > 1) stroke(slice(route.line, 0, routeM), neon, Math.max(1.5, 2 * k), .28);
      const soft = roundCorners(left, 32);
      for (const [least, m, alpha] of [[24, 44, .1], [17, 30, .16], [11, 18, .22]]) stroke(soft, neon, Math.max(least, m * k), alpha);
      stroke(left, neon, Math.max(4, 5 * k)); stroke(left, "#ffffff", Math.max(1.4, 1.8 * k), .95);
      for (const [stop, colour] of [...route.crossings.filter(c => !c.cleared).map(c => [c, "#ffb020"]), ...(route.hold ? [[route.hold, "#ff2e63"]] : [])]) stroke([ahead(stop.coord, stop.heading - 90, (stop.width || 25) / 2 + 6), ahead(stop.coord, stop.heading + 90, (stop.width || 25) / 2 + 6)], colour, Math.max(5, 4 * k));
      if (route.stand && isFinite(route.stand.heading)) { const s = route.stand, size = (s.radiusM || 18) * 1.6; g.strokeStyle = neon; g.lineWidth = 2.5; g.setLineDash([]); g.beginPath(); trace(rectangle(s.coord, s.heading, size, size), true); g.stroke(); }
    }
    // Names last, and each only where there is room.
    const taken = [], room = (p, r) => { if (!seen(p, 0) || taken.some(q => Math.abs(q[0] - p[0]) < q[2] + r && Math.abs(q[1] - p[1]) < 18)) return false; taken.push([p[0], p[1], r]); return true; };
    if (k > .08) for (const f of taxi) { const name = f.properties.ref; if (!name) continue; const c = f.geometry.coordinates; for (const i of c.length > 6 ? [Math.floor(c.length / 4), Math.floor(c.length * 3 / 4)] : [Math.floor(c.length / 2)]) { const a = px(c[Math.max(0, i - 1)]), b = px(c[i]), p = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; if (room(p, 12 + name.length * 5)) text(name, p, 15, C.name, C.back); } }
    if (k > .45) for (const s of airport.graph.stands) { const p = px(s.coord); if (s.label && room(p, 8 + s.label.length * 4)) text(s.label, p, 12, C.stand, C.back); }
    for (const t of traffic) { const at = [t.longitude, t.latitude]; if (!near(at)) continue; plane(px(at), t.headingTrue, (t.wingspanM || 34) * k, t.onGround ? "#ffb35c" : "#c58bff", 10); if (t.callsign && k > .3) { const p = px(at); text(t.callsign, [p[0], p[1] + 16], 11, "#ffd7a6", C.back); } }
    if (near(own)) plane(px(own), live.headingTrue, (live.wingspanM > 3 ? live.wingspanM : 36) * k, C.own, 26);
    // Scale bar.
    const nice = [20, 50, 100, 200, 500, 1000, 2000].find(m => m * k > 60) || 2000;
    g.fillStyle = "#c9d3dc"; g.fillRect(14, h - 16, nice * k, 2); text(distance(nice), [14 + nice * k / 2, h - 26], 11, "#c9d3dc");

    function plane(p, heading, span, colour, least) {
      if (!seen(p, 80)) return;
      const size = Math.max(least, span) / 116;
      g.save(); g.translate(p[0], p[1]); g.rotate((heading - view.turn) * Math.PI / 180); g.scale(size, size); g.fillStyle = colour; g.strokeStyle = "#0a0f15"; g.lineWidth = 3 / Math.max(size, .3); g.setLineDash([]);
      const path = planePath(g); if (path) { g.stroke(path); g.fill(path); } g.restore();
    }
  }
  let shape;
  const planePath = () => { try { return (shape = shape || new Path2D(PLANE)); } catch (e) { return null; } };

  function replan() {
    route = progress = null; routeM = 0; error = ""; dirty = true;
    if (!airport || !plan || !plan.tokens.length) return;
    const aircraft = live && live.onGround && near(here()) ? { coord: here(), heading: live.headingTrue } : null;
    // Changed while taxiing: carry on from the taxiway the aircraft is on.
    const on = aircraft ? cleanLabel(surfaceAt(airport.graph, aircraft.coord).name) : "", at = on ? plan.tokens.findIndex(t => cleanLabel(t) === on) : -1;
    const next = planTaxiRoute(airport.graph, { ...plan, tokens: plan.tokens.slice(Math.max(0, at)) }, aircraft);
    if (next.error) error = next.error; else { route = next; if (!aircraft) fitTo(next.line); }
  }
  function fitTo(line) {
    const lon = line.map(c => c[0]), lat = line.map(c => c[1]), w = Math.min(...lon), e = Math.max(...lon), s = Math.min(...lat), n = Math.max(...lat), [mx, my] = metresPerDegree((s + n) / 2);
    view.follow = false; view.turn = 0; view.at = [(w + e) / 2, (s + n) / 2];
    view.scale = Math.max(.03, Math.min(4, .84 * Math.min((canvas.clientWidth || 800) / Math.max(50, (e - w) * mx), (canvas.clientHeight || 500) / Math.max(50, (n - s) * my))));
    dirty = true;
  }
  function check(quiet) {
    const at = here(), on = airport && near(at) && live.onGround;
    progress = on && route ? taxiProgress(route, at, routeM) : null;
    if (progress && progress.offM < 40) routeM = progress.alongM;
    const list = on ? alerts.update(live, { graph: airport.graph, progress, traffic }) : (alerts.reset(), []);
    const spot = on ? surfaceAt(airport.graph, at, live.headingTrue) : null, park = on && live.groundSpeedKt < 25 ? standAhead(airport.graph, at, live.headingTrue, route && route.stand) : null;
    const p = progress && !progress.done && progress.offM < 60 ? progress : null, side = park ? park.side : spot && spot.kind !== "stand" && spot.name ? spot.side : null;
    if (!quiet) onHud({
      on: !live ? "—" : !live.onGround ? "Airborne" : spot ? spot.name || "Apron" : "—", side,
      next: !route || (progress && progress.done) ? "—" : !p ? (progress ? "Off route" : route.legs[0] ? route.legs[0].token : "—") : p.next ? `${{ left: "↰", right: "↱", straight: "↑" }[p.turn] || ""} ${p.next}` : route.stand ? `Stand ${route.stand.label}` : "Route end",
      nextM: p ? distance(p.next ? p.nextM : p.remainingM) : "",
      stopLabel: park ? "Parking" : "Hold short", stop: park ? (park.toGoM > .5 ? `${park.toGoM < 20 ? park.toGoM.toFixed(1) : Math.round(park.toGoM)} m` : "Stop") : p && p.stop ? `${p.stop.runway ? "RWY " : ""}${p.stop.token}` : "None",
      stopM: park ? (park.stand.label ? `Stand ${park.stand.label}` : "") : p && p.stop ? distance(p.stopM) : "", urgent: park ? park.toGoM < 3 : !!(p && p.stop && p.stopM < 150),
      crossing: p && p.stop && p.stop.enterM && p.stopM < 400 ? p.stop.name : "", alert: list[0] || null
    });
    for (const a of list) if (a.fresh) onAlert(a);
  }

  let drag = null;
  const point = e => { const r = canvas.getBoundingClientRect(), k = (canvas.clientWidth || r.width) / (r.width || 1); return [(e.clientX - r.left) * k, (e.clientY - r.top) * k]; };
  function zoom(factor) { view.scale = Math.max(.02, Math.min(12, view.scale * factor)); dirty = true; }
  canvas.addEventListener("mousedown", e => { drag = point(e); });
  window.addEventListener("mouseup", () => { drag = null; });
  canvas.addEventListener("mousemove", e => {
    if (!drag) return;
    const p = point(e), dx = p[0] - drag[0], dy = p[1] - drag[1]; if (Math.hypot(dx, dy) < 3 && view.follow) return;
    drag = p; view.follow = false;
    const [mx, my] = metresPerDegree(view.at[1]), t = view.turn * Math.PI / 180, x = -dx / view.scale, y = dy / view.scale;
    view.at = [view.at[0] + (x * Math.cos(t) + y * Math.sin(t)) / mx, view.at[1] + (y * Math.cos(t) - x * Math.sin(t)) / my]; dirty = true;
  });
  canvas.addEventListener("wheel", e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2); });

  return {
    view, zoom, distance,
    get airport() { return airport; }, get route() { return route; }, get error() { return error; },
    set(next) { airport = next; box = next ? bounds(next) : null; sort(next); alerts.reset(); view.follow = true; if (next && !near(here())) fitTo([[box[0], box[1]], [box[2], box[3]]]); replan(); },
    setPlan(value) { plan = typeof value === "string" ? parseClearance(value) : value; replan(); },
    setOptions(o) { options = { ...options, ...o }; dirty = true; },
    setLive(d) { const first = !live && d; live = d; if (first && route && plan) replan(); },
    setTraffic(list) { traffic = list; dirty = true; },
    names() { const names = new Set(); if (airport) for (const e of airport.graph.edges) if (!e.runway && e.name && e.name.length <= 4) names.add(e.name.toUpperCase()); return Array.from(names).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)); },
    runways: () => (airport ? airport.graph.runways.reduce((all, r) => all.concat(r.ends.filter(Boolean)), []) : []),
    follow(on) { view.follow = on; dirty = true; }, near: () => near(here()),
    /** Alerts and guidance run while the map is closed as well; drawing only while it is open. */
    tick(open, now, moving) { if (now - checkedAt < (open || moving ? 180 : 1000)) return; checkedAt = now; if (live || airport) check(!open); },
    paint() {
      // While following, a new picture is needed once the aircraft has moved by a third of a pixel or a tenth of a degree.
      const now = live && [live.longitude, live.latitude, live.headingTrue], was = drawnFor;
      if (now && !(was && Math.hypot(now[0] - was[0], now[1] - was[1]) * 111320 * view.scale < .33 && Math.abs(now[2] - was[2]) < .1)) dirty = true;
      if (!now && was) dirty = true;
      if (dirty) { dirty = false; drawnFor = now; draw(); }
    },
    redraw() { dirty = true; }
  };
}
export { distanceM, turnAngle };
