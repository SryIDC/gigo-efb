// Airport moving map. Geometry and routing are in sim-airport.js and taxi-route.js, alerts in
// taxi-alerts.js. This file draws them and connects the page.
import { $, h, nf, heading, toast, notify, read, write, loadMapLibrary, loadAirports, say } from "./ui.js";
import { ahead, distanceM, rectangle, roundCorners, slice, turnAngle } from "./geo.js";
import { parseClearance, isRunwayToken, isStandWord, cleanLabel, surfaceFeatures, surfaceQuery, buildTaxiGraph, planTaxiRoute, taxiProgress, surfaceAt, standAhead } from "./taxi-route.js";
import { buildSimAirport, matchNames, useNames, runwayDisagreement } from "./sim-airport.js";
import { createTaxiAlerts } from "./taxi-alerts.js";
import { needLive, onLiveData } from "./live.js";
import { share } from "./game-link.js";

const desktop = window.flightdeckBuildInfo;
const OPTIONS_KEY = "flightdeck.taxi.options.v1";
const options = { night: true, trackUp: false, voice: false, auto: true, feet: false, neon: "cyan", realNames: true, hidden: ["service"], ...read(OPTIONS_KEY, {}) };
const sharePrefs = () => share("prefs", { neon: options.neon, feet: options.feet, realNames: options.realNames });
const saveOptions = () => { write(OPTIONS_KEY, options); sharePrefs(); };
const NEON = { cyan: "#00f0ff", green: "#39ff14", orange: "#ff8a00", violet: "#b26bff" };
const neon = () => NEON[options.neon] || NEON.cyan;
const alerts = createTaxiAlerts();

let airport = null;                 // { icao, source, name, features, graph, ground, note }
let plan = { tokens: [], cross: [], from: "", to: "" };
let route = null, routeM = 0, passed = 0, progress = null;
let live = null, traffic = [];
let map = null, mapReady = false, bounds = null, follow = true;
let loading = "", loadedAt = 0, replanTimer = 0;

/** Rounded the way a pilot reads it: finer as it gets closer. */
const distance = m => { const v = options.feet ? m / 0.3048 : m, step = v > 1000 ? 50 : v > 100 ? 10 : v > 30 ? 5 : 1; return `${(Math.round(v / step) * step).toLocaleString("en-US")} ${options.feet ? "ft" : "m"}`; };
const here = () => (live ? [live.longitude, live.latitude] : null);
const visible = () => !$("page-taxi").hidden && !document.hidden;

// ---------- airport data ----------
const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
async function fetchOsm(centre) {
  const query = surfaceQuery(centre);
  let result = null, lastError = null;
  if (desktop?.osmSurface) result = await desktop.osmSurface(query);
  else for (const endpoint of ENDPOINTS) {
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { Accept: "application/json" }, body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`Overpass HTTP ${response.status}`);
      result = await response.json(); break;
    } catch (error) { lastError = error; }
  }
  if (!result) throw lastError || new Error("The airport map service is unavailable.");
  return surfaceFeatures(result.elements);
}
const isGround = f => /^(apron|terminal|parking-area)$/.test(f.properties.aeroway);

function useAirport(next) {
  const fresh = airport?.icao !== next.icao;
  airport = next; route = null; passed = 0; alerts.reset();
  bounds = boundsOf(next);
  $("taxiMapEmpty").hidden = true; $("taxiStage").hidden = false; $("taxiToolbar").hidden = false;
  return ensureMap().then(() => { if (airport !== next) return; drawSurface(); if (fresh) fitAirport(0); planRoute(fresh); describe(); render(); });
}
function describe() {
  const sim = airport.source !== "osm", c = airport.calibration;
  $("taxiMapDataMode").textContent = sim ? (airport.source === "saved" ? "Saved simulator layout" : "Your simulator's layout") : "OpenStreetMap";
  $("taxiMapDataMode").className = `chip ${sim ? "ok" : "warn"}`;
  const parts = [`${airport.icao}${airport.name ? ` · ${airport.name}` : ""}.`];
  if (sim) {
    parts.push("Taxiways, holding points and stands come from the scenery installed in your simulator.");
    if (c.errorM !== null) parts.push(c.errorM < 5 ? `Self check: taxi data lines up with the runway centreline to ${c.errorM < 0.1 ? "within 0.1" : c.errorM.toFixed(1)} m.` : `Self check: taxi data is ${c.errorM.toFixed(0)} m off the runway centreline, so treat positions with care.`);
  } else parts.push(desktop?.simAirport ? "Connect the simulator for your scenery's exact layout. Until then this is OpenStreetMap, which can differ from it." : "From OpenStreetMap, which can differ from your scenery. The Windows app reads the exact layout from the simulator.");
  const { unnamed = 0, different = 0 } = airport.names || {};
  if (unnamed) parts.push(`${unnamed} unnamed pieces and stands took their real name from OpenStreetMap.`);
  if (different) parts.push(options.realNames ? `${different} are named differently in your scenery; the real names are shown, because controllers use those.` : `${different} have a different real name. Turn on real names under Layers to match what controllers say.`);
  if (airport.note) parts.push(airport.note);
  $("taxiSurfaceStatus").textContent = parts.join(" ");
}

async function loadAirport(force = false) {
  const icao = $("taxiAirport").value.trim().toUpperCase(), status = $("taxiSurfaceStatus");
  $("taxiAirport").value = icao;
  // Choosing a suggestion, the typing delay and leaving the field all report the same code.
  if (!icao || icao === loading || (!force && icao === airport?.icao)) return;
  if (!/^[A-Z0-9]{3,4}$/.test(icao)) { status.textContent = "Enter an airport ICAO code."; return; }
  loading = icao;
  const still = () => loading === icao;
  status.textContent = `Loading ${icao}…`;
  try {
    let sim = null;
    if (desktop?.simAirport) {
      const answer = await desktop.simAirport(icao);
      if (!still()) return;
      if (answer.layout) { const built = buildSimAirport(answer.layout); if (built.graph.edges.some(e => !e.runway)) sim = { ...built, icao, source: answer.source, ground: [], note: "" }; }
    }
    if (sim) { await useAirport(sim); if (!still()) return; toast(`${icao} loaded from the simulator.`); }
    // OpenStreetMap adds aprons and terminals to the simulator's layout, or stands in for all of it.
    try {
      const known = (await loadAirports())[icao], centre = sim ? sim.graph.nodes[0].coord : known && [known[1], known[0]];
      if (!centre) throw new Error(`No airport coordinates found for ${icao}.`);
      const features = await fetchOsm(centre);
      if (!still()) return;
      if (sim) {
        const osm = buildTaxiGraph(features), gap = runwayDisagreement(sim.graph.runways, osm.runways);
        if (gap === null || gap < 15) {
          sim.ground = features.filter(isGround);
          sim.names = matchNames(sim, osm); useNames(sim, options.realNames);
          drawSurface(); planRoute(false);
        } else sim.note = `Aprons are hidden: OpenStreetMap places the runway ${Math.round(gap)} m away from your scenery.`;
        describe();
      } else {
        if (!features.length) throw new Error(`No mapped airport surface found near ${icao}.`);
        await useAirport({ icao, source: "osm", name: known?.[2] || "", features: features.filter(f => !isGround(f)), ground: features.filter(isGround), graph: buildTaxiGraph(features), calibration: null, note: "" });
        toast("Airport map loaded.");
      }
    } catch (error) { if (!sim) throw error; if (still()) { sim.note = "Aprons and terminals could not be loaded."; describe(); } }
    loadedAt = Date.now();
  } catch (error) {
    if (still()) status.textContent = `Airport lookup failed: ${error.message} Try again later.`;
  } finally { if (still()) loading = ""; }
}
/** Opens the airport the aircraft is standing at. */
let lookedAt = 0;
async function followAirport() {
  if (!options.auto || !live?.onGround || loading || Date.now() - lookedAt < 8000) return;
  if (airport && nearAirport(here())) return;
  lookedAt = Date.now();
  const list = await loadAirports(), at = here();
  let best = 7000, found = "";
  if (!at) return;
  for (const [icao, a] of Object.entries(list)) {
    if (Math.abs(a[0] - at[1]) > 0.08 || Math.abs(a[1] - at[0]) > 0.3) continue;
    const d = distanceM(at, [a[1], a[0]]);
    if (d < best) { best = d; found = icao; }
  }
  if (found && found !== airport?.icao) { $("taxiAirport").value = found; loadAirport(); }
}
function boundsOf({ graph, features }) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const add = c => { w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); };
  graph.nodes.forEach(v => v.edges.length && add(v.coord));
  graph.runways.forEach(r => rectangle(r.centre, r.heading, r.length, r.width).forEach(add));
  if (w === Infinity) features.forEach(f => [f.geometry.coordinates].flat(3).forEach((v, i, all) => { if (i % 2 === 0) add([v, all[i + 1]]); }));
  return [[w, s], [e, n]];
}
const nearAirport = at => !!at && !!bounds && at[0] > bounds[0][0] - 0.03 && at[0] < bounds[1][0] + 0.03 && at[1] > bounds[0][1] - 0.03 && at[1] < bounds[1][1] + 0.03;

// ---------- map ----------
const collection = features => ({ type: "FeatureCollection", features });
const shape = (type, coordinates, properties = {}) => ({ type: "Feature", properties, geometry: { type, coordinates } });
async function ensureMap() {
  if (map) return;
  const maplibregl = await loadMapLibrary();
  if (map) return;
  map = new maplibregl.Map({
    container: "taxiMap", bounds, attributionControl: { compact: true, customAttribution: "© OpenStreetMap contributors" }, maxZoom: 21,
    style: { version: 8, sources: {}, layers: [{ id: "airport-canvas", type: "background", paint: { "background-color": "#101820" } }] },
    pitch: 0, maxPitch: 0, fadeDuration: 0
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), "bottom-right");
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 120 }), "bottom-right");
  map.on("resize", makeRoom); makeRoom();
  map.on("error", event => console.warn("Taxi map:", event.error?.message));
  map.on("dragstart", () => setFollow(false));
  map.on("zoom", sizeMarker);
  await new Promise(resolve => map.once("load", resolve));
  mapReady = true;
}
/** On a wide screen the panel lies over the left of the map, so the middle of the view moves over. */
function makeRoom() { if (map) map.setPadding({ left: !document.fullscreenElement && $("taxiStage").clientWidth >= 900 ? 330 : 0, top: 0, right: 0, bottom: 0 }); }
/** Pixels per real metre at zoom 0. Everything on the pavement is drawn at its true size. */
const pixelsPerMetre = () => 1 / (78271.517 * Math.cos((bounds[0][1] + bounds[1][1]) / 2 * Math.PI / 180));
function real(width, least, from = 10) {
  const k = pixelsPerMetre(), stops = [];
  for (let z = from; z <= 22; z += 2) stops.push(z, ["max", least, ["*", k * 2 ** z, width]]);
  return ["interpolate", ["exponential", 2], ["zoom"], ...stops];
}
const ROUND = { "line-cap": "round", "line-join": "round" }, FONT = ["Open Sans Semibold"];
const is = (...kinds) => ["in", ["get", "aeroway"], ["literal", kinds]], kind = value => ["==", ["get", "kind"], value];
const COLOURS = {
  night: { back: "#101820", apron: "#25323f", apronEdge: "#4d6072", terminal: "#4c5d6e", taxi: "#4a545f", edge: "#0a0f15", centre: "#e8c14a", runway: "#1f252c", runwayEdge: "#cfd8e2", paint: "#f2f6fa", name: "#ffe08a", halo: "#0a1118", stand: "#93a9bb", service: "#33404c" },
  day: { back: "#c9d6c3", apron: "#d9dcdf", apronEdge: "#aab2ba", terminal: "#a3adb8", taxi: "#a9b0b7", edge: "#7d868f", centre: "#d89a00", runway: "#5b636b", runwayEdge: "#ffffff", paint: "#ffffff", name: "#1d2730", halo: "#ffffff", stand: "#59656f", service: "#bcc3c9", }
};
const LAYERS = [["taxiways", "Taxiway names"], ["stands", "Stands"], ["holds", "Holding points"], ["aprons", "Aprons & terminals"], ["service", "Service roads"], ["traffic", "Other aircraft"], ["route", "Taxi route"]];

/** Paint on a runway, placed from the runway's own measurements. */
function runwayPaint(r) {
  const out = [shape("Polygon", [rectangle(r.centre, r.heading, r.length, r.width)], { kind: "strip" })];
  const spot = (along, across) => ahead(ahead(r.centre, r.heading, along), r.heading + 90, across);
  const box = (along, across, length, width) => out.push(shape("Polygon", [rectangle(spot(along, across), r.heading, length, width)], { kind: "paint" }));
  const half = r.length / 2, first = -half + r.thresholds[0], second = half - r.thresholds[1];
  for (let x = first + 80; x < second - 80; x += 60) box(x + 15, 0, 30, 0.9);
  const bars = Math.max(4, Math.min(16, Math.round(r.width / 3.75 / 2) * 2)), pitch = r.width / (bars + 1);
  for (const [edge, inward, name] of [[first, 1, r.ends[0]], [second, -1, r.ends[1]]]) {
    if (r.length > 700) for (let i = 0; i < bars; i++) box(edge + inward * 21, (i - (bars - 1) / 2) * pitch, 30, pitch * 0.5);
    if (r.length > 1500) for (const side of [-1, 1]) box(edge + inward * 330, side * r.width * 0.22, 45, r.width * 0.14);
    if (name) out.push(shape("Point", spot(edge + inward * 58, 0), { kind: "number", name: name.replace(/([LRC])$/, "\n$1"), turn: (r.heading + (inward > 0 ? 0 : 180)) % 360 }));
  }
  if (r.name) out.push(shape("LineString", [spot(-half, 0), spot(half, 0)], { kind: "name", name: `RWY ${r.name}` }));
  return out;
}
const across = (at, course, width) => [ahead(at, course - 90, width / 2), ahead(at, course + 90, width / 2)];
let groups = {};
/** Runs when the airport or the colours change. Live updates only touch the aircraft and the route. */
function drawSurface() {
  if (!mapReady || !airport) return;
  const c = COLOURS[options.night ? "night" : "day"], { graph } = airport;
  for (const id of Object.values(groups).flat()) if (map.getLayer(id)) map.removeLayer(id);
  groups = Object.fromEntries(["base", ...LAYERS.map(([key]) => key)].map(key => [key, []]));
  const source = (id, features) => { const data = collection(features); if (map.getSource(id)) map.getSource(id).setData(data); else map.addSource(id, { type: "geojson", data, maxzoom: 20, tolerance: 0.05 }); };
  source("ground", airport.ground); source("surface", airport.features); source("runways", graph.runways.flatMap(runwayPaint));
  source("holds", graph.holds.filter(x => Number.isFinite(x.heading)).flatMap(x => [shape("LineString", across(x.coord, x.heading, x.width), { kind: x.ils ? "ils" : "hold" }), ...(x.label ? [shape("Point", x.coord, { kind: "label", name: x.label })] : [])]));
  source("stands", graph.stands.flatMap(s => [shape("Point", s.coord, { kind: "stand", name: s.label, rank: s.gate ? 0 : 1 }), ...(Number.isFinite(s.heading) && s.radiusM ? [shape("LineString", across(ahead(s.coord, s.heading, s.radiusM * 0.6), s.heading, s.radiusM * 0.7), { kind: "bar" }), shape("LineString", [ahead(s.coord, s.heading, -s.radiusM * 0.7), ahead(s.coord, s.heading, s.radiusM * 0.6)], { kind: "bar" })] : [])]));
  for (const id of ["route", "traffic", "parking"]) if (!map.getSource(id)) source(id, []);
  if (!map.hasImage("plane")) map.addImage("plane", planeImage(), { sdf: true });

  const add = (group, from, id, type, filter, paint, layout = {}, more = {}) => { map.addLayer({ id, type, source: from, filter, paint, layout, ...more }); groups[group].push(id); };
  const polygon = ["==", ["geometry-type"], "Polygon"], lines = ["==", ["geometry-type"], "LineString"], width = ["get", "width"], taxi = ["all", lines, is("taxiway", "taxilane")];
  const halo = { "text-halo-color": c.halo, "text-halo-width": 2 };
  map.setPaintProperty("airport-canvas", "background-color", c.back);
  add("aprons", "ground", "apron", "fill", ["all", polygon, is("apron", "parking-area")], { "fill-color": c.apron });
  add("aprons", "ground", "apron-edge", "line", ["all", polygon, is("apron")], { "line-color": c.apronEdge, "line-width": 1 });
  add("service", "surface", "service", "line", is("service"), { "line-color": c.service, "line-width": real(width, 1) }, ROUND);
  // A slightly wider dark line under each taxiway draws its edge, and the runways cover the joints.
  add("base", "surface", "lead-edge", "line", ["all", lines, is("lead-in", "parking_position")], { "line-color": c.centre, "line-width": real(0.35, 0.6), "line-opacity": 0.75 }, ROUND, { minzoom: 14 });
  add("base", "surface", "taxi-edge", "line", taxi, { "line-color": c.edge, "line-width": real(["+", width, 3], 3), "line-offset": real(["coalesce", ["get", "shift"], 0], -99) }, ROUND);
  add("base", "surface", "taxi-area", "fill", ["all", polygon, is("taxiway", "taxilane")], { "fill-color": c.taxi });
  add("base", "surface", "taxi-pavement", "line", taxi, { "line-color": c.taxi, "line-width": real(width, 2), "line-offset": real(["coalesce", ["get", "shift"], 0], -99) }, ROUND);
  add("base", "surface", "closed", "line", is("closed"), { "line-color": "#8a3b3b", "line-width": real(["*", width, 0.5], 1.5), "line-dasharray": [1.5, 1.5] });
  add("base", "runways", "runway", "fill", kind("strip"), { "fill-color": c.runway });
  add("base", "runways", "runway-edge", "line", kind("strip"), { "line-color": c.runwayEdge, "line-width": real(0.9, 1) });
  add("base", "runways", "runway-paint", "fill", kind("paint"), { "fill-color": c.paint });
  add("base", "surface", "taxi-centre", "line", taxi, { "line-color": c.centre, "line-width": real(0.45, 0.8) }, ROUND);
  add("aprons", "ground", "terminal", "fill", ["all", polygon, is("terminal")], { "fill-color": c.terminal });
  add("stands", "stands", "stand-lines", "line", kind("bar"), { "line-color": c.stand, "line-width": real(0.5, 0.6) }, {}, { minzoom: 14.5 });
  add("holds", "holds", "hold-ils", "line", kind("ils"), { "line-color": c.centre, "line-width": real(1.5, 1.2), "line-dasharray": [0.6, 0.6] }, {}, { minzoom: 13.5 });
  add("holds", "holds", "hold-bars", "line", kind("hold"), { "line-color": "#ff5b4d", "line-width": real(1.8, 1.6) }, {}, { minzoom: 13 });
  const part = role => ["==", ["get", "role"], role];
  // A neon tube: light spilling over the pavement, a tight glow, the tube, and its white-hot middle.
  const glow = (id, width, least, blur, opacity, colour = neon(), role = "route") => add("route", "route", id, "line", part(role), { "line-color": colour, "line-width": real(width, least), "line-blur": blur, "line-opacity": opacity }, ROUND);
  add("route", "route", "route-done", "line", part("done"), { "line-color": neon(), "line-width": real(2, 1.5), "line-opacity": 0.28 }, ROUND);
  // Thin layers on top of each other along a rounded path, because a wide blurred line tears at sharp corners.
  if (options.night) for (let i = 0; i < 9; i++) glow(`route-glow-${i}`, 46 - i * 4.4, 26 - i * 2.4, 0, 0.045 + i * 0.022, neon(), "glow");
  else glow("route-case", 9, 8, 0, 0.9, "#10202b"); // light does not show on a light map, so the tube gets a dark edge
  glow("route-line", 6, 4.5, 0, 1); glow("route-core", 2, 1.6, real(0.6, 0.6), 0.95, "#ffffff");
  add("route", "parking", "parking-glow", "line", kind("box"), { "line-color": neon(), "line-width": real(4, 7), "line-blur": real(3, 5), "line-opacity": 0.7 }, ROUND);
  add("route", "parking", "parking-box", "line", kind("box"), { "line-color": neon(), "line-width": real(0.8, 1.6) }, ROUND);
  add("route", "route", "route-stops", "line", ["in", ["get", "role"], ["literal", ["hold", "cross"]]], { "line-color": ["match", ["get", "role"], "hold", "#ff2e63", "#ffb020"], "line-width": real(4, 5) });
  add("traffic", "traffic", "traffic", "symbol", ["==", ["geometry-type"], "Point"], { "icon-color": ["case", ["get", "ground"], "#ffb35c", "#c58bff"], "icon-halo-color": c.halo, "icon-halo-width": 1, "text-color": c.name, ...halo },
    { "icon-image": "plane", "icon-size": real(["/", ["get", "span"], 116], 0.12), "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "text-field": ["get", "name"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.6], "text-optional": true });
  add("base", "runways", "runway-number", "symbol", kind("number"), { "text-color": c.paint }, { "text-field": ["get", "name"], "text-font": FONT, "text-size": real(16, 1, 12), "text-line-height": 1, "text-rotate": ["get", "turn"], "text-rotation-alignment": "map", "text-allow-overlap": true, "text-ignore-placement": true }, { minzoom: 14.5 });
  add("base", "runways", "runway-name", "symbol", kind("name"), { "text-color": c.paint, "text-halo-color": c.runway, "text-halo-width": 3 }, { "text-field": ["get", "name"], "text-font": FONT, "text-size": 12, "symbol-placement": "line-center" }, { maxzoom: 15 });
  add("taxiways", "surface", "taxi-name", "symbol", ["all", taxi, ["!=", ["get", "ref"], ""]], { "text-color": c.name, ...halo }, { "text-field": ["get", "ref"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10, 18, 17], "symbol-placement": "line", "symbol-spacing": 260, "text-rotation-alignment": "viewport", "text-padding": 6 });
  add("holds", "holds", "hold-name", "symbol", kind("label"), { "text-color": "#ff8a80", ...halo }, { "text-field": ["get", "name"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.1] }, { minzoom: 15 });
  add("stands", "stands", "stand-name", "symbol", ["all", kind("stand"), ["!=", ["get", "name"], ""]], { "text-color": c.stand, ...halo }, { "text-field": ["get", "name"], "text-font": FONT, "text-size": ["interpolate", ["linear"], ["zoom"], 15, 9, 19, 15], "symbol-sort-key": ["get", "rank"] }, { minzoom: 14.8 });
  add("route", "route", "route-label", "symbol", part("label"), { "text-color": ["get", "colour"], "text-halo-color": "#0a1118", "text-halo-width": 3 }, { "text-field": ["get", "name"], "text-font": FONT, "text-size": 13, "text-anchor": "left", "text-offset": [1.2, 0], "text-allow-overlap": true });
  applyLayers(); drawRoute(true); drawTraffic();
}
function applyLayers() {
  if (!mapReady) return;
  for (const [key] of LAYERS) for (const id of groups[key] || []) map.setLayoutProperty(id, "visibility", options.hidden.includes(key) ? "none" : "visible");
}
let drawnM = -1;
function drawRoute(force = false) {
  if (!mapReady || !map.getSource("route")) return;
  const doneM = progress ? routeM : 0;
  if (!force && Math.abs(doneM - drawnM) < 2) return;
  drawnM = doneM;
  const out = [];
  if (route) {
    if (doneM > 2) out.push(shape("LineString", slice(route.line, 0, doneM), { role: "done" }));
    if (route.lengthM - doneM > 1) { const left = slice(route.line, doneM, route.lengthM); out.push(shape("LineString", left, { role: "route" }), shape("LineString", roundCorners(left, 32), { role: "glow" })); }
    const stop = (s, role, name, colour) => out.push(shape("LineString", across(s.coord, s.heading, s.width + 6), { role }), shape("Point", s.coord, { role: "label", name, colour }));
    if (route.hold) stop(route.hold, "hold", `HOLD SHORT ${route.hold.token}${route.hold.label ? ` · ${route.hold.label}` : ""}`, "#ff8aa8");
    for (const c of route.crossings) if (!c.cleared) stop(c, "cross", `CROSSING ${c.name}`, "#ffc861");
  }
  map.getSource("route").setData(collection(out));
  const s = route?.stand, size = s && (s.radiusM > 5 ? s.radiusM : 20);
  if (force) map.getSource("parking")?.setData(collection(s ? [shape("Polygon", [rectangle(s.coord, s.heading ?? 0, size * 2, size * 2)], { kind: "box" })] : []));
}
function drawTraffic() {
  if (!mapReady || !map.getSource("traffic")) return;
  map.getSource("traffic").setData(collection(traffic.filter(t => nearAirport([t.longitude, t.latitude])).map(t => shape("Point", [t.longitude, t.latitude], { name: t.callsign, heading: t.headingTrue, span: t.wingspanM > 3 ? t.wingspanM : 34, ground: t.onGround }))));
}
const ROOM = { top: 60, bottom: 165, left: 60, right: 60 }; // leaves the guidance strip clear
function fitAirport(duration = 500) { if (map && bounds) map.fitBounds(bounds, { padding: ROOM, maxZoom: 16, duration, bearing: options.trackUp && follow && live ? live.headingTrue : 0 }); }

// ---------- own aircraft ----------
// Drawn from above in a 128-unit box, 116 units from wingtip to wingtip, nose up.
const PLANE = "M64 4C68 4 70 12 70 22L70 46L122 76L122 84L70 70L69 100L84 112L84 118L64 113L44 118L44 112L59 100L58 70L6 84L6 76L58 46L58 22C58 12 60 4 64 4Z";
function planeImage() {
  const canvas = h("canvas", { width: 128, height: 128 }), g = canvas.getContext("2d");
  g.fill(new Path2D(PLANE));
  return g.getImageData(0, 0, 128, 128);
}
let marker = null, markerNode = null, shown = null, from = null, target = null, movedAt = 0, moveMs = 1000, frame = 0;
function sizeMarker() {
  if (!markerNode || !map) return;
  const size = Math.max(26, (live?.wingspanM > 3 ? live.wingspanM : 36) * 128 / 116 * pixelsPerMetre() * 2 ** map.getZoom());
  markerNode.style.width = markerNode.style.height = `${size.toFixed(1)}px`;
}
/** Glides from one simulator position to the next, so the aircraft does not jump. */
function animate() {
  frame = 0;
  if (!target || !mapReady || !visible()) return;
  const t = Math.min(1, (performance.now() - movedAt) / moveMs);
  shown = { at: [from.at[0] + (target.at[0] - from.at[0]) * t, from.at[1] + (target.at[1] - from.at[1]) * t], heading: from.heading + turnAngle(from.heading, target.heading) * t };
  marker.setLngLat(shown.at).setRotation(shown.heading);
  if (follow && nearAirport(shown.at)) map.jumpTo({ center: shown.at, bearing: options.trackUp ? shown.heading : 0 });
  if (t < 1) frame = requestAnimationFrame(animate);
}
function placeAircraft() {
  if (!mapReady || !live) { marker?.remove(); marker = shown = target = null; return; }
  const next = { at: here(), heading: live.headingTrue || 0 }, now = performance.now();
  if (!marker) {
    markerNode = h("div", { className: "taxi-aircraft-marker" });
    markerNode.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><path d="${PLANE}" fill="#ff4fd8" stroke="#1a0616" stroke-width="3" stroke-linejoin="round"/></svg>`; // fixed drawing, no outside text
    marker = new window.maplibregl.Marker({ element: markerNode, anchor: "center", rotationAlignment: "map" }).setLngLat(next.at).addTo(map);
    shown = next; sizeMarker();
    if (follow && nearAirport(next.at)) map.jumpTo({ center: next.at, zoom: Math.max(map.getZoom(), 16.5) });
  }
  // A new flight or a long pause is a jump, not a movement.
  from = distanceM(shown.at, next.at) > 200 ? next : shown;
  moveMs = Math.max(40, Math.min(1100, now - movedAt)); movedAt = now; target = next;
  if (!frame) frame = requestAnimationFrame(animate);
}
function setFollow(on) {
  follow = on;
  $("taxiFollow").setAttribute("aria-pressed", String(on));
  if (on && live && mapReady) { map.easeTo({ center: here(), bearing: options.trackUp ? live.headingTrue : 0, zoom: Math.max(map.getZoom(), 16), duration: 300 }); }
}

// ---------- clearance ----------
function planRoute(fit = true) {
  const say = (message, label, style = "warn") => { $("taxiRouteStatus").textContent = message; $("taxiRouteState").textContent = label; $("taxiRouteState").className = `chip ${style}`; };
  route = progress = null; routeM = 0;
  const { tokens } = plan;
  if (!tokens.length) say("Type the taxiways in clearance order.", "Route not set", "");
  else if (!airport) say("Load an airport first. The route is drawn as soon as its map is ready.", "Airport not loaded");
  else {
    const aircraft = live?.onGround && nearAirport(here()) ? { coord: here(), heading: live.headingTrue } : null;
    // Changed while taxiing: carry on from the taxiway we are on, not from the first one again.
    const on = aircraft ? cleanLabel(surfaceAt(airport.graph, aircraft.coord).name) : "";
    const at = on ? tokens.findIndex((t, i) => i >= passed && cleanLabel(t) === on) : -1;
    const skip = at > 0 ? at : 0;
    const hold = parseClearance($("taxiHoldRunway").value).tokens[0] || "";
    const next = planTaxiRoute(airport.graph, { ...plan, tokens: tokens.slice(skip), hold }, aircraft);
    if (next.error) say(next.error, "Route incomplete");
    else {
      route = { ...next, skip };
      const notes = [`${distance(next.lengthM)}${next.from === "aircraft" ? " from your aircraft" : next.from === "stand" ? ` from stand ${plan.from}` : ". Connect the simulator to start it at your aircraft"}.`];
      if (next.hold) notes.push(next.hold.mapped ? `Stops at the ${airport.source === "osm" ? "mapped" : "scenery's"} holding point${next.hold.label ? ` ${next.hold.label}` : ""}${next.hold.implied ? `, before runway ${next.hold.token}` : ""}.` : "The hold-short bar is approximate: there is no holding point in the data there.");
      if (next.stand) notes.push(`Ends at stand ${next.stand.label}.`);
      const wide = next.stand?.radiusM && live?.wingspanM > next.stand.radiusM * 2;
      if (wide) notes.push(`Your wingspan (${nf(live.wingspanM)} m) is larger than that stand (${nf(next.stand.radiusM * 2)} m).`);
      const open = next.crossings.filter(c => !c.cleared);
      if (open.length) notes.push(`Crosses runway ${open.map(c => c.name).join(" and ")}: stop there until cleared.`);
      if (next.offRouteM > 20) notes.push(`Uses ${distance(next.offRouteM)} of taxiway that is not in the clearance.`);
      say(`${notes.join(" ")} Check it against the airport chart and ATC.`, open.length ? "Crosses a runway" : "Route drawn", open.length || wide ? "warn" : "ok");
      if (fit && mapReady && !(follow && aircraft)) {
        const lon = next.line.map(p => p[0]), lat = next.line.map(p => p[1]);
        map.fitBounds([[Math.min(...lon), Math.min(...lat)], [Math.max(...lon), Math.max(...lat)]], { padding: ROOM, maxZoom: 17.5, duration: 500 });
      }
    }
  }
  updateProgress(); drawRoute(true); renderHud();
  // The tablet in the game shows the same clearance.
  share("clearance", { tokens: plan.tokens, cross: plan.cross, from: plan.from, to: plan.to, hold: parseClearance($("taxiHoldRunway").value).tokens[0] || "" });
}
function renderTokens() {
  const chip = (label, remove) => h("span", { className: "taxi-route-token" }, label, h("button", { type: "button", "aria-label": `Remove ${label}`, onclick: event => { event.stopPropagation(); remove(); renderTokens(); planRoute(); } }, "×"));
  $("taxiRouteTokens").replaceChildren(...[plan.from && chip(`From ${plan.from}`, () => { plan.from = ""; }), ...plan.tokens.map((t, i) => chip(isRunwayToken(t) ? `RWY ${t}` : t, () => plan.tokens.splice(i, 1))), ...plan.cross.map((t, i) => chip(`Cross ${t}`, () => plan.cross.splice(i, 1))), plan.to && chip(`Stand ${plan.to}`, () => { plan.to = ""; })].filter(Boolean));
}
function addClearance(value) {
  const c = typeof value === "string" ? parseClearance(value) : value;
  for (const t of c.tokens) if (plan.tokens.at(-1) !== t) plan.tokens.push(t);
  plan.cross = [...new Set([...plan.cross, ...c.cross])];
  // On its own a stand is where the route goes once taxiways are in, and where it starts before that.
  if (c.from) { if (plan.tokens.length && !c.tokens.length) plan.to = c.from; else plan.from = c.from; }
  if (c.to) plan.to = c.to;
  if (c.hold) $("taxiHoldRunway").value = c.hold;
  renderTokens(); planRoute();
}
function clearRoute() { plan = { tokens: [], cross: [], from: "", to: "" }; passed = 0; $("taxiHoldRunway").value = ""; }
/** Replaces the route with a clearance read from an ATC message. */
export function loadClearance(clearance) { clearRoute(); addClearance(clearance); }

// ---------- live values ----------
function updateProgress() {
  progress = route && live?.onGround && nearAirport(here()) ? taxiProgress(route, here(), routeM) : null;
  if (progress && progress.offM < 40) { routeM = progress.alongM; passed = route.skip + Math.max(0, route.legs.filter(l => l.fromM <= routeM + 5).length - 1); }
}
const ARROWS = { left: "↰", right: "↱", straight: "↑" };
function renderHud() {
  const d = live, at = here(), near = airport && nearAirport(at), on = near && d.onGround ? surfaceAt(airport.graph, at, d.headingTrue) : null;
  const set = (id, value) => { if ($(id).textContent !== value) $(id).textContent = value; };
  set("taxiState", d ? "Simulator live" : "Waiting for simulator"); $("taxiState").className = `chip ${d ? "ok" : "warn"}`;
  set("taxiHudOn", !d ? "—" : !d.onGround ? "Airborne" : on?.name || "Apron");
  set("taxiHudSpeed", d ? `${nf(d.groundSpeedKt)} kt` : "—");
  set("taxiHudHeading", d ? heading(d.headingTrue).padStart(4, "0") : "—");
  const p = progress && !progress.done && progress.offM < 60 ? progress : null, done = !!progress?.done;
  set("taxiHudNext", !route || done ? "—" : !p ? (progress ? "Off route" : route.legs[0]?.token || "—") : p.next ? `${ARROWS[p.turn] || ""} ${p.next}` : route.stand ? `Stand ${route.stand.label}` : "Route end");
  set("taxiHudNextM", p ? distance(p.next ? p.nextM : p.remainingM) : "");
  const park = on && d.groundSpeedKt < 25 ? standAhead(airport.graph, at, d.headingTrue, route?.stand) : null;
  set("taxiHudStopLabel", park ? "Parking" : "Hold short");
  $("taxiHudStopBox").classList.toggle("alert", park ? park.toGoM < 3 : !!p?.stop && p.stopM < 150);
  if (park) { set("taxiHudStop", park.toGoM > 0.5 ? `${park.toGoM < 20 ? park.toGoM.toFixed(1) : Math.round(park.toGoM)} m` : "Stop"); set("taxiHudStopM", park.stand.label ? `Stand ${park.stand.label}` : "Stand"); }
  else { set("taxiHudStop", !route || done ? "—" : p?.stop ? `${p.stop.runway ? "RWY " : ""}${p.stop.token}` : route.hold && !p ? `RWY ${route.hold.token}`.replace(/RWY (?=[A-Z])/, "") : "None");
  set("taxiHudStopM", p?.stop ? distance(p.stopM) : ""); }
  // Metres left or right of the painted line, as a needle and a number.
  const side = park ? park.side : on && on.kind !== "stand" && on.name ? on.side : null;
  set("taxiHudSide", side === null ? "—" : Math.abs(side) < 0.3 ? "On line" : `${Math.abs(side).toFixed(1)} m ${side > 0 ? "right" : "left"}`);
  $("taxiHudNeedle").style.left = `${50 + (side === null ? 0 : Math.max(-1, Math.min(1, side / 10)) * 46)}%`;
  const crossing = p?.stop?.enterM && p.stopM < 400 ? p.stop : null;
  $("taxiCrossed").hidden = !crossing;
  if (crossing) set("taxiCrossed", `Cleared to cross ${crossing.name}`);
}
function speak(text) {
  if (options.voice) say(text, { urgent: true });
}
function renderAlerts() {
  const list = airport && live && nearAirport(here()) ? alerts.update(live, { graph: airport.graph, progress, traffic }) : [];
  const box = $("taxiAlert"), top = list[0];
  box.hidden = !top;
  if (top) { box.textContent = top.text; box.className = `taxi-alert ${top.level}`; }
  const news = list.find(a => a.fresh);
  if (news) { speak(news.say); if (!visible() && news.level === "warning") notify({ page: "taxi", title: "Runway warning", text: news.text, tag: "taxi" }); }
}
let hudAt = 0;
function render() { updateProgress(); renderHud(); renderAlerts(); placeAircraft(); drawRoute(); }

/** Full simulator sample, once a second, from the app. */
export function setTaxiAircraft(data) {
  const before = live;
  live = data && (Math.abs(data.latitude) > 0.01 || Math.abs(data.longitude) > 0.01) ? { ...data } : null;
  if (!live) { traffic = []; if (before) { drawTraffic(); render(); } return; }
  followAirport();
  // The exact layout becomes available when the simulator does.
  if (!before && airport && airport.source !== "simulator" && desktop?.simAirport && Date.now() - loadedAt > 3000) loadAirport(true);
  if (!visible()) { updateProgress(); if (airport) renderAlerts(); return; }
  if (Date.now() - hudAt > 900) { hudAt = Date.now(); render(); }
  if (!before && route && route.from !== "aircraft") planRoute(false);
}
/** Position several times a second, while this page is open. */
function onLive(update) {
  if (update.type === "traffic") { traffic = update.traffic; drawTraffic(); return; }
  if (!live || !visible()) return;
  Object.assign(live, update.position);
  placeAircraft();
  if (Date.now() - hudAt > 200) { hudAt = Date.now(); updateProgress(); renderHud(); renderAlerts(); drawRoute(); }
}
export function showTaxi(open = true) {
  needLive("taxi", open);
  if (!open) return;
  render();
  if (plan.tokens.length && airport && !route) planRoute(false);
  requestAnimationFrame(() => { map?.resize(); makeRoom(); });
}

export function initTaxi() {
  const entry = $("taxiTokenEntry");
  const commit = () => { if (entry.value.trim()) addClearance(entry.value); entry.value = ""; };
  entry.addEventListener("keydown", event => {
    // "GATE A12" and "CROSS 09" are typed as two words.
    if (event.key === " " && (isStandWord(entry.value.trim()) || /^CROSS$/i.test(entry.value.trim()))) return;
    if ([" ", "Enter", ","].includes(event.key)) { event.preventDefault(); commit(); }
    else if (event.key === "Backspace" && !entry.value) { if (plan.to) plan.to = ""; else if (plan.cross.length) plan.cross.pop(); else if (plan.tokens.length) plan.tokens.pop(); else plan.from = ""; renderTokens(); planRoute(); }
  });
  entry.addEventListener("paste", event => { const pasted = event.clipboardData?.getData("text") || ""; if (/[\s,;→>-]/.test(pasted.trim())) { event.preventDefault(); addClearance(pasted); } });
  $("taxiTokenEditor").addEventListener("click", () => entry.focus());
  $("taxiDrawRoute").onclick = event => { event.stopPropagation(); commit(); planRoute(); };
  $("taxiClearRoute").onclick = () => { clearRoute(); renderTokens(); planRoute(); };
  $("taxiCrossed").onclick = () => { const stop = progress?.stop; if (stop?.enterM) { plan.cross.push(stop.name.split("/")[0]); renderTokens(); planRoute(false); } };
  $("taxiHoldRunway").addEventListener("input", () => { clearTimeout(replanTimer); replanTimer = setTimeout(() => { if (plan.tokens.length) planRoute(); }, 350); });
  $("taxiAirport").addEventListener("change", () => loadAirport());
  $("taxiFitMap").onclick = () => { setFollow(false); fitAirport(); };
  $("taxiFollow").onclick = () => setFollow(!follow);
  $("taxiLayers").onclick = () => { $("taxiLayerPanel").hidden = !$("taxiLayerPanel").hidden; };
  $("taxiFullscreen").onclick = async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await $("taxiStage").requestFullscreen(); } catch { toast("Full screen is unavailable in this window."); } };
  document.addEventListener("fullscreenchange", () => { $("taxiFullscreen").textContent = document.fullscreenElement ? "⛶ Exit full screen" : "⛶ Full screen"; });
  const label = () => {
    $("taxiOrientation").textContent = options.trackUp ? "↗ Track up" : "N ↑ North up"; $("taxiTheme").textContent = options.night ? "☾ Night" : "☼ Day";
    $("taxiVoice").textContent = options.voice ? "🔊 Voice on" : "🔇 Voice off"; $("taxiVoice").setAttribute("aria-pressed", String(options.voice)); $("taxiUnits").textContent = options.feet ? "Feet" : "Metres";
  };
  const toggle = (id, key, then) => { $(id).onclick = () => { options[key] = !options[key]; saveOptions(); label(); then?.(); }; };
  toggle("taxiOrientation", "trackUp", () => map?.easeTo({ bearing: options.trackUp ? live?.headingTrue || 0 : 0, duration: 350 }));
  toggle("taxiTheme", "night", drawSurface);
  toggle("taxiVoice", "voice", () => speak("Taxi callouts on"));
  toggle("taxiUnits", "feet", () => { renderHud(); if (route) planRoute(false); });
  const paint = () => { document.querySelector(".taxi-neon-dot").style.color = neon(); };
  $("taxiNeon").onclick = () => { const names = Object.keys(NEON); options.neon = names[(names.indexOf(options.neon) + 1) % names.length]; saveOptions(); paint(); drawSurface(); };
  paint();
  label();
  $("taxiAuto").checked = options.auto;
  $("taxiAuto").onchange = event => { options.auto = event.target.checked; saveOptions(); lookedAt = 0; followAirport(); };
  $("taxiLayerPanel").replaceChildren(...LAYERS.map(([key, name]) => h("label", {}, h("input", { type: "checkbox", checked: !options.hidden.includes(key), onchange: event => { options.hidden = options.hidden.filter(k => k !== key); if (!event.target.checked) options.hidden.push(key); saveOptions(); applyLayers(); } }), ` ${name}`)));
  $("taxiLayerPanel").append(h("label", {}, h("input", { type: "checkbox", checked: options.realNames, onchange: event => { options.realNames = event.target.checked; saveOptions(); if (airport?.names) { useNames(airport, options.realNames); drawSurface(); planRoute(false); describe(); } } }), " Real taxiway and stand names"));
  onLiveData(onLive); sharePrefs();
  render();
}
