import { initAirportSearch } from "./airport-search.js";
import airportCoordinates from "./data/airports.js";
import { decodeMetar } from "./metar.js";
import { parseOfp } from "./ofp.js";
import { profiles, profileFor } from "./checklists.js";
import { startRadar, stopRadar, setOwnAircraft, setPlannedRoute } from "./radar.js";

const $ = id => document.getElementById(id);
/** Builds elements with text nodes only, so stored or remote text is never parsed as HTML. */
function h(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}
const desktop = window.flightdeckBuildInfo;

const KEYS = {
  prefs: "flightdeck.efb.preferences.v1", ready: "flightdeck.efb.checklist.v1", tools: "flightdeck.tools.v1",
  ofp: "flightdeck.simbrief.ofp.v1", pilot: "flightdeck.simbrief.userid.v1", user: "flightdeck.simbrief.user.v1", static: "flightdeck.simbrief.staticid.v1",
  edition: "flightdeck.msfs.edition.v1"
};
function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
}
function readText(key) { try { return localStorage.getItem(key) || ""; } catch { return ""; } }
function write(key, value) {
  try { localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value)); }
  catch { toast("This browser is blocking local storage, so changes will not be saved."); }
}

const emptyFlight = () => ({ dep: "", arr: "", altn: "", callsign: "", aircraft: "", cruise: "", route: "" });
const defaultPrefs = { accent: "#5cd6e8", compact: false, reduceMotion: false, clockMode: "UTC" };
let prefs = { ...defaultPrefs, ...read(KEYS.prefs, {}) };
// Colours saved by the previous version map to the new palette.
prefs.accent = { "#70d4e4": "#5cd6e8", "#78aaff": "#74a9ff", "#70d7a3": "#5fd6a0", "#f4bd70": "#f5bd62" }[prefs.accent] || prefs.accent;
const db = { history: [], checks: {}, radio: [], profile: {}, custom: {}, ...read(KEYS.tools, {}) };
// Flight/airport information is session-only unless freshly imported or searched.
// Preserve user preferences, checklist progress, history and custom tools, but discard stale flight fields.
delete db.flight;
let flight = emptyFlight();
let ofp = null, rawOfp = null;
const wx = new Map();
const save = () => write(KEYS.tools, { ...db, flight: emptyFlight() });

let toastTimer;
function toast(message) {
  const node = $("toast");
  node.textContent = message; node.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (node.hidden = true), 3200);
}
function download(name, value) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- formatting ----------
const nf = n => (n === null || n === undefined ? "—" : Math.round(n).toLocaleString("en-US"));
const duration = s => (s === null || s === undefined ? "—" : `${Math.floor(s / 3600)}h ${String(Math.round(s / 60) % 60).padStart(2, "0")}m`);
const zulu = d => (d ? `${d.toISOString().slice(11, 16)}Z` : "—");
const stat = (label, value) => h("div", { className: "stat" }, h("small", {}, label), h("b", {}, String(value || "—")));
const card = (title, ...body) => h("article", { className: "card" }, title && h("h2", {}, title), ...body);
const empty = message => h("div", { className: "empty" }, message);

// ---------- navigation ----------
const pageIds = [...document.querySelectorAll("section.page[data-title]")].map(s => s.id.slice(5));
function show(name) {
  const page = pageIds.includes(name) ? name : "overview";
  for (const id of pageIds) $(`page-${id}`).hidden = id !== page;
  document.querySelectorAll(".sidebar [data-page]").forEach(b => {
    b.classList.toggle("active", b.dataset.page === page);
    if (b.dataset.page === page) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
  $("title").textContent = $(`page-${page}`).dataset.title;
  if (location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
  if (page === "weather" || page === "overview") loadFlightWeather();
  if (page === "events" && !networkEvents.length) loadEvents();
  if (page === "radar") { startRadar(api); loadVatsimAccount(); } else stopRadar();
  window.scrollTo(0, 0);
}
document.querySelectorAll(".sidebar [data-page]").forEach(b => (b.onclick = () => show(b.dataset.page)));
document.querySelectorAll("[data-go]").forEach(b => (b.onclick = () => show(b.dataset.go)));
window.addEventListener("hashchange", () => show(location.hash.slice(1)));

// ---------- flight ----------
const fieldIds = Object.keys(emptyFlight());
function fillForm() {
  for (const id of fieldIds) $(id).value = flight[id] ?? "";
}
function formFlight() {
  const f = Object.fromEntries(fieldIds.map(id => [id, $(id).value.trim()]));
  for (const id of ["dep", "arr", "altn"]) f[id] = f[id].toUpperCase();
  return f;
}
function setFlight(next) {
  const changedRoute = ofp && (next.dep !== ofp.origin.icao || next.arr !== ofp.destination.icao);
  if (changedRoute) clearOfp();
  flight = { ...emptyFlight(), ...next };
  save(); fillForm(); renderFlight(); loadFlightWeather();
}

function renderFlight() {
  disposeRouteMaps();
  $("subtitle").textContent = ofp ? `${ofp.callsign || flight.callsign || "Flight"} · ${ofp.origin.icao} to ${ofp.destination.icao}` : "No SimBrief flight imported";
  if (!ofp) {
    const hero = [
      h("div", { className: "row between" }, h("h2", {}, "Current flight"), h("span", { className: "chip" }, "Awaiting SimBrief OFP")),
      h("div", { className: "empty flight-empty" }, h("div", {}, "Your flight overview is waiting for flight plan data."), h("p", { className: "muted" }, "Import a SimBrief OFP to populate airports, callsign, aircraft, route, fuel, timing and readiness details."), h("button", { className: "btn primary", onclick: () => show("flight") }, "Import from SimBrief"))
    ];
    $("hero").replaceChildren(...hero);
    $("routeMap").replaceChildren(empty("Import a SimBrief OFP to display the planned route."));
    $("chartMap").replaceChildren(empty("Import a SimBrief OFP to display flight route context."));
    renderOfp(); renderReadiness(); matchChecklist(); setPlannedRoute([]);
    return;
  }
  const side = (code, name) => h("div", {}, h("div", { className: "code" }, code || "––––"), h("div", { className: "muted" }, name || ""));
  const hero = [
    h("div", { className: "row between" }, h("h2", {}, "Current flight"), h("span", { className: "chip ok" }, "From SimBrief")),
    h("div", { className: "hero" }, side(ofp.origin.icao, ofp.origin.name), h("div", { className: "path" }, "✈"), side(ofp.destination.icao, ofp.destination.name)),
    h("div", { className: "stats" },
      stat("Callsign", ofp.callsign || flight.callsign), stat("Aircraft", ofp.aircraft || flight.aircraft),
      stat("Cruise", ofp.cruiseFt ? `${nf(ofp.cruiseFt)} ft` : ""),
      stat("Distance", ofp.distanceNm ? `${nf(ofp.distanceNm)} NM` : ""),
      stat("Flight time", duration(ofp.enrouteSec)),
      stat("Block fuel", ofp.fuel.Block !== null ? `${nf(ofp.fuel.Block)} ${ofp.units}` : ""),
      stat("Departs", zulu(ofp.departs)))
  ];
  if (flight.aircraft) {
    const photoPanel = h("div", { className: "aircraft-photo-panel" });
    photoPanel.append(h("div", { className: "muted" }, "Aircraft photo · Planespotters.net"),
      h("a", { href: "https://www.planespotters.net/search?q=" + encodeURIComponent(flight.aircraft), target: "_blank", rel: "noopener noreferrer", className: "aircraft-photo-link" }, "Search aircraft photos on Planespotters.net ↗"));
    hero.push(photoPanel);
  }
  $("hero").replaceChildren(...hero);
  $("routeMap").replaceChildren(routeMap());
  $("chartMap").replaceChildren(routeMap());
  renderOfp(); renderReadiness(); matchChecklist(); setPlannedRoute(plannedPoints());
}
function plannedPoints() {
  return (ofp ? [{ ...ofp.origin, ident: ofp.origin.icao }, ...ofp.fixes, { ...ofp.destination, ident: ofp.destination.icao }] : [])
    .filter(p => p.lat !== null && p.lon !== null);
}
const routeMapInstances = new Set();
function disposeRouteMaps() { for (const map of routeMapInstances) { try { map.remove(); } catch {} } routeMapInstances.clear(); }
function routeMap() {
  const points = plannedPoints();
  if (points.length < 2) return empty("Import a SimBrief OFP to display your route on the OpenMapTiles / OpenStreetMap map.");
  const host = h("div", { className: "osm-route-map", role: "region", "aria-label": "OpenMapTiles route map" });
  const mapNode = h("div", { className: "osm-map-canvas" });
  const attribution = h("div", { className: "osm-map-credit" }, "Map tiles © OpenFreeMap · © OpenStreetMap contributors · Route from SimBrief");
  host.append(mapNode, attribution);
  const init = () => {
    if (!window.maplibregl || !mapNode.isConnected) return;
    const coords = points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)).map(p => [p.lon, p.lat]);
    if (coords.length < 2) { mapNode.textContent = "Route coordinates are unavailable."; return; }
    const map = new maplibregl.Map({
      container: mapNode, style: "https://tiles.openfreemap.org/styles/dark", maxTileCacheSize: 48, fadeDuration: 0,
      center: coords[0], zoom: 3, attributionControl: { compact: true }
    });
    routeMapInstances.add(map);
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    map.on("load", () => {
      map.addSource("simbrief-route", { type: "geojson", data: {
        type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} }]
      }});
      map.addLayer({ id: "simbrief-route-line", type: "line", source: "simbrief-route", paint: { "line-color": "#56d4e7", "line-width": 3, "line-opacity": .92 } });
      map.addSource("simbrief-waypoints", { type: "geojson", data: {
        type: "FeatureCollection", features: points.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)).map((p, i) => ({
          type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { ident: String(p.ident || ""), endpoint: i === 0 || i === points.length - 1 }
        }))
      }});
      map.addLayer({ id: "simbrief-waypoint-points", type: "circle", source: "simbrief-waypoints", paint: {
        "circle-radius": ["case", ["get", "endpoint"], 5, 3], "circle-color": "#0b1520", "circle-stroke-color": "#56d4e7", "circle-stroke-width": 2
      }});
      map.addLayer({ id: "simbrief-waypoint-labels", type: "symbol", source: "simbrief-waypoints", layout: {
        "text-field": ["get", "ident"], "text-size": 10, "text-offset": [0, 1.2], "text-allow-overlap": false
      }, paint: { "text-color": "#d9edf4", "text-halo-color": "#0b1520", "text-halo-width": 1 }});
      map.fitBounds(coords.reduce((bounds, point) => bounds.extend(point), new maplibregl.LngLatBounds(coords[0], coords[0])), { padding: 32, maxZoom: 6 });
      setTimeout(() => map.resize(), 120);
    });
    map.on("error", event => { if (event.error) console.warn("Route map:", event.error.message); });
  };
  setTimeout(init, 0);
  return host;
}

// ---------- SimBrief ----------
function renderOfp() {
  const view = $("ofpView");
  view.hidden = !ofp;
  if (!ofp) return view.replaceChildren();
  const amounts = group => h("div", { className: "stats" }, Object.entries(group).map(([k, v]) => stat(k, v === null ? "—" : `${nf(v)} ${ofp.units}`)));
  const half = node => { node.classList.add("span-6"); return node; };
  view.replaceChildren(
    card("Operational flight plan",
      h("div", { className: "stats" },
        stat("Departure runway", ofp.origin.runway), stat("Arrival runway", ofp.destination.runway), stat("Alternate", ofp.alternate.icao),
        stat("Registration", ofp.registration), stat("Passengers", nf(ofp.passengers)), stat("Cost index", ofp.costIndex),
        stat("Off blocks", zulu(ofp.departs)), stat("On blocks", zulu(ofp.arrives)), stat("Block time", duration(ofp.blockSec)),
        stat("Generated", ofp.generated ? ofp.generated.toISOString().slice(0, 16).replace("T", " ") + "Z" : "")),
      h("div", { className: "raw" }, ofp.route || "No route in this OFP"),
      h("div", { className: "row" },
        h("button", { className: "btn", onclick: () => download("flightdeck-simbrief-ofp.json", rawOfp) }, "Export JSON"),
        h("button", { className: "btn", onclick: () => { clearOfp(); renderFlight(); } }, "Clear imported plan"))),
    half(card("Fuel", amounts(ofp.fuel))),
    half(card("Weights", amounts(ofp.weights))),
    card("Navigation log", ofp.fixes.length
      ? h("div", { className: "table" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Waypoint", "Airway", "Altitude ft", "Leg NM", "Elapsed", `Fuel ${ofp.units}`].map(t => h("th", {}, t)))),
          h("tbody", {}, ofp.fixes.map(f => h("tr", {}, [f.ident, f.airway, nf(f.altitudeFt), nf(f.distanceNm), duration(f.elapsedSec), nf(f.fuelOnBoard)].map(v => h("td", {}, v || "—")))))))
      : empty("This OFP has no navigation log."))
  );
}

function clearOfp() {
  ofp = rawOfp = null;
  try { localStorage.removeItem(KEYS.ofp); } catch {}
}
function useOfp(data) {
  ofp = parseOfp(data); rawOfp = data;
  write(KEYS.ofp, data);
}
function importOfp(data) {
  const next = parseOfp(data);
  // A different route is a new flight, so the earlier readiness checks no longer apply.
  if (next.origin.icao !== flight.dep || next.destination.icao !== flight.arr) ready.reset();
  useOfp(data);
  flight = {
    dep: ofp.origin.icao, arr: ofp.destination.icao, altn: ofp.alternate.icao,
    callsign: ofp.callsign, aircraft: ofp.aircraft, cruise: ofp.cruiseFt ?? "", route: ofp.route
  };
  wx.clear();
  ready.auto("ofp");
  save(); fillForm(); renderFlight(); renderPerfAircraft(); loadFlightWeather();
}

async function api(name, params) {
  if (desktop?.[name]) return desktop[name](params);
  const res = await fetch(`/api/${name}?${new URLSearchParams(params)}`);
  if (!res.headers.get("content-type")?.includes("json")) {
    return { status: 503, body: { error: "This copy has no server. Use the desktop app or the Cloudflare deployment." } };
  }
  return { status: res.status, body: await res.json() };
}

$("sbForm").onsubmit = async event => {
  event.preventDefault();
  const id = $("sbId").value.trim(), status = $("sbStatus"), button = $("sbImport");
  status.classList.remove("error");
  if (!id) { status.textContent = "Enter your SimBrief Pilot ID first."; status.classList.add("error"); return; }
  const isPilotId = /^\d{1,7}$/.test(id);
  write(isPilotId ? KEYS.pilot : KEYS.user, id);
  write(isPilotId ? KEYS.user : KEYS.pilot, "");
  button.disabled = true; status.textContent = "Fetching your latest OFP…";
  try {
    const result = await api("simbrief", isPilotId ? { userid: id } : { username: id });
    if (result.status !== 200) throw new Error(result.body.error || `Request failed (${result.status})`);
    importOfp(result.body);
    status.textContent = `Imported ${ofp.origin.icao} to ${ofp.destination.icao}.`;
    toast("SimBrief OFP imported");
  } catch (error) {
    status.textContent = `Import failed: ${error.message}`; status.classList.add("error");
  } finally { button.disabled = false; }
};
$("ofpFile").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try { importOfp(JSON.parse(await file.text())); toast("Flight plan loaded"); }
  catch (error) { toast(error instanceof SyntaxError ? "That file is not valid JSON." : error.message); }
  event.target.value = "";
};

function dispatchUrl(edit) {
  const f = formFlight(), q = new URLSearchParams();
  const values = { orig: f.dep, dest: f.arr, altn: f.altn, type: f.aircraft, callsign: f.callsign, route: f.route, fltnum: $("flightNo").value.trim(), airline: $("airline").value.trim().toUpperCase() };
  for (const [k, v] of Object.entries(values)) if (v) q.set(k, v);
  const [hour, minute] = $("depTime").value.split(":");
  if (minute) { q.set("deph", hour); q.set("depm", minute); }
  let staticId = $("staticId").value.trim();
  if (staticId && !/^\w+$/.test(staticId)) throw new Error("Static ID can use letters, numbers and underscores only.");
  if (!staticId) {
    if (edit) throw new Error("Create a plan first so there is a Static ID to edit.");
    staticId = `FLIGHTDECK_${Date.now().toString(36).toUpperCase()}`;
    $("staticId").value = staticId;
  }
  write(KEYS.static, staticId);
  q.set("static_id", staticId);
  if (edit) { q.set("editflight", "last"); return `https://www.simbrief.com/system/dispatch.php?${q}`; }
  q.set("newflight", "1");
  return `https://dispatch.simbrief.com/options/custom?${q}`;
}
function openDispatch(edit) {
  const f = formFlight();
  if (!edit && (!f.dep || !f.arr || !f.aircraft)) return toast("Enter departure, arrival and aircraft type first.");
  try { window.open(dispatchUrl(edit), "_blank", "noopener"); } catch (error) { toast(error.message); }
}
$("dispatch").onclick = () => openDispatch(false);
$("editPlan").onclick = () => openDispatch(true);
$("applyPlan").onclick = () => { setFlight(formFlight()); toast("Flight updated"); };
$("exportPlan").onclick = () => download("flightdeck-flight.json", formFlight());
$("saveFlight").onclick = () => {
  const f = formFlight();
  if (!f.dep || !f.arr) return toast("Enter a departure and arrival first.");
  setFlight(f);
  db.history = [{ ...f, date: new Date().toISOString() }, ...db.history].slice(0, 100);
  save(); renderHistory(); toast("Flight saved to logbook");
};
$("newFlight").onclick = () => {
  if ((flight.dep || ofp) && !confirm("Clear the current flight and readiness checks?")) return;
  clearOfp(); wx.clear(); ready.reset(); setFlight(emptyFlight()); show("flight"); $("dep").focus();
};

// ---------- VATSIM network events ----------
let networkEvents = [];
const EVENT_INTEREST_KEY = "flightdeck.vatsim.events.interested.v1";
let interestedEvents = read(EVENT_INTEREST_KEY, {});
const EVENT_REMIND_KEY = "flightdeck.vatsim.events.reminders.v1";
let remindEvents = read(EVENT_REMIND_KEY, {});
const DISCORD_PREF_KEY = "flightdeck.vatsim.events.discord.v1";
let discordPrefs = read(DISCORD_PREF_KEY, { enabled:false, url:"", sentIds:[] });
const saveInterested = () => write(EVENT_INTEREST_KEY, interestedEvents);
function toggleEventReminder(event, button) {
  const id=String(event.id ?? event.name ?? ""); if(!id)return;
  if(remindEvents[id]) { delete remindEvents[id]; write(EVENT_REMIND_KEY,remindEvents); button.textContent="🔔 Remind me"; button.classList.remove("interested"); toast("Event reminder turned off."); return; }
  const start=new Date(event.start_time).getTime(); if(!Number.isFinite(start)||start<=Date.now()){toast("This event has already started or has an invalid start time.");return;}
  remindEvents[id]={id,name:event.name||"VATSIM event",start_time:event.start_time,notified:{}}; write(EVENT_REMIND_KEY,remindEvents);
  if("Notification" in window&&Notification.permission==="default")Notification.requestPermission().catch(()=>{});
  button.textContent="🔔 Reminder on";button.classList.add("interested");toast("Reminder enabled. You’ll get alerts 2 hours, 1 hour and 30 minutes before the event while the app is running.");checkEventReminders();
}
function toggleEventInterest(event, button) {
  const id = String(event.id ?? event.name ?? "");
  if (!id) return;
  if (interestedEvents[id]) {
    delete interestedEvents[id]; saveInterested();
    button.textContent = "♡ Interested"; button.classList.remove("interested");
    toast("Reminder removed.");
    return;
  }
  const start = new Date(event.start_time).getTime();
  if (!Number.isFinite(start) || start <= Date.now()) { toast("This event has already started or has an invalid start time."); return; }
  interestedEvents[id] = { id, name: event.name || "VATSIM event", start_time: event.start_time, notified: false };
  saveInterested(); button.textContent = "♥ Interested"; button.classList.add("interested");
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
  toast("Event saved. FLIGHTDECK will remind you 2 hours before it starts while the app is running.");
  checkEventReminders();
}
function checkEventReminders() {
  const now = Date.now(); let changed = false;
  const reminders = [{ key: "2h", ms: 2 * 60 * 60 * 1000, label: "2 hours" }, { key: "1h", ms: 60 * 60 * 1000, label: "1 hour" }, { key: "30m", ms: 30 * 60 * 1000, label: "30 minutes" }];
  for (const [id, item] of Object.entries(remindEvents)) {
    const start = new Date(item.start_time).getTime();
    if (!Number.isFinite(start)) continue;
    if (!item.notified || typeof item.notified !== "object") item.notified = {};
    for (const reminder of reminders) {
      const trigger = start - reminder.ms;
      if (!item.notified[reminder.key] && now >= trigger && now < start) {
        const title = "VATSIM event in " + reminder.label;
        const body = item.name + " starts at " + eventDate(item.start_time);
        if ("Notification" in window && Notification.permission === "granted") {
          try { new Notification(title, { body, tag: "vatsim-event-" + id + "-" + reminder.key }); } catch {}
        } else toast("Reminder: " + item.name + " starts in " + reminder.label + ". Enable desktop notifications for pop-ups.");
        item.notified[reminder.key] = true; changed = true;
      }
    }
    if (now > start + 24 * 60 * 60 * 1000) { delete remindEvents[id]; changed = true; }
  }
  if (changed) saveInterested();
}
const eventDate = value => { const date = new Date(value); return Number.isNaN(date.getTime()) ? "Time not available" : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }) + " UTC"; };
function renderEvents() {
  const query = $("eventsSearch").value.trim().toLowerCase(), type = $("eventsType").value;
  const filtered = networkEvents.filter(event => {
    const airports = (event.airports || []).map(a => a.icao).join(" ");
    const organizers = (event.organisers || []).map(o => [o.region,o.division,o.subdivision].filter(Boolean).join(" ")).join(" ");
    return (!type || event.type === type) && [event.name,event.type,event.short_description,event.description,airports,organizers].join(" ").toLowerCase().includes(query);
  });
  $("eventsGrid").replaceChildren(...filtered.map(event => {
    const airports = (event.airports || []).map(a => a.icao).filter(Boolean).join(" · ");
    const organizers = (event.organisers || []).map(o => [o.region,o.division,o.subdivision].filter(Boolean).join(" / ")).filter(Boolean).join(", ");
    const banner = event.banner && /^https:\/\//i.test(event.banner) ? h("img", { className: "event-banner", src: event.banner, alt: "", loading: "lazy" }) : null;
    const routeList = (event.routes || []).map(route => (route.departure || "?") + " → " + (route.arrival || "?") + (route.route ? " · " + route.route : "")).join("\n");
    const description = String(event.short_description || event.description || "No event description provided.").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").trim();
    const link = /^https:\/\/(my\.vatsim\.net|vatsim\.net)\//i.test(event.link || "") ? event.link : "https://my.vatsim.net/events";
    return h("article", { className: "card event-card" }, banner,
      h("div", { className: "row between" }, h("span", { className: "chip" }, event.type || "Event"), h("span", { className: "muted" }, "#" + (event.id ?? ""))),
      h("h2", {}, event.name || "Untitled event"),
      h("p", { className: "event-time" }, "START · " + eventDate(event.start_time)),
      h("p", { className: "event-time" }, "END · " + eventDate(event.end_time)),
      airports ? h("p", { className: "event-airports" }, "✈ " + airports) : null,
      organizers ? h("p", { className: "muted" }, "Organised by " + organizers) : null,
      h("p", { className: "event-description" }, description || "Event details available on VATSIM."),
      routeList ? h("details", {}, h("summary", {}, "Published routes"), h("pre", { className: "event-routes" }, routeList)) : null,
      h("div", { className: "row event-actions" },
        h("button", { className: "btn" + (interestedEvents[String(event.id ?? event.name ?? "")] ? " interested" : ""), onclick: e => toggleEventInterest(event, e.currentTarget) }, interestedEvents[String(event.id ?? event.name ?? "")] ? "♥ Interested" : "♡ Interested"),
        h("a", { className: "btn primary", href: link, target: "_blank", rel: "noopener noreferrer" }, "Event details ↗")));
  }));
  $("eventsStatus").textContent = filtered.length ? "Showing " + filtered.length + " of " + networkEvents.length + " current and upcoming events · Times shown in UTC." : networkEvents.length ? "No events match your search." : "No events available yet.";
}
async function loadEvents() {
  $("eventsRefresh").disabled = true; $("eventsStatus").textContent = "Fetching current and upcoming VATSIM events…";
  try {
    let result;
    if (desktop?.events) result = await desktop.events();
    else { const response = await fetch("https://my.vatsim.net/api/v2/events/latest", { headers: { Accept: "application/json" }, cache: "no-store" }); result = { status: response.status, body: await response.json() }; }
    if (result.status !== 200) throw new Error(result.body?.error || "VATSIM Events API request failed.");
    networkEvents = Array.isArray(result.body.events) ? result.body.events : Array.isArray(result.body.data) ? result.body.data : [];
    networkEvents.sort((a,b) => new Date(a.start_time) - new Date(b.start_time));
    renderEvents();
  } catch (error) { $("eventsStatus").textContent = "Could not load events: " + error.message; $("eventsGrid").replaceChildren(empty("Check your internet connection and refresh. Events are provided by VATSIM.")); }
  finally { $("eventsRefresh").disabled = false; }
}
$("eventsRefresh").onclick = loadEvents;
$("eventsSearch").oninput = renderEvents;
$("eventsType").onchange = renderEvents;

// ---------- weather ----------
function weatherCard(label, icao, entry, span) {
  const node = card(null);
  node.classList.add(span);
  const data = entry?.data, metar = data?.metar ? decodeMetar(data.metar) : null;
  node.append(h("div", { className: "row between" }, h("h2", {}, `${label} · ${icao}`), metar?.category && h("span", { className: `chip ${metar.category}` }, metar.category)));
  if (!entry || (entry.loading && !data)) node.append(h("p", { className: "muted" }, "Loading report…"));
  else if (entry.error) node.append(h("p", { className: "error" }, entry.error));
  else {
    if (metar) {
      const t = metar.time;
      const age = t ? reportAge(t) : null;
      node.append(
        h("div", { className: "raw" }, data.metar),
        h("div", { className: "stats" },
          stat("Wind", metar.wind), stat("Visibility", metar.visibility), stat("Cloud", metar.clouds.join(", ")),
          stat("Temp / dew point", metar.temp === null ? "" : `${metar.temp}° / ${metar.dew ?? "—"}°C`),
          stat("QNH", metar.qnh), stat("Weather", metar.weather.join(" "))),
        h("p", { className: `muted${age > 90 ? " error" : ""}` }, age === null ? `Source: ${data.source}` : `Observed ${age} min ago · ${data.source}`));
    } else node.append(h("p", { className: "muted" }, "No current METAR."));
    if (data.taf && span !== "span-4") node.append(h("h3", {}, "TAF"), h("div", { className: "raw" }, data.taf));
  }
  return node;
}
function reportAge({ day, hour, minute }) {
  const now = new Date();
  let when = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hour, minute);
  if (when - now > 86400000) when = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, day, hour, minute);
  return Math.max(0, Math.round((now - when) / 60000));
}

// Flight-weather cards and automatic refreshes are driven only by a validated imported OFP.
// A manually saved form or stale local flight fields must not trigger background airport lookups.
const airports = () => ofp ? [["Departure", ofp.origin.icao], ["Arrival", ofp.destination.icao], ["Alternate", ofp.alternate.icao]].filter(([, c]) => /^[A-Z][A-Z0-9]{3}$/.test(c)) : [];
let lookup = "";
function renderWeather() {
  const list = airports();
  const none = () => h("article", { className: "card" }, empty("Import a SimBrief OFP to populate flight weather, or search an airport ICAO above for a standalone report."));
  $("wxFlight").replaceChildren(...(list.length ? list.map(([label, c]) => weatherCard(label, c, wx.get(c), "span-12")) : [none()]));
  $("overviewWx").replaceChildren(...(list.length ? list.map(([label, c]) => weatherCard(label, c, wx.get(c), "span-4")) : [none()]));
  $("wxLookup").replaceChildren(...(lookup ? [weatherCard("Lookup", lookup, wx.get(lookup), "span-12")] : []));
  $("wxLookup").hidden = !lookup;
}
async function loadWeather(icao, force = false) {
  const cached = wx.get(icao);
  if (cached?.loading || (!force && cached?.data && Date.now() - cached.at < 5 * 60000)) return renderWeather();
  wx.set(icao, { ...cached, loading: true }); renderWeather();
  try {
    const result = await api("weather", { icao });
    wx.set(icao, result.status === 200 ? { data: result.body, at: Date.now() } : { error: result.body.error || "Weather unavailable." });
  } catch { wx.set(icao, { error: "Could not reach the weather service." }); }
  renderWeather();
}
function loadFlightWeather(force = false) {
  renderWeather();
  // No automatic weather calls until an OFP is imported. Explicit ICAO lookup
  // in the Weather page remains available independently.
  if (!ofp) return Promise.resolve([]);
  return Promise.all(airports().map(([, c]) => loadWeather(c, force)));
}
$("wxForm").onsubmit = event => {
  event.preventDefault();
  const icao = $("wxIcao").value.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{3}$/.test(icao)) return toast("Enter a 4-character ICAO code.");
  lookup = icao; loadWeather(icao, true);
};
$("wxRefresh").onclick = async () => {
  if (!airports().length) return toast("Set a flight first.");
  await loadFlightWeather(true);
  if (airports().every(([, c]) => wx.get(c)?.data)) ready.auto("wx");
};
$("decodeBtn").onclick = () => {
  const raw = $("rawMetar").value.trim();
  if (!raw) return;
  const m = decodeMetar(raw);
  $("decodeOut").replaceChildren(h("div", { className: "stats" },
    stat("Category", m.category), stat("Wind", m.wind), stat("Visibility", m.visibility), stat("Cloud", m.clouds.join(", ")),
    stat("Temp / dew point", m.temp === null ? "" : `${m.temp}° / ${m.dew ?? "—"}°C`), stat("QNH", m.qnh), stat("Weather", m.weather.join(" "))));
};

// ---------- readiness ----------
const readyItems = [["plan", "Flight plan reviewed"], ["wx", "Weather briefing checked"], ["perf", "Performance calculated"], ["charts", "Departure charts reviewed"], ["ofp", "SimBrief OFP imported"]];
// Stored as a list of booleans, the same layout as the previous version.
let readyState = readyItems.map((_, i) => !!read(KEYS.ready, [])[i]);
const ready = {
  set(index, value) { readyState[index] = value; write(KEYS.ready, readyState); renderReadiness(); },
  auto(id) { this.set(readyItems.findIndex(([k]) => k === id), true); },
  reset() { readyState = readyItems.map(() => false); write(KEYS.ready, readyState); renderReadiness(); }
};
function renderReadiness() {
  const done = ofp ? readyState.filter(Boolean).length : 0;
  $("readyCount").textContent = ofp ? `${done} / ${readyItems.length}` : "—";
  $("readyBar").style.width = ofp ? `${(done / readyItems.length) * 100}%` : "0%";
  $("readiness").replaceChildren(...(ofp ? readyItems.map(([, label], i) => h("label", { className: "item" },
    h("input", { type: "checkbox", checked: readyState[i], onchange: e => ready.set(i, e.target.checked) }), h("span", {}, label))) : [empty("Import a SimBrief OFP to populate pre-flight readiness.")]));
}

// ---------- checklists ----------
$("profile").replaceChildren(...Object.entries(profiles).map(([value, p]) => h("option", { value }, p.label)), h("option", { value: "custom" }, "My own items"));
let matchedType = null;
/** Picks the list for the flight's aircraft, but only when the aircraft changes. */
function matchChecklist() {
  if (flight.aircraft !== matchedType) {
    matchedType = flight.aircraft;
    $("profile").value = profileFor(flight.aircraft);
  }
  renderChecks();
}
function tickBox(key, ...label) {
  return h("label", { className: "item" }, h("input", { type: "checkbox", checked: !!db.checks[key], onchange: e => { db.checks[key] = e.target.checked; save(); renderChecks(); } }), ...label);
}
function renderChecks() {
  const profile = $("profile").value;
  const open = new Set([...$("checkItems").querySelectorAll("details[open]")].map(d => d.dataset.key));
  let done = 0, total = 0;
  if (profile === "custom") {
    total = db.custom.length;
    done = db.custom.filter((_, i) => db.checks[`custom${i}`]).length;
    $("checkItems").replaceChildren(...(total ? db.custom.map((text, i) => tickBox(`custom${i}`, h("span", {}, text),
      h("button", { className: "btn small", type: "button", onclick: () => removeCustom(i) }, "Remove")))
      : [empty("No items yet. Add one below.")]));
  } else {
    const first = !$("checkItems").querySelector(`details[data-key^="${profile}:"]`);
    $("checkItems").replaceChildren(...profiles[profile].phases.map((phase, p) => {
      const keys = phase.items.map((item) => `${profile}:${phase.name}:${item[0]}`);
      const ticked = keys.filter(k => db.checks[k]).length;
      done += ticked; total += keys.length;
      const node = h("details", { open: first ? p === 0 : open.has(`${profile}:${p}`) },
        h("summary", {}, h("b", {}, phase.name), h("span", { className: `chip${ticked === keys.length ? " ok" : ""}` }, `${ticked} / ${keys.length}`)),
        h("div", { className: "list" }, phase.items.map(([challenge, response], i) => tickBox(keys[i], h("span", {}, challenge), h("b", { className: "response" }, response)))));
      node.dataset.key = `${profile}:${p}`;
      return node;
    }));
  }
  $("checkCount").textContent = `${done} / ${total}`;
  $("checkFor").textContent = flight.aircraft ? `Flight aircraft: ${flight.aircraft}` : "Import a flight to pick the aircraft automatically.";
}
function removeCustom(index) {
  const ticks = db.custom.map((_, i) => !!db.checks[`custom${i}`]);
  db.custom.forEach((_, i) => delete db.checks[`custom${i}`]);
  db.custom.splice(index, 1); ticks.splice(index, 1);
  ticks.forEach((t, i) => (db.checks[`custom${i}`] = t));
  save(); renderChecks();
}
$("profile").onchange = renderChecks;
$("addForm").onsubmit = event => {
  event.preventDefault();
  const text = $("newItem").value.trim();
  if (!text) return;
  db.custom.push(text); $("profile").value = "custom"; $("newItem").value = ""; save(); renderChecks();
};
$("resetChecks").onclick = () => {
  const profile = $("profile").value;
  for (const key of Object.keys(db.checks)) if (key.startsWith(profile === "custom" ? "custom" : `${profile}:`)) delete db.checks[key];
  save(); renderChecks();
};
$("exportChecks").onclick = () => download("flightdeck-checklist.json", { custom: db.custom, checks: db.checks });

// ---------- aircraft-specific performance ----------
const PERF_AIRCRAFT = new Map([["A148","Antonov An-148"],["A225","Antonov An-225"],["BCS1","Airbus A220-100"],["BCS3","Airbus A220-300"],["A306","Airbus A300B4-600"],["A3ST","Airbus A300F4-608ST"],["A30B","Airbus A300B4-200"],["A30F","Airbus A300F4-600R"],["A310","Airbus A310-304"],["A318","Airbus A318-100"],["A319","Airbus A319-100"],["A320","Airbus A320-200"],["A20N","Airbus A320-200N"],["A321","Airbus A321-200"],["A21N","Airbus A321-200N"],["A332","Airbus A330-200"],["A333","Airbus A330-300"],["A338","Airbus A330-800"],["AT72","ATR 72-201"],["AT73","ATR 72-211"],["AT75","ATR 72-500"],["AT76","ATR 72-600"],["B190","Beechcraft 1900D"],["B350","King Air 350"],["B461","BAe 146-100"],["B462","BAe 146-200"],["B463","BAe 146-300"],["B703","Boeing 707-320C"],["B712","Boeing 717-200"],["B721","Boeing 727-100"],["B722","Boeing 727-200"],["R722","Boeing 727-200 Super 27"],["B732","Boeing 737-200"],["B733","Boeing 737-300"],["B734","Boeing 737-400"],["B735","Boeing 737-500"],["B736","Boeing 737-600"],["B737","Boeing 737-700"],["BBJ1","Boeing 737 BBJ"],["B37M","Boeing 737 MAX 7"],["B738","Boeing 737-800"],["BBJ2","Boeing 737 BBJ2"],["B38M","Boeing 737 MAX 8"],["B739","Boeing 737-900"],["BBJ3","Boeing 737 BBJ3"],["B39M","Boeing 737 MAX 9"],["B741","Boeing 747-100B"],["B742","Boeing 747-200B"],["B744","Boeing 747-400"],["B74F","Boeing 747-400F"],["B748","Boeing 747-8"],["B48F","Boeing 747-8F"],["B752","Boeing 757-200"],["B75F","Boeing 757-200PF"],["B753","Boeing 757-300"],["B762","Boeing 767-200ER"],["B763","Boeing 767-300ER"],["B764","Boeing 767-400ER"],["B772","Boeing 777-200ER"],["B77F","Boeing 777-F"],["B77L","Boeing 777-200LR"],["B77W","Boeing 777-300ER"],["B788","Boeing 787-8"],["B789","Boeing 787-9"],["B78X","Boeing 787-10"],["BE9L","King Air C90B"],["BE20","King Air 200"],["BE24","Beechcraft C24R"],["BE36","Beechcraft Bonanza A36"],["BT36","Beechcraft Bonanza A36TC"]]);
const PERF_PROFILE_STATUS = new Map(); // Only add profiles after source review and validation.
function renderPerfAircraft() {
  const code = $("perfAircraft").value;
  const label = PERF_AIRCRAFT.get(code);
  $("perfAircraftInfo").replaceChildren(label ? stat("Selected aircraft", label) : stat("Aircraft", "Select a type"));
  const profile = PERF_PROFILE_STATUS.get(code);
  $("perfDataState").textContent = profile?.validated ? "Validated profile" : "No validated data";
  $("perfDataState").className = `chip${profile?.validated ? " ok" : " warn"}`;
  $("perfOut").replaceChildren();
  renderSimBriefPerformance();
}
function renderSimBriefPerformance() {
  const imported = ofp?.performance;
  const out = $("perfOut");
  if (!out) return;
  if (!imported) {
    out.replaceChildren(stat("SimBrief runway analysis", "Not present in imported OFP"), stat("Status", "Generate a plan with Runway Analysis enabled for a supported aircraft."));
    return;
  }
  const cards = [stat("Performance source", imported.source), stat("SimBrief aircraft", ofp.aircraft || "—"), stat("Departure runway", imported.takeoff?.runway || imported.runway || ofp.origin.runway || "—")];
  const t = imported.takeoff;
  if (t) {
    if (Number.isFinite(t.v1)) cards.push(stat("V1", `${nf(t.v1)} kt`));
    if (Number.isFinite(t.vr)) cards.push(stat("VR", `${nf(t.vr)} kt`));
    if (Number.isFinite(t.v2)) cards.push(stat("V2", `${nf(t.v2)} kt`));
    if (t.flap) cards.push(stat("Takeoff flap", t.flap));
    if (t.thrust) cards.push(stat("Thrust setting", t.thrust));
    if (Number.isFinite(t.flexC)) cards.push(stat("FLEX / assumed temp", `${nf(t.flexC)} °C`));
    if (Number.isFinite(t.takeoffDistanceFt)) cards.push(stat("Takeoff distance (OFP)", `${nf(t.takeoffDistanceFt)} ft`));
    if (Number.isFinite(t.obstacleDistanceFt)) cards.push(stat("Obstacle distance (OFP)", `${nf(t.obstacleDistanceFt)} ft`));
  }
  const l = imported.landing;
  if (Number.isFinite(l.vrefDryKt)) cards.push(stat("Landing VREF dry", `${nf(l.vrefDryKt)} kt`));
  if (Number.isFinite(l.vrefWetKt)) cards.push(stat("Landing VREF wet", `${nf(l.vrefWetKt)} kt`));
  if (Number.isFinite(l.dryFactoredDistanceFt)) cards.push(stat("Landing factored distance dry", `${nf(l.dryFactoredDistanceFt)} ft`));
  if (Number.isFinite(l.wetFactoredDistanceFt)) cards.push(stat("Landing factored distance wet", `${nf(l.wetFactoredDistanceFt)} ft`));
  cards.push(stat("Data note", "Imported SimBrief output; not recalculated or certified."));
  out.replaceChildren(...cards);
}
$("perfAircraft").addEventListener("change", renderPerfAircraft);
$("calc").onclick = () => {
  const code = $("perfAircraft").value;
  const profile = PERF_PROFILE_STATUS.get(code);
  const mass = Number($("mass").value), runway = Number($("rwy").value);
  if (!code) return toast("Select an aircraft type first.");
  if (!(mass > 0 && runway > 0)) return toast("Enter a valid mass and runway length.");
  if (!profile?.validated || !profile?.takeoffModel) {
    $("perfOut").replaceChildren(stat("Result", "Unavailable — no validated performance profile for this aircraft."), stat("Next step", "Import matching aircraft performance data or add a reviewed AFM/POH profile."));
    return;
  }
  // Calculation models must be aircraft-specific and validated before registration.
  const result = profile.takeoffModel({ massKg: mass, runwayM: runway, elevationFt: Number($("elev").value), oatC: Number($("temp").value), headwindKt: Number($("head").value), surface: $("surface").value });
  if (!result || !Number.isFinite(result.requiredDistanceM)) return toast("The aircraft performance model returned invalid data.");
  $("perfOut").replaceChildren(stat("Required distance", `${nf(result.requiredDistanceM)} m`), stat("Runway", `${nf(runway)} m`), stat("Margin", `${nf(runway - result.requiredDistanceM)} m`));
  ready.auto("perf");
};
renderPerfAircraft();

// ---------- ATC scratchpad and logbook ----------
const SCRATCH_KEY = "flightdeck.atc.scratchpad.pages.v1";
const SCRATCH_LEGACY_KEY = "flightdeck.atc.scratchpad.v1";
let scratchCanvas, scratchCtx, scratchDpr = 1, scratchTool = "pen", scratchDrawing = false, scratchLast = null;
let scratchUndoStack = [], scratchPages = [], scratchActivePage = 0;
function scratchLoadPages() {
  try { const saved=JSON.parse(localStorage.getItem(SCRATCH_KEY)||"null"); if(saved?.pages?.length){scratchPages=saved.pages;scratchActivePage=Math.max(0,Math.min(saved.active||0,scratchPages.length-1));return;} } catch {}
  let legacy=""; try { legacy=localStorage.getItem(SCRATCH_LEGACY_KEY)||""; } catch {}
  scratchPages=[{id:1,name:"Page 1",data:legacy}]; scratchActivePage=0; scratchPersistPages();
}
function scratchPersistPages() { try { localStorage.setItem(SCRATCH_KEY,JSON.stringify({pages:scratchPages,active:scratchActivePage})); } catch { const status=$("scratchSaved"); if(status)status.textContent="Storage full"; } }
function scratchSave() {
  if(!scratchCanvas||!scratchPages.length)return;
  try { scratchPages[scratchActivePage].data=scratchCanvas.toDataURL("image/png"); scratchPersistPages(); $("scratchSaved").textContent="All pages saved locally"; }
  catch { $("scratchSaved").textContent="Autosave unavailable"; }
}
function scratchRenderPageTabs() {
  const host=$("scratchPages"); if(!host)return; host.innerHTML="";
  scratchPages.forEach((page,index)=>{const btn=document.createElement("button");btn.type="button";btn.className="btn small scratch-page-tab"+(index===scratchActivePage?" active":"");btn.textContent=page.name;btn.setAttribute("role","tab");btn.setAttribute("aria-selected",String(index===scratchActivePage));btn.onclick=()=>scratchSwitchPage(index);host.appendChild(btn);});
}
function scratchSwitchPage(index) {
  if(index===scratchActivePage||index<0||index>=scratchPages.length)return;
  scratchSave();scratchActivePage=index;scratchUndoStack=[];scratchRenderPageTabs();scratchClearCanvas();
  scratchLoadImage(scratchPages[index].data,()=>$("scratchSaved").textContent="Page "+(index+1)+" loaded");
}
function scratchClearCanvas() {
  if(!scratchCtx||!scratchCanvas)return;
  scratchCtx.save();scratchCtx.setTransform(1,0,0,1,0,0);scratchCtx.globalCompositeOperation="source-over";scratchCtx.globalAlpha=1;
  scratchCtx.clearRect(0,0,scratchCanvas.width,scratchCanvas.height);scratchCtx.fillStyle="#0b121b";scratchCtx.fillRect(0,0,scratchCanvas.width,scratchCanvas.height);scratchCtx.restore();
}
function scratchSnapshot() {
  if (!scratchCanvas) return;
  scratchUndoStack.push(scratchCanvas.toDataURL("image/png"));
  if (scratchUndoStack.length > 20) scratchUndoStack.shift();
}
function scratchLoadImage(src, after) {
  if (!src || !scratchCtx) return after?.();
  const img = new Image();
  img.onload = () => { scratchCtx.save(); scratchCtx.setTransform(1,0,0,1,0,0); scratchCtx.clearRect(0,0,scratchCanvas.width,scratchCanvas.height); scratchCtx.drawImage(img,0,0,scratchCanvas.width,scratchCanvas.height); scratchCtx.restore(); after?.(); };
  img.onerror = () => after?.(); img.src = src;
}
function setupScratchpad() {
  scratchCanvas = $("scratchCanvas"); if (!scratchCanvas || scratchCanvas.dataset.ready) return;
  scratchCanvas.dataset.ready = "1";
  scratchCtx = scratchCanvas.getContext("2d");
  const resize = () => {
    const saved = scratchCanvas.width ? scratchCanvas.toDataURL("image/png") : null;
    const rect = scratchCanvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    scratchCanvas.width = Math.max(1, Math.round(rect.width*dpr)); scratchCanvas.height = Math.max(1, Math.round(rect.height*dpr));
    scratchCtx.setTransform(dpr,0,0,dpr,0,0); scratchCtx.lineCap = "round"; scratchCtx.lineJoin = "round";
    scratchCtx.fillStyle = "#0b121b"; scratchCtx.fillRect(0,0,rect.width,rect.height);
    if (saved) scratchLoadImage(saved);
    else { scratchLoadImage(scratchPages[scratchActivePage]?.data); }
  };
  scratchLoadPages(); resize(); window.addEventListener("resize", resize); if(window.ResizeObserver) new ResizeObserver(()=>resize()).observe(scratchCanvas.parentElement);
  document.querySelectorAll("[data-scratch-tool]").forEach(btn => btn.addEventListener("click", () => {
    scratchTool = btn.dataset.scratchTool;
    document.querySelectorAll("[data-scratch-tool]").forEach(b => { const active=b===btn; b.classList.toggle("active",active); b.setAttribute("aria-pressed",String(active)); });
  }));
  const point = e => { const r=scratchCanvas.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top}; };
  const begin = e => { if(e.button!==undefined&&e.button!==0)return; e.preventDefault(); scratchSnapshot(); scratchDrawing=true; scratchLast=point(e); scratchCanvas.setPointerCapture?.(e.pointerId); scratchCtx.beginPath(); scratchCtx.moveTo(scratchLast.x,scratchLast.y); scratchCtx.globalCompositeOperation=scratchTool==="eraser"?"destination-out":"source-over"; scratchCtx.strokeStyle=scratchTool==="pencil"?"#c8d4df":$("scratchColor").value; scratchCtx.globalAlpha=scratchTool==="pencil"?.72:1; scratchCtx.lineWidth=Number($("scratchSize").value)*(scratchTool==="eraser"?3:scratchTool==="pencil"?.65:1); scratchCtx.lineTo(scratchLast.x+.1,scratchLast.y+.1); scratchCtx.stroke(); };
  const move = e => { if(!scratchDrawing)return; const p=point(e); scratchCtx.beginPath(); scratchCtx.moveTo(scratchLast.x,scratchLast.y); scratchCtx.lineTo(p.x,p.y); scratchCtx.stroke(); scratchLast=p; };
  const finish = () => { if(!scratchDrawing)return; scratchDrawing=false; scratchLast=null; scratchCtx.globalAlpha=1; scratchCtx.globalCompositeOperation="source-over"; scratchSave(); };
  scratchCanvas.addEventListener("pointerdown",begin); scratchCanvas.addEventListener("pointermove",move); scratchCanvas.addEventListener("pointerup",finish); scratchCanvas.addEventListener("pointercancel",finish); scratchCanvas.addEventListener("pointerleave",e=>{if(!e.buttons)finish();});
  $("scratchUndo").onclick = () => { const prev=scratchUndoStack.pop(); if(prev) scratchLoadImage(prev,scratchSave); else toast("Nothing to undo."); };
  $("scratchClear").onclick = () => { scratchSnapshot(); scratchClearCanvas(); scratchSave(); };
  $("scratchAddPage").onclick = () => { scratchSave(); scratchPages.push({id:Date.now(),name:"Page "+(scratchPages.length+1),data:""}); scratchActivePage=scratchPages.length-1; scratchUndoStack=[]; scratchRenderPageTabs(); scratchClearCanvas(); scratchSave(); };
  $("scratchDeletePage").onclick = () => { if(scratchPages.length<=1){scratchClearCanvas();scratchSave();return;} scratchPages.splice(scratchActivePage,1); scratchActivePage=Math.max(0,scratchActivePage-1); scratchUndoStack=[]; scratchRenderPageTabs(); scratchClearCanvas(); scratchLoadImage(scratchPages[scratchActivePage].data,scratchSave); };
  scratchRenderPageTabs();
}
function renderRadio() { setupScratchpad(); }

function renderHistory() {
  $("history").replaceChildren(...(db.history.length ? db.history.map(f => h("div", { className: "item" },
    h("span", {}, h("b", {}, `${f.dep} → ${f.arr}`), ` ${f.callsign || ""} ${f.aircraft || ""}`, h("br"), h("small", { className: "muted" }, new Date(f.date).toLocaleString())),
    h("button", { className: "btn small", onclick: () => { const { date, ...saved } = f; setFlight(saved); show("flight"); } }, "Load")))
    : [empty("Saved flights appear here.")]));
}
$("clearHistory").onclick = () => { if (confirm("Delete all saved flights?")) { db.history = []; save(); renderHistory(); } };
const profileFields = { name: "pilotName", aircraft: "pilotAircraft", home: "homeAirport" };
for (const [k, id] of Object.entries(profileFields)) $(id).value = db.profile[k] || "";
$("saveProfile").onclick = () => {
  for (const [k, id] of Object.entries(profileFields)) db.profile[k] = $(id).value.trim();
  save(); toast("Profile saved");
};


// ---------- live landing / takeoff monitor ----------
const MONITOR_KEY = "flightdeck.monitor.records.v1";
let monitorRecords = read(MONITOR_KEY, { takeoff: null, landing: null });
let previousTelemetry = null;
function monitorStat(label, value) { return stat(label, value ?? "—"); }
function renderMonitor() {
  const d = previousTelemetry;
  $("monitorState").textContent = d ? "Live samples" : "Waiting for MSFS";
  $("monitorState").className = "chip" + (d ? " ok" : " warn");
  $("monitorLive").replaceChildren(...(d ? [
    monitorStat("Indicated airspeed", Number.isFinite(d.indicatedAirspeedKt) ? nf(d.indicatedAirspeedKt)+" kt" : "—"),
    monitorStat("Ground speed", Number.isFinite(d.groundSpeedKt) ? nf(d.groundSpeedKt)+" kt" : "—"),
    monitorStat("Vertical speed", Number.isFinite(d.verticalSpeedFpm) ? nf(d.verticalSpeedFpm)+" fpm" : "—"),
    monitorStat("Altitude", Number.isFinite(d.altitudeFt) ? nf(d.altitudeFt)+" ft" : "—"),
    monitorStat("Heading", Number.isFinite(d.headingTrue) ? nf((d.headingTrue+360)%360)+"°" : "—"),
    monitorStat("Aircraft state", d.onGround ? "Ground" : "Airborne")
  ] : [empty("Connect MSFS in Simulator link to begin continuous monitoring.")]));
  $("monitorUpdated").textContent = d ? "Latest sample · "+new Date().toLocaleTimeString() : "No live samples received.";
  const t=monitorRecords.takeoff;
  $("takeoffState").textContent=t ? "Recorded" : "No takeoff recorded";
  $("monitorTakeoff").replaceChildren(...(t ? [
    monitorStat("Lift-off IAS", nf(t.ias)+" kt"),monitorStat("Lift-off ground speed",nf(t.gs)+" kt"),
    monitorStat("Lift-off vertical speed",nf(t.vs)+" fpm"),monitorStat("Altitude",nf(t.altitude)+" ft"),
    monitorStat("Recorded",new Date(t.time).toLocaleString()),
    monitorStat("SimBrief V1",Number.isFinite(ofp?.performance?.takeoff?.v1)?nf(ofp.performance.takeoff.v1)+" kt":"—"),
    monitorStat("SimBrief VR",Number.isFinite(ofp?.performance?.takeoff?.vr)?nf(ofp.performance.takeoff.vr)+" kt":"—"),
    monitorStat("SimBrief V2",Number.isFinite(ofp?.performance?.takeoff?.v2)?nf(ofp.performance.takeoff.v2)+" kt":"—")
  ]:[empty("Takeoff data will be captured automatically when the aircraft transitions from ground to airborne.")]));
  const l=monitorRecords.landing;
  $("landingState").textContent=l ? "Recorded" : "No landing recorded";
  $("monitorLanding").replaceChildren(...(l ? [
    monitorStat("Touchdown IAS",nf(l.ias)+" kt"),monitorStat("Touchdown ground speed",nf(l.gs)+" kt"),
    monitorStat("Touchdown vertical speed",nf(l.vs)+" fpm"),monitorStat("Touchdown altitude",nf(l.altitude)+" ft"),
    monitorStat("Heading",nf((l.heading+360)%360)+"°"),monitorStat("Recorded",new Date(l.time).toLocaleString())
  ]:[empty("Touchdown data will be captured automatically when the aircraft transitions from airborne to ground.")]));
}
function monitorSample(d) {
  if (!d) return;
  const prev=previousTelemetry;
  if (prev && prev.onGround && !d.onGround) {
    monitorRecords.takeoff={ias:d.indicatedAirspeedKt,gs:d.groundSpeedKt,vs:d.verticalSpeedFpm,altitude:d.altitudeFt,heading:d.headingTrue,time:Date.now()};
    write(MONITOR_KEY,monitorRecords);
  } else if (prev && !prev.onGround && d.onGround) {
    // Use the last airborne sample to approximate the touchdown vertical speed.
    monitorRecords.landing={ias:prev.indicatedAirspeedKt,gs:prev.groundSpeedKt,vs:prev.verticalSpeedFpm,altitude:prev.altitudeFt,heading:prev.headingTrue,time:Date.now()};
    write(MONITOR_KEY,monitorRecords);
  }
  previousTelemetry=d;
  if (!$("page-monitor").hidden) renderMonitor();
}
$("clearMonitor").onclick=()=>{monitorRecords={takeoff:null,landing:null};write(MONITOR_KEY,monitorRecords);renderMonitor();toast("Recorded takeoff and landing data cleared.");};
renderMonitor();

// ---------- simulator link ----------
function renderSim(s) {
  $("simState").textContent = s.state === "connected" ? "Connected" : s.state === "connecting" ? "Connecting" : s.state === "error" ? "Error" : "Not connected";
  $("simState").className = `chip${s.connected ? " ok" : s.state === "error" ? " warn" : ""}`;
  $("simMessage").textContent = s.message;
  const overviewState=$("overviewSimState"), overviewMessage=$("overviewSimMessage"), overviewConnect=$("overviewSimConnect");
  if(overviewState){overviewState.textContent=$("simState").textContent;overviewState.className=$("simState").className;}
  if(overviewMessage)overviewMessage.textContent=s.message;
  if(overviewConnect)overviewConnect.disabled=s.connected||s.state==="connecting";
  $("simConnect").disabled = s.connected || s.state === "connecting";
  $("simDisconnect").disabled = !s.connected && s.state !== "connecting";
  const d = s.data;
  $("simData").replaceChildren(...(d ? [
    stat("Position", `${d.latitude.toFixed(4)}, ${d.longitude.toFixed(4)}`), stat("Altitude", `${nf(d.altitudeFt)} ft`),
    stat("Heading (true)", `${nf((d.headingTrue + 360) % 360)}°`), stat("Ground speed", `${nf(d.groundSpeedKt)} kt`),
    stat("Indicated airspeed", `${nf(d.indicatedAirspeedKt)} kt`), stat("Vertical speed", `${nf(d.verticalSpeedFpm)} fpm`),
    stat("Callsign", d.callsign), stat("State", d.onGround ? "On ground" : "Airborne")] : []));
  setOwnAircraft(d);
  window.dispatchEvent(new CustomEvent("efb:telemetry", { detail: d }));
  monitorSample(d);
}
async function refreshSimlink() {
  const { running } = await desktop.simlinkStatus();
  $("simlinkState").textContent = running ? "Running" : "Not running";
  $("simlinkState").className = `chip${running ? " ok" : ""}`;
}
function setupSimLink() {
  if (!desktop?.simConnectConnect) {
    $("simMessage").textContent = "The simulator link works in the Windows desktop app.";
    $("simConnect").disabled = $("simDisconnect").disabled = true;
    $("simlinkState").textContent = "Desktop app only";
    return;
  }
  desktop.onSimConnectStatus(renderSim);
  desktop.simConnectStatus().then(renderSim);
  $("simConnect").onclick = async () => renderSim(await desktop.simConnectConnect());
  $("simDisconnect").onclick = async () => renderSim(await desktop.simConnectDisconnect());
  $("overviewSimConnect").onclick = async () => renderSim(await desktop.simConnectConnect());
  $("overviewSimDetails").onclick = () => { location.hash="#sim"; };
  setInterval(() => { if (!$("page-sim").hidden && !document.hidden) refreshSimlink(); }, 15000);
  window.addEventListener("hashchange", () => { if (location.hash === "#sim") refreshSimlink(); });
  refreshSimlink();
}

// ---------- VATSIM account ----------
function showVatsimAccount(a) {
  $("vatsimAccount").textContent = a.connected ? `Connected as ${a.name} · CID ${a.cid}${a.rating ? ` · ${a.rating}` : ""}`
    : a.configured ? "VATSIM account not connected. Traffic does not need it." : "VATSIM sign-in is not set up on the server yet. Traffic does not need it.";
  $("vatsimLogin").hidden = a.connected || !a.configured;
  $("vatsimLogout").hidden = !a.connected;
}
async function loadVatsimAccount() {
  try {
    showVatsimAccount(desktop?.vatsimAccount ? await desktop.vatsimAccount() : await (await fetch("/api/vatsim/oauth/me", { cache: "no-store" })).json());
  } catch { showVatsimAccount({ connected: false, configured: false }); }
}
$("vatsimLogin").onclick = async () => {
  if (desktop?.vatsimLogin) showVatsimAccount(await desktop.vatsimLogin());
  else location.href = "/api/vatsim/oauth/start";
};
$("vatsimLogout").onclick = async () => {
  if (desktop?.vatsimLogout) return showVatsimAccount(await desktop.vatsimLogout());
  await fetch("/api/vatsim/oauth/logout", { method: "POST" });
  loadVatsimAccount();
};

// Keep the flight's weather current while it is on screen.
setInterval(() => {
  if (!document.hidden && (!$("page-overview").hidden || !$("page-weather").hidden)) loadFlightWeather(true);
}, 60000);

// ---------- GSX, launcher, version ----------
$("gsxConnect").onclick = () => {
  $("gsxFrame").hidden = false;
  $("gsxFrame").src = `http://127.0.0.1:8744/?t=${Date.now()}`;
  $("gsxConnect").textContent = "Reload";
};
// ---------- Custom Launchpad apps ----------
const CUSTOM_APPS_KEY = "flightdeck.launchpad.custom-apps.v1";
let customApps = read(CUSTOM_APPS_KEY, []);
if (!Array.isArray(customApps)) customApps = [];
function renderCustomApps() {
  const host = $("customApps"); if (!host) return;
  host.replaceChildren();
  customApps.forEach((item, index) => {
    const row = h("div", { className: "row custom-app-row", style: "flex-wrap:wrap;gap:10px;padding:12px;border:1px solid var(--line,#263244);border-radius:12px" },
      h("input", { className:"custom-app-name", value:item.name || "", placeholder:"App name", "aria-label":"App name", style:"flex:1;min-width:150px" }),
      h("input", { className:"custom-app-path", value:item.path || "", placeholder:"Executable path", "aria-label":"App path", style:"flex:3;min-width:240px" }),
      h("button", { className:"btn", onclick:async()=>{ if(!desktop?.chooseCustomApp)return toast("App picker is available in the Windows desktop app."); const r=await desktop.chooseCustomApp(); if(r.path){row.querySelector(".custom-app-path").value=r.path; item.path=r.path;} } }, "Browse"),
      h("label", { className:"muted" }, h("input", { type:"checkbox", className:"custom-app-auto", checked:item.autoLaunch !== false }), " Auto-launch with MSFS"),
      h("button", { className:"btn", onclick:()=>{customApps.splice(index,1);renderCustomApps();} }, "Remove")
    ); host.append(row);
  });
}
function readCustomAppsFromUI() {
  customApps=[...$("customApps").querySelectorAll(".custom-app-row")].map(row=>({name:row.querySelector(".custom-app-name").value.trim()||"Custom app",path:row.querySelector(".custom-app-path").value.trim(),autoLaunch:row.querySelector(".custom-app-auto").checked})).filter(x=>x.path);
  write(CUSTOM_APPS_KEY,customApps); return customApps;
}
$("addCustomApp").onclick=()=>{customApps.push({name:"",path:"",autoLaunch:true});renderCustomApps();};
$("saveCustomApps").onclick=()=>{readCustomAppsFromUI();$("customAppsStatus").textContent="Launch list saved on this device.";toast("Custom launch list saved.");};
async function launchCustomApps(autoOnly=false) {
  if(!desktop?.launchCustomApp)return toast("Custom app launching is available in the Windows desktop app.");
  const apps=readCustomAppsFromUI().filter(x=>!autoOnly||x.autoLaunch);
  if(!apps.length){$("customAppsStatus").textContent="No apps selected for launch.";return;}
  const results=await Promise.all(apps.map(async app=>({name:app.name,result:await desktop.launchCustomApp(app.path)})));
  const errors=results.filter(x=>x.result.error);
  $("customAppsStatus").textContent=errors.length?errors.map(x=>x.name+": "+x.result.error).join(" · "):"Launched "+results.length+" app(s).";
  toast(errors.length?errors.length+" app(s) failed to launch.":"Launched "+results.length+" custom app(s).");
}
$("launchCustomApps").onclick=()=>launchCustomApps(false);
renderCustomApps();

async function setupSim() {
  const hint = $("simHint"), launch = $("launchSim"), edition = $("simEdition");
  edition.value = readText(KEYS.edition) || "store";
  edition.onchange = () => write(KEYS.edition, edition.value);
  if (!desktop?.launchSim) {
    hint.textContent = "Launching programs works in the Windows desktop app.";
    launch.disabled = true;
    document.querySelectorAll("[data-app] button:not([data-site])").forEach(b => (b.disabled = true));
    return;
  }
  hint.textContent = "No need to locate the simulator file. Choose where you bought it.";
  launch.onclick = async () => { const r = await desktop.launchSim(edition.value); if(r.error){toast(r.error);return;} toast("Starting MSFS 2024 and selected companion apps…"); await launchCustomApps(true); };
  for (const card of document.querySelectorAll("[data-app]")) {
    const key = card.dataset.app, status = card.querySelector(".muted"), [open, choose] = card.querySelectorAll("button");
    const refresh = async () => {
      const path = await desktop.getAppPath(key);
      open.disabled = !path;
      status.textContent = path || "Not set. Choose its program or shortcut once.";
    };
    choose.onclick = async () => { const r = await desktop.chooseApp(key); if (r.error) toast(r.error); await refresh(); };
    open.onclick = async () => { const r = await desktop.launchApp(key); if (r.error) toast(r.error); };
    await refresh();
  }
}
const sites = { navigraph: "https://charts.navigraph.com/", vatsimradar: "https://vatsim-radar.com/" };
for (const button of document.querySelectorAll("[data-site]")) {
  button.onclick = () => {
    const key = button.dataset.site;
    if (desktop?.openSite) desktop.openSite(key); else window.open(sites[key], "_blank", "noopener");
  };
}
function showVersion(info) {
  if (info?.version) $("version").textContent = `Version ${info.version}${info.latest && info.latest !== info.version ? ` · ${info.latest} available` : ""}`;
}
desktop?.onUpdate?.(showVersion);
desktop?.get?.().then(showVersion);
$("update").onclick = async () => {
  if (!desktop?.checkForUpdates) return void window.open("https://github.com/SryIDC/gigo-efb/releases/latest", "_blank", "noopener");
  const button = $("update");
  button.disabled = true;
  try { toast((await desktop.checkForUpdates()).message); } catch { toast("Update check failed."); }
  button.disabled = false;
};
$("loadEvents").onclick = async () => {
  const status = $("eventStatus"), list = $("events");
  status.textContent = "Loading…"; list.replaceChildren();
  try {
    const res = await fetch("/api/vatsim/events", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    status.textContent = data.events.length ? `${data.events.length} recent events` : "No events received yet.";
    list.replaceChildren(...[...data.events].reverse().map(e => h("div", { className: "item" }, h("span", {},
      h("b", {}, `${e.action === "member_created_action" ? "Member created" : "Member updated"} · ${e.memberId}`), h("br"),
      h("small", { className: "muted" }, `${e.authority} · ${new Date(e.timestamp * 1000).toLocaleString()}`),
      (e.changes || []).map(c => h("div", { className: "muted" }, `${c.field}: ${c.before ?? "—"} → ${c.after ?? "—"}`))))));
  } catch { status.textContent = "Not available. This needs the Cloudflare deployment with event storage set up."; }
};

// ---------- settings ----------
function applyPrefs() {
  document.documentElement.style.setProperty("--accent", prefs.accent);
  document.body.classList.toggle("compact", !!prefs.compact);
  document.body.classList.toggle("reduce-motion", !!prefs.reduceMotion);
  $("accent").value = prefs.accent; $("clockMode").value = prefs.clockMode;
  $("compact").checked = !!prefs.compact; $("reduceMotion").checked = !!prefs.reduceMotion;
  tick();
}
function tick() {
  const now = new Date();
  $("clock").textContent = prefs.clockMode === "LOCAL" ? `${now.toLocaleTimeString([], { hour12: false })} LT` : `${now.toISOString().slice(11, 19)} Z`;
}
for (const id of ["accent", "clockMode", "compact", "reduceMotion"]) {
  $(id).onchange = e => { prefs[id] = e.target.type === "checkbox" ? e.target.checked : e.target.value; write(KEYS.prefs, prefs); applyPrefs(); };
}
$("exportAll").onclick = () => download("flightdeck-backup.json", { preferences: prefs, checklist: readyState, tools: { ...db, flight }, exportedAt: new Date().toISOString() });
$("importAll").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data?.preferences && !data?.tools && !data?.checklist) throw new Error("not a backup");
    if (data.preferences) write(KEYS.prefs, data.preferences);
    if (Array.isArray(data.checklist)) write(KEYS.ready, data.checklist);
    if (data.tools) write(KEYS.tools, data.tools);
    location.reload();
  } catch { toast("That is not a FLIGHTDECK backup file."); }
  event.target.value = "";
};
$("resetAll").onclick = () => {
  if (!confirm("Delete all FLIGHTDECK data stored on this device?")) return;
  for (const key of Object.values(KEYS)) localStorage.removeItem(key);
  location.reload();
};


// ---------- Flight quality notification preferences ----------
const QUALITY_NOTIFY_KEY="flightdeck.flight-quality-notifications.v1";
const defaultQualityNotify={takeoff:true,landing:true,text:true,voice:false,hardOnly:false,volume:0.8};
let qualityNotify={...defaultQualityNotify,...read(QUALITY_NOTIFY_KEY,{})};
function renderQualityNotifySettings(){
  $("qualityNotifyTakeoff").checked=!!qualityNotify.takeoff;
  $("qualityNotifyLanding").checked=!!qualityNotify.landing;
  $("qualityNotifyText").checked=!!qualityNotify.text;
  $("qualityNotifyVoice").checked=!!qualityNotify.voice;
  $("qualityNotifyHardOnly").checked=!!qualityNotify.hardOnly;
  $("qualityVoiceVolume").value=String(Math.max(0,Math.min(1,Number(qualityNotify.volume)||0)));
}
function readQualityNotifySettings(){
  qualityNotify={takeoff:$("qualityNotifyTakeoff").checked,landing:$("qualityNotifyLanding").checked,
    text:$("qualityNotifyText").checked,voice:$("qualityNotifyVoice").checked,
    hardOnly:$("qualityNotifyHardOnly").checked,volume:Number($("qualityVoiceVolume").value)};
  write(QUALITY_NOTIFY_KEY,qualityNotify);
  $("qualityNotifyStatus").textContent="Flight-quality notification preferences saved on this device.";
}
$("qualitySave")?.addEventListener("click",()=>{readQualityNotifySettings();toast("Flight quality notification settings saved.");});
$("qualityTestVoice")?.addEventListener("click",()=>{
  if(!("speechSynthesis" in window)){$("qualityNotifyStatus").textContent="Speech synthesis is unavailable in this system.";return;}
  speechSynthesis.cancel();
  const utterance=new SpeechSynthesisUtterance("FLIGHTDECK flight quality voice notifications are enabled.");
  utterance.volume=Math.max(0,Math.min(1,Number($("qualityVoiceVolume").value)||0));
  utterance.rate=0.95;speechSynthesis.speak(utterance);
  $("qualityNotifyStatus").textContent="Playing a voice notification test.";
});
// Call this from the future validated takeoff/landing analyzer once a result is available.
window.flightdeckQualityNotify=(phase,result)=>{
  const category=String(phase||"").toLowerCase(),enabled=category==="takeoff"?qualityNotify.takeoff:category==="landing"?qualityNotify.landing:false;
  if(!enabled||!result||!Number.isFinite(Number(result.score)))return false;
  const score=Math.round(Number(result.score)),label=String(result.label|| (score>=90?"Butter":score>=75?"Smooth":score>=55?"Firm":"Rough"));
  if(qualityNotify.hardOnly&&score>=75)return false;
  const message=category==="takeoff"?`Takeoff quality: ${label}. Score ${score} out of 100.`:`Landing quality: ${label}. Score ${score} out of 100.`;
  if(qualityNotify.text)toast(message);
  if(qualityNotify.voice&&"speechSynthesis" in window){
    speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(message);
    u.volume=Math.max(0,Math.min(1,Number(qualityNotify.volume)||0));u.rate=0.95;speechSynthesis.speak(u);
  }
  return true;
};
renderQualityNotifySettings();
\n// ---------- start ----------
for (const input of document.querySelectorAll("input.icao")) input.addEventListener("input", () => (input.value = input.value.toUpperCase()));
$("sbId").value = readText(KEYS.pilot) || readText(KEYS.user);
$("staticId").value = readText(KEYS.static);
// Do not restore previous-session flight plans. The app starts blank every launch;
// users must explicitly import a fresh SimBrief OFP or perform an airport lookup.
try { localStorage.removeItem(KEYS.ofp); } catch {}
flight = emptyFlight(); ofp = rawOfp = null;
applyPrefs(); setInterval(tick, 1000);
setInterval(checkEventReminders, 30000);
checkEventReminders();
fillForm(); renderFlight(); renderRadio(); renderHistory(); setupSim(); setupSimLink();
show(location.hash.slice(1));


// ---------- Flight intelligence + Taxi Assistant ----------
// Phase and surface displays are derived only from actual SimConnect data.
// Airport taxiway geometry/clearance routing is intentionally not fabricated.
let efbLive = null;
let goAroundCandidate = null;
let goAroundDetectedAt = 0;
let goAroundPrev = null;
window.addEventListener("efb:telemetry", event => {
  const d = event.detail || null;
  if (d && goAroundPrev && !d.onGround && !goAroundPrev.onGround) {
    const lowApproachDescent = goAroundPrev.altitudeFt < 6000 && goAroundPrev.verticalSpeedFpm < -450;
    const climbingNow = d.altitudeFt < 8000 && d.verticalSpeedFpm > 500 && d.indicatedAirspeedKt > 70;
    if (lowApproachDescent && climbingNow) {
      goAroundCandidate = { time: Date.now(), altitudeFt: d.altitudeFt, verticalSpeedFpm: d.verticalSpeedFpm };
      goAroundDetectedAt = Date.now();
    }
  }
  goAroundPrev = d;
  efbLive = d;
  renderIntelligence();
  renderTaxi();
});
const efbPlan = () => { try { const raw=read(KEYS.ofp,null); return raw ? parseOfp(raw) : null; } catch { return null; } };
function efbPhase(d) {
  if (!d) return "Waiting for simulator";
  if (d.onGround) return d.groundSpeedKt > 35 ? "Takeoff / landing roll" : d.groundSpeedKt > 2 ? "Taxi" : "Parked";
  if (d.verticalSpeedFpm > 500) return "Climb";
  if (d.verticalSpeedFpm < -500) return d.altitudeFt < 10000 ? "Approach / descent" : "Descent";
  return d.altitudeFt < 10000 ? "Low-level flight" : "Cruise";
}
function renderIntelligence() {
  const phase=$("intelPhase"), stats=$("intelStats"), actions=$("intelActions"), plan=$("intelPlan");
  if (!phase) return;
  const d=efbLive, p=efbPlan();
  phase.textContent=efbPhase(d); phase.className="chip"+(d?" ok":" warn");
  const qnhReport=[...airports()].map(([,icao])=>wx.get(icao)?.data?.metar).filter(Boolean).map(decodeMetar).find(m=>m.qnh); const pressureAlt=Number.isFinite(d?.pressureAltitudeFt)?d.pressureAltitudeFt:null; const flightLevel=pressureAlt===null?null:Math.round(pressureAlt/100); stats.replaceChildren(...(d?[stat("SimConnect altitude",nf(d.altitudeFt)+" ft"),stat("Indicated altitude",Number.isFinite(d.indicatedAltitudeFt)?nf(d.indicatedAltitudeFt)+" ft":"—"),stat("Pressure altitude",pressureAlt===null?"Unavailable":nf(pressureAlt)+" ft"),stat("Flight level",flightLevel===null?"Unavailable":"FL"+String(flightLevel).padStart(3,"0")),stat("QNH (METAR)",qnhReport?.qnh||"Unavailable"),stat("IAS",nf(d.indicatedAirspeedKt)+" kt"),stat("Ground speed",nf(d.groundSpeedKt)+" kt"),stat("Vertical speed",nf(d.verticalSpeedFpm)+" fpm"),stat("Heading",nf((d.headingTrue+360)%360)+"°"),stat("Position",Number(d.latitude).toFixed(3)+", "+Number(d.longitude).toFixed(3))]:[stat("Simulator","Not connected"),stat("Live telemetry","Unavailable")]));
  const goChip=$("goAroundState"), goText=$("goAroundDetails");
  if(goChip&&goText){
    const recent=goAroundCandidate&&Date.now()-goAroundDetectedAt<180000;
    goChip.textContent=recent?"Possible go-around detected":d?"Monitoring telemetry":"Simulator offline";
    goChip.className="chip"+(recent?" warn":d?" ok":" warn");
    goText.textContent=recent?"Descent-to-climb transition detected below 8,000 ft while airborne. Confirm this against aircraft state and ATC; detection is heuristic.":"Watching for a low-altitude descent followed by sustained climb while airborne. This can miss or falsely flag a go-around depending on aircraft, terrain and telemetry.";
  }
  $("intelStatus").textContent=d?"Live SimConnect values. Flight level is derived from pressure altitude at standard pressure. METAR QNH is shown as context and is not applied to cruise flight levels.":"Connect to MSFS in Simulator link to populate this dashboard with live values.";
  const hints={"Parked":["Before taxi: verify route, ATIS/weather, checklist and clearance."],"Taxi":["Taxi: keep eyes on the simulator cockpit and airport chart; this page does not provide taxi clearances."],"Takeoff / landing roll":["Roll: monitor speed and runway awareness. No takeoff/landing guidance is issued."],"Climb":["Climb: monitor altitude, speed and vertical trend."],"Cruise":["Cruise: compare actual position and altitude with your SimBrief plan."],"Descent":["Descent: review destination weather, approach charts and arrival plan."],"Approach / descent":["Approach: use your aircraft's procedures and official simulator charts."]};
  actions.replaceChildren(...(d?(hints[efbPhase(d)]||["Flight phase is inferred from telemetry; use aircraft procedures and charts."]).map(t=>h("div",{className:"item"},t)):[h("div",{className:"empty"},"No live simulator actions until telemetry is available.")]));
  plan.replaceChildren(...(p?[stat("Route",p.origin.icao+" → "+p.destination.icao),stat("Alternate",p.alternate.icao||"—"),stat("Block time",p.blockSec?nf(p.blockSec/60)+" min":"—"),stat("Planned cruise",p.cruiseFt?nf(p.cruiseFt)+" ft":"—"),stat("Route distance",p.distanceNm?nf(p.distanceNm)+" NM":"—"),stat("Aircraft",p.aircraft||flight.aircraft||"—")]:[h("div",{className:"empty"},"Import a SimBrief OFP to show flight plan context.")]));
  const weather=[]; for(const [label,icao] of airports()){const record=wx.get(icao);const report=record?.data?.metar;const decoded=report?decodeMetar(report):null;weather.push(h("div",{className:"item"},h("span",{},h("b",{},label+" · "+icao),h("small",{className:"muted"},report||record?.error||"Weather not loaded yet. Open Weather to refresh.")),h("span",{className:"chip "+(decoded?.category||"warn")},decoded?.category||"N/A")));} $("intelWeather").replaceChildren(...weather);
}
const TAXI_SURFACE_KEY = "flightdeck.taxi.surface.geojson.v1";
// Airport surface datasets are deliberately not cached across app launches.
try { localStorage.removeItem(TAXI_SURFACE_KEY); } catch {}
let taxiSurface = null;
let taxiMap=null,taxiMarker=null,taxiPlaneNode=null,taxiSurfaceBounds=null;
let taxiFollowAircraft=true,taxiTrackUp=false,taxiNightTheme=false;
function aircraftVisual(data){
  const title=String(data?.aircraftTitle||efbPlan()?.aircraft||"").toUpperCase();
  const engines=Number(data?.engineCount)||(/(A380|B747|B777|B787|A340|A330|A350|MD11|DC10)/.test(title)?4:/(A320|A321|A319|A220|B737|B757|B767|E190|E195|CRJ|ATR|DASH)/.test(title)?2:1);
  const heavy=/(A380|B747|B777|B787|A340|A330|A350|MD11|DC10|C17|C5|AN124)/.test(title);
  const small=/(C172|C152|DA40|DA62|SR22|TBM|PC12|KING AIR|BONANZA|PIPER)/.test(title);
  return {title:title||"Aircraft",engines,size:heavy?1.5:small?.78:engines>=4?1.32:1,wing:heavy?36:small?20:engines>=4?32:27};
}
function makeTaxiPlane(data){
  const v=aircraftVisual(data),svg='<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><path d="M32 4 C35 5 37 11 38 20 L58 34 Q61 37 57 39 L38 33 L37 47 L45 54 L44 58 L32 54 L20 58 L19 54 L27 47 L26 33 L7 39 Q3 37 6 34 L26 20 C27 11 29 5 32 4Z" fill="#67e8f9" stroke="#071521" stroke-width="3" stroke-linejoin="round"/><path d="M32 12V49" stroke="#e8fbff" stroke-width="2" opacity=".75"/></svg>';
  const node=document.createElement("div");node.className="taxi-aircraft-marker";node.title=v.title+" · "+v.engines+" engine(s)";node.innerHTML=svg;node.style.width=(34*v.size)+"px";node.style.height=(34*v.size)+"px";node.style.transform="rotate("+((Number(data?.headingTrue)||0))+"deg)";return node;
}
function taxiSurfaceLabel(feature) {
  const p=feature?.properties||{};
  return String(p.ref||p.local_ref||p.name||p.gate||p.taxiway||p.runway||p.label||"").trim();
}
function validTaxiSurface(data) {
  if(!data||data.type!=="FeatureCollection"||!Array.isArray(data.features))return false;
  return data.features.every(f=>f&&f.type==="Feature"&&f.geometry&&["LineString","MultiLineString","Polygon","MultiPolygon","Point"].includes(f.geometry.type));
}
async function loadTaxiSurfaceFromOpenStreetMap(icao) {
  const code=String(icao||"").trim().toUpperCase();
  if(!/^[A-Z]{4}$/.test(code))throw new Error("Enter a valid 4-letter ICAO code.");
  // Airport lookup coordinates are a reliable search anchor. OSM aerodrome
  // boundaries are often missing/mis-tagged, so do not depend on an area query.
  const airport=airportCoordinates[code];
  if(!airport||!Number.isFinite(Number(airport[0]))||!Number.isFinite(Number(airport[1])))throw new Error("No airport coordinates found for "+code+".");
  const lat=Number(airport[0]),lon=Number(airport[1]),radius=6500;
  const query=`[out:json][timeout:60];(way(around:${radius},${lat},${lon})["aeroway"~"^(runway|taxiway|taxilane|apron|holding_position|terminal|parking_position)$"];node(around:${radius},${lat},${lon})["aeroway"~"^(parking_position|gate|holding_position)$"];way(around:${radius},${lat},${lon})["parking"~"^(parking|parking_space)$"];relation(around:${radius},${lat},${lon})["aeroway"~"^(runway|taxiway|taxilane|apron|terminal|parking_position)$"];);out geom;`;
  let result;
  if(window.flightdeckBuildInfo?.osmSurface) result=await window.flightdeckBuildInfo.osmSurface(query);
  else {
    const endpoints=["https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter"];
    let lastError;
    for(const endpoint of endpoints)try{
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8","Accept":"application/json"},body:new URLSearchParams({data:query})});
      if(!response.ok)throw new Error("Overpass HTTP "+response.status);
      result=await response.json();break;
    }catch(error){lastError=error;}
    if(!result)throw lastError||new Error("Airport surface data service unavailable.");
  }
  const features=[];
  for(const el of result.elements||[]){
    const tags=el.tags||{},kind=String(tags.aeroway||"").toLowerCase();
    const p={...tags,osm_id:el.id,osm_type:el.type,featureType:kind||"surface"};
    p.display_label=String(tags.ref||tags.local_ref||tags.name||tags.gate||tags.label||"").trim();
    if(el.type==="way"&&el.geometry?.length>1){
      const coords=el.geometry.map(pt=>[pt.lon,pt.lat]);
      const closed=coords.length>=4&&coords[0][0]===coords.at(-1)[0]&&coords[0][1]===coords.at(-1)[1];
      // Keep taxiway/runway polygons as polygons so surface highlighting and
      // edges remain faithful to mapped pavement geometry.
      const polygonKinds=["apron","runway","taxiway","taxilane","terminal","parking_position"];
      const polygon=closed&&(polygonKinds.includes(kind)||tags.parking);
      features.push({type:"Feature",properties:{...p,feature_class:tags.parking?"parking-area":kind},geometry:polygon?{type:"Polygon",coordinates:[coords]}:{type:"LineString",coordinates:coords}});
    }else if(el.type==="node"&&Number.isFinite(el.lon)&&Number.isFinite(el.lat)){
      features.push({type:"Feature",properties:p,geometry:{type:"Point",coordinates:[el.lon,el.lat]}});
    }else if(el.type==="relation"){
      for(const member of el.members||[])if(member.type==="way"&&member.geometry?.length>1){
        const coords=member.geometry.map(pt=>[pt.lon,pt.lat]);const closed=coords.length>=4&&coords[0][0]===coords.at(-1)[0]&&coords[0][1]===coords.at(-1)[1];
        features.push({type:"Feature",properties:{...p,member_id:member.ref,relation_id:el.id},geometry:closed?{type:"Polygon",coordinates:[coords]}:{type:"LineString",coordinates:coords}});
      }
    }
  }
  // Deduplicate ways returned both directly and as relation members.
  const unique=[...new Map(features.map(f=>[f.properties?.osm_id||f.properties?.member_id||f.properties?.relation_id||JSON.stringify(f.geometry),f])).values()];
  if(!unique.length)throw new Error("No mapped airport surface features found within 6.5 km of "+code+". OSM airport surface coverage may be incomplete.");
  return {airport:code,source:"OpenStreetMap",sourceTimestamp:result.osm3s?.timestamp_osm_base||null,geojson:{type:"FeatureCollection",features:unique}};
}
let taxiRouteGeoJSON={type:"FeatureCollection",features:[]};
function routeTokens(value){return String(value||"").toUpperCase().split(/[\s,;→>\-]+/).map(s=>s.trim()).filter(Boolean).map(s=>s.replace(/^(TAXIWAY|TWY|RUNWAY|RWY)\s+/,""));}
function drawTaxiRoute(){
  if(!taxiMap)return;
  if(!taxiMap.isStyleLoaded()){
    if(!taxiMap.__taxiRouteLoadPending){
      taxiMap.__taxiRouteLoadPending=true;
      taxiMap.once("load",()=>{taxiMap.__taxiRouteLoadPending=false;drawTaxiSurface();drawTaxiRoute();});
    }
    return;
  }
  const source=taxiMap.getSource("taxi-route");
  if(source)source.setData(taxiRouteGeoJSON);
  else taxiMap.addSource("taxi-route",{type:"geojson",data:taxiRouteGeoJSON});
  const add=(id,layer)=>{if(!taxiMap.getLayer(id))taxiMap.addLayer(layer);};
  add("taxi-route-surface-fill",{id:"taxi-route-surface-fill",type:"fill",source:"taxi-route",filter:["==",["get","route_role"],"route"],paint:{"fill-color":"#00f5ff","fill-opacity":0.72}});
  add("taxi-route-casing",{id:"taxi-route-casing",type:"line",source:"taxi-route",filter:["==",["get","route_role"],"route"],paint:{"line-color":"#050914","line-width":["interpolate",["linear"],["zoom"],10,13,13,21,16,33,19,44],"line-opacity":1,"line-cap":"round","line-join":"round"}});
  add("taxi-route-glow",{id:"taxi-route-glow",type:"line",source:"taxi-route",filter:["==",["get","route_role"],"route"],paint:{"line-color":"#00eaff","line-width":["interpolate",["linear"],["zoom"],10,18,13,28,16,42,19,56],"line-opacity":0.85,"line-blur":2,"line-cap":"round","line-join":"round"}});
  add("taxi-route-line",{id:"taxi-route-line",type:"line",source:"taxi-route",filter:["==",["get","route_role"],"route"],paint:{"line-color":"#00f5ff","line-width":["interpolate",["linear"],["zoom"],10,9,13,15,16,24,19,34],"line-opacity":1,"line-cap":"round","line-join":"round"}});
  add("taxi-route-center",{id:"taxi-route-center",type:"line",source:"taxi-route",filter:["==",["get","route_role"],"route"],paint:{"line-color":"#ffffff","line-width":["interpolate",["linear"],["zoom"],10,2,13,3,16,4,19,5],"line-opacity":1,"line-cap":"round","line-join":"round"}});
  add("taxi-route-hold-point",{id:"taxi-route-hold-point",type:"circle",source:"taxi-route",filter:["==",["get","route_role"],"hold-short"],paint:{"circle-radius":9,"circle-color":"#ff3b81","circle-stroke-color":"#fff1f7","circle-stroke-width":2,"circle-opacity":1}});
  add("taxi-route-hold",{id:"taxi-route-hold",type:"symbol",source:"taxi-route",filter:["==",["get","route_role"],"hold-short"],layout:{"text-field":"HOLD SHORT · "+($("taxiHoldRunway")?.value.trim().toUpperCase()||"POINT"),"text-font":["Open Sans Semibold"],"text-size":13,"text-offset":[0,1.4],"text-allow-overlap":true},paint:{"text-color":"#ff78a8","text-halo-color":"#101722","text-halo-width":3}});
  for(const id of ["taxi-route-surface-fill","taxi-route-casing","taxi-route-glow","taxi-route-line","taxi-route-center","taxi-route-hold-point","taxi-route-hold"])if(taxiMap.getLayer(id))taxiMap.moveLayer(id);
  taxiMap.triggerRepaint();
  // Keep the clearance overlay above the airport surface styling. Otherwise the
  // wide yellow taxiway paint can completely cover a thin route highlight.
  for(const id of ["taxi-route-surface-fill","taxi-route-casing","taxi-route-glow","taxi-route-line","taxi-route-center","taxi-route-hold-point"]){
    if(taxiMap.getLayer(id))taxiMap.moveLayer(id);
  }
}
function buildTaxiRoute(){
  const status=$("taxiRouteStatus"),state=$("taxiRouteState");
  const setState=(label,kind="warn")=>{if(state){state.textContent=label;state.className="chip "+kind;}};
  const fail=message=>{taxiRouteGeoJSON={type:"FeatureCollection",features:[]};drawTaxiRoute();if(status)status.textContent=message;setState("Route incomplete");};
  const features=taxiSurface?.geojson?.features||[];
  if(!features.length){if(status)status.textContent="Load airport surface data before drawing a route.";setState("Airport not loaded");return;}
  const tokens=routeTokens($("taxiRouteInput")?.value||"");
  if(!tokens.length){taxiRouteGeoJSON={type:"FeatureCollection",features:[]};drawTaxiRoute();if(status)status.textContent="Enter taxiway identifiers in clearance order.";setState("Route not set");return;}
  const norm=value=>String(value||"").toUpperCase().replace(/^(TAXIWAY|TAXILANE|TWY|RUNWAY|RWY)\s*/,"").replace(/[^A-Z0-9]/g,"");
  const labels=f=>{const p=f.properties||{};return [p.ref,p.local_ref,p.name,p.display_label,p.taxiway,p.runway,p.designator].filter(Boolean).map(norm);};
  const lineFeatures=features.filter(f=>["taxiway","taxilane","runway"].includes(String(f.properties?.aeroway||"").toLowerCase())&&["LineString","MultiLineString"].includes(f.geometry?.type));
  const paths=[];
  for(const f of lineFeatures){const lines=f.geometry.type==="LineString"?[f.geometry.coordinates]:f.geometry.coordinates;for(const coords of lines||[])if(coords?.length>1)paths.push({coords,feature:f,kind:String(f.properties?.aeroway||"").toLowerCase(),label:labels(f)});}
  if(!paths.length)return fail("No mapped taxiway centerline data. No route drawn.");
  const distance=(a,b)=>{const x=(a[0]-b[0])*111320*Math.cos((a[1]+b[1])*Math.PI/360),y=(a[1]-b[1])*111320;return Math.hypot(x,y);};
  // Build a graph from every centerline vertex, not just way endpoints. Shared
  // vertices/intersections can connect taxiway segments; no arbitrary straight links are created.
  const snapMeters=6,nodes=[],edges=[];
  const nodeFor=coord=>{let best=-1,bd=snapMeters;for(let i=0;i<nodes.length;i++){const d=distance(nodes[i].coord,coord);if(d<bd){bd=d;best=i;}}if(best>=0)return best;nodes.push({coord:coord.slice(),edges:[]});return nodes.length-1;};
  paths.forEach(p=>{p.nodeIds=p.coords.map(nodeFor);for(let i=1;i<p.coords.length;i++){const a=p.nodeIds[i-1],b=p.nodeIds[i];if(a===b)continue;const len=distance(p.coords[i-1],p.coords[i]);const e={id:edges.length,a,b,path:[p.coords[i-1],p.coords[i]],feature:p.feature,kind:p.kind,label:p.label,length:len};edges.push(e);nodes[a].edges.push(e.id);nodes[b].edges.push(e.id);}});
  const dijkstra=(start,goal,allowed=()=>true)=>{const dist=new Array(nodes.length).fill(Infinity),prev=new Array(nodes.length).fill(null),used=new Set();dist[start]=0;while(used.size<nodes.length){let u=-1,best=Infinity;for(let i=0;i<dist.length;i++)if(!used.has(i)&&dist[i]<best){best=dist[i];u=i;}if(u<0||u===goal)break;used.add(u);for(const ei of nodes[u].edges){const e=edges[ei];if(!allowed(e))continue;const v=e.a===u?e.b:e.a,nd=dist[u]+e.length;if(nd<dist[v]){dist[v]=nd;prev[v]={node:u,edge:ei};}}}if(!Number.isFinite(dist[goal]))return null;const result=[];let at=goal;while(at!==start){const p=prev[at];if(!p)return null;result.unshift(edges[p.edge]);at=p.node;}return result;};
  const runwayToken=t=>/^(?:RWY|RUNWAY)\s*/i.test(t)||/^\d{2}[LRC]?\/?\d{2}[LRC]?$/i.test(t);
  const matched=[];
  for(const token of tokens){const key=norm(token),isRunway=runwayToken(token);const candidates=paths.filter(p=>(p.kind==="runway"&&isRunway)||(!isRunway&&(p.kind==="taxiway"||p.kind==="taxilane"))).filter(p=>p.label.includes(key));if(!candidates.length)return fail("No mapped centerline label for "+token+". Refusing to draw an approximate route.");matched.push({token,candidates});}
  // Start near the live aircraft when available; otherwise start at the first clearance segment.
  let currentNode=null,routeEdges=[];
  const d=efbLive;
  if(d&&Number.isFinite(d.latitude)&&Number.isFinite(d.longitude)&&d.onGround){
    const pos=[d.longitude,d.latitude];let best=null,bd=Infinity;
    for(const e of edges){const mid=e.path[0];const dd=distance(pos,mid);if(dd<bd){bd=dd;best=e;}}
    if(best&&bd<250){currentNode=distance(pos,nodes[best.a].coord)<=distance(pos,nodes[best.b].coord)?best.a:best.b;}
  }
  for(let i=0;i<matched.length;i++){
    const item=matched[i],candidates=edges.filter(e=>item.candidates.some(p=>p.feature===e.feature));
    let chosen=null,connector=null,chosenEnd=null,bestCost=Infinity;
    for(const edge of candidates){for(const end of [edge.a,edge.b]){let path=[];let cost=edge.length;if(currentNode!==null){path=dijkstra(currentNode,end,e=>e.kind!=="runway");if(!path)continue;cost=path.reduce((s,e)=>s+e.length,0)+edge.length;}if(cost<bestCost){bestCost=cost;chosen=edge;connector=path;chosenEnd=end;}}}
    if(!chosen)return fail("Taxiway "+item.token+" is disconnected from the previous clearance segment in mapped centerline data.");
    routeEdges.push(...connector,chosen);currentNode=chosenEnd===chosen.a?chosen.b:chosen.a;
  }
  const routeFeatures=routeEdges.map((e,i)=>({type:"Feature",properties:{...e.feature.properties,route_role:"route",route_segment:i+1},geometry:{type:"LineString",coordinates:e.path}}));
  // Hold-short is not inferred from runway midpoint. Until actual holding-point
  // geometry is available, show the runway target as a caution label only.
  const hold=String($("taxiHoldRunway")?.value||"").trim();
  if(hold){const runway=paths.find(p=>p.kind==="runway"&&p.label.includes(norm(hold)));if(runway){const near=routeEdges.at(-1)?.path?.at(-1);if(near)routeFeatures.push({type:"Feature",properties:{route_role:"hold-short",identifier:hold,warning:"Approximate route end; not an official holding point"},geometry:{type:"Point",coordinates:near}});}}
  taxiRouteGeoJSON={type:"FeatureCollection",features:routeFeatures};drawTaxiRoute();
  const coords=routeFeatures.filter(f=>f.properties.route_role==="route").flatMap(f=>f.geometry.coordinates);
  if(coords.length&&taxiMap){const xs=coords.map(p=>p[0]),ys=coords.map(p=>p[1]);taxiMap.resize();taxiMap.fitBounds([[Math.min(...xs),Math.min(...ys)],[Math.max(...xs),Math.max(...ys)]],{padding:60,maxZoom:18,duration:550});}
  if(status)status.textContent="Connected mapped-segment route generated. Start position is approximate; verify route and hold-short against official airport chart and ATC clearance. OSM coverage is not authoritative.";
  setState("Mapped path · verify", "warn");
}
function applyTaxiMapOptions(){
  if(!taxiMap||!taxiMap.isStyleLoaded())return;
  const visibility=(ids,on)=>ids.forEach(id=>{if(taxiMap.getLayer(id))taxiMap.setLayoutProperty(id,"visibility",on?"visible":"none");});
  visibility(["taxi-surface-taxiway-casing","taxi-surface-taxiway-pavement","taxi-surface-taxiway-lines","taxi-surface-taxiway-labels","taxi-surface-taxiway-area-fill","taxi-surface-taxiway-area-edge"],$("taxiShowTaxiways")?.checked!==false);
  visibility(["taxi-surface-runway-fill","taxi-surface-runway-edge","taxi-surface-runway-pavement","taxi-surface-runway-lines","taxi-surface-runway-centerline","taxi-surface-runway-labels","taxi-surface-endpoint-labels"],$("taxiShowRunways")?.checked!==false);
  visibility(["taxi-surface-gates","taxi-surface-stands","taxi-surface-point-labels","taxi-surface-holdings"],$("taxiShowStands")?.checked!==false);
  visibility(["taxi-surface-parking-area-fill","taxi-surface-parking-area-edge","taxi-surface-apron-fill","taxi-surface-apron-edge","taxi-surface-terminal-fill"],$("taxiShowAprons")?.checked!==false);
  visibility(["taxi-route-surface-fill","taxi-route-glow","taxi-route-line","taxi-route-hold-point","taxi-route-hold"],$("taxiShowRoute")?.checked!==false);
  if(taxiPlaneNode)taxiPlaneNode.style.display=$("taxiShowAircraft")?.checked===false?"none":"";
  const bg=taxiNightTheme?"#070d16":"#dbe4eb";
  if(taxiMap.getLayer("taxi-surface-background"))taxiMap.setPaintProperty("taxi-surface-background","background-color",bg);
  if(taxiMap.getLayer("airport-canvas"))taxiMap.setPaintProperty("airport-canvas","background-color",bg);
  if(taxiMap.getLayer("airport-osm-basemap")){taxiMap.setPaintProperty("airport-osm-basemap","raster-saturation",taxiNightTheme?-0.9:-0.25);taxiMap.setPaintProperty("airport-osm-basemap","raster-contrast",taxiNightTheme?0.25:0.08);taxiMap.setPaintProperty("airport-osm-basemap","raster-opacity",taxiNightTheme?0.55:0.9);}
}
function drawTaxiSurface() {
  if(!taxiMap||!taxiMap.isStyleLoaded())return;
  const data=taxiSurface?.geojson||taxiSurface;
  if(!validTaxiSurface(data))return;
  if(taxiMap.getSource("taxi-surface"))taxiMap.getSource("taxi-surface").setData(data);
  else taxiMap.addSource("taxi-surface",{type:"geojson",data});
  const add=(id,layer)=>{if(!taxiMap.getLayer(id))taxiMap.addLayer(layer);};
  const endpointFeatures=[];
  for(const f of data.features||[]){const p=f.properties||{},kind=p.aeroway;if(!["taxiway","taxilane","runway"].includes(kind))continue;const paths=f.geometry?.type==="LineString"?[f.geometry.coordinates]:f.geometry?.type==="MultiLineString"?f.geometry.coordinates:[];for(const path of paths){if(path?.length<2)continue;for(const coord of [path[0],path[path.length-1]])endpointFeatures.push({type:"Feature",properties:{kind,label:String(p.ref||p.local_ref||p.name||p.display_label||"").trim()},geometry:{type:"Point",coordinates:coord}});}}
  const endpointData={type:"FeatureCollection",features:endpointFeatures};
  if(taxiMap.getSource("taxi-surface-endpoints"))taxiMap.getSource("taxi-surface-endpoints").setData(endpointData);else taxiMap.addSource("taxi-surface-endpoints",{type:"geojson",data:endpointData});
  if(!taxiMap.getLayer("taxi-surface-background"))taxiMap.addLayer({id:"taxi-surface-background",type:"background",paint:{"background-color":"#101820"}});
  // Airport-only vector canvas: intentionally no world-map raster tiles. The airport geometry
  // comes directly from the downloaded OSM aeroway features and is drawn at geographic scale.
  add("taxi-surface-parking-area-fill",{id:"taxi-surface-parking-area-fill",type:"fill",source:"taxi-surface",filter:["==",["get","feature_class"],"parking-area"],paint:{"fill-color":"#273d50","fill-opacity":0.96}});
  add("taxi-surface-parking-area-edge",{id:"taxi-surface-parking-area-edge",type:"line",source:"taxi-surface",filter:["==",["get","feature_class"],"parking-area"],paint:{"line-color":"#8ba8bd","line-width":1.8,"line-opacity":1}});
  add("taxi-surface-apron-fill",{id:"taxi-surface-apron-fill",type:"fill",source:"taxi-surface",filter:["==",["get","aeroway"],"apron"],paint:{"fill-color":"#263746","fill-opacity":0.96}});
  add("taxi-surface-apron-edge",{id:"taxi-surface-apron-edge",type:"line",source:"taxi-surface",filter:["==",["get","aeroway"],"apron"],paint:{"line-color":"#8296a8","line-width":1.5,"line-opacity":1}});
  add("taxi-surface-runway-fill",{id:"taxi-surface-runway-fill",type:"fill",source:"taxi-surface",filter:["all",["==",["get","aeroway"],"runway"],["==",["geometry-type"],"Polygon"]],paint:{"fill-color":"#343d48","fill-opacity":1}});
  add("taxi-surface-taxiway-area-fill",{id:"taxi-surface-taxiway-area-fill",type:"fill",source:"taxi-surface",filter:["all",["in",["get","aeroway"],["literal",["taxiway","taxilane"]]],["==",["geometry-type"],"Polygon"]],paint:{"fill-color":"#58636e","fill-opacity":0.98}});
  add("taxi-surface-taxiway-area-edge",{id:"taxi-surface-taxiway-area-edge",type:"line",source:"taxi-surface",filter:["all",["in",["get","aeroway"],["literal",["taxiway","taxilane"]]],["==",["geometry-type"],"Polygon"]],paint:{"line-color":"#aab5c0","line-width":1.3,"line-opacity":0.95}});
  add("taxi-surface-runway-fill",{id:"taxi-surface-runway-fill",type:"fill",source:"taxi-surface",filter:["==",["get","aeroway"],"runway"],paint:{"fill-color":"#303943","fill-opacity":1}});
  add("taxi-surface-terminal-fill",{id:"taxi-surface-terminal-fill",type:"fill",source:"taxi-surface",filter:["==",["get","aeroway"],"terminal"],paint:{"fill-color":"#536577","fill-opacity":0.75}});
  add("taxi-surface-runway-edge",{id:"taxi-surface-runway-edge",type:"line",source:"taxi-surface",filter:["==",["get","aeroway"],"runway"],paint:{"line-color":"#aab5c0","line-width":["interpolate",["linear"],["zoom"],10,1.2,13,2.5,16,4.5,19,7],"line-opacity":1,"line-cap":"round","line-join":"round"}});  add("taxi-surface-runway-pavement",{id:"taxi-surface-runway-pavement",type:"line",source:"taxi-surface",filter:["==",["get","aeroway"],"runway"],paint:{"line-color":"#242b33","line-width":["interpolate",["linear"],["zoom"],10,0.8,13,1.5,16,2.8,19,4],"line-opacity":1,"line-cap":"round","line-join":"round"}});  add("taxi-surface-runway-lines",{id:"taxi-surface-runway-lines",type:"line",source:"taxi-surface",filter:["all",["==",["get","aeroway"],"runway"],["==",["geometry-type"],"LineString"]],paint:{"line-color":"#f8fafc","line-width":["interpolate",["linear"],["zoom"],12,1,16,2],"line-opacity":1,"line-cap":"round","line-join":"round"}});
  add("taxi-surface-runway-centerline",{id:"taxi-surface-runway-centerline",type:"line",source:"taxi-surface",filter:["all",["==",["get","aeroway"],"runway"],["==",["geometry-type"],"LineString"]],paint:{"line-color":"#f2f6fa","line-width":["interpolate",["linear"],["zoom"],12,0.7,16,1.5],"line-dasharray":[3,3],"line-opacity":0.9}});
  add("taxi-surface-taxiway-casing",{id:"taxi-surface-taxiway-casing",type:"line",source:"taxi-surface",filter:["in",["get","aeroway"],["literal",["taxiway","taxilane"]]],paint:{"line-color":"#080d13","line-width":["interpolate",["linear"],["zoom"],10,5,13,13,16,24,19,34],"line-opacity":1,"line-cap":"round","line-join":"round"}});  add("taxi-surface-taxiway-pavement",{id:"taxi-surface-taxiway-pavement",type:"line",source:"taxi-surface",filter:["in",["get","aeroway"],["literal",["taxiway","taxilane"]]],paint:{"line-color":"#68727d","line-width":["interpolate",["linear"],["zoom"],10,3.5,13,9,16,18,19,26],"line-opacity":0.98,"line-cap":"round","line-join":"round"}});
  add("taxi-surface-taxiway-lines",{id:"taxi-surface-taxiway-lines",type:"line",source:"taxi-surface",filter:["in",["get","aeroway"],["literal",["taxiway","taxilane"]]],paint:{"line-color":"#f4c84a","line-width":["interpolate",["linear"],["zoom"],11,1.4,16,2.8],"line-opacity":1}});
  add("taxi-surface-endpoints",{id:"taxi-surface-endpoints",type:"circle",source:"taxi-surface-endpoints",paint:{"circle-radius":["interpolate",["linear"],["zoom"],13,1.5,17,3.5],"circle-color":["match",["get","kind"],"runway","#dbe6f1","#e7c94b"],"circle-stroke-color":"#101a25","circle-stroke-width":1}});
  add("taxi-surface-endpoint-labels",{id:"taxi-surface-endpoint-labels",type:"symbol",source:"taxi-surface-endpoints",filter:["all",["!=" ,["get","label"],""],["==",["get","kind"],"runway"]],layout:{"text-field":["get","label"],"text-font":["Open Sans Semibold"],"text-size":["interpolate",["linear"],["zoom"],15,9,18,12],"text-offset":[0,0.9],"text-anchor":"top","text-allow-overlap":false,"text-ignore-placement":true},paint:{"text-color":"#e7c94b","text-halo-color":"#0c1520","text-halo-width":2}});
  add("taxi-surface-gates",{id:"taxi-surface-gates",type:"circle",source:"taxi-surface",filter:["==",["get","aeroway"],"gate"],paint:{"circle-radius":["interpolate",["linear"],["zoom"],12,1,16,2,19,2.5],"circle-color":"#8cecff","circle-opacity":0.72,"circle-stroke-color":"#10232d","circle-stroke-width":0.6}});
  add("taxi-surface-stands",{id:"taxi-surface-stands",type:"circle",source:"taxi-surface",filter:["==",["get","aeroway"],"parking_position"],paint:{"circle-radius":["interpolate",["linear"],["zoom"],12,1,16,2,19,2.5],"circle-color":"#ffc47d","circle-opacity":0.78,"circle-stroke-color":"#18212a","circle-stroke-width":0.6}});
  add("taxi-surface-holdings",{id:"taxi-surface-holdings",type:"circle",source:"taxi-surface",filter:["==",["get","aeroway"],"holding_position"],paint:{"circle-radius":5,"circle-color":"#ff5252","circle-stroke-color":"#fff","circle-stroke-width":1.5}});
  add("taxi-surface-runway-labels",{id:"taxi-surface-runway-labels",type:"symbol",source:"taxi-surface",filter:["all",["==",["get","aeroway"],"runway"],["has","ref"]],layout:{"text-field":["concat","RWY ",["get","ref"]],"text-font":["Open Sans Semibold"],"text-size":["interpolate",["linear"],["zoom"],12,9,14,11,16,13,18,15],"symbol-placement":"line-center","text-allow-overlap":false,"text-ignore-placement":false,"symbol-spacing":700,"text-letter-spacing":0.08},paint:{"text-color":"#dcecff","text-halo-color":"#101b2a","text-halo-width":4,"text-halo-blur":0.15,"text-opacity":1}});
  add("taxi-surface-taxiway-labels",{id:"taxi-surface-taxiway-labels",type:"symbol",source:"taxi-surface",filter:["all",["in",["get","aeroway"],["literal",["taxiway","taxilane"]]],["any",["has","ref"],["has","local_ref"]]],layout:{"text-field":["concat","TWY ",["coalesce",["get","ref"],["get","local_ref"]]],"text-font":["Open Sans Semibold"],"text-size":["interpolate",["linear"],["zoom"],13,10,15,12,17,15,19,17],"symbol-placement":"line-center","symbol-spacing":650,"text-allow-overlap":false,"text-ignore-placement":false,"text-keep-upright":true,"text-letter-spacing":0.02},paint:{"text-color":"#b9f5dc","text-halo-color":"#0b1d20","text-halo-width":4,"text-halo-blur":0.15,"text-opacity":1}});
  add("taxi-surface-point-labels",{id:"taxi-surface-point-labels",type:"symbol",source:"taxi-surface",filter:["all",["in",["get","aeroway"],["literal",["parking_position","gate","holding_position"]]],["any",["has","ref"],["has","local_ref"],["has","gate"]]],layout:{"text-field":["case",["==",["get","aeroway"],"gate"],["coalesce",["get","ref"],["get","local_ref"],["get","gate"],["get","name"]],["==",["get","aeroway"],"parking_position"],["concat","STAND ",["coalesce",["get","ref"],["get","local_ref"]]],["concat","HOLD ",["coalesce",["get","ref"],["get","local_ref"]]]],"text-font":["Open Sans Semibold"],"text-size":["interpolate",["linear"],["zoom"],14,10,16,12,18,15],"text-offset":[0,1.25],"text-anchor":"top","text-allow-overlap":false,"text-ignore-placement":false,"text-letter-spacing":0.05},paint:{"text-color":["match",["get","aeroway"],"gate","#8cecff","parking_position","#ffd19a","#ff9b9b"],"text-halo-color":"#101722","text-halo-width":4,"text-halo-blur":0.15,"text-opacity":1}});
  applyTaxiMapOptions();
  // Draw clearance last so the neon route always remains visible above taxiway paint.
  for(const id of ["taxi-route-glow","taxi-route-line","taxi-route-hold-point","taxi-route-hold"])if(taxiMap.getLayer(id))taxiMap.moveLayer(id);
}
function addTaxiTerrain(){
  if(!taxiMap||!taxiMap.isStyleLoaded()||taxiMap.getSource("taxi-dem"))return;
  try{
    taxiMap.addSource("taxi-dem",{type:"raster-dem",url:"https://tiles.mapterhorn.com/tilejson.json",tileSize:256,maxzoom:14});
    taxiMap.setTerrain({source:"taxi-dem",exaggeration:0.85});
    taxiMap.addLayer({id:"taxi-terrain-hillshade",type:"hillshade",source:"taxi-dem",paint:{"hillshade-exaggeration":0.25,"hillshade-shadow-color":"#111923","hillshade-highlight-color":"#687787","hillshade-accent-color":"#26323c","hillshade-illumination-direction":315}});
  }catch(error){console.warn("Taxi terrain DEM unavailable; retaining geographic flat map",error);}
}
function addTaxi3DBuildings(){
  if(!taxiMap||!taxiMap.isStyleLoaded()||taxiMap.getLayer("taxi-3d-buildings"))return;
  const styleLayers=taxiMap.getStyle().layers||[];
  const labelLayer=styleLayers.find(layer=>layer.type==="symbol"&&layer.layout?.["text-field"])?.id;
  try{taxiMap.addLayer({id:"taxi-3d-buildings",source:"openmaptiles","source-layer":"building",type:"fill-extrusion",minzoom:14,filter:["!=",["get","hide_3d"],true],paint:{"fill-extrusion-color":["interpolate",["linear"],["coalesce",["get","render_height"],0],0,"#536273",30,"#687b8d",100,"#8495a5"],"fill-extrusion-height":["interpolate",["linear"],["zoom"],14,0,16,["coalesce",["get","render_height"],8]],"fill-extrusion-base":["interpolate",["linear"],["zoom"],14,0,16,["coalesce",["get","render_min_height"],0]],"fill-extrusion-opacity":0.88}},labelLayer);}catch(error){console.warn("3D building layer unavailable in current basemap style",error);}
}
function renderTaxi() {
  const state=$("taxiState"), stats=$("taxiStats"), host=$("taxiMap"); if(!state||!host)return;
  if(!taxiSurface){host.hidden=true;return;}
  const d=efbLive; state.textContent=d?"SimConnect live":"Waiting for simulator";state.className="chip"+(d?" ok":" warn");
  const hudConn=$("taxiHudConnection"),hudOn=$("taxiHudOn"),hudNext=$("taxiHudNext"),hudSpeed=$("taxiHudSpeed"),hudHeading=$("taxiHudHeading");
  if(hudConn){hudConn.textContent=d?"SIM CONNECTED":"SIM OFFLINE";hudConn.className="chip "+(d?"ok":"warn");}
  if(hudOn)hudOn.textContent=d&&d.onGround?"AIRCRAFT LIVE":d?"AIRBORNE":"Awaiting simulator";
  const routeText=String($("taxiRouteInput")?.value||"").trim().split(/[ ,>\\/]+/).filter(Boolean);
  if(hudNext)hudNext.textContent=routeText[0]||"No route loaded";
  if(hudSpeed)hudSpeed.textContent=d&&Number.isFinite(d.groundSpeedKt)?nf(d.groundSpeedKt)+" kt":"— kt";
  if(hudHeading)hudHeading.textContent=d&&Number.isFinite(d.headingTrue)?Math.round((d.headingTrue+360)%360)+"°":"—°";
  stats.replaceChildren(...(d?[stat("Latitude",Number(d.latitude).toFixed(5)),stat("Longitude",Number(d.longitude).toFixed(5)),stat("Heading",nf((d.headingTrue+360)%360)+"°"),stat("Ground speed",nf(d.groundSpeedKt)+" kt"),stat("Ground state",d.onGround?"On surface":"Airborne")]:[stat("Position","Unavailable"),stat("Connection","Connect in Simulator link")]));
  if(!window.maplibregl){host.textContent="Map library unavailable. Check internet access or vendor map assets.";return;}
  if(!taxiMap){host.replaceChildren();taxiMap=new maplibregl.Map({container:host,style:{version:8,sources:{},layers:[{id:"airport-canvas",type:"background",paint:{"background-color":"#0b1118"}}]},center:[80.17,13.08],zoom:10,pitch:0,bearing:0,maxPitch:0,antialias:true,fadeDuration:0,maxTileCacheSize:24});taxiMap.addControl(new maplibregl.NavigationControl({showCompass:false,visualizePitch:false}),"top-right");taxiMap.on("error",()=>{const note=$("taxiNotice");if(note)note.textContent="Map tiles/style could not load. Verify internet access; live SimConnect position remains available in the data panel.";});taxiMap.on("load",()=>{drawTaxiSurface();drawTaxiRoute();});}
  if(d&&Number.isFinite(d.latitude)&&Number.isFinite(d.longitude)){const pos=[d.longitude,d.latitude];const plane=makeTaxiPlane(d);taxiPlaneNode=plane;if(!taxiMarker){if(taxiFollowAircraft){taxiMap.setCenter(pos);taxiMap.setZoom(15);}taxiMarker=new maplibregl.Marker({element:plane,anchor:"center"}).setLngLat(pos).addTo(taxiMap);}else{taxiMarker.setLngLat(pos);taxiMarker.setRotation(Number(d.headingTrue)||0);taxiMarker.setRotationAlignment("map");taxiMarker.setElement(plane);}if(taxiFollowAircraft)taxiMap.easeTo({center:pos,bearing:taxiTrackUp?-(Number(d.headingTrue)||0):0,duration:180});}
  drawTaxiSurface();drawTaxiRoute();
  setTimeout(()=>taxiMap?.resize(),80);
}
const taxiRouteTokens=[];
function syncTaxiTokens(){ $("taxiRouteInput").value=taxiRouteTokens.join(" ");const host=$("taxiRouteTokens");host.replaceChildren(...taxiRouteTokens.map((token,index)=>{const chip=document.createElement("span");chip.className="taxi-route-token";chip.textContent=token;const remove=document.createElement("button");remove.type="button";remove.textContent="×";remove.setAttribute("aria-label","Remove "+token);remove.addEventListener("click",()=>{taxiRouteTokens.splice(index,1);syncTaxiTokens();buildTaxiRoute();});chip.append(remove);return chip;}));}
function addTaxiToken(value){const token=String(value||"").trim().toUpperCase().replace(/^(TAXIWAY|TWY|RUNWAY|RWY)\s+/,"");if(token&&!taxiRouteTokens.includes(token))taxiRouteTokens.push(token);syncTaxiTokens();buildTaxiRoute();}
$("taxiTokenEntry")?.addEventListener("keydown",e=>{if(e.key===" "||e.key==="Enter"||e.key===","){e.preventDefault();addTaxiToken(e.currentTarget.value);e.currentTarget.value="";}else if(e.key==="Backspace"&&!e.currentTarget.value&&taxiRouteTokens.length){taxiRouteTokens.pop();syncTaxiTokens();buildTaxiRoute();}});
$("taxiTokenEntry")?.addEventListener("paste",e=>{const text=e.clipboardData?.getData("text");if(text&&/[\s,;→>\-]/.test(text)){e.preventDefault();text.split(/[\s,;→>\-]+/).filter(Boolean).forEach(addTaxiToken);}});
$("taxiTokenEditor")?.addEventListener("click",()=> $("taxiTokenEntry").focus());

$("taxiClearRoute")?.addEventListener("click",()=>{taxiRouteGeoJSON={type:"FeatureCollection",features:[]};drawTaxiRoute();$("taxiRouteStatus").textContent="Route cleared."; $("taxiRouteState").textContent="Route not set";});
$("taxiAirport").addEventListener("change",async()=>{const code=$("taxiAirport").value.trim().toUpperCase();$("taxiAirport").value=code;if(!code)return;$("taxiSurfaceStatus").textContent="Searching OpenStreetMap for "+code+" airport runways, taxiways and parking stands…";try{taxiSurface=await loadTaxiSurfaceFromOpenStreetMap(code);write(TAXI_SURFACE_KEY,taxiSurface);$("taxiMapEmpty").hidden=true;$("taxiMap").hidden=false;$("taxiMap").parentElement.querySelector(".taxi-map-toolbar").hidden=false;renderTaxi();$("taxiSurfaceStatus").textContent="Loaded "+code+" · "+taxiSurface.geojson.features.length+" mapped surface features from OpenStreetMap. Runway/taxiway/stand coverage and labels depend on community map data; this is not AIRAC or scenery data.";drawTaxiSurface();const coords=taxiSurface.geojson.features.flatMap(f=>f.geometry.type==="Point"?[f.geometry.coordinates]:f.geometry.type==="LineString"?f.geometry.coordinates:f.geometry.type==="Polygon"?f.geometry.coordinates.flat():[]);if(coords.length&&taxiMap){const b=coords.reduce((acc,p)=>acc.extend(p),new maplibregl.LngLatBounds(coords[0],coords[0]));taxiMap.setPitch(0);taxiMap.setBearing(0);taxiSurfaceBounds=b;taxiMap.fitBounds(b,{padding:{top:28,bottom:28,left:28,right:28},maxZoom:15,duration:700});}toast("Airport surface map loaded.");}catch(err){$("taxiSurfaceStatus").textContent="Airport data lookup failed: "+err.message+" Try again later; OSM coverage may be incomplete.";}});
$("taxiMode").addEventListener("change",()=>{ $("taxiNotice").textContent=$("taxiMode").value==="airport"?"Airport overview mode is a general map context only; no taxiway or runway geometry database is loaded.":"Own-aircraft position is displayed from SimConnect telemetry.";});
renderIntelligence();renderTaxi();


// ---------- Optional Discord event updates ----------
// Webhook URL is user-provided, stored locally, and never sent to our own server.
function validDiscordWebhook(value) { try { const u = new URL(value); const parts = u.pathname.split("/"); return u.protocol === "https:" && u.hostname === "discord.com" && parts[1] === "api" && parts[2] === "webhooks" && /^\d+$/.test(parts[3] || "") && Boolean(parts[4]); } catch { return false; } }
function saveDiscordSettings() {
  const enabled=$("discordEvents").checked, url=$("discordWebhook").value.trim();
  if(enabled&&!validDiscordWebhook(url)){ $("discordStatus").textContent="Enter a valid Discord webhook URL (discord.com/api/webhooks/…)."; return false; }
  discordPrefs={...discordPrefs,enabled,url};write(DISCORD_PREF_KEY,discordPrefs);$("discordStatus").textContent=enabled?"Discord event updates enabled. URL is stored locally.":"Webhook saved but disabled.";return true;
}
async function postDiscord(payload) {
  if(!validDiscordWebhook(discordPrefs.url))throw new Error("Invalid Discord webhook URL.");
  const response=await fetch(discordPrefs.url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  if(!response.ok)throw new Error("Discord webhook returned HTTP "+response.status);
}
async function notifyDiscordNewEvents(events) {
  if(!discordPrefs.enabled||!validDiscordWebhook(discordPrefs.url))return;
  const sent=new Set(discordPrefs.sentIds||[]);
  const fresh=events.filter(e=>e.id!=null&&!sent.has(String(e.id))&&new Date(e.start_time).getTime()>Date.now());
  if(!fresh.length)return;
  // Keep webhook posts bounded; only newly seen events, max 5 per refresh.
  for(const event of fresh.slice(0,5)) {
    try { await postDiscord({embeds:[{title:String(event.name||"VATSIM event").slice(0,256),description:String(event.short_description||"New VATSIM event published.").replace(/<[^>]*>/g," ").slice(0,1500),url:(()=>{try{const u=new URL(event.link||"");return u.protocol==="https:"&&(u.hostname==="my.vatsim.net"||u.hostname==="vatsim.net")?u.href:"https://my.vatsim.net/events";}catch{return "https://my.vatsim.net/events";}})(),color:5814783,fields:[{name:"Starts (UTC)",value:eventDate(event.start_time),inline:true},{name:"Airports",value:(event.airports||[]).map(a=>a.icao).filter(Boolean).join(", ").slice(0,200)||"Not specified",inline:true}],footer:{text:"Flight EFB · VATSIM event feed"}}]});sent.add(String(event.id)); }
    catch(error){$("discordStatus").textContent="Webhook delivery failed: "+error.message;break;}
  }
  discordPrefs.sentIds=[...sent].slice(-500);write(DISCORD_PREF_KEY,discordPrefs);
}
$("discordEvents").checked=!!discordPrefs.enabled;$("discordWebhook").value=discordPrefs.url||"";
$("saveDiscord").onclick=()=>{if(saveDiscordSettings())toast("Discord webhook settings saved.");};
$("testDiscord").onclick=async()=>{if(!saveDiscordSettings())return;try{await postDiscord({content:"Flight EFB Discord webhook test — event updates are configured."});$("discordStatus").textContent="Test message sent successfully.";toast("Discord test message sent.");}catch(error){$("discordStatus").textContent="Webhook test failed: "+error.message;}};
setInterval(checkEventReminders,30000);


// Airport ICAO autocomplete and hands-free lookup UX.
initAirportSearch();

$("taxiFitMap")?.addEventListener("click",()=>{if(taxiMap&&taxiSurfaceBounds){taxiMap.fitBounds(taxiSurfaceBounds,{padding:36,maxZoom:15,duration:500});}else if(taxiMap&&taxiMarker){taxiMap.easeTo({center:taxiMarker.getLngLat(),zoom:13,duration:500});}});
$("taxiFullscreen")?.addEventListener("click",async()=>{const host=$("taxiMap");try{if(!document.fullscreenElement)await host.requestFullscreen();else await document.exitFullscreen();}catch(e){toast("Fullscreen is unavailable in this window.");}setTimeout(()=>taxiMap?.resize(),150);});
document.addEventListener("fullscreenchange",()=>{setTimeout(()=>taxiMap?.resize(),100);const b=$("taxiFullscreen");if(b)b.innerHTML=document.fullscreenElement?"⛶ Exit full screen":"⛶ Full screen";});
$("taxiFollow")?.addEventListener("click",()=>{taxiFollowAircraft=!taxiFollowAircraft;const b=$("taxiFollow");b.setAttribute("aria-pressed",String(taxiFollowAircraft));b.textContent=taxiFollowAircraft?"⌖ Follow":"⌖ Free pan";if(taxiFollowAircraft&&efbLive&&taxiMap)taxiMap.easeTo({center:[efbLive.longitude,efbLive.latitude],duration:350});});
$("taxiOrientation")?.addEventListener("click",()=>{taxiTrackUp=!taxiTrackUp;$("taxiOrientation").textContent=taxiTrackUp?"↗ Track Up":"N ↑ North Up";if(taxiMap)taxiMap.easeTo({bearing:taxiTrackUp?-(Number(efbLive?.headingTrue)||0):0,duration:350});});
$("taxiTheme")?.addEventListener("click",()=>{taxiNightTheme=!taxiNightTheme;$("taxiTheme").textContent=taxiNightTheme?"☾ Night":"☼ Day";applyTaxiMapOptions();});
$("taxiLayers")?.addEventListener("click",()=>{$("taxiLayerPanel").hidden=!$("taxiLayerPanel").hidden;});
["taxiShowTaxiways","taxiShowRunways","taxiShowStands","taxiShowAprons","taxiShowRoute","taxiShowAircraft"].forEach(id=>$(id)?.addEventListener("change",applyTaxiMapOptions));
$("taxiHoldRunway")?.addEventListener("input",()=>{if(taxiRouteTokens.length)buildTaxiRoute();});

$("taxiDrawRoute")?.addEventListener("click",()=>{syncTaxiTokens();buildTaxiRoute();});
