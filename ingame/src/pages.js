// The apps of the in-game tablet. Each one builds its page once; update(key) runs when a value changes
// while it is open, frame() on every picture.
import { h, fill, set, show, nf, deg, drawing, textField } from "./dom.js";
import { drawPfd, drawNd, fitCanvas, nextFix } from "../../js/instruments.js";
import { decodeMetar } from "../../js/metar.js";
import { profiles, profileFor } from "../../js/checklists.js";
import { clearanceFromMessage, parseClearance } from "../../js/taxi-route.js";
import { createAirportMap } from "./airport-map.js";
import { createRouteMap } from "./route-map.js";
import { simMetar, simRoute, store } from "./game.js";

const button = (text, onclick, kind) => h("button", { class: `btn ${kind || ""}`, type: "button", onclick }, text);
const stat = name => { const value = h("b", {}, "—"), node = h("div", { class: "stat" }, h("small", {}, name), value); node.put = v => set(value, v); return node; };
const card = (title, ...body) => h("div", { class: "card" }, title && h("h2", {}, title), ...body);
const note = text => h("p", { class: "note" }, text);
const zulu = v => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? `${d.toISOString().slice(11, 16)}Z` : "—"; };
const span = s => (typeof s === "number" ? `${Math.floor(s / 3600)} h ${String(Math.round(s / 60) % 60).padStart(2, "0")} min` : "—");
const kg = v => (typeof v === "number" ? `${nf(v)} kg` : "—");
const mhz = v => (typeof v === "number" && v > 0 ? v.toFixed(3) : "—");
/** Runs a request and shows in `line` what happened. */
async function attempt(line, busy, work) { line.className = "note"; set(line, busy); try { set(line, (await work()) || ""); } catch (e) { line.className = "note bad"; set(line, e.message); } }

export function overview(ctx) {
  const hero = h("div", {}), line = note(""), times = h("div", { class: "stats" }), now = h("div", { class: "stats" });
  const live = ["Next waypoint", "Distance left", "Time left", "Fuel on board", "Wind", "Controller"].map(stat); fill(now, live);
  return {
    el: h("div", { class: "page" }, card(null, hero, times), card("Right now", now), h("div", { class: "row" }, button("Import from SimBrief", () => attempt(line, "Asking SimBrief…", async () => { await ctx.link.act("import"); return "The new plan appears here in a moment."; }), "main"), button("Use the game's flight plan", () => attempt(line, "Reading the game's planner…", ctx.useGameRoute)), line)),
    update(key) {
      const f = ctx.state.flight;
      if (key === "flight" || !key) {
        fill(hero, f ? h("div", { class: "leg" }, h("div", {}, h("b", {}, f.origin.icao), h("span", {}, f.origin.name || "")), h("div", { class: "leg-mid" }, h("strong", {}, f.callsign || ""), h("i", {}), h("span", {}, f.aircraft || "")), h("div", { class: "right" }, h("b", {}, f.destination.icao), h("span", {}, f.destination.name || "")))
          : [h("h2", {}, "No flight loaded"), note("Import your SimBrief plan, or use the plan that is loaded in the game.")]);
        const items = f ? [["Departs", zulu(f.departs)], ["Arrives", zulu(f.arrives)], ["Flight time", span(f.enrouteSec)], ["Cruise", f.cruiseFt ? `${nf(f.cruiseFt)} ft` : "—"], ["Block fuel", f.fuel && f.fuel.Block ? `${nf(f.fuel.Block)} ${f.units}` : "—"], ["Alternate", (f.alternate && f.alternate.icao) || "—"]] : [];
        fill(times, items.map(([k, v]) => { const s = stat(k); s.put(v); return s; }));
      }
      const d = ctx.state.live, route = ctx.route(), next = nextFix(route, d), left = d && next ? ctx.distanceLeft(route, next) : null, c = ctx.state.controller;
      live[0].put(next ? `${next.ident}, ${nf(next.nm, next.nm < 10 ? 1 : 0)} NM` : "—"); live[1].put(left !== null ? `${nf(left)} NM` : "—");
      live[2].put(left !== null && d.groundSpeedKt > 60 ? span(left / d.groundSpeedKt * 3600) : "—"); live[3].put(kg(d && d.fuelKg)); live[4].put(d && d.windKt !== null && d.windKt !== undefined ? `${deg(d.windDir)} ${nf(d.windKt)} kt` : "—"); live[5].put(c ? `${c.name} ${c.frequency}` : "None online");
    }
  };
}

export function flight(ctx) {
  const list = h("div", { class: "table" }), title = h("h2", {}, "Flight plan"), text = h("p", { class: "mono" });
  let rows = [], active = -1;
  return {
    el: h("div", { class: "page" }, card(null, title, text), h("div", { class: "card flush" }, h("div", { class: "tr head" }, ...["Waypoint", "Airway", "Altitude", "Leg", "Fuel left", "Time"].map(t => h("span", {}, t))), list)),
    update(key) {
      const f = ctx.state.flight, route = ctx.route();
      if (!key || key === "flight") {
        set(title, f ? `${f.callsign || "Flight"}  ${f.origin.icao} to ${f.destination.icao}` : "No flight plan"); set(text, f ? f.route || "" : "Import one in Briefing.");
        rows = route.map(p => h("div", { class: "tr" }, h("span", { class: "strong" }, p.ident || "—"), h("span", {}, p.airway || ""), h("span", {}, p.altitudeFt ? `${nf(p.altitudeFt)} ft` : ""), h("span", {}, p.distanceNm ? `${nf(p.distanceNm)} NM` : ""), h("span", {}, p.fuelOnBoard ? nf(p.fuelOnBoard) : ""), h("span", {}, p.elapsedSec ? span(p.elapsedSec) : "")));
        fill(list, rows.length ? rows : note("Waypoints appear here.")); active = -1;
      }
      const next = nextFix(route, ctx.state.live), i = next ? next.index : -1;
      if (i !== active) { if (rows[active]) rows[active].className = "tr"; if (rows[i]) { rows[i].className = "tr on"; list.scrollTop = Math.max(0, rows[i].offsetTop - 120); } active = i; }
    }
  };
}

export function taxi(ctx) {
  const canvas = h("canvas", {}), hud = {}, tile = (id, name) => { hud[id] = h("strong", {}, "—"); hud[`${id}Label`] = h("small", {}, name); hud[`${id}M`] = h("span", {}, ""); return (hud[`${id}Box`] = h("div", {}, hud[`${id}Label`], hud[id], hud[`${id}M`])); };
  const needle = h("i", {}), alert = h("div", { class: "alert" }), crossed = button("Cleared to cross", () => { plan.cross.push(crossing); send(); }, "main over"), status = note(""), chips = h("div", { class: "chips" }), keys = h("div", { class: "keys" }), side = h("div", { class: "side" }), title = h("h2", {}, "No airport open");
  const tiles = h("div", { class: "hud" }, tile("on", "On"), tile("next", "Next"), tile("stop", "Hold short"), tile("speed", "Ground speed"));
  hud.onBox.insertBefore(h("div", { class: "gauge" }, needle), hud.onM);
  let crossing = "", mode = "", plan = { tokens: [], hold: "", cross: [], from: "", to: "" };
  const map = createAirportMap(canvas, {
    onHud(x) {
      set(hud.on, x.on); set(hud.onM, x.side === null ? "—" : Math.abs(x.side) < .3 ? "On line" : `${Math.abs(x.side).toFixed(1)} m ${x.side > 0 ? "right" : "left"}`); needle.style.left = `${50 + Math.max(-1, Math.min(1, (x.side || 0) / 10)) * 46}%`;
      set(hud.next, x.next); set(hud.nextM, x.nextM); set(hud.stopLabel, x.stopLabel); set(hud.stop, x.stop); set(hud.stopM, x.stopM); hud.stopBox.className = x.urgent ? "urgent" : "";
      const d = ctx.state.live; set(hud.speed, d ? `${nf(d.groundSpeedKt)} kt` : "—"); set(hud.speedM, d ? deg(d.headingTrue) : "");
      show(alert, !!x.alert); if (x.alert) { set(alert, x.alert.text); alert.className = `alert ${x.alert.level}`; }
      crossing = x.crossing; show(crossed, !!crossing); if (crossing) set(crossed, `Cleared to cross ${crossing}`);
    },
    onAlert(a) { if (a.level === "warning") ctx.notify("taxi", "Runway warning", a.text); }
  });
  function explain() { set(status, map.error || (map.route ? `${map.distance(map.route.lengthM)}. Check it against the airport chart and ATC.` : plan.tokens.length && !map.airport ? "The route is drawn when the airport is open." : "Tap the taxiways in the order of your clearance.")); status.className = `note ${map.error ? "bad" : ""}`; }
  /** The desktop shows the same clearance, whichever side it was entered on. */
  function send(quiet) { map.setPlan(plan); chipsNow(); explain(); if (!quiet) ctx.link.act("clearance", plan).catch(() => {}); }
  function chipsNow() { fill(chips, [...(plan.from ? [`From ${plan.from}`] : []), ...plan.tokens, ...plan.cross.map(c => `Cross ${c}`), ...(plan.hold ? [`Hold ${plan.hold}`] : []), ...(plan.to ? [`Stand ${plan.to}`] : [])].map(t => h("span", { class: "chip" }, t))); }
  function tap(name, runway) { if (mode === "hold") { plan.hold = name; mode = ""; } else if (mode === "cross" && runway) { plan.cross.push(name); mode = ""; } else plan.tokens.push(name); send(); keysNow(); }
  function undo() { if (plan.to) plan.to = ""; else if (plan.hold) plan.hold = ""; else if (plan.cross.length) plan.cross.pop(); else plan.tokens.pop(); send(); }
  function keysNow() {
    const toggle = (name, text) => button(text, () => { mode = mode === name ? "" : name; keysNow(); }, mode === name ? "small on" : "small");
    fill(keys, [h("div", { class: "row tight" }, toggle("hold", "Hold short of"), toggle("cross", "Cross runway"), button("Undo", undo, "small"), button("Clear", () => { plan = { tokens: [], hold: "", cross: [], from: "", to: "" }; mode = ""; send(); keysNow(); }, "small")),
      h("div", { class: "keypad" }, ...map.names().map(n => button(n, () => tap(n, false), "key")), ...map.runways().map(n => button(n, () => tap(n, true), "key runway")))]);
  }
  const typed = textField({ placeholder: "Or type it: K A B, hold short 07", onenter: read }), icao = textField({ placeholder: "ICAO", maxLength: 4, onenter: () => ctx.openAirport(icao.value) });
  function read() { const c = parseClearance(typed.value); if (!c.tokens.length && !c.hold && !c.to) return; plan = c; typed.value = ""; send(); keysNow(); }
  fill(side, [h("div", { class: "row tight" }, icao, button("Open", () => ctx.openAirport(icao.value), "small")), title, h("h3", {}, "Taxi clearance"), chips, status, keys, h("div", { class: "row tight" }, typed, button("Draw", read, "small main"))]);
  const follow = button("Follow", () => map.follow(true), "small"), up = button("Nose up", () => { map.view.trackUp = !map.view.trackUp; set(up, map.view.trackUp ? "Nose up" : "North up"); map.follow(true); }, "small");
  show(crossed, false); show(alert, false); chipsNow(); explain(); keysNow();
  return {
    full: true, map, fps: 20, frame() { map.paint(); },
    el: h("div", { class: "split" }, side, h("div", { class: "stage" }, canvas, alert, crossed, tiles, h("div", { class: "tools" }, follow, up, button("+", () => map.zoom(1.4), "small sq"), button("−", () => map.zoom(1 / 1.4), "small sq")))),
    setPlan(next, quiet) { plan = { tokens: next.tokens || [], hold: next.hold || "", cross: next.cross || [], from: next.from || "", to: next.to || "" }; send(quiet); },
    opened(airport) { map.set(airport); set(title, airport ? `${airport.icao} ${airport.name || ""}` : "No airport open"); keysNow(); explain(); },
    say(text, bad) { set(title, text); title.className = bad ? "bad" : ""; },
    update(key) { if (key !== "live") map.redraw(); }, tick: map.tick
  };
}

export function radar(ctx) {
  const box = h("div", { class: "stage map" }), info = h("div", { class: "map-info" }), range = h("span", { class: "chip" });
  const map = createRouteMap(box), wx = button("Weather radar", () => { map.toggleWeather(); wx.className = `btn small ${map.weather ? "on" : ""}`; }, "small");
  const zoom = step => { map.zoom(step); set(range, `${map.range} NM`); };
  set(range, `${map.range} NM`);
  box.appendChild(info); box.appendChild(h("div", { class: "tools" }, range, button("Follow", () => map.follow(), "small"), wx, button("+", () => zoom(-1), "small sq"), button("−", () => zoom(1), "small sq")));
  return {
    full: true, fps: 15, el: box, open() { map.start(); map.awake(true); }, close() { map.awake(false); }, frame() { map.tick(); },
    update(key) {
      const d = ctx.state.live; map.set({ live: d, route: ctx.route(), traffic: ctx.state.traffic });
      if (key === "live" || !key) { const next = nextFix(ctx.route(), d); set(info, !d ? "Load a flight to see your aircraft." : `${nf(d.altitudeFt)} ft   ${nf(d.groundSpeedKt)} kt   ${deg(d.headingTrue)}${next ? `   ${next.ident} ${nf(next.nm, next.nm < 10 ? 1 : 0)} NM` : ""}   ${ctx.state.traffic.length} aircraft nearby`); }
    }
  };
}

export function weather(ctx) {
  const here = ["Wind", "Temperature", "Pressure", "Altimeter set to"].map(stat), list = h("div", {}), line = note(""), code = textField({ placeholder: "ICAO", maxLength: 4, onenter: () => look() });
  const reports = new Map(); let extra = "";
  function report(label, icao) {
    const r = reports.get(icao) || {}, block = (name, raw) => {
      if (!raw) return null;
      let m = null; try { m = decodeMetar(raw); } catch (e) { /* shown undecoded */ }
      return h("div", { class: "report" }, h("div", { class: "row between" }, h("h3", {}, name), m && m.category && h("span", { class: `chip ${m.category}` }, m.category)), m && h("p", {}, [m.wind, m.visibility, m.clouds.join(", "), m.temp === null ? "" : `${m.temp}°C`, m.qnh].filter(Boolean).join("   ")), h("p", { class: "mono" }, raw));
    };
    return card(`${label} ${icao}`, block("In the simulator", r.sim), block("Real world", r.real), r.taf && h("p", { class: "mono dim" }, r.taf), !r.sim && !r.real && note(r.error || "Loading…"));
  }
  function places() { const f = ctx.state.flight, out = f ? [["Departure", f.origin.icao], ["Arrival", f.destination.icao], ["Alternate", f.alternate && f.alternate.icao]].filter(p => p[1]) : []; if (extra) out.unshift(["Airport", extra]); return out; }
  const draw = () => fill(list, places().length ? places().map(p => report(p[0], p[1])) : note("Load a flight, or look up an airport."));
  async function load(icao, force) {
    const old = reports.get(icao); if (old && !force && Date.now() - old.at < 300000) return;
    const r = { at: Date.now() }; reports.set(icao, r);
    const [sim, real] = await Promise.all([simMetar(icao).catch(() => ""), ctx.link.ask("weather", { icao }).catch(e => ({ error: e.message }))]);
    r.sim = sim; r.real = real.metar; r.taf = real.taf; r.error = real.error || "No report from this airport."; draw();
  }
  function look() { const v = code.value.trim().toUpperCase(); if (!/^[A-Z0-9]{3,4}$/.test(v)) return set(line, "Enter an airport code."); set(line, ""); extra = v; code.value = ""; draw(); load(v, true); }
  const all = force => places().forEach(p => load(p[1], force));
  return {
    el: h("div", { class: "page" }, card("At your aircraft", h("div", { class: "stats" }, ...here)), h("div", { class: "row" }, code, button("Look up", look), button("Refresh", () => all(true)), line), list),
    open() { draw(); all(false); },
    update(key) {
      if (key === "flight") { draw(); all(false); }
      const d = ctx.state.live || {}; here[0].put(typeof d.windKt === "number" ? `${deg(d.windDir)} at ${nf(d.windKt)} kt` : "—"); here[1].put(typeof d.oatC === "number" ? `${nf(d.oatC)}°C` : "—"); here[2].put(d.seaLevelHpa ? `${nf(d.seaLevelHpa)} hPa` : "—"); here[3].put(d.qnhHpa ? `${nf(d.qnhHpa)} hPa` : "—");
    }
  };
}

/** Enough to pick a checklist when no flight says what the aircraft is. */
function typeFromTitle(title) { const t = String(title || "").toUpperCase(); const m = t.match(/A3[1-8]\d/) || t.match(/7[1-8]7/) || t.match(/\b(ATR|DASH|Q400|CRJ|E1[79]\d|CESSNA|C1\d\d|DA40|DA62|SR22|PIPER)\b/); if (!m) return ""; const v = m[0]; return /^7/.test(v) ? { 737: "B738", 747: "B748", 757: "B752", 767: "B763", 777: "B77W", 787: "B789" }[v] || "" : /^A3/.test(v) ? { A330: "A333", A340: "A343", A350: "A359", A380: "A388" }[v] || v : { ATR: "AT76", DASH: "DH8D", Q400: "DH8D", CRJ: "CRJ7", CESSNA: "C172", PIPER: "PA28", DA62: "DA42" }[v] || v; }
export function checklists(ctx) {
  const tabs = h("div", { class: "tabs" }), list = h("div", { class: "card flush" }), title = h("h2", {}), own = store.get("checks", {});
  let phase = 0, shown = "";
  function data() {
    if (ctx.state.checks) return ctx.state.checks;
    const profile = profileFor(typeFromTitle(ctx.state.live && ctx.state.live.aircraftTitle));
    return { label: profiles[profile].label, phases: profiles[profile].phases.map(p => ({ name: p.name, items: p.items.map(i => ({ key: `${profile}:${p.name}:${i[0]}`, text: i[0], response: i[1] })) })), done: own };
  }
  function draw() {
    const d = data(); phase = Math.min(phase, d.phases.length - 1); set(title, d.label);
    const count = p => p.items.filter(i => d.done[i.key]).length;
    fill(tabs, d.phases.map((p, i) => button(`${p.name}  ${count(p)}/${p.items.length}`, () => { phase = i; draw(); }, `tab ${i === phase ? "on" : ""} ${count(p) === p.items.length ? "done" : ""}`)));
    const p = d.phases[phase]; if (!p) return fill(list, note("This list is empty."));
    fill(list, p.items.map(i => h("div", { class: `check ${d.done[i.key] ? "done" : ""}`, onclick: () => tick(i.key, !d.done[i.key]) }, h("i", {}), h("span", {}, i.text), h("b", {}, i.response || ""))));
  }
  function tick(key, on) {
    const d = data(); if (on) d.done[key] = true; else delete d.done[key];
    if (ctx.state.checks) ctx.link.act("check", { key, on }).catch(() => {}); else store.set("checks", own);
    const p = d.phases[phase]; draw();
    if (on && p.items.every(i => d.done[i.key]) && phase < d.phases.length - 1) setTimeout(() => { phase++; draw(); }, 450);
  }
  return { el: h("div", { class: "page" }, title, tabs, list), open: draw, update(key) { const t = data().label; if (key === "checks" || t !== shown) { shown = t; draw(); } } };
}

export function vpilot(ctx) {
  const list = h("div", {}), line = note(""), to = textField({ placeholder: "Callsign, or empty for radio", maxLength: 20 }), text = textField({ placeholder: "Message", maxLength: 400, onenter: send });
  async function send() { if (!text.value.trim()) return; const who = to.value.trim(); await attempt(line, "Sending…", async () => { const r = await ctx.link.ask("send", { type: who ? "private" : "radio", to: who, text: text.value }); if (r.error) throw new Error(`Not sent. ${r.error}`); text.value = ""; return "Sent."; }); }
  return {
    el: h("div", { class: "page" }, h("div", { class: "row compose" }, to, text, button("Send", send, "main")), line, list),
    open() { ctx.link.act("markRead").catch(() => {}); },
    update(key) {
      if (key && key !== "messages") return;
      const m = ctx.state.messages, items = m ? m.list : [];
      if (!m || !m.online) set(line, "vPilot is not connected to VATSIM. Start the vPilot link in Flight EFB on your PC."); else if (/^vPilot is not/.test(line.textContent)) set(line, "");
      fill(list, items.length ? items.filter(x => x.type !== "controller").map(x => {
        const c = !x.mine && clearanceFromMessage(x.text);
        return h("div", { class: `message ${x.unread ? "unread" : ""} ${x.mine ? "mine" : ""}` }, h("div", { class: "row between" }, h("b", {}, x.mine ? `You${x.to ? ` to ${x.to}` : ""}` : x.from), h("small", {}, [x.frequency, zulu(x.time)].filter(Boolean).join("   "))), h("p", {}, x.text),
          h("div", { class: "row tight" }, c && button("Draw taxi route", () => { ctx.open("taxi"); ctx.pages.taxi.setPlan(c); }, "small main"), !x.mine && button("Reply", () => { to.value = x.type === "private" ? x.from : ""; text.focus(); }, "small")));
      }) : note("Text messages from controllers appear here."));
    }
  };
}

export function intelligence(ctx) {
  const pfd = h("canvas", {}), nd = h("canvas", {}), RANGES = [10, 20, 40, 80, 160, 320]; let range = store.get("nd", 40);
  const cells = ["COM 1", "Standby", "Squawk", "N1", "Flaps", "Gear", "Height", "Load"].map(stat);
  let pictures = "";
  const zoom = step => { range = RANGES[Math.max(0, Math.min(5, RANGES.indexOf(range) + step))]; store.set("nd", range); };
  return {
    full: true, el: h("div", { class: "cockpit" }, h("div", { class: "screens" }, h("div", {}, pfd), h("div", {}, nd, h("div", { class: "tools" }, button("+", () => zoom(-1), "small sq"), button("−", () => zoom(1), "small sq")))), h("div", { class: "stats" }, ...cells)),
    open() { pictures = ""; }, resize() { pictures = ""; }, fps: 30,
    frame() {
      const d = ctx.fast() || null, small = v => (typeof v === "number" ? Math.round(v * 10) : v);
      // Nothing to draw again while everything stands still, as it does at the gate.
      const key = [pfd.clientWidth, pfd.clientHeight, range, ctx.route().length, ctx.state.traffic.length && ctx.state.traffic.map(t => Math.round(t.latitude * 1e4 + t.longitude * 1e4 + t.altitudeFt)).join(), d && Math.round(d.latitude * 1e5), d && Math.round(d.longitude * 1e5), ...(d ? Object.keys(d).filter(k => k !== "latitude" && k !== "longitude" && k !== "n1").map(k => small(d[k])) : [])].join("|");
      if (key === pictures) return; pictures = key;
      const a = fitCanvas(pfd), b = fitCanvas(nd); if (a) drawPfd(a.g, a.w, a.h, d); if (b) drawNd(b.g, b.w, b.h, d, { route: ctx.route(), traffic: ctx.state.traffic, rangeNm: range });
    },
    update() { const d = ctx.state.live || {}; [mhz(d.com1), mhz(d.com1Standby), typeof d.squawk === "number" ? String(d.squawk).padStart(4, "0") : "—", d.n1 && d.n1.length ? d.n1.map(v => nf(v)).join("  ") : "—", nf(d.flaps), d.gear === null || d.gear === undefined ? "—" : d.gear > .5 ? "Down" : "Up", typeof d.altitudeAglFt === "number" ? `${nf(d.altitudeAglFt)} ft` : "—", typeof d.gForce === "number" ? `${d.gForce.toFixed(2)} G` : "—"].forEach((v, i) => cells[i].put(v)); }
  };
}

export function monitor(ctx) {
  const cells = ["Touchdown rate", "Peak load", "Runway", "Past the threshold", "Off the centreline", "Pitch", "Bank", "Crab angle", "Speed", "Wind"].map(stat), rows = h("div", { class: "card flush" }), title = h("h2", {}, "Last landing");
  const side = v => (typeof v === "number" ? Math.abs(v) < .5 ? "On it" : `${Math.abs(v).toFixed(1)} m ${v > 0 ? "right" : "left"}` : "—");
  return {
    el: h("div", { class: "page" }, card(null, title, h("div", { class: "stats" }, ...cells), note("Measured up to 50 times a second in the game. For simulation only.")), rows),
    update(key) {
      if (key && key !== "landings") return;
      const list = ctx.state.landings || [], x = list[0]; set(title, x ? `Last landing${x.score !== undefined ? `: ${x.label}, ${x.score} out of 100` : ""}` : "No landing recorded yet");
      const v = x || {}; [v.fpm ? `${nf(v.fpm)} ft/min` : "—", v.peakG ? `${v.peakG.toFixed(2)} G` : "—", v.runway || "—", typeof v.pastThresholdM === "number" ? `${nf(v.pastThresholdM)} m` : "—", side(v.offCentreM), typeof v.pitch === "number" ? `${v.pitch.toFixed(1)}° up` : "—", typeof v.bank === "number" ? `${Math.abs(v.bank).toFixed(1)}°` : "—", typeof v.crab === "number" ? `${Math.abs(v.crab).toFixed(1)}°` : "—", v.ias ? `${nf(v.ias)} kt` : "—", v.windKt ? `${deg(v.windDir)} ${nf(v.windKt)} kt` : "—"].forEach((t, i) => cells[i].put(t));
      fill(rows, list.slice(1, 12).map(y => h("div", { class: "tr" }, h("span", { class: "strong" }, y.runway || "—"), h("span", {}, `${nf(y.fpm)} ft/min`), h("span", {}, y.peakG ? `${y.peakG.toFixed(2)} G` : ""), h("span", {}, side(y.offCentreM)), h("span", {}, new Date(y.time).toISOString().slice(0, 10)))));
      show(rows, list.length > 1);
    }
  };
}

export function aircraft(ctx) {
  const bar = (name, colour) => { const fillBar = h("i", {}), value = h("b", {}, "—"), node = h("div", { class: "level" }, h("div", { class: "row between" }, h("span", {}, name), value), h("div", { class: "bar" }, fillBar)); fillBar.style.background = colour; node.put = (part, text) => { fillBar.style.width = `${Math.max(0, Math.min(1, part || 0)) * 100}%`; set(value, text); }; return node; };
  const fuel = bar("Fuel", "#4fdc8a"), weight = bar("Weight", "#3b93ff"), cells = ["Fuel on board", "Fuel flow", "Endurance", "Payload", "Empty weight", "Maximum weight", "Centre of gravity", "Planned block fuel"].map(stat), name = h("h2", {});
  let before = null, flow = null;
  return {
    el: h("div", { class: "page" }, card(null, name, fuel, weight), card(null, h("div", { class: "stats" }, ...cells))),
    update() {
      const d = ctx.state.live || {}, f = ctx.state.flight; set(name, d.aircraftTitle || "No aircraft loaded");
      // From the weight that has gone, so it is right for any aircraft.
      if (typeof d.fuelKg === "number") { const now = Date.now(); if (!before || d.fuelKg > before.kg + 1) before = { kg: d.fuelKg, at: now }; else if (now - before.at > 20000) { flow = (before.kg - d.fuelKg) / ((now - before.at) / 3600000); before = { kg: d.fuelKg, at: now }; } }
      fuel.put(d.fuelKg / d.fuelCapacityKg, d.fuelCapacityKg ? `${nf(d.fuelKg / d.fuelCapacityKg * 100)}% of ${kg(d.fuelCapacityKg)}` : kg(d.fuelKg)); weight.put(d.weightKg / d.maxTakeoffKg, d.maxTakeoffKg ? `${kg(d.weightKg)} of ${kg(d.maxTakeoffKg)}` : kg(d.weightKg));
      const payload = [d.weightKg, d.fuelKg, d.emptyKg].every(v => typeof v === "number") ? Math.max(0, d.weightKg - d.fuelKg - d.emptyKg) : null;
      [kg(d.fuelKg), flow > 1 ? `${nf(flow)} kg/h` : "—", flow > 1 ? span(d.fuelKg / flow * 3600) : "—", kg(payload), kg(d.emptyKg), kg(d.maxTakeoffKg), typeof d.cgPercent === "number" ? `${d.cgPercent.toFixed(1)}%` : "—", f && f.fuel && f.fuel.Block ? `${nf(f.fuel.Block)} ${f.units}` : "—"].forEach((v, i) => cells[i].put(v));
    }
  };
}

export function radio() {
  const canvas = h("canvas", {}), COLOURS = ["#ffffff", "#4be3ff", "#ffd23c", "#ff6b61"]; let colour = COLOURS[0], strokes = store.get("pad", []), line = null;
  function draw() { const fit = fitCanvas(canvas); if (!fit) return; const { g, w, h: height } = fit; g.fillStyle = "#101418"; g.fillRect(0, 0, w, height); g.lineCap = g.lineJoin = "round"; for (const s of strokes) { g.strokeStyle = s.c; g.lineWidth = 3; g.beginPath(); for (let i = 0; i < s.p.length; i += 2) if (i) g.lineTo(s.p[i], s.p[i + 1]); else g.moveTo(s.p[0], s.p[1]); g.stroke(); } }
  const at = e => { const r = canvas.getBoundingClientRect(), k = canvas.clientWidth / (r.width || 1); return [Math.round((e.clientX - r.left) * k), Math.round((e.clientY - r.top) * k)]; };
  canvas.addEventListener("mousedown", e => { line = { c: colour, p: at(e) }; line.p.push(line.p[0], line.p[1]); strokes.push(line); draw(); });
  canvas.addEventListener("mousemove", e => { if (!line) return; const p = at(e), q = line.p; if (Math.hypot(p[0] - q[q.length - 2], p[1] - q[q.length - 1]) < 2) return; q.push(p[0], p[1]); draw(); });
  window.addEventListener("mouseup", () => { if (!line) return; line = null; strokes = strokes.slice(-400); store.set("pad", strokes); });
  const inks = COLOURS.map(c => { const b = button("", () => { colour = c; inks.forEach((x, i) => { x.className = `btn ink ${COLOURS[i] === c ? "on" : ""}`; }); }, `ink ${c === colour ? "on" : ""}`); b.style.background = c; return b; });
  return { full: true, el: h("div", { class: "pad" }, h("div", { class: "row" }, ...inks, button("Undo", () => { strokes.pop(); store.set("pad", strokes); draw(); }), button("Clear", () => { strokes = []; store.set("pad", strokes); draw(); })), canvas), open() { setTimeout(draw, 30); }, resize: draw, update() {} };
}

export function events(ctx) {
  const list = h("div", {}), line = note("");
  const load = () => attempt(line, "Loading events…", async () => { const all = await ctx.link.ask("events"); fill(list, all.map(e => card(e.name, h("p", { class: "accent" }, `${new Date(e.start_time).toUTCString().slice(0, 22)}Z`), h("p", {}, (e.airports || []).map(a => a.icao).join(", ")), h("p", { class: "clamp" }, e.short_description || "")))); return all.length ? "" : "No events right now."; });
  return { el: h("div", { class: "page" }, line, list), open() { if (!list.firstChild) load(); }, update() {} };
}

export function settings(ctx) {
  const line = h("b", {}), more = note(""), row = (name, node) => h("div", { class: "setting" }, h("span", {}, name), node), pick = (key, options) => { const box = h("div", { class: "segments" }), draw = () => fill(box, options.map(([v, t]) => button(t, () => { ctx.setPref(key, v); draw(); }, `seg ${ctx.prefs()[key] === v ? "on" : ""}`))); box.draw = draw; return box; };
  const picks = [pick("neon", [["cyan", "Cyan"], ["green", "Green"], ["orange", "Orange"], ["violet", "Violet"]]), pick("feet", [[false, "Metres"], [true, "Feet"]]), pick("realNames", [[true, "Real world"], [false, "Scenery"]]), pick("dim", [[0, "Bright"], [.35, "Dim"], [.6, "Night"]])];
  return {
    el: h("div", { class: "page" }, card("Link to your PC", line, more), h("div", { class: "card flush" }, row("Taxi route colour", picks[0]), row("Distances", picks[1]), row("Taxiway names", picks[2]), row("Brightness", picks[3])), note(`Flight EFB ${ctx.version}. Flight simulation use only.`)),
    open() { picks.forEach(p => p.draw()); }, update() { const on = ctx.link.open; set(line, on ? "Connected" : "Not connected"); line.className = on ? "good" : "warn"; set(more, on ? "Your flight, clearance, checklists and messages are the same on both." : "Start Flight EFB on this PC. Instruments, the moving map, fuel, landings and the game's weather work without it."); }
  };
}
export { drawing };
