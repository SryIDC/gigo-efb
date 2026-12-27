// Airport taxi assistant: OpenStreetMap surface map, live aircraft and clearance route.
// Routing itself is in taxi-route.js.
import { $, h, stat, nf, heading, toast, loadMapLibrary, loadAirports } from "./ui.js";
import { parseClearance, isRunwayToken, surfaceFeatures, buildTaxiGraph, planTaxiRoute, taxiProgress, surfaceAt } from "./taxi-route.js";

const collection = features => ({ type: "FeatureCollection", features });
const point = (coordinates, properties) => ({ type: "Feature", properties, geometry: { type: "Point", coordinates } });

let surface = null, graph = null, route = null, live = null;
let map = null, mapReady = false, marker = null, markerIcon = null, markerSize = 0, bounds = null;
let follow = true, trackUp = false, night = true;
let loading = "", tokens = [], replanTimer = 0;

// ---------- airport data ----------
const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
async function fetchSurface(icao) {
  const airport = (await loadAirports())[icao];
  if (!airport) throw new Error(`No airport coordinates found for ${icao}.`);
  // Airport boundaries are often missing or mis-tagged in OSM, so search around the coordinates.
  const around = `around:6500,${airport[0]},${airport[1]}`;
  const query = `[out:json][timeout:60];(way(${around})["aeroway"~"^(runway|taxiway|taxilane|apron|holding_position|terminal|parking_position)$"];node(${around})["aeroway"~"^(parking_position|gate|holding_position)$"];way(${around})["parking"~"^(parking|parking_space)$"];relation(${around})["aeroway"~"^(runway|taxiway|taxilane|apron|terminal|parking_position)$"];);out geom;`;
  let result = null, lastError = null;
  if (window.flightdeckBuildInfo?.osmSurface) result = await window.flightdeckBuildInfo.osmSurface(query);
  else for (const endpoint of ENDPOINTS) {
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { Accept: "application/json" }, body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`Overpass HTTP ${response.status}`);
      result = await response.json(); break;
    } catch (error) { lastError = error; }
  }
  if (!result) throw lastError || new Error("The airport surface data service is unavailable.");
  const features = surfaceFeatures(result.elements);
  if (!features.length) throw new Error(`No mapped airport surface found within 6.5 km of ${icao}.`);
  return { airport: icao, features };
}

async function loadAirport() {
  const icao = $("taxiAirport").value.trim().toUpperCase(), status = $("taxiSurfaceStatus");
  $("taxiAirport").value = icao;
  // Choosing a suggestion, the typing delay and leaving the field all report the same code.
  if (!icao || icao === loading || icao === surface?.airport) return;
  if (!/^[A-Z][A-Z0-9]{3}$/.test(icao)) { status.textContent = "Enter a 4-character ICAO code."; return; }
  loading = icao;
  status.textContent = `Searching OpenStreetMap for ${icao} runways, taxiways and stands…`;
  try {
    const next = await fetchSurface(icao);
    if (loading !== icao) return; // another airport was asked for meanwhile
    surface = next; graph = buildTaxiGraph(next.features); route = null;
    bounds = boundsOf(next.features);
    $("taxiMapEmpty").hidden = true; $("taxiMap").hidden = false; $("taxiToolbar").hidden = false;
    status.textContent = `Loaded ${icao} · ${next.features.length} mapped surface features from OpenStreetMap. Coverage and labels depend on community map data; this is not AIRAC or scenery data.`;
    await ensureMap();
    drawSurface(); fitAirport(0); planRoute(); render();
    toast("Airport surface map loaded.");
  } catch (error) {
    if (loading === icao) status.textContent = `Airport data lookup failed: ${error.message} Try again later.`;
  } finally { if (loading === icao) loading = ""; }
}
function boundsOf(features) {
  // Frame the runways and taxiways. A far-away car park should not shrink the airport.
  const movement = features.filter(f => /^(runway|taxiway|taxilane|apron)$/.test(f.properties.aeroway));
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const add = c => { if (typeof c[0] !== "number") return c.forEach(add); w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); };
  (movement.length ? movement : features).forEach(f => add(f.geometry.coordinates));
  return [[w, s], [e, n]];
}

// ---------- map ----------
async function ensureMap() {
  if (map) return;
  const maplibregl = await loadMapLibrary();
  const host = $("taxiMap");
  host.replaceChildren();
  map = new maplibregl.Map({
    container: host, bounds, attributionControl: { compact: true, customAttribution: "© OpenStreetMap contributors" },
    style: { version: 8, sources: {}, layers: [{ id: "airport-canvas", type: "background", paint: { "background-color": "#101820" } }] },
    pitch: 0, maxPitch: 0, fadeDuration: 0, maxTileCacheSize: 24
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false, visualizePitch: false }), "top-right");
  map.on("error", event => console.warn("Taxi map:", event.error?.message));
  map.on("dragstart", () => setFollow(false));
  await new Promise(resolve => map.once("load", resolve));
  mapReady = true;
}
/** Line width that matches real metres on the ground, with a minimum so it stays visible zoomed out. */
function metres(width, minimum) {
  const perPixel = 78271.517 * Math.cos((bounds[0][1] + bounds[1][1]) / 2 * Math.PI / 180);
  const stops = [];
  for (let z = 10; z <= 22; z += 2) stops.push(z, Math.max(minimum, width * 2 ** z / perPixel));
  return ["interpolate", ["exponential", 2], ["zoom"], ...stops];
}
const is = (...kinds) => ["in", ["get", "aeroway"], ["literal", kinds]];
const shape = type => ["==", ["geometry-type"], type];
const ROUND = { "line-cap": "round", "line-join": "round" };
const FONT = ["Open Sans Semibold"];
function surfaceLayers() {
  const area = (id, filter, color, opacity) => ({ id, type: "fill", filter: ["all", shape("Polygon"), filter], paint: { "fill-color": color, "fill-opacity": opacity } });
  const edge = (id, filter, color, width) => ({ id, type: "line", filter: ["all", shape("Polygon"), filter], paint: { "line-color": color, "line-width": width } });
  const line = (id, filter, color, width, extra = {}) => ({ id, type: "line", filter: ["all", shape("LineString"), filter], layout: ROUND, paint: { "line-color": color, "line-width": width, ...extra } });
  const dot = (id, kind, color, radius, stroke, strokeWidth) => ({ id, type: "circle", filter: ["all", shape("Point"), is(kind)], paint: { "circle-radius": radius, "circle-color": color, "circle-stroke-color": stroke, "circle-stroke-width": strokeWidth } });
  const small = ["interpolate", ["linear"], ["zoom"], 12, 1, 16, 2.5, 19, 4];
  const parking = ["==", ["get", "feature_class"], "parking-area"];
  const taxi = is("taxiway", "taxilane"), taxiWidth = ["case", ["==", ["get", "aeroway"], "taxilane"], 0.75, 1];
  const scaled = (width, minimum) => { const [a, b, c, ...stops] = metres(width, minimum); return [a, b, c, ...stops.map((v, i) => (i % 2 ? ["*", v, taxiWidth] : v))]; };
  return {
    aprons: [area("parking-fill", parking, "#273d50", 0.96), edge("parking-edge", parking, "#8ba8bd", 1.5), area("apron-fill", is("apron"), "#263746", 0.96), edge("apron-edge", is("apron"), "#8296a8", 1.5), area("terminal-fill", is("terminal"), "#536577", 0.85)],
    taxiways: [
      line("taxiway-casing", taxi, "#080d13", scaled(27, 3)), area("taxiway-area", taxi, "#58636e", 0.98), edge("taxiway-area-edge", taxi, "#aab5c0", 1.2),
      line("taxiway-pavement", taxi, "#5b6570", scaled(22, 2)), line("taxiway-centre", taxi, "#f4c84a", ["interpolate", ["linear"], ["zoom"], 11, 0.6, 16, 1.6, 19, 3])],
    runways: [
      line("runway-edge", is("runway"), "#aab5c0", metres(50, 4)), area("runway-area", is("runway"), "#303943", 1), line("runway-pavement", is("runway"), "#2a323b", metres(45, 3)),
      line("runway-centre", is("runway"), "#f2f6fa", ["interpolate", ["linear"], ["zoom"], 12, 0.7, 17, 2], { "line-dasharray": [6, 5] })],
    stands: [dot("gates", "gate", "#8cecff", small, "#10232d", 0.6), dot("stands", "parking_position", "#ffc47d", small, "#18212a", 0.6), dot("holdings", "holding_position", "#ff5252", ["interpolate", ["linear"], ["zoom"], 12, 2, 16, 5], "#ffffff", 1.2)],
    labels: [
      ["runways", text("runway-labels", is("runway"), ["concat", "RWY ", ["get", "ref"]], "#dcecff", 11, true)],
      ["taxiways", text("taxiway-labels", taxi, ["coalesce", ["get", "ref"], ["get", "local_ref"]], "#b9f5dc", 12, true)],
      ["stands", text("point-labels", is("parking_position", "gate", "holding_position"), ["coalesce", ["get", "ref"], ["get", "local_ref"], ["get", "gate"], ""], ["match", ["get", "aeroway"], "gate", "#8cecff", "parking_position", "#ffd19a", "#ff9b9b"], 10, false, 15)]]
  };
}
function text(id, filter, field, color, size, onLine, minzoom = 11) {
  return { id, type: "symbol", minzoom, filter: ["all", onLine ? ["any", ["has", "ref"], ["has", "local_ref"]] : shape("Point"), filter],
    layout: { "text-field": field, "text-font": FONT, "text-size": ["interpolate", ["linear"], ["zoom"], 12, size - 2, 18, size + 4], ...(onLine ? { "symbol-placement": "line", "symbol-spacing": 320 } : { "text-offset": [0, 1], "text-anchor": "top" }) },
    paint: { "text-color": color, "text-halo-color": "#0c1520", "text-halo-width": 2.5 } };
}
const layerGroups = { taxiways: [], runways: [], stands: [], aprons: [], route: [] };
/** Runs once per airport. Live position updates only move the marker. */
function drawSurface() {
  if (!mapReady || !surface) return;
  const data = collection(surface.features);
  const existing = map.getSource("surface");
  if (existing) for (const id of Object.values(layerGroups).flat()) map.removeLayer(id);
  if (existing) existing.setData(data); else map.addSource("surface", { type: "geojson", data });
  if (!map.getSource("route")) map.addSource("route", { type: "geojson", data: collection([]) });
  for (const key of Object.keys(layerGroups)) layerGroups[key] = [];
  const add = (group, layer, source = "surface") => { map.addLayer({ ...layer, source }); layerGroups[group].push(layer.id); };
  const spec = surfaceLayers();
  for (const group of ["aprons", "taxiways", "runways"]) spec[group].forEach(layer => add(group, layer));
  const part = role => ["==", ["get", "role"], role];
  add("route", { id: "route-glow", type: "line", filter: part("route"), layout: ROUND, paint: { "line-color": "#00eaff", "line-width": metres(34, 14), "line-opacity": 0.35, "line-blur": 4 } }, "route");
  add("route", { id: "route-casing", type: "line", filter: part("route"), layout: ROUND, paint: { "line-color": "#050914", "line-width": metres(16, 9) } }, "route");
  add("route", { id: "route-line", type: "line", filter: part("route"), layout: ROUND, paint: { "line-color": "#00f5ff", "line-width": metres(11, 6) } }, "route");
  spec.stands.forEach(layer => add("stands", layer));
  spec.labels.forEach(([group, layer]) => add(group, layer));
  add("route", { id: "route-hold", type: "circle", filter: part("hold"), paint: { "circle-radius": 9, "circle-color": "#ff3b81", "circle-stroke-color": "#fff1f7", "circle-stroke-width": 2 } }, "route");
  add("route", { id: "route-hold-label", type: "symbol", filter: part("hold"), layout: { "text-field": ["get", "label"], "text-font": FONT, "text-size": 13, "text-offset": [0, 1.4], "text-allow-overlap": true }, paint: { "text-color": "#ff78a8", "text-halo-color": "#101722", "text-halo-width": 3 } }, "route");
  applyOptions(); drawRoute();
}
function drawRoute() {
  if (!mapReady) return;
  const features = route ? [{ type: "Feature", properties: { role: "route" }, geometry: { type: "LineString", coordinates: route.line } }] : [];
  if (route?.hold) features.push(point(route.hold.coord, { role: "hold", label: `HOLD SHORT · ${route.hold.token}` }));
  map.getSource("route")?.setData(collection(features));
}
const TOGGLES = { taxiShowTaxiways: "taxiways", taxiShowRunways: "runways", taxiShowStands: "stands", taxiShowAprons: "aprons", taxiShowRoute: "route" };
function applyOptions() {
  if (!mapReady) return;
  for (const [id, group] of Object.entries(TOGGLES)) for (const layer of layerGroups[group]) map.setLayoutProperty(layer, "visibility", $(id).checked ? "visible" : "none");
  if (marker) marker.getElement().style.display = $("taxiShowAircraft").checked ? "" : "none";
  map.setPaintProperty("airport-canvas", "background-color", night ? "#101820" : "#cfd9e1");
}
function fitAirport(duration = 500) { if (map && bounds) map.fitBounds(bounds, { padding: 64, maxZoom: 16, duration }); }

const HEAVY = /A380|B747|B777|B787|A340|A330|A350|MD-?11|DC-?10|C-?17|C-?5|AN-?124|7[4-8]7-\d|A3[3458]0/, SMALL = /C-?1[57]2|DA-?[46][02]|SR-?22|TBM|PC-?12|KING AIR|BONANZA|PIPER|CESSNA/;
function drawAircraft() {
  const position = live && [live.longitude, live.latitude];
  if (!mapReady || !position) { marker?.remove(); marker = null; return; }
  const title = String(live.aircraftTitle || "").toUpperCase(), size = 34 * (HEAVY.test(title) ? 1.5 : SMALL.test(title) ? 0.78 : 1);
  if (!marker) {
    markerIcon = h("div", { className: "taxi-aircraft-marker" });
    // Fixed drawing, no outside text.
    markerIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M32 4C35 5 37 11 38 20L58 34Q61 37 57 39L38 33L37 47L45 54L44 58L32 54L20 58L19 54L27 47L26 33L7 39Q3 37 6 34L26 20C27 11 29 5 32 4Z" fill="#67e8f9" stroke="#071521" stroke-width="3" stroke-linejoin="round"/><path d="M32 12V49" stroke="#e8fbff" stroke-width="2" opacity=".75"/></svg>';
    marker = new window.maplibregl.Marker({ element: markerIcon, anchor: "center", rotationAlignment: "map" }).setLngLat(position).addTo(map);
    markerSize = 0;
    if (follow && nearAirport(position)) map.jumpTo({ center: position, zoom: 15 });
    applyOptions();
  }
  if (size !== markerSize) { markerIcon.style.width = markerIcon.style.height = `${size}px`; markerSize = size; }
  marker.setLngLat(position).setRotation(live.headingTrue || 0);
  if (follow && nearAirport(position)) map.easeTo({ center: position, bearing: trackUp ? live.headingTrue || 0 : 0, duration: 900, easing: t => t });
}
const nearAirport = ([lon, lat]) => !!bounds && lon > bounds[0][0] - 0.05 && lon < bounds[1][0] + 0.05 && lat > bounds[0][1] - 0.05 && lat < bounds[1][1] + 0.05;
function setFollow(on) {
  follow = on;
  $("taxiFollow").setAttribute("aria-pressed", String(on));
  $("taxiFollow").textContent = on ? "⌖ Follow" : "⌖ Free pan";
}

// ---------- clearance ----------
const onSurface = () => (live?.onGround ? [live.longitude, live.latitude] : null);
function planRoute(fit = true) {
  const say = (message, label, kind = "warn") => { $("taxiRouteStatus").textContent = message; $("taxiRouteState").textContent = label; $("taxiRouteState").className = `chip ${kind}`; };
  route = null;
  if (!tokens.length) say("Enter taxiway identifiers in clearance order.", "Route not set", "");
  else if (!graph) say("Load an airport first. The route is drawn as soon as its map is ready.", "Airport not loaded");
  else {
    const typedHold = parseClearance($("taxiHoldRunway").value).tokens[0] || "";
    const plan = planTaxiRoute(graph, { tokens, hold: typedHold }, onSurface());
    if (plan.error) say(plan.error, "Route incomplete");
    else {
      route = plan;
      const notes = [`${nf(plan.lengthM)} m${plan.fromAircraft ? " from your aircraft" : ". Connect the simulator to start the route at your aircraft"}.`];
      if (plan.hold) notes.push(plan.hold.mapped ? `Stops at the mapped holding position${plan.hold.label ? ` ${plan.hold.label}` : ""}.` : "The hold-short marker is approximate: no holding position is mapped there.");
      if (plan.crossings.length) notes.push(`Crosses runway ${plan.crossings.join(" and ")}, which needs its own clearance.`);
      if (plan.offRouteM > 20) notes.push(`Uses ${nf(plan.offRouteM)} m of taxiway that is not in the clearance.`);
      say(`${notes.join(" ")} Check it against the airport chart and ATC.`, plan.crossings.length ? "Crosses a runway" : "Route drawn", plan.crossings.length ? "warn" : "ok");
      if (fit && mapReady) {
        const lon = plan.line.map(p => p[0]), lat = plan.line.map(p => p[1]);
        map.fitBounds([[Math.min(...lon), Math.min(...lat)], [Math.max(...lon), Math.max(...lat)]], { padding: 60, maxZoom: 17, duration: 550 });
      }
    }
  }
  drawRoute(); renderHud();
}
function renderTokens() {
  $("taxiRouteTokens").replaceChildren(...tokens.map((token, i) => h("span", { className: "taxi-route-token" }, isRunwayToken(token) ? `RWY ${token}` : token,
    h("button", { type: "button", "aria-label": `Remove ${token}`, onclick: event => { event.stopPropagation(); tokens.splice(i, 1); renderTokens(); planRoute(); } }, "×"))));
}
function addClearance(value) {
  const next = parseClearance(value);
  tokens = parseClearance([...tokens, ...next.tokens].join(" ")).tokens;
  if (next.hold) $("taxiHoldRunway").value = next.hold;
  renderTokens(); planRoute();
}

// ---------- live values ----------
function renderHud() {
  const d = live, position = d && [d.longitude, d.latitude], near = position && nearAirport(position);
  $("taxiState").textContent = d ? "SimConnect live" : "Waiting for simulator"; $("taxiState").className = `chip ${d ? "ok" : "warn"}`;
  $("taxiHudConnection").textContent = d ? "SIM CONNECTED" : "SIM OFFLINE"; $("taxiHudConnection").className = `chip ${d ? "ok" : "warn"}`;
  $("taxiHudOn").textContent = !d ? "—" : !d.onGround ? "Airborne" : near && graph ? surfaceAt(graph, position) || "Apron / stand" : "On ground";
  $("taxiHudSpeed").textContent = d ? `${nf(d.groundSpeedKt)} kt` : "— kt";
  $("taxiHudHeading").textContent = d ? heading(d.headingTrue) : "—°";
  const progress = route && d?.onGround && near ? taxiProgress(route, position) : null;
  const next = $("taxiHudNext");
  if (!route) next.textContent = tokens[0] || "Enter taxi route";
  else if (!progress) next.textContent = route.legs[0]?.token || tokens[0];
  else if (progress.offM > 60 && progress.alongM > 0) next.textContent = `Off route · ${nf(progress.offM)} m`;
  else if (progress.next) next.textContent = `${progress.next} in ${nf(progress.nextM)} m`;
  else next.textContent = route.hold ? `Hold short ${route.hold.token} in ${nf(progress.remainingM)} m` : `Route ends in ${nf(progress.remainingM)} m`;
  $("taxiHud").classList.toggle("alert", !!progress && (progress.offM > 60 || (!!route.hold && !progress.next && progress.remainingM < 100)));
}
function render() {
  renderHud(); drawAircraft();
  $("taxiStats").replaceChildren(...(live ? [stat("Latitude", live.latitude.toFixed(5)), stat("Longitude", live.longitude.toFixed(5)), stat("Ground state", live.onGround ? "On surface" : "Airborne")] : [stat("Position", "Unavailable"), stat("Connection", "Connect in Simulator link")]));
}
/** Called for every simulator sample. Nothing is drawn while another page is open. */
export function setTaxiAircraft(data) {
  const connected = !live && !!data;
  live = data && (Math.abs(data.latitude) > 0.01 || Math.abs(data.longitude) > 0.01) ? data : null;
  if ($("page-taxi").hidden) return;
  render();
  if (connected && route && !route.fromAircraft) planRoute(false);
}
export function showTaxi() { render(); if (tokens.length && graph && !route) planRoute(false); requestAnimationFrame(() => map?.resize()); }

export function initTaxi() {
  const entry = $("taxiTokenEntry");
  const commit = () => { if (entry.value.trim()) addClearance(entry.value); entry.value = ""; };
  entry.addEventListener("keydown", event => {
    if ([" ", "Enter", ","].includes(event.key)) { event.preventDefault(); commit(); }
    else if (event.key === "Backspace" && !entry.value && tokens.length) { tokens.pop(); renderTokens(); planRoute(); }
  });
  entry.addEventListener("paste", event => { const pasted = event.clipboardData?.getData("text") || ""; if (/[\s,;→>-]/.test(pasted.trim())) { event.preventDefault(); addClearance(pasted); } });
  $("taxiTokenEditor").addEventListener("click", () => entry.focus());
  $("taxiDrawRoute").onclick = event => { event.stopPropagation(); commit(); planRoute(); };
  $("taxiClearRoute").onclick = () => { tokens = []; $("taxiHoldRunway").value = ""; renderTokens(); planRoute(); };
  $("taxiHoldRunway").addEventListener("input", () => { clearTimeout(replanTimer); replanTimer = setTimeout(() => { if (tokens.length) planRoute(); }, 350); });
  $("taxiAirport").addEventListener("change", loadAirport);
  $("taxiFitMap").onclick = () => { setFollow(false); fitAirport(); };
  $("taxiFollow").onclick = () => { setFollow(!follow); drawAircraft(); };
  $("taxiOrientation").onclick = () => { trackUp = !trackUp; $("taxiOrientation").textContent = trackUp ? "↗ Track Up" : "N ↑ North Up"; map?.easeTo({ bearing: trackUp ? live?.headingTrue || 0 : 0, duration: 350 }); };
  $("taxiTheme").onclick = () => { night = !night; $("taxiTheme").textContent = night ? "☾ Night" : "☼ Day"; applyOptions(); };
  $("taxiLayers").onclick = () => { $("taxiLayerPanel").hidden = !$("taxiLayerPanel").hidden; };
  $("taxiFullscreen").onclick = async () => { try { if (document.fullscreenElement) await document.exitFullscreen(); else await $("taxiMap").requestFullscreen(); } catch { toast("Full screen is unavailable in this window."); } };
  document.addEventListener("fullscreenchange", () => { $("taxiFullscreen").textContent = document.fullscreenElement ? "⛶ Exit full screen" : "⛶ Full screen"; });
  for (const id of [...Object.keys(TOGGLES), "taxiShowAircraft"]) $(id).addEventListener("change", applyOptions);
  render();
}
