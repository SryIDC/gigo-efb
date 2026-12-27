// The tablet inside the game: home screen, apps, status bar, banners, and the flow of data between the
// simulator, the screen and the PC.
import { h, fill, set, show, nf, deg, drawing } from "./dom.js";
import { readFast, readSlow, readTraffic, simRoute, times, store } from "./game.js";
import { createLink } from "./link.js";
import { assembleAirport } from "./airport-map.js";
import * as pages from "./pages.js";
import { APPS } from "../../js/apps.js";
import { setSharpness, nextFix } from "../../js/instruments.js";
import { decodeMetar } from "../../js/metar.js";
import { createTouchdownWatcher } from "../../js/touchdown.js";
import { createFlightMonitor } from "../../js/flight-monitor.js";
import { simMetar } from "./game.js";

const ORDER = ["overview", "flight", "radar", "intelligence", "weather", "checklists", "monitor", "aircraft", "vpilot", "radio", "events", "settings"], DOCK = ["taxi", "radar", "intelligence", "checklists", "vpilot"];
const NAMES = { radar: "Moving Map" };
const SEND_MS = 100, SLOW_MS = 1000, TRAFFIC_MS = 3000;
const SAMPLE_MS = 100, LANDING_MS = 20; // how often the aircraft is read, and how often close to the ground
const FIT_MS = 500;
// The sizes the pages are laid out for. The tablet itself is 516 x 716 or 716 x 516, less its own two bars.
const TALL = [640, 840], WIDE = [900, 590];
const appOf = page => APPS.find(a => a.page === page), nameOf = page => NAMES[page] || appOf(page).name;

export function createTablet({ version, base }) {
  const state = { live: null, flight: null, checks: null, messages: null, controller: null, traffic: [], landings: store.get("landings", []) };
  const prefs = { neon: "cyan", feet: false, realNames: true, dim: 0, ...store.get("prefs", {}) };
  let fast = null, slow = {}, sentAt = 0, slowAt = 0, trafficAt = 0, lookAt = 0, fitAt = 0, drawnAt = 0, seenAt = 0, landingUntil = 0, busy = false, current = null, visible = false, width = 0, height = 0, top = 0, surfaceData = null, gameRoute = null, homeMetar = null;

  // ---------- frame ----------
  const clock = h("b", {}), zulu = h("span", {}), place = h("span", { class: "place" }), pc = h("span", { class: "pc" }), back = h("button", { class: "back", type: "button", onclick: () => open(null) }, "Home"), heading = h("strong", { class: "app-title" });
  const home = h("div", { class: "home" }), content = h("div", { class: "content" }), banners = h("div", { class: "banners" }), dimmer = h("div", { class: "dimmer" });
  const status = h("div", { class: "status" }, h("div", { class: "left" }, back, clock, zulu), heading, h("div", { class: "right" }, place, pc));
  const root = h("div", { class: "fefb" }, h("div", { class: "sky" }), home, content, status, banners, dimmer);
  const wFlight = h("div", { class: "widget wide", onclick: () => open("overview") }), wClock = h("div", { class: "widget" }), wWeather = h("div", { class: "widget", onclick: () => open("weather") }), wPlane = h("div", { class: "widget", onclick: () => open("intelligence") });
  const badge = h("span", { class: "badge" }), tile = page => { const t = h("button", { class: "tile", type: "button", onclick: () => open(page) }, drawing(appOf(page).icon(), "icon"), h("span", {}, nameOf(page))); if (page === "vpilot") t.appendChild(badge); return t; };
  home.appendChild(h("div", { class: "widgets" }, wFlight, wClock, wWeather, wPlane));
  home.appendChild(h("div", { class: "grid" }, ...ORDER.filter(p => DOCK.indexOf(p) < 0).map(tile)));
  home.appendChild(h("div", { class: "home-dock" }, ...DOCK.map(tile)));

  const link = createLink({
    version,
    onState(key, value) {
      if (key === "clearance") { if (value) ctx.pages.taxi.setPlan(value, true); return; }
      if (key === "prefs") { for (const k of ["neon", "feet", "realNames"]) if (value && value[k] !== undefined) prefs[k] = value[k]; applyPrefs(); return; }
      if (key === "messages") announce(value);
      state[key] = value; if (key === "flight" && value) gameRoute = null;
      changed(key);
    },
    onStatus(on) { sentAt = 0; if (!on) { state.controller = null; changed("controller"); } changed("link"); drawStatus(); }
  });
  const routed = { from: null, list: [] };
  function makeRoute(f) {
    if (gameRoute) return gameRoute; if (!f) return [];
    return [{ ...f.origin, ident: f.origin.icao }, ...f.fixes.filter(x => x.ident !== f.destination.icao), { ...f.destination, ident: f.destination.icao }].filter(p => typeof p.lat === "number" && typeof p.lon === "number");
  }
  const ctx = {
    state, link, version, pages: {}, open, notify, prefs: () => prefs, fast: () => (fast ? { ...state.live, ...fast } : null),
    /** Kept until the flight changes, because the maps ask for it on every picture. */
    route() { const from = gameRoute || state.flight; if (routed.from !== from) { routed.from = from; routed.list = makeRoute(state.flight); } return routed.list; },
    distanceLeft(route, next) { let sum = next.nm; for (let i = next.index + 1; i < route.length; i++) { const a = route[i - 1], b = route[i]; sum += Math.hypot((b.lat - a.lat) * 60, ((b.lon - a.lon + 540) % 360 - 180) * 60 * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180)); } return sum; },
    setPref(key, value) { prefs[key] = value; store.set("prefs", prefs); applyPrefs(); },
    async useGameRoute() {
      const r = await simRoute(); if (!r || !r.to) throw new Error("No flight plan is loaded in the game.");
      const ends = await Promise.all([r.from, r.to].map(i => link.ask("place", { icao: i }).catch(() => null))), points = r.fixes.filter(f => typeof f.lat === "number");
      gameRoute = [ends[0] && { ident: r.from, ...ends[0] }, ...points, ends[1] && { ident: r.to, ...ends[1] }].filter(Boolean);
      if (gameRoute.length < 2) { gameRoute = null; throw new Error("The game gave no positions for that plan. Start Flight EFB on your PC and import it from SimBrief."); }
      changed("flight"); return `${r.from} to ${r.to} from the game, with ${gameRoute.length} positions.`;
    },
    async openAirport(code) {
      const icao = String(code || "").trim().toUpperCase(), page = ctx.pages.taxi; if (!/^[A-Z0-9]{3,4}$/.test(icao)) return page.say("Enter an airport code.", true);
      if (busy) return; busy = true; page.say(`Loading ${icao}…`);
      try { surfaceData = await link.ask("airport", { icao }); const built = assembleAirport(surfaceData, prefs.realNames); if (!built) throw new Error(`No taxiways found for ${icao}.`); page.opened(built); }
      catch (e) { page.say(e.message, true); } finally { busy = false; }
    }
  };
  for (const page of [...ORDER, "taxi"]) { const p = (ctx.pages[page] = pages[page](ctx)); p.name = page; p.el.style.display = "none"; if (p.full) p.el.classList.add("full"); content.appendChild(p.el); }
  link.connect();

  // ---------- apps ----------
  function open(page) {
    if (current === page) return;
    if (current) { const old = ctx.pages[current]; show(old.el, false); if (old.close) old.close(); }
    current = page; show(home, !page); show(content, !!page); show(status, !!page); set(heading, page ? nameOf(page) : ""); root.classList.toggle("in-app", !!page);
    drawnAt = 0;
    if (!page) return drawHome();
    const p = ctx.pages[page]; show(p.el, true); if (p.open) p.open(); p.update(); if (page === "monitor" || page === "vpilot") drawBadge();
  }
  function changed(key) { if (current) ctx.pages[current].update(key); if (key === "live") return; drawBadge(); if (!current) drawHome(); }
  function applyPrefs() { ctx.pages.taxi && ctx.pages.taxi.map.setOptions({ neon: prefs.neon, feet: prefs.feet }); dimmer.style.opacity = String(prefs.dim || 0); if (surfaceData && ctx.pages.taxi.map.airport && ctx.named !== prefs.realNames) { ctx.pages.taxi.opened(assembleAirport(surfaceData, prefs.realNames)); } ctx.named = prefs.realNames; }
  function notify(page, title, text) {
    if (page === current) return;
    const b = h("div", { class: "banner", onclick: () => { if (b.parentNode) b.parentNode.removeChild(b); open(page); } }, drawing(appOf(page).icon(), "icon"), h("div", {}, h("b", {}, title), h("span", {}, text)));
    while (banners.children.length > 1) banners.removeChild(banners.firstChild);
    banners.appendChild(b); setTimeout(() => { if (b.parentNode) b.parentNode.removeChild(b); }, 7000);
  }
  let known = null;
  function announce(m) {
    const ids = new Set((m ? m.list : []).map(x => x.id));
    if (known && m) for (const x of m.list) if (!known.has(x.id) && x.unread && !x.mine && (x.type === "private" || x.type === "selcal" || (m.callsign && x.text.toUpperCase().indexOf(m.callsign.toUpperCase()) >= 0))) { notify("vpilot", `${x.from}${x.frequency ? `  ${x.frequency}` : ""}`, x.text.slice(0, 160)); break; }
    known = ids;
  }
  function drawBadge() { const m = state.messages, n = m && current !== "vpilot" ? m.list.filter(x => x.unread && !x.mine && (x.type === "private" || x.type === "selcal" || (m.callsign && x.text.toUpperCase().indexOf(m.callsign.toUpperCase()) >= 0))).length : 0; set(badge, n); show(badge, n > 0); }

  // ---------- home screen ----------
  const hm = s => { const m = Math.floor((((s || 0) % 86400) + 86400) % 86400 / 60); return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
  function skyFor(hours) { return hours < 5 || hours >= 19.5 ? "night" : hours < 7.5 ? "dawn" : hours < 17 ? "day" : "dusk"; }
  let sky = "", metarFor = "", metarAt = 0;
  function drawStatus() {
    const t = times(), now = new Date(), local = t.local === null ? now.getHours() * 3600 + now.getMinutes() * 60 : t.local, utc = t.zulu === null ? now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 : t.zulu;
    set(clock, hm(local)); set(zulu, `${hm(utc)}Z`); set(pc, link.open ? "PC linked" : "PC not linked"); pc.className = `pc ${link.open ? "good" : ""}`;
    const a = ctx.pages.taxi && ctx.pages.taxi.map; set(place, a && a.airport && a.near() ? a.airport.icao : "");
    const s = skyFor(local / 3600); if (s !== sky) { sky = s; root.firstChild.style.backgroundImage = `url(${base}/assets/sky-${s}.jpg)`; }
    return { local, utc };
  }
  /** Rebuilds a widget only when what it shows has changed. */
  const shown = new Map();
  function widget(node, values, build) { const key = JSON.stringify(values); if (shown.get(node) === key) return; shown.set(node, key); fill(node, build()); }
  function drawHome() {
    const { local, utc } = drawStatus(), d = state.live, f = state.flight, route = ctx.route(), next = nextFix(route, d), left = next ? ctx.distanceLeft(route, next) : null;
    const ends = route.length > 1 ? [route[0], route[route.length - 1]] : null, total = ends ? ctx.distanceLeft(route, { nm: 0, index: 0 }) : 0, part = left !== null && total ? Math.max(0, Math.min(1, 1 - left / total)) : 0;
    const percent = Math.round(part * 200) / 2, plan = f && !gameRoute ? f : null;
    const track = () => { const t = h("div", { class: "track" }, h("i", {}), h("em", {})); t.firstChild.style.width = t.lastChild.style.left = `${percent}%`; return t; };
    widget(wFlight, [ends && [ends[0].ident, ends[1].ident], plan && [plan.callsign, plan.aircraft], !!gameRoute, next && next.ident, left !== null && Math.round(left), percent], () => ends ? [h("div", { class: "row between" }, h("strong", {}, f && !gameRoute ? f.callsign || "Flight" : "Game flight plan"), h("span", {}, f && !gameRoute ? f.aircraft || "" : "")), h("div", { class: "leg small" }, h("b", {}, ends[0].ident), track(), h("b", {}, ends[1].ident)), h("div", { class: "row between" }, h("span", {}, next ? `Next ${next.ident}` : ""), h("span", {}, left !== null ? `${nf(left)} NM to go` : ""))] : [h("strong", {}, "No flight loaded"), h("p", {}, "Import your SimBrief plan, or use the plan in the game.")]);
    widget(wClock, [hm(utc), hm(local), link.open], () => [h("div", { class: "big" }, hm(utc)), h("span", {}, "UTC in the simulator"), h("strong", { class: "down" }, `${hm(local)} local`), h("span", { class: `pc ${link.open ? "good" : ""}` }, link.open ? "PC linked" : "PC not linked")]);
    const flown = d && [["Altitude", `${nf(d.altitudeFt)} ft`], ["Speed", `${nf(d.groundSpeedKt)} kt`], ["Heading", deg(d.headingMag)], ["Fuel", `${nf(d.fuelKg)} kg`]];
    widget(wPlane, [flown, d && d.callsign], () => d ? [h("strong", {}, d.callsign || "Aircraft"), h("div", { class: "pairs" }, ...flown.map(([k, v]) => h("span", {}, h("small", {}, k), h("b", {}, v))))] : [h("strong", {}, "Aircraft"), h("p", {}, "Load a flight to see it live.")]);
    const near = ctx.pages.taxi.map.airport && ctx.pages.taxi.map.near() ? ctx.pages.taxi.map.airport.icao : f ? f.origin.icao : "";
    if (near && (near !== metarFor || Date.now() - metarAt > 300000)) { metarFor = near; metarAt = Date.now(); simMetar(near).then(raw => { homeMetar = raw ? { icao: near, ...decodeMetar(raw) } : null; if (!current) drawHome(); }, () => {}); }
    const m = homeMetar, outside = !m && d ? [nf(d.oatC), deg(d.windDir), nf(d.windKt)] : null; widget(wWeather, [m, outside], () => m ? [h("div", { class: "row between" }, h("strong", {}, m.icao), m.category && h("span", { class: `chip ${m.category}` }, m.category)), h("div", { class: "big" }, m.temp === null ? "—" : `${m.temp}°`), h("span", {}, m.wind || ""), h("span", {}, m.qnh || "")] : [h("strong", {}, "Weather"), d && typeof d.oatC === "number" ? h("div", { class: "big" }, `${nf(d.oatC)}°`) : null, d && typeof d.windKt === "number" ? h("span", {}, `${deg(d.windDir)} at ${nf(d.windKt)} kt`) : h("p", {}, "Shown once a flight is loaded.")]);
  }

  // ---------- data ----------
  const touches = createTouchdownWatcher(t => { lastTouch = t; link.send({ t: "event", name: "touch", data: t }); });
  let lastTouch = null;
  const monitor = createFlightMonitor({ onLanding(x) {
    const near = lastTouch && Math.abs(lastTouch.time - x.time) < 60000 ? lastTouch : {};
    state.landings = [{ ...near, time: x.time, fpm: Math.abs(x.vs), score: x.score, label: x.label, bounces: x.bounces }, ...state.landings].slice(0, 30); store.set("landings", state.landings);
    notify("monitor", "Landing recorded", `${x.label}: ${Math.abs(x.vs)} feet a minute, ${x.score} out of 100.`); changed("landings");
  } });
  /** Opens the airport you are at, or are about to land at. */
  async function lookAround(now) {
    const map = ctx.pages.taxi.map; if (now - lookAt < 12000 || busy || !link.open || !fast || map.near()) return;
    if (!fast.onGround && (fast.altitudeAglFt || 0) > 6000) return;
    lookAt = now;
    try { const a = await link.ask("near", { lat: fast.latitude, lon: fast.longitude, withinKm: fast.onGround ? 7 : 25 }); if (a && (!map.airport || map.airport.icao !== a.icao)) await ctx.openAirport(a.icao); } catch (e) { /* again in a while */ }
  }
  /** Reads the aircraft and passes it on. Runs on a timer, so the link, the landing recorder and the runway
      warnings carry on while the tablet is put away and the game no longer draws it. */
  function sample() {
    const now = Date.now(), seen = visible && now - seenAt < 1500; fast = readFast();
    if (now - slowAt >= SLOW_MS) {
      slowAt = now; slow = fast ? readSlow() : {}; state.live = fast ? { ...slow, ...fast } : null; if (seen) drawStatus();
      monitor.sample(state.live && { ...state.live }, now); // a copy, because the live values are updated in place
      if (seen) { changed("live"); if (!current) drawHome(); }
      lookAround(now);
    } else if (state.live && fast) Object.assign(state.live, fast);
    if (!fast) state.live = null;
    const d = state.live, map = ctx.pages.taxi.map; map.setLive(d); touches.sample(d, map.airport ? map.airport.graph.runways : [], now);
    const moving = !!d && (!d.onGround || Math.abs(d.groundSpeedKt || 0) > .5);
    if (now - sentAt >= (!d ? 3000 : moving ? SEND_MS : SLOW_MS)) { sentAt = now; link.send(d ? { t: "live", d } : { t: "away" }); }
    if (d && now - trafficAt >= TRAFFIC_MS) { trafficAt = now; readTraffic(d).then(list => { state.traffic = list; map.setTraffic(list); link.send({ t: "traffic", list }); }, () => {}); }
    ctx.pages.taxi.tick(seen && current === "taxi", now, moving);
    // The touchdown itself lasts a fraction of a second.
    if (d && !d.onGround && d.altitudeAglFt !== null && d.altitudeAglFt < 200) landingUntil = now + 3000;
    return d && now < landingUntil ? LANDING_MS : SAMPLE_MS;
  }
  let faults = 0;
  (function run() { let wait = SAMPLE_MS; try { wait = sample(); faults = 0; } catch (e) { if (faults++ < 3) console.error("Flight EFB", e); } setTimeout(run, wait); })();
  /** Runs on every picture of the tablet while this app is open: only what moves, and no faster than it needs. */
  function frame() {
    const now = Date.now(); seenAt = now;
    if (now - fitAt >= FIT_MS) fit();
    const p = visible && current ? ctx.pages[current] : null;
    if (!p || !p.frame || now - drawnAt < 1000 / p.fps - 4) return;
    drawnAt = now; if (state.live) { fast = readFast(); if (fast) Object.assign(state.live, fast); } p.frame();
  }
  applyPrefs(); show(content, false); show(status, false); drawBadge();

  return {
    root, open, frame,
    setVisible(on) { visible = on; seenAt = on ? Date.now() : 0; if (current) { const p = ctx.pages[current]; if (on && p.open) p.open(); if (!on && p.close) p.close(); } if (on) { fit(); if (current) ctx.pages[current].update(); else drawHome(); } },
    fit, state, ctx
  };
  /** What the tablet's own bar at the top covers, in the same pixels as `width`. It lies over the app; the one
      at the bottom has its own room. */
  function barHeight() {
    const bar = document.querySelector(".status-bar > .efb-header"), size = bar ? bar.offsetHeight : 0; if (size) return size + 3;
    const style = window.getComputedStyle(root.parentNode), value = name => parseFloat(style.getPropertyValue(name)), panel = value("--panel-height"), basis = value("--base-height");
    return panel > 0 && basis > 0 ? Math.max(28, 28 * panel / basis) : 0;
  }
  /** Laid out at one size and scaled to the tablet, so it looks the same on every aircraft's screen. */
  function fit() {
    fitAt = Date.now();
    const box = root.parentNode; if (!box) return;
    const w = box.clientWidth, t = box.clientHeight, bar = w && t ? barHeight() : 0; if (!w || !t || (w === width && t === height && bar === top)) return;
    width = w; height = t; top = bar; const tall = t > w, scale = tall ? Math.min(w / TALL[0], t / TALL[1]) : Math.min(w / WIDE[0], t / WIDE[1]);
    root.style.width = `${w / scale}px`; root.style.height = `${t / scale}px`; root.style.transform = `scale(${scale})`; root.classList.toggle("tall", tall); setSharpness(scale);
    const inset = Math.ceil(bar / scale); status.style.height = `${inset + 44}px`; status.style.paddingTop = home.style.top = `${inset}px`; content.style.top = `${inset + 44}px`; banners.style.top = `${inset + 6}px`;
    if (current && ctx.pages[current].resize) ctx.pages[current].resize(); ctx.pages.taxi.map.redraw();
  }
}
