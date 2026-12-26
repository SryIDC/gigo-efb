import { distanceNm, greatCircle, schedule, progress, frequencies, registration } from "./radar-data.js";
import { loadVatGlassesDataset, buildOnlineSectorFeatures } from "./vatglasses.js";

const $ = id => document.getElementById(id);
function h(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
const STYLE = "https://tiles.openfreemap.org/styles/dark";
const collection = features => ({ type: "FeatureCollection", features });
const feature = (type, coordinates, properties = {}) => ({ type: "Feature", geometry: { type, coordinates }, properties });

let map, api, airports = {}, airlines = {}, feed = null, transceivers = [], selected = "", follow = false, timer, busy = false, mapReady = false;
const trails = new Map();
let own = null, ownTrail = [], planned = [], followOwn = false;
let vgDataset = null, vgEnabled = true, vgFlightLevel = 250, vgSectorCache = [], vgLoadTask = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.maplibregl) return resolve();
    const script = h("script", { src, onload: resolve, onerror: reject });
    document.head.append(h("link", { rel: "stylesheet", href: "vendor/maplibre-gl.css" }), script);
  });
}

function planeImage(color) {
  const size = 48, c = h("canvas", { width: size, height: size }), g = c.getContext("2d");
  g.translate(size / 2, size / 2);
  g.fillStyle = color; g.strokeStyle = "#04121a"; g.lineWidth = 2;
  // Nose points north so that icon-rotate equals the heading.
  g.beginPath();
  [[0, -20], [3, -13], [3, -4], [20, 6], [20, 10], [3, 5], [3, 13], [8, 18], [8, 20], [0, 18], [-8, 20], [-8, 18], [-3, 13], [-3, 5], [-20, 10], [-20, 6], [-3, -4], [-3, -13]]
    .forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath(); g.stroke(); g.fill();
  return g.getImageData(0, 0, size, size);
}

async function createMap() {
  await loadScript("vendor/maplibre-gl.js");
  map = new window.maplibregl.Map({ container: "radarMap", style: STYLE, center: [30, 30], zoom: 2, attributionControl: { compact: true, customAttribution: "Live traffic: VATSIM" } });
  map.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  map.on("error", () => { if (!mapReady) status("The base map could not be loaded. Check your connection."); });
  map.on("load", () => {
    map.addImage("plane", planeImage("#f5d062"));
    map.addImage("plane-on", planeImage("#5cd6e8"));
    for (const id of ["plan", "route", "trail", "atc", "traffic", "owntrail", "own", "vg-sectors"]) map.addSource(id, { type: "geojson", data: collection([]) });
    map.addImage("plane-own", planeImage("#ff7a90"));
    map.addLayer({ id: "vg-fill", type: "fill", source: "vg-sectors", paint: { "fill-color": ["get", "colour"], "fill-opacity": 0.16 } });
    map.addLayer({ id: "vg-outline", type: "line", source: "vg-sectors", paint: { "line-color": ["get", "colour"], "line-width": 2, "line-opacity": 0.9 } });
    map.addLayer({ id: "plan", type: "line", source: "plan", paint: { "line-color": "#f5bd62", "line-width": 1.5 } });
    map.addLayer({ id: "route", type: "line", source: "route", paint: { "line-color": "#8b99ac", "line-width": 1.5, "line-dasharray": [2, 2] } });
    map.addLayer({ id: "trail", type: "line", source: "trail", paint: { "line-color": "#5fd6a0", "line-width": 2.5 } });
    map.addLayer({ id: "atc", type: "circle", source: "atc", paint: { "circle-radius": 5, "circle-color": "#5fd6a0", "circle-opacity": 0.95, "circle-stroke-color": "#10251b", "circle-stroke-width": 2 } });
    map.addLayer({ id: "traffic", type: "symbol", source: "traffic", layout: {
      "icon-image": ["case", ["get", "on"], "plane-on", "plane"], "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map",
      "icon-size": ["interpolate", ["linear"], ["zoom"], 2, 0.32, 6, 0.55, 10, 0.8], "icon-allow-overlap": true, "icon-ignore-placement": true } });
    map.addLayer({ id: "owntrail", type: "line", source: "owntrail", paint: { "line-color": "#ff7a90", "line-width": 2.5 } });
    map.addLayer({ id: "own", type: "symbol", source: "own", layout: { "icon-image": "plane-own", "icon-rotate": ["get", "heading"], "icon-rotation-alignment": "map", "icon-size": 0.8, "icon-allow-overlap": true, "icon-ignore-placement": true } });
    map.on("click", "vg-outline", e => { const p = e.features?.[0]?.properties || {}; new window.maplibregl.Popup().setLngLat(e.lngLat).setHTML(`<strong>${String(p.sector || "Sector").replace(/[&<>"]/g, "")}</strong><br>${String(p.owner || "Unmatched / unassigned").replace(/[&<>"]/g, "")}<br>${String(p.callsign || "No online controller").replace(/[&<>"]/g, "")} · ${String(p.frequency || "Frequency unavailable").replace(/[&<>"]/g, "")}<br>FL${p.minFL ?? "—"}–FL${p.maxFL ?? "—"}`).addTo(map); });
    map.on("click", "traffic", e => select(e.features[0].properties.callsign));
    map.on("click", "atc", e => {
      const p = e.features[0].properties;
      new window.maplibregl.Popup().setLngLat(e.features[0].geometry.coordinates).setText(`${p.callsign} · ${p.frequency}`).addTo(map);
    });
    for (const layer of ["traffic", "atc"]) {
      map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    }
    map.on("dragstart", () => (follow = followOwn = false));
    mapReady = true; drawOwn(); draw();
  });
}

const status = text => ($("radarStatus").textContent = text);

async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const [data, radios] = await Promise.all([api("vatsim", { feed: "data" }), api("vatsim", { feed: "transceivers" })]);
    if (data.status !== 200) throw new Error(data.body.error);
    feed = data.body;
    if (radios.status === 200) transceivers = radios.body;
    // Keep history only for the selected flight; recording 240 points for every pilot retains a large amount of map data.
    for (const key of trails.keys()) if (key !== selected) trails.delete(key);
    const tracked = feed.pilots.find(p => p.callsign === selected);
    if (tracked) {
      const trail = trails.get(selected) || [];
      const last = trail.at(-1);
      let lon = tracked.longitude;
      if (last) lon += 360 * Math.round((last[0] - lon) / 360);
      if (!last || last[0] !== lon || last[1] !== tracked.latitude) trails.set(selected, [...trail, [lon, tracked.latitude]].slice(-60));
    }
    status(`${feed.pilots.length} aircraft · ${feed.controllers.filter(c => c.facility > 0).length} controllers · updated ${new Date(feed.general.update_timestamp).toISOString().slice(11, 19)}Z`);
    draw();
  } catch (error) {
    status(`VATSIM data unavailable: ${error.message || "connection failed"}`);
  } finally { busy = false; }
}

function draw() {
  if (!feed) return;
  renderDetail();
  if (!mapReady) return;
  map.getSource("traffic").setData(collection(feed.pilots.map(p => feature("Point", [p.longitude, p.latitude], { callsign: p.callsign, heading: p.heading, on: p.callsign === selected }))));
  const radios = new Map(transceivers.map(t => [t.callsign, t.transceivers?.[0]]));
  map.getSource("atc").setData(collection(feed.controllers.filter(c => c.facility > 0 && radios.get(c.callsign))
    .map(c => feature("Point", [radios.get(c.callsign).lonDeg, radios.get(c.callsign).latDeg], { callsign: c.callsign, frequency: c.frequency }))));
  map.getSource("vg-sectors").setData(collection(vgSectorCache));
  const p = feed.pilots.find(x => x.callsign === selected);
  const dep = p && airports[p.flight_plan?.departure], arr = p && airports[p.flight_plan?.arrival];
  map.getSource("route").setData(collection(dep && arr ? [feature("LineString", greatCircle(dep, arr))] : []));
  const trail = p ? trails.get(p.callsign) || [] : [];
  map.getSource("trail").setData(collection(trail.length > 1 ? [feature("LineString", trail)] : []));
  if (p && follow) map.easeTo({ center: [p.longitude, p.latitude], duration: 800 });
}

function select(callsign, move = false) {
  selected = callsign; follow = move; followOwn = false;
  const p = feed?.pilots.find(x => x.callsign === callsign);
  if (p && move && map) map.flyTo({ center: [p.longitude, p.latitude], zoom: Math.max(map.getZoom(), 5) });
  draw();
}

const zulu = d => (d ? `${d.toISOString().slice(11, 16)}Z` : "—");
function local(d, zone) {
  if (!d || !zone) return "—";
  try { return `${new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d)}L`; } catch { return "—"; }
}
const value = (main, label) => h("div", {}, h("b", {}, main), h("small", {}, label));

const photos = new Map();
function photo(reg) {
  const box = h("figure", { className: "photo", hidden: true });
  if (!reg) return box;
  // Planespotters asks for the photographer credit and a link back.
  if (!photos.has(reg)) photos.set(reg, fetch(`https://api.planespotters.net/pub/photos/reg/${encodeURIComponent(reg)}`).then(r => r.json()).then(d => d.photos?.[0]).catch(() => null));
  photos.get(reg).then(found => {
    if (!found?.thumbnail_large?.src) return;
    box.append(h("a", { href: found.link, target: "_blank", rel: "noopener" }, h("img", { src: found.thumbnail_large.src, alt: `Aircraft ${reg}` })),
      h("figcaption", {}, `${reg} · © ${found.photographer} · Planespotters.net`));
    box.hidden = false;
  });
  return box;
}

let drawnPhoto = { reg: null, node: null };
function renderDetail() {
  const panel = $("radarDetail");
  const p = feed?.pilots.find(x => x.callsign === selected);
  panel.hidden = !selected;
  if (!selected) return panel.replaceChildren();
  const close = h("button", { className: "btn small", onclick: () => select("") }, "Close");
  if (!p) return panel.replaceChildren(h("h2", {}, selected), h("p", { className: "muted" }, "This flight has disconnected."), close);

  const plan = p.flight_plan || {};
  const dep = airports[plan.departure], arr = airports[plan.arrival];
  const times = schedule(plan.deptime, plan.enroute_time);
  const way = progress(p, dep, arr);
  const rating = feed.pilot_ratings?.find(r => r.id === p.pilot_rating);
  const airline = airlines[p.callsign.match(/^[A-Z]{3}(?=\d)/)?.[0]];
  const reg = registration(plan.remarks);
  if (drawnPhoto.reg !== reg) drawnPhoto = { reg, node: photo(reg) };
  const radios = frequencies(p.callsign, [p.latitude, p.longitude], transceivers, feed.controllers);

  panel.replaceChildren(
    h("div", { className: "head" }, h("div", { className: "callsign" }, p.callsign), h("div", { className: "muted" }, airline || "Private or unlisted operator")),
    h("div", { className: "leg" }, h("b", {}, plan.departure || "––––"), h("span", {}, "✈"), h("b", {}, plan.arrival || "––––")),
    h("div", { className: "muted centre" }, [dep?.[2], arr?.[2]].filter(Boolean).join(" → ")),
    h("div", { className: "centre" }, h("b", {}, p.name || String(p.cid)), h("div", { className: "muted" }, `(${rating?.long_name || "No rating"})`)),
    h("div", { className: "pair" },
      h("div", {}, value(local(times.std, dep?.[3]), "STD local"), value(zulu(times.std), "STD UTC")),
      h("div", {}, value(local(times.sta, arr?.[3]), "STA local"), value(zulu(times.sta), "STA UTC"))),
    h("div", { className: "triple" },
      value(`${p.heading}°`, "Heading"), value(`${p.altitude.toLocaleString("en-US")} ft`, "Altitude"), value(`${p.groundspeed} kt`, "Groundspeed")),
    way && h("div", {}, h("div", { className: "bar" }, Object.assign(h("i"), { style: `width:${way.fraction * 100}%` })),
      h("div", { className: "muted centre" }, `${Math.round(way.flown)} NM / ${Math.round(way.total)} NM`)),
    way?.eta && h("div", { className: "centre eta" }, h("b", {}, `Expected landing ${zulu(way.eta)}`), h("div", { className: "muted" }, `${Math.floor(way.minutes / 60)}h ${Math.round(way.minutes % 60)}m to go`)),
    h("div", { className: "stats" },
      h("div", { className: "stat" }, h("small", {}, "Aircraft"), h("b", {}, plan.aircraft_short || "—")),
      h("div", { className: "stat" }, h("small", {}, "Squawk"), h("b", {}, p.transponder || "—")),
      radios.map(r => h("div", { className: "stat" }, h("small", {}, r.station || "Offline"), h("b", {}, r.frequency)))),
    plan.route && h("div", { className: "raw" }, plan.route),
    h("div", { className: "muted centre" }, "VATSIM network"),
    h("div", { className: "row" },
      h("button", { className: "btn small", onclick: () => { select(p.callsign, true); } }, "Follow"),
      close),
    drawnPhoto.node);
}

function search(query) {
  const q = query.trim().toUpperCase();
  if (!q) return;
  if (!feed) return status("Still loading traffic. Try again in a moment.");
  const pilot = feed.pilots.find(p => p.callsign === q) || (/^\d+$/.test(q) && feed.pilots.find(p => p.cid === +q)) || feed.pilots.find(p => p.callsign.startsWith(q));
  if (pilot) return select(pilot.callsign, true);
  if (airports[q] && map) return map.flyTo({ center: [airports[q][1], airports[q][0]], zoom: 8 });
  status(`Nothing online matches ${q}.`);
}

function unwrap(points) {
  const line = [];
  for (const [lon, lat] of points) line.push([line.length ? lon + 360 * Math.round((line.at(-1)[0] - lon) / 360) : lon, lat]);
  return line;
}
function drawOwn() {
  const button = $("radarMine");
  if (button) button.hidden = !own;
  if (!mapReady) return;
  map.getSource("own").setData(collection(own ? [feature("Point", [own.longitude, own.latitude], { heading: own.headingTrue, aircraft: own.aircraftTitle || "", engines: own.engineCount || 2, size: /A380|B747|B777|B787|A340|A330|A350|MD11|DC10/i.test(own.aircraftTitle||"") ? 1.35 : /C172|C152|DA40|SR22|TBM|PC12|KING AIR/i.test(own.aircraftTitle||"") ? 0.68 : 1 })] : []));
  map.getSource("owntrail").setData(collection(ownTrail.length > 1 ? [feature("LineString", unwrap(ownTrail))] : []));
  map.getSource("plan").setData(collection(planned.length > 1 ? [feature("LineString", unwrap(planned))] : []));
  if (own && followOwn) map.easeTo({ center: [own.longitude, own.latitude], duration: 800 });
}
/** Position from the local simulator; null when disconnected. */
export function setOwnAircraft(data) {
  // MSFS reports 0,0 while it is in the menus.
  own = data && (Math.abs(data.latitude) > 0.01 || Math.abs(data.longitude) > 0.01) ? data : null;
  if (!data) ownTrail = [];
  else if (own) {
    const last = ownTrail.at(-1), point = [own.longitude, own.latitude];
    if (!last || distanceNm([last[1], last[0]], [point[1], point[0]]) > 0.05) ownTrail = [...ownTrail, point].slice(-1500);
  }
  drawOwn();
}
export function setPlannedRoute(points) {
  planned = points.map(p => [p.lon, p.lat]);
  drawOwn();
}

export async function startRadar(request) {
  api = request;
  if (!map) {
    try {
      [airports, airlines] = await Promise.all([import("./data/airports.js").then(m => m.default), import("./data/airlines.js").then(m => m.default)]);
      await createMap();
    } catch { status("The map could not start on this device."); }
    $("radarMine").onclick = () => {
      if (!own || !map) return;
      select("");
      followOwn = true;
      map.flyTo({ center: [own.longitude, own.latitude], zoom: Math.max(map.getZoom(), 8) });
    };
    $("radarSearch").onsubmit = e => { e.preventDefault(); search($("radarQuery").value); };
  }
  map?.resize();
  stopRadar();
  await refresh();
  // The feed is regenerated every 15 seconds.
  timer = setInterval(() => { if (!document.hidden) refresh(); }, 15000);
}
export function stopRadar() { clearInterval(timer); }
