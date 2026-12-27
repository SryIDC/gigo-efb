import { $, h, nf, heading, stat, empty, toast, notify, read, readText, write, loadMapLibrary, say } from "./ui.js";
import { buildTablet, startTablet, present, tickTablet, showSim, showFlight, showWeather } from "./tablet.js";
import { initAirportSearch } from "./airport-search.js";
import { decodeMetar, runwayWind } from "./metar.js";
import { parseOfp } from "./ofp.js";
import { profiles, profileFor } from "./checklists.js";
import { startRadar, stopRadar, setOwnAircraft, setPlannedRoute, unwrap } from "./radar.js";
import { createFlightMonitor } from "./flight-monitor.js";
import { initTaxi, showTaxi, setTaxiAircraft, loadClearance } from "./taxi.js";
import { initAtcCallouts, setAtcPosition } from "./atc-callouts.js";
import { initVpilot, showVpilot, markMessagesRead } from "./vpilot.js";
import { initCockpit, showCockpit, setCockpitRoute, setCockpitAircraft, renderLoad } from "./cockpit.js";
import { initGameLink, showGameLink, share } from "./game-link.js";
import { initSearch } from "./search.js";

// The tablet moves the pages into its app windows, so it comes before anything that uses them.
buildTablet();
const desktop = window.flightdeckBuildInfo;

const KEYS = {
  prefs: "flightdeck.efb.preferences.v1", ready: "flightdeck.efb.checklist.v1", tools: "flightdeck.tools.v1",
  ofp: "flightdeck.simbrief.ofp.v1", pilot: "flightdeck.simbrief.userid.v1", user: "flightdeck.simbrief.user.v1", static: "flightdeck.simbrief.staticid.v1",
  edition: "flightdeck.msfs.edition.v1"
};
const emptyFlight = () => ({ dep: "", arr: "", altn: "", callsign: "", aircraft: "", cruise: "", route: "" });
const defaultPrefs = { accent: "#3b93ff", compact: false, reduceMotion: false, clockMode: "LOCAL" };
let prefs = { ...defaultPrefs, ...read(KEYS.prefs, {}) };
// Colours saved by the previous version map to the new palette.
prefs.accent = { "#70d4e4": "#5cd6e8", "#78aaff": "#3b93ff", "#74a9ff": "#3b93ff", "#70d7a3": "#5fd6a0", "#f4bd70": "#f5bd62" }[prefs.accent] || prefs.accent;
const db = { history: [], checks: {}, radio: [], profile: {}, custom: {}, ...read(KEYS.tools, {}) };
// Flight/airport information is session-only unless freshly imported or searched.
// Preserve user preferences, checklist progress, history and custom tools, but discard stale flight fields.
delete db.flight;
let flight = emptyFlight();
let ofp = null, rawOfp = null;
const wx = new Map();
const save = () => write(KEYS.tools, { ...db, flight: emptyFlight() });

function download(name, value) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  h("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- formatting ----------
const duration = s => (s === null || s === undefined ? "—" : `${Math.floor(s / 3600)}h ${String(Math.round(s / 60) % 60).padStart(2, "0")}m`);
const zulu = d => (d ? `${d.toISOString().slice(11, 16)}Z` : "—");
const card = (title, ...body) => h("article", { className: "card" }, title && h("h2", {}, title), ...body);

// ---------- navigation ----------
const pageIds = [...document.querySelectorAll("#windows section.page[id^=page-]")].map(s => s.id.slice(5));
/** Runs when an app comes on screen or leaves it. In split view two are on screen. */
const APP_HOOKS = {
  account: on => { if (on) $("accountFrame").src = "account-settings.html"; },
  weather: on => { if (on) loadFlightWeather(); }, overview: on => { if (on) loadFlightWeather(); },
  events: on => { if (on && !networkEvents.length) loadEvents(); },
  radar: on => { if (on) { startRadar(api); loadVatsimAccount(); } else stopRadar(); },
  intelligence: on => { if (on) renderIntelligence(); showCockpit(on); },
  aircraft: on => { if (on) renderLoad(); }, monitor: on => { if (on) renderMonitor(); },
  taxi: on => showTaxi(on), sim: on => { if (on) { refreshSimlink(); showGameLink(); } }, vpilot: on => { if (on) showVpilot(); }
};
let onScreen = [];
/** Opens an app by its page name, on its own or beside another. Anything else is the home screen. */
function show(name, beside = null) {
  const page = pageIds.includes(name) ? name : null, side = page && beside !== page && pageIds.includes(beside) ? beside : null, next = [page, side].filter(Boolean), before = onScreen;
  onScreen = next;
  for (const id of pageIds) $(`page-${id}`).hidden = !next.includes(id);
  if (location.hash !== `#${page || "home"}`) history.replaceState(null, "", `#${page || "home"}`);
  present(page, side);
  for (const id of before) if (!next.includes(id)) APP_HOOKS[id]?.(false);
  for (const id of next) APP_HOOKS[id]?.(true);
}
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
  showFlight(ofp); share("flight", ofp); setCockpitRoute(plannedPoints(), ofp);
  if (!ofp) {
    const hero = [
      h("div", { className: "row between" }, h("h2", {}, "Current flight"), h("span", { className: "chip" }, "Awaiting SimBrief OFP")),
      h("div", { className: "empty flight-empty" }, h("div", {}, "Your flight overview is waiting for flight plan data."), h("p", { className: "muted" }, "Import a SimBrief OFP to populate airports, callsign, aircraft, route, fuel, timing and readiness details."), h("button", { className: "btn primary", onclick: () => show("flight") }, "Import from SimBrief"))
    ];
    $("hero").replaceChildren(...hero);
    $("routeMap").replaceChildren(empty("Import a SimBrief OFP to display the planned route."));
    $("chartMap").replaceChildren(empty("Import a SimBrief OFP to display flight route context."));
    renderOfp(); renderPerfAircraft(); renderReadiness(); matchChecklist(); setPlannedRoute([]);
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
  renderOfp(); renderPerfAircraft(); renderReadiness(); matchChecklist(); setPlannedRoute(plannedPoints());
}
function plannedPoints() {
  return (ofp ? [{ ...ofp.origin, ident: ofp.origin.icao }, ...ofp.fixes, { ...ofp.destination, ident: ofp.destination.icao }] : [])
    .filter(p => p.lat !== null && p.lon !== null);
}
const routeMapInstances = new Set();
// A map in a hidden page has no size to fit the route to, so each one starts when it is first seen.
const routeMapObserver = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) if (isIntersecting) { routeMapObserver.unobserve(target); target.startMap(); }
});
function disposeRouteMaps() { routeMapObserver.disconnect(); for (const map of routeMapInstances) { try { map.remove(); } catch {} } routeMapInstances.clear(); }
function routeMap() {
  const points = plannedPoints();
  if (points.length < 2) return empty("Import a SimBrief OFP to display your route on the OpenMapTiles / OpenStreetMap map.");
  const host = h("div", { className: "osm-route-map", role: "region", "aria-label": "OpenMapTiles route map" });
  const mapNode = h("div", { className: "osm-map-canvas" });
  const attribution = h("div", { className: "osm-map-credit" }, "Map tiles © OpenFreeMap · © OpenStreetMap contributors · Route from SimBrief");
  host.append(mapNode, attribution);
  mapNode.startMap = async () => {
    let maplibregl;
    try { maplibregl = await loadMapLibrary(); } catch (error) { mapNode.textContent = error.message; return; }
    if (!mapNode.isConnected) return;
    // Continuous longitudes, so a Pacific route does not run backwards around the world.
    const coords = unwrap(points.map(p => [p.lon, p.lat]));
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
        type: "FeatureCollection", features: points.map((p, i) => ({
          type: "Feature", geometry: { type: "Point", coordinates: coords[i] }, properties: { ident: String(p.ident || ""), endpoint: i === 0 || i === points.length - 1 }
        }))
      }});
      map.addLayer({ id: "simbrief-waypoint-points", type: "circle", source: "simbrief-waypoints", paint: {
        "circle-radius": ["case", ["get", "endpoint"], 5, 3], "circle-color": "#0b1520", "circle-stroke-color": "#56d4e7", "circle-stroke-width": 2
      }});
      map.addLayer({ id: "simbrief-waypoint-labels", type: "symbol", source: "simbrief-waypoints", layout: {
        "text-field": ["get", "ident"], "text-font": ["Noto Sans Regular"], "text-size": 10, "text-offset": [0, 1.2], "text-allow-overlap": false
      }, paint: { "text-color": "#d9edf4", "text-halo-color": "#0b1520", "text-halo-width": 1 }});
      map.fitBounds(coords.reduce((bounds, point) => bounds.extend(point), new maplibregl.LngLatBounds(coords[0], coords[0])), { padding: 32, maxZoom: 6 });
    });
    map.on("error", event => { if (event.error) console.warn("Route map:", event.error.message); });
  };
  routeMapObserver.observe(mapNode);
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
  if (PERF_AIRCRAFT.has(ofp.aircraft)) $("perfAircraft").value = ofp.aircraft;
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
  save(); fillForm(); renderFlight(); loadFlightWeather();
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
let discordPrefs = read(DISCORD_PREF_KEY, { enabled:false, url:"", sentIds:null });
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
    toast("Removed from your interested events.");
    return;
  }
  interestedEvents[id] = { id, name: event.name || "VATSIM event", start_time: event.start_time };
  saveInterested(); button.textContent = "♥ Interested"; button.classList.add("interested");
}
function checkEventReminders() {
  const now = Date.now(); let changed = false;
  const reminders = [{ key: "2h", ms: 2 * 60 * 60 * 1000 }, { key: "1h", ms: 60 * 60 * 1000 }, { key: "30m", ms: 30 * 60 * 1000 }];
  for (const [id, item] of Object.entries(remindEvents)) {
    const start = new Date(item.start_time).getTime();
    if (!Number.isFinite(start)) continue;
    if (!item.notified || typeof item.notified !== "object") item.notified = {};
    // Opening the app shortly before an event gives one alert, not one for every time already passed.
    const due = reminders.filter(r => !item.notified[r.key] && now >= start - r.ms && now < start);
    if (due.length) {
      const minutes = Math.max(1, Math.round((start - now) / 60000));
      const away = minutes >= 90 ? `${Math.round(minutes / 60)} hours` : minutes >= 55 && minutes <= 65 ? "1 hour" : `${minutes} minutes`;
      notify({ page: "events", title: `${item.name} in ${away}`, text: `Starts ${eventDate(item.start_time)}`, tag: `vatsim-event-${id}` });
      for (const r of due) item.notified[r.key] = true;
      changed = true;
    }
    if (now > start + 24 * 60 * 60 * 1000) { delete remindEvents[id]; changed = true; }
  }
  if (changed) write(EVENT_REMIND_KEY, remindEvents);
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
        new Date(event.start_time) > Date.now() && h("button", { className: "btn" + (remindEvents[String(event.id ?? event.name ?? "")] ? " interested" : ""), onclick: e => toggleEventReminder(event, e.currentTarget) }, remindEvents[String(event.id ?? event.name ?? "")] ? "🔔 Reminder on" : "🔔 Remind me"),
        h("a", { className: "btn primary", href: link, target: "_blank", rel: "noopener noreferrer" }, "Event details ↗")));
  }));
  $("eventsStatus").textContent = filtered.length ? "Showing " + filtered.length + " of " + networkEvents.length + " current and upcoming events · Times shown in UTC." : networkEvents.length ? "No events match your search." : "No events available yet.";
}
async function loadEvents() {
  $("eventsRefresh").disabled = true; $("eventsStatus").textContent = "Fetching current and upcoming VATSIM events…";
  try {
    let result;
    if (desktop?.events) result = await desktop.events();
    else result = await api("events", {}).catch(() => null);
    // Static hosting such as GitHub Pages has no /api, so ask VATSIM directly there.
    if (!desktop?.events && result?.status !== 200) { const response = await fetch("https://my.vatsim.net/api/v2/events/latest", { headers: { Accept: "application/json" }, cache: "no-store" }); result = { status: response.status, body: await response.json() }; }
    if (result.status !== 200) throw new Error(result.body?.error || "VATSIM Events API request failed.");
    networkEvents = Array.isArray(result.body.events) ? result.body.events : Array.isArray(result.body.data) ? result.body.data : [];
    networkEvents.sort((a,b) => new Date(a.start_time) - new Date(b.start_time));
    renderEvents();
    notifyDiscordNewEvents(networkEvents);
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
  const runway = data?.metar && (icao === ofp?.origin.icao ? ofp.origin.runway : icao === ofp?.destination.icao ? ofp.destination.runway : ""), wind = runway && runwayWind(data.metar, runway);
  node.append(h("div", { className: "row between" }, h("h2", {}, `${label} · ${icao}`), metar?.category && h("span", { className: `chip ${metar.category}` }, metar.category)));
  if (!entry || (entry.loading && !data)) node.append(h("p", { className: "muted" }, "Loading report…"));
  else if (entry.error && !data) node.append(h("p", { className: "error" }, entry.error));
  else {
    if (entry.error) node.append(h("p", { className: "error" }, `Showing the last report. ${entry.error}`));
    if (metar) {
      const t = metar.time;
      const age = t ? reportAge(t) : null;
      node.append(
        h("div", { className: "raw" }, data.metar),
        h("div", { className: "stats" },
          stat("Wind", metar.wind), wind && stat(`Runway ${runway}, about`, wind.text), stat("Visibility", metar.visibility), stat("Cloud", metar.clouds.join(", ")),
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
  const first = list.find(([, c]) => wx.get(c)?.data?.metar);
  showWeather(first ? { icao: first[1], metar: decodeMetar(wx.get(first[1]).data.metar) } : null);
  if (!$("page-intelligence").hidden) renderIntelligence();
}
async function loadWeather(icao, force = false) {
  const cached = wx.get(icao);
  if (cached?.loading || (!force && cached?.data && !cached.error && Date.now() - cached.at < 5 * 60000)) return renderWeather();
  wx.set(icao, { ...cached, loading: true }); renderWeather();
  try {
    const result = await api("weather", { icao });
    // A failed refresh keeps the last good report on screen, marked as old.
    wx.set(icao, result.status === 200 ? { data: result.body, at: Date.now() } : { data: cached?.data, error: result.body.error || "Weather unavailable." });
  } catch { wx.set(icao, { data: cached?.data, error: "Could not reach the weather service." }); }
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
  const phases = profile === "custom" ? [{ name: "My own items", items: db.custom.map((text, i) => ({ key: `custom${i}`, text, response: "" })) }] : profiles[profile].phases.map(phase => ({ name: phase.name, items: phase.items.map(([text, response]) => ({ key: `${profile}:${phase.name}:${text}`, text, response })) }));
  share("checks", { label: profile === "custom" ? "My own items" : profiles[profile].label, phases, done: Object.fromEntries(phases.flatMap(phase => phase.items).filter(i => db.checks[i.key]).map(i => [i.key, true])) });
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
let scratchCanvas, scratchCtx, scratchDpr = 1, scratchTool = "pen", scratchDrawing = false, scratchLast = null, scratchSized = false;
let scratchUndoStack = [], scratchPages = [], scratchActivePage = 0;
function scratchLoadPages() {
  try { const saved=JSON.parse(localStorage.getItem(SCRATCH_KEY)||"null"); if(saved?.pages?.length){scratchPages=saved.pages;scratchActivePage=Math.max(0,Math.min(saved.active||0,scratchPages.length-1));return;} } catch {}
  let legacy=""; try { legacy=localStorage.getItem(SCRATCH_LEGACY_KEY)||""; } catch {}
  scratchPages=[{id:1,name:"Page 1",data:legacy}]; scratchActivePage=0; scratchPersistPages();
}
function scratchPersistPages() { try { localStorage.setItem(SCRATCH_KEY,JSON.stringify({pages:scratchPages,active:scratchActivePage})); return true; } catch { const status=$("scratchSaved"); if(status)status.textContent="Storage full. Delete a page to save new notes."; return false; } }
function scratchSave() {
  if(!scratchSized||!scratchPages.length)return;
  try { scratchPages[scratchActivePage].data=scratchCanvas.toDataURL("image/png"); if(scratchPersistPages())$("scratchSaved").textContent="All pages saved locally"; }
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
  img.onload = () => { scratchCtx.save(); scratchCtx.setTransform(1,0,0,1,0,0); scratchCtx.globalAlpha=1; scratchCtx.globalCompositeOperation="source-over"; scratchCtx.fillStyle="#0b121b"; scratchCtx.fillRect(0,0,scratchCanvas.width,scratchCanvas.height); const scale=Math.min(scratchCanvas.width/img.width,scratchCanvas.height/img.height); scratchCtx.drawImage(img,0,0,img.width*scale,img.height*scale); scratchCtx.restore(); after?.(); };
  img.onerror = () => after?.(); img.src = src;
}
function setupScratchpad() {
  scratchCanvas = $("scratchCanvas"); if (!scratchCanvas || scratchCanvas.dataset.ready) return;
  scratchCanvas.dataset.ready = "1";
  scratchCtx = scratchCanvas.getContext("2d");
  // The page's saved drawing is the source, never the canvas: a hidden page has no size, and
  // reading the canvas back at that moment would replace the drawing with an empty one.
  const resize = () => {
    const rect = scratchCanvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
    if (!width || !height || (scratchCanvas.width === width && scratchCanvas.height === height && scratchSized)) return;
    if (scratchDrawing) finish();
    scratchSized = true;
    scratchCanvas.width = width; scratchCanvas.height = height;
    scratchCtx.setTransform(dpr,0,0,dpr,0,0); scratchCtx.lineCap = "round"; scratchCtx.lineJoin = "round";
    scratchClearCanvas();
    scratchLoadImage(scratchPages[scratchActivePage]?.data);
  };
  scratchLoadPages(); new ResizeObserver(resize).observe(scratchCanvas.parentElement);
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
  $("scratchAddPage").onclick = () => { scratchSave(); scratchPages.push({id:Date.now(),name:"Page "+(Math.max(...scratchPages.map(p=>Number(p.name.match(/\d+/)?.[0])||0))+1),data:""}); scratchActivePage=scratchPages.length-1; scratchUndoStack=[]; scratchRenderPageTabs(); scratchClearCanvas(); scratchSave(); };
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
const monitorStat = stat;
function renderMonitor() {
  const d = previousTelemetry;
  $("monitorState").textContent = d ? "Live samples" : "Waiting for MSFS";
  $("monitorState").className = "chip" + (d ? " ok" : " warn");
  $("monitorLive").replaceChildren(...(d ? [
    monitorStat("Indicated airspeed", Number.isFinite(d.indicatedAirspeedKt) ? nf(d.indicatedAirspeedKt)+" kt" : "—"),
    monitorStat("Ground speed", Number.isFinite(d.groundSpeedKt) ? nf(d.groundSpeedKt)+" kt" : "—"),
    monitorStat("Vertical speed", Number.isFinite(d.verticalSpeedFpm) ? nf(d.verticalSpeedFpm)+" fpm" : "—"),
    monitorStat("Altitude", Number.isFinite(d.altitudeFt) ? nf(d.altitudeFt)+" ft" : "—"),
    monitorStat("Heading", Number.isFinite(d.headingTrue) ? heading(d.headingTrue) : "—"),
    Number.isFinite(d.altitudeAglFt) && monitorStat("Height above ground", nf(d.altitudeAglFt)+" ft"),
    monitorStat("Aircraft state", d.onGround ? "Ground" : "Airborne")
  ].filter(Boolean) : [empty("Connect MSFS in Sim Link to begin continuous monitoring.")]));
  $("monitorUpdated").textContent = d ? "Latest sample · "+new Date().toLocaleTimeString() : "No live samples received.";
  const t=monitorRecords.takeoff;
  $("takeoffState").textContent=t ? "Recorded" : "No takeoff recorded";
  $("monitorTakeoff").replaceChildren(...(t ? [
    ...(t.label ? [monitorStat("Quality", `${t.label} · ${t.score}`), monitorStat("Heading drift on roll", `${(t.headingDeviation || 0).toFixed(1)}°`)] : []),
    monitorStat("Lift-off IAS", nf(t.ias)+" kt"),monitorStat("Lift-off ground speed",nf(t.gs)+" kt"),
    monitorStat("Lift-off vertical speed",nf(t.vs)+" fpm"),monitorStat("Altitude",nf(t.altitude)+" ft"),
    monitorStat("Recorded",new Date(t.time).toLocaleString()),
    monitorStat("SimBrief V1",Number.isFinite(ofp?.performance?.takeoff?.v1)?nf(ofp.performance.takeoff.v1)+" kt":"—"),
    monitorStat("SimBrief VR",Number.isFinite(ofp?.performance?.takeoff?.vr)?nf(ofp.performance.takeoff.vr)+" kt":"—"),
    monitorStat("SimBrief V2",Number.isFinite(ofp?.performance?.takeoff?.v2)?nf(ofp.performance.takeoff.v2)+" kt":"—")
  ]:[empty("Takeoff data will be captured automatically when the aircraft transitions from ground to airborne.")]));
  const l=monitorRecords.landing;
  $("landingState").textContent=l ? (l.touchAndGo ? "Touch and go" : "Recorded") : "No landing recorded";
  $("monitorLanding").replaceChildren(...(l ? [
    ...(l.label ? [monitorStat("Quality", `${l.label} · ${l.score}`), monitorStat("Bounces", String(l.bounces)), monitorStat("Rate source", l.measured ? "Simulator touchdown value" : "Last airborne sample")] : []),
    monitorStat("Touchdown IAS",nf(l.ias)+" kt"),monitorStat("Touchdown ground speed",nf(l.gs)+" kt"),
    monitorStat("Touchdown vertical speed",nf(l.vs)+" fpm"),monitorStat("Touchdown altitude",nf(l.altitude)+" ft"),
    // Measured on the very frame, by the tablet in the game.
    ...(l.touch ? [l.touch.runway && monitorStat("Runway", l.touch.runway), Number.isFinite(l.touch.pastThresholdM) && monitorStat("Past the threshold", `${nf(l.touch.pastThresholdM)} m`), Number.isFinite(l.touch.offCentreM) && monitorStat("Off the centreline", sideOf(l.touch.offCentreM)), Number.isFinite(l.touch.peakG) && monitorStat("Peak load", `${l.touch.peakG.toFixed(2)} G`), Number.isFinite(l.touch.pitch) && monitorStat("Pitch", `${l.touch.pitch.toFixed(1)}°`), Number.isFinite(l.touch.bank) && monitorStat("Bank", `${Math.abs(l.touch.bank).toFixed(1)}°`), Number.isFinite(l.touch.windKt) && monitorStat("Wind", `${heading(l.touch.windDir)} at ${nf(l.touch.windKt)} kt`)].filter(Boolean) : []),
    monitorStat("Heading",heading(l.heading)),monitorStat("Recorded",new Date(l.time).toLocaleString())
  ]:[empty("Touchdown data will be captured automatically when the aircraft transitions from airborne to ground.")]));
}
const flightMonitor = createFlightMonitor({
  onTakeoff(event) { monitorRecords.takeoff = event; write(MONITOR_KEY, monitorRecords); notifyQuality("takeoff", event); renderMonitor(); },
  onLanding(event) { if (lastTouch && Math.abs(lastTouch.time - event.time) < 60000) Object.assign(event, { touch: lastTouch }); monitorRecords.landing = event; write(MONITOR_KEY, monitorRecords); notifyQuality("landing", event); renderMonitor(); },
  onGoAround(event) { goAround = event; notify({ page: "intelligence", title: "Possible go-around", text: "A climb was detected after a low approach.", tag: "go-around" }); }
});
let goAround = null, lastTouch = null;
const sideOf = v => (Math.abs(v) < .5 ? "On it" : `${Math.abs(v).toFixed(1)} m ${v > 0 ? "right" : "left"}`);
function monitorSample(d) {
  const wasLive = !!previousTelemetry;
  previousTelemetry = d;
  flightMonitor.sample(d);
  if (!$("page-monitor").hidden || wasLive !== !!d) renderMonitor();
}
$("clearMonitor").onclick=()=>{monitorRecords={takeoff:null,landing:null};write(MONITOR_KEY,monitorRecords);renderMonitor();toast("Recorded takeoff and landing data cleared.");};
renderMonitor();

// ---------- simulator link ----------
let simWas = null;
function renderSim(s) {
  if (simWas !== null && simWas !== !!s.connected) notify({ page: "sim", title: s.connected ? "Simulator connected" : "Simulator disconnected", text: s.connected ? "Live aircraft data is on." : s.message || "", tag: "sim" });
  simWas = !!s.connected;
  showSim(s);
  $("simState").textContent = s.state === "connected" ? "Connected" : s.state === "connecting" ? "Connecting" : s.state === "error" ? "Error" : "Not connected";
  $("simState").className = `chip${s.connected ? " ok" : s.state === "error" ? " warn" : ""}`;
  $("simMessage").textContent = s.message;
  const overviewState=$("overviewSimState"), overviewMessage=$("overviewSimMessage"), overviewConnect=$("overviewSimConnect");
  if(overviewState){overviewState.textContent=$("simState").textContent;overviewState.className=$("simState").className;}
  if(overviewMessage)overviewMessage.textContent=s.message;
  if(overviewConnect){overviewConnect.disabled=s.state==="connecting";overviewConnect.hidden=!!s.connected;}
  $("simConnect").disabled = s.connected || s.state === "connecting";
  $("simDisconnect").disabled = !s.connected && s.state !== "connecting";
  const d = s.data;
  $("simData").replaceChildren(...(d ? [
    stat("Position", `${d.latitude.toFixed(4)}, ${d.longitude.toFixed(4)}`), stat("Altitude", `${nf(d.altitudeFt)} ft`),
    stat("Heading (true)", heading(d.headingTrue)), stat("Ground speed", `${nf(d.groundSpeedKt)} kt`),
    stat("Indicated airspeed", `${nf(d.indicatedAirspeedKt)} kt`), stat("Vertical speed", `${nf(d.verticalSpeedFpm)} fpm`),
    stat("Callsign", d.callsign), stat("State", d.onGround ? "On ground" : "Airborne")] : []));
  setOwnAircraft(d);
  monitorSample(d);
  setTaxiAircraft(d);
  setAtcPosition(d);
  setCockpitAircraft(d);
  if (!$("page-intelligence").hidden) renderIntelligence();
}
async function refreshSimlink() {
  if (!desktop?.simlinkStatus) return;
  const { running } = await desktop.simlinkStatus();
  $("simlinkState").textContent = running ? "Running" : "Not running";
  $("simlinkState").className = `chip${running ? " ok" : ""}`;
}
function setupSimLink() {
  $("overviewSimDetails").onclick = () => show("sim");
  if (!desktop?.simConnectConnect) {
    $("overviewSimMessage").textContent = "The simulator link works in the Windows desktop app.";
    $("overviewSimConnect").disabled = true;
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
  setInterval(() => { if (!$("page-sim").hidden && !document.hidden) refreshSimlink(); }, 15000);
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

// Keep the flight's weather current while it is on screen. Reports are refetched after
// five minutes; METARs are issued every 30 to 60 minutes.
setInterval(() => {
  if (!document.hidden && (!$("page-overview").hidden || !$("page-weather").hidden)) loadFlightWeather();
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
    const row = h("div", { className: "row custom-app-row", style: "flex-wrap:wrap;gap:10px;padding:12px;border:1px solid var(--line);border-radius:12px" },
      h("input", { className:"custom-app-name", value:item.name || "", placeholder:"App name", "aria-label":"App name", style:"flex:1;min-width:150px" }),
      h("input", { className:"custom-app-path", value:item.path || "", placeholder:"Executable path", "aria-label":"App path", style:"flex:3;min-width:240px" }),
      h("button", { className:"btn", onclick:async()=>{ if(!desktop?.chooseCustomApp)return toast("App picker is available in the Windows desktop app."); const r=await desktop.chooseCustomApp(); if(r.path){row.querySelector(".custom-app-path").value=r.path;} } }, "Browse"),
      h("label", { className:"muted" }, h("input", { type:"checkbox", className:"custom-app-auto", checked:item.autoLaunch !== false }), " Auto-launch with MSFS"),
      h("button", { className:"btn", onclick:()=>{customApps=customAppRows();customApps.splice(index,1);renderCustomApps();saveCustomApps();} }, "Remove")
    ); host.append(row);
  });
}
/** Every row as typed, so adding or removing one does not lose unsaved edits in the others. */
function customAppRows() {
  return [...$("customApps").querySelectorAll(".custom-app-row")].map(row=>({name:row.querySelector(".custom-app-name").value.trim(),path:row.querySelector(".custom-app-path").value.trim().replace(/^"|"$/g,""),autoLaunch:row.querySelector(".custom-app-auto").checked}));
}
function saveCustomApps() { const apps=customAppRows().filter(x=>x.path).map(x=>({...x,name:x.name||"Custom app"})); write(CUSTOM_APPS_KEY,apps); return apps; }
$("addCustomApp").onclick=()=>{customApps=[...customAppRows(),{name:"",path:"",autoLaunch:true}];renderCustomApps();};
$("saveCustomApps").onclick=()=>{saveCustomApps();$("customAppsStatus").textContent="Launch list saved on this device.";toast("Custom launch list saved.");};
async function launchCustomApps(autoOnly=false) {
  if(!desktop?.launchCustomApp)return toast("Custom app launching is available in the Windows desktop app.");
  const apps=saveCustomApps().filter(x=>!autoOnly||x.autoLaunch);
  if(!apps.length){$("customAppsStatus").textContent=autoOnly?"":"Add an app and choose its program first.";return;}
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
  launch.onclick = async () => { const r = await desktop.launchSim(edition.value); if(r.error){toast(r.error);return;} toast("Starting MSFS 2024…"); await launchCustomApps(true); };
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
    if (!res.ok) { status.textContent = data.error || "Not available."; return; }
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
  document.documentElement.style.setProperty("--fill", prefs.accent === "#3b93ff" ? "#1a70e0" : prefs.accent);
  document.documentElement.style.setProperty("--on-accent", prefs.accent === "#3b93ff" ? "#fff" : "#041216");
  document.body.classList.toggle("compact", !!prefs.compact);
  document.body.classList.toggle("reduce-motion", !!prefs.reduceMotion);
  $("accent").value = prefs.accent; $("clockMode").value = prefs.clockMode;
  $("compact").checked = !!prefs.compact; $("reduceMotion").checked = !!prefs.reduceMotion;
  tick();
}
const tick = () => tickTablet(prefs.clockMode);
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
  } catch { toast("That is not a Flight EFB backup file."); }
  event.target.value = "";
};
$("resetAll").onclick = () => {
  if (!confirm("Delete all Flight EFB data stored on this device?")) return;
  // Everything this app stores starts with "flightdeck.", including notes and the Discord webhook.
  for (const key of Object.keys(localStorage)) if (key.startsWith("flightdeck.")) localStorage.removeItem(key);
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
  readQualityNotifySettings();
  if(!say("Voice notifications are working.",{urgent:true})){$("qualityNotifyStatus").textContent="Speech is unavailable on this system.";return;}
  $("qualityNotifyStatus").textContent="Playing a voice notification test.";
});
function notifyQuality(phase,result){
  const category=String(phase||"").toLowerCase(),enabled=category==="takeoff"?qualityNotify.takeoff:category==="landing"?qualityNotify.landing:false;
  if(!enabled||!result||!Number.isFinite(Number(result.score)))return false;
  const {score,label}=result,rate=category==="landing"?` ${Math.abs(result.vs)} feet per minute.`:"";
  if(qualityNotify.hardOnly&&score>=75)return false;
  const message=category==="takeoff"?`Takeoff quality: ${label}. Score ${score} out of 100.`:`Landing quality: ${label}.${rate} Score ${score} out of 100.`;
  if(qualityNotify.text)notify({page:"monitor",title:category==="takeoff"?"Takeoff recorded":"Landing recorded",text:message});
  if(qualityNotify.voice)say(message);
  return true;
}
renderQualityNotifySettings();
// ---------- start ----------
for (const input of document.querySelectorAll("input.icao")) input.addEventListener("input", () => (input.value = input.value.toUpperCase()));
$("sbId").value = readText(KEYS.pilot) || readText(KEYS.user);
$("staticId").value = readText(KEYS.static);
// Do not restore previous-session flight plans. The app starts blank every launch;
// users must explicitly import a fresh SimBrief OFP or perform an airport lookup.
try { localStorage.removeItem(KEYS.ofp); } catch {}
applyPrefs(); setInterval(tick, 1000);
setInterval(checkEventReminders, 30000);
checkEventReminders();

// ---------- Flight intelligence + Taxi Assistant ----------
// Derived only from actual SimConnect data.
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
  const d=previousTelemetry, p=ofp;
  phase.textContent=efbPhase(d); phase.className="chip"+(d?" ok":" warn");
  const qnhReport=[...airports()].map(([,icao])=>wx.get(icao)?.data?.metar).filter(Boolean).map(decodeMetar).find(m=>m.qnh); const pressureAlt=Number.isFinite(d?.pressureAltitudeFt)?d.pressureAltitudeFt:null; const flightLevel=pressureAlt===null?null:Math.round(pressureAlt/100); stats.replaceChildren(...(d?[stat("SimConnect altitude",nf(d.altitudeFt)+" ft"),stat("Indicated altitude",Number.isFinite(d.indicatedAltitudeFt)?nf(d.indicatedAltitudeFt)+" ft":"—"),stat("Pressure altitude",pressureAlt===null?"Unavailable":nf(pressureAlt)+" ft"),stat("Flight level",flightLevel===null?"Unavailable":"FL"+String(flightLevel).padStart(3,"0")),stat("QNH (METAR)",qnhReport?.qnh||"Unavailable"),stat("IAS",nf(d.indicatedAirspeedKt)+" kt"),stat("Ground speed",nf(d.groundSpeedKt)+" kt"),stat("Vertical speed",nf(d.verticalSpeedFpm)+" fpm"),stat("Heading",heading(d.headingTrue)),stat("Position",Number(d.latitude).toFixed(3)+", "+Number(d.longitude).toFixed(3))]:[stat("Simulator","Not connected"),stat("Live telemetry","Unavailable")]));
  const goChip=$("goAroundState"), goText=$("goAroundDetails");
  if(goChip&&goText){
    const recent=goAround&&Date.now()-goAround.time<180000;
    goChip.textContent=recent?"Possible go-around detected":flightMonitor.approachArmed?"Watching approach":d?"Monitoring telemetry":"Simulator offline";
    goChip.className="chip"+(recent?" warn":d?" ok":" warn");
    goText.textContent=recent?`Lowest point ${nf(goAround.altitudeFt)} ft at ${zulu(new Date(goAround.time))}, then a sustained climb. Detection is heuristic, so confirm it yourself.`:"Watching for a sustained descent below 3,000 ft above ground followed by a sustained climb without touching down. Unusual manoeuvres can be missed or flagged by mistake.";
  }
  $("intelStatus").textContent=d?"Live SimConnect values. Flight level is derived from pressure altitude at standard pressure. METAR QNH is shown as context and is not applied to cruise flight levels.":"Connect to MSFS in Sim Link to populate this dashboard with live values.";
  const hints={"Parked":["Before taxi: verify route, ATIS/weather, checklist and clearance."],"Taxi":["Taxi: keep eyes on the simulator cockpit and airport chart; this page does not provide taxi clearances."],"Takeoff / landing roll":["Roll: monitor speed and runway awareness. No takeoff/landing guidance is issued."],"Climb":["Climb: monitor altitude, speed and vertical trend."],"Cruise":["Cruise: compare actual position and altitude with your SimBrief plan."],"Descent":["Descent: review destination weather, approach charts and arrival plan."],"Approach / descent":["Approach: use your aircraft's procedures and official simulator charts."]};
  actions.replaceChildren(...(d?(hints[efbPhase(d)]||["Flight phase is inferred from telemetry; use aircraft procedures and charts."]).map(t=>h("div",{className:"item"},t)):[h("div",{className:"empty"},"No live simulator actions until telemetry is available.")]));
  plan.replaceChildren(...(p?[stat("Route",p.origin.icao+" → "+p.destination.icao),stat("Alternate",p.alternate.icao||"—"),stat("Block time",p.blockSec?nf(p.blockSec/60)+" min":"—"),stat("Planned cruise",p.cruiseFt?nf(p.cruiseFt)+" ft":"—"),stat("Route distance",p.distanceNm?nf(p.distanceNm)+" NM":"—"),stat("Aircraft",p.aircraft||flight.aircraft||"—")]:[h("div",{className:"empty"},"Import a SimBrief OFP to show flight plan context.")]));
  const weather=[]; for(const [label,icao] of airports()){const record=wx.get(icao);const report=record?.data?.metar;const decoded=report?decodeMetar(report):null;weather.push(h("div",{className:"item"},h("span",{},h("b",{},label+" · "+icao),h("small",{className:"muted"},report||record?.error||"Weather not loaded yet. Open Weather to refresh.")),h("span",{className:"chip "+(decoded?.category||"warn")},decoded?.category||"N/A")));} $("intelWeather").replaceChildren(...weather);
}
// ---------- Optional Discord event updates ----------
// Webhook URL is user-provided, stored locally, and never sent to our own server.
function validDiscordWebhook(value) { try { const u = new URL(value); const parts = u.pathname.split("/"); return u.protocol === "https:" && u.hostname === "discord.com" && parts[1] === "api" && parts[2] === "webhooks" && /^\d+$/.test(parts[3] || "") && Boolean(parts[4]); } catch { return false; } }
function saveDiscordSettings() {
  const enabled=$("discordEvents").checked, url=$("discordWebhook").value.trim();
  if(enabled&&!validDiscordWebhook(url)){ $("discordStatus").textContent="Enter a valid Discord webhook URL (discord.com/api/webhooks/…)."; return false; }
  // Start from the events already published, so switching this on does not post all of them.
  if(enabled&&!discordPrefs.enabled)discordPrefs.sentIds=networkEvents.length?networkEvents.map(e=>String(e.id)):null;
  discordPrefs={...discordPrefs,enabled,url};write(DISCORD_PREF_KEY,discordPrefs);$("discordStatus").textContent=enabled?"Discord event updates enabled. URL is stored locally.":"Webhook saved but disabled.";return true;
}
async function postDiscord(payload) {
  if(!validDiscordWebhook(discordPrefs.url))throw new Error("Invalid Discord webhook URL.");
  const response=await fetch(discordPrefs.url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
  if(!response.ok)throw new Error("Discord webhook returned HTTP "+response.status);
}
async function notifyDiscordNewEvents(events) {
  if(!discordPrefs.enabled||!validDiscordWebhook(discordPrefs.url))return;
  if(!discordPrefs.sentIds){discordPrefs.sentIds=events.map(e=>String(e.id));write(DISCORD_PREF_KEY,discordPrefs);return;}
  const sent=new Set(discordPrefs.sentIds);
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
// Airport ICAO autocomplete and hands-free lookup UX.
initAirportSearch();
initTaxi();
initAtcCallouts(api);
initCockpit();
initGameLink({
  check({ key, on } = {}) { if (typeof key !== "string" || key.length > 200) return; if (on) db.checks[key] = true; else delete db.checks[key]; save(); renderChecks(); },
  clearance(c) { const list = v => (Array.isArray(v) ? v : []).filter(t => /^[A-Z0-9/]{1,12}$/.test(t)).slice(0, 30), one = v => (/^[A-Z0-9/]{1,12}$/.test(v || "") ? v : ""); if (c) loadClearance({ tokens: list(c.tokens), cross: list(c.cross), hold: one(c.hold), from: one(c.from), to: one(c.to) }); },
  import() { if ($("sbId").value.trim()) $("sbForm").requestSubmit(); else notify({ page: "flight", title: "SimBrief ID needed", text: "Enter your Pilot ID in Flight Plan once, then import from the game." }); },
  markRead: markMessagesRead, touch(t) { lastTouch = t; }
});
initVpilot(clearance => { show("taxi"); loadClearance(clearance); });
// Last, so every page's setup above has run before one is shown.
fillForm(); renderFlight(); renderRadio(); renderHistory(); setupSim(); setupSimLink();
initSearch(show);
startTablet({ open: show, home: () => show(null), volume: value => { qualityNotify.volume = value; write(QUALITY_NOTIFY_KEY, qualityNotify); } });
show(location.hash.slice(1));
if (discordPrefs.enabled) loadEvents();
setInterval(() => { if (discordPrefs.enabled) loadEvents(); }, 15 * 60000);

