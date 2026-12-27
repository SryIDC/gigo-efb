// Sun & Light: daylight along the flight, which side the sun is on, and glare on the landing runway.
import { $, h, stat, empty, loadAirports } from "../ui.js";
import { flight, onFlight, routeClock } from "../flight-state.js";
import { positionAt, plannedAt, courseTo, secondsLeft } from "../route.js";
import { sunPosition, sunTimes, light, glare } from "../sun.js";
import { loadRunways, runwayEnds } from "../runways.js";

const NAMES = { day: "Daylight", twilight: "Twilight", night: "Night" }, zulu = t => (t ? `${new Date(t).toISOString().slice(11, 16)}Z` : "—");
let open = false, run = 0, drawnAt = 0;
const local = (t, zone) => { try { return t ? new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone }) : ""; } catch { return ""; } };

function airportCard(title, icao, place, time, zone, runways) {
  const s = sunTimes(place.lat, place.lon, new Date(time)), sun = sunPosition(place.lat, place.lon, new Date(time)), now = light(place.lat, place.lon, new Date(time)), when = t => (t ? `${zulu(t)}${zone ? ` · ${local(t, zone)} local` : ""}` : "—");
  const dazzled = runways.map(r => ({ ...r, glare: glare(r.heading, sun) })).filter(r => r.glare.level !== "none");
  return h("article", { className: "card span-6" }, h("div", { className: "row between" }, h("h2", {}, `${title} · ${icao}`), h("span", { className: `chip ${now === "day" ? "ok" : ""}` }, `${NAMES[now]} at ${zulu(time)}`)),
    h("div", { className: "stats" }, stat("Sunrise", s.always ? (s.always === "day" ? "Sun stays up" : "Sun stays down") : when(s.sunrise)), stat("Sunset", s.always ? "—" : when(s.sunset)), stat("Sun height", `${sun.elevation.toFixed(1)}°`), stat("Sun direction (true)", `${String(Math.round(sun.azimuth) % 360).padStart(3, "0")}°`)),
    runways.length ? h("p", { className: dazzled.length ? "warn-text" : "muted" }, dazzled.length ? `Sun in your eyes on runway ${dazzled.map(r => `${r.ident} (${Math.abs(Math.round(r.glare.off))}° ${r.glare.off < 0 ? "left" : "right"}${r.glare.level === "strong" ? ", strong" : ""})`).join(", ")}.` : "No runway here points at a low sun then.") : null);
}
async function render() {
  const mine = ++run, box = $("sunBody"), { route, ofp } = flight, typed = $("sunAirport").value.trim().toUpperCase();
  const [data, names] = await Promise.all([loadRunways().catch(() => ({})), loadAirports().catch(() => ({}))]); if (mine !== run) return;
  const cards = [], ends = icao => runwayEnds(data[icao]);
  if (typed) { const a = names[typed]; cards.push(a ? airportCard("Now", typed, { lat: a[0], lon: a[1] }, Date.now(), a[3], ends(typed)) : h("article", { className: "card" }, empty(`${typed} is not a known airport.`))); }
  if (route) {
    const clock = routeClock(), begin = plannedAt(route, clock.atNm, "elapsedSec") ?? 0, total = secondsLeft(route, clock.atNm, flight.aircraft?.groundSpeedKt) ?? 0, parts = [], N = 120;
    let left = 0, right = 0;
    for (let i = 0; i <= N; i++) {
      const atNm = clock.atNm + (route.totalNm - clock.atNm) * i / N, p = positionAt(route, atNm), t = clock.time + ((plannedAt(route, atNm, "elapsedSec") ?? begin + total * i / N) - begin) * 1000, state = light(p.lat, p.lon, new Date(t), plannedAt(route, atNm, "altitudeFt") ?? 0);
      if (parts.at(-1)?.state === state) parts.at(-1).to = t; else { if (parts.length) parts.at(-1).to = t; parts.push({ state, from: t, to: t }); }
      if (state === "day" && i < N) { const next = positionAt(route, Math.min(route.totalNm, atNm + 5)), off = glare(courseTo(p, next), sunPosition(p.lat, p.lon, new Date(t))).off; if (off < 0) left++; else right++; }
    }
    const landing = clock.time + total * 1000, whole = Math.max(1, parts.at(-1).to - parts[0].from), strip = h("div", { className: "light-strip", role: "img", "aria-label": parts.map(p => `${NAMES[p.state]} from ${zulu(p.from)}`).join(", ") }, ...parts.map(p => { const s = h("span", { className: p.state, title: `${NAMES[p.state]} ${zulu(p.from)}–${zulu(p.to)}` }, (p.to - p.from) / whole > .14 ? NAMES[p.state] : ""); s.style.flexGrow = (p.to - p.from) / whole; return s; }));
    cards.push(h("article", { className: "card" }, h("div", { className: "row between" }, h("h2", {}, `${ofp.origin.icao} to ${ofp.destination.icao}`), h("span", { className: "muted" }, clock.live ? "From where you are now" : `Takeoff about ${zulu(clock.time)}`)), strip, h("div", { className: "row between muted" }, h("span", {}, zulu(parts[0].from)), h("span", {}, zulu(landing))),
      h("div", { className: "list" }, ...parts.map(p => h("div", { className: "item" }, h("span", {}, NAMES[p.state]), h("b", {}, `${zulu(p.from)} – ${zulu(p.to)}`)))), left + right ? h("p", { className: "muted" }, `The sun is mostly on the ${left > right ? "left" : "right"} side (${Math.round(Math.max(left, right) / (left + right) * 100)}% of the daylight part).`) : null));
    if (!clock.live) cards.push(airportCard("Departure", ofp.origin.icao, ofp.origin, clock.time, names[ofp.origin.icao]?.[3], ends(ofp.origin.icao)));
    cards.push(airportCard("Arrival", ofp.destination.icao, ofp.destination, landing, names[ofp.destination.icao]?.[3], ends(ofp.destination.icao)));
  }
  box.replaceChildren(...(cards.length ? cards : [h("article", { className: "card" }, empty("Import a SimBrief plan, or enter an airport."))])); drawnAt = Date.now();
}
export function showSun(on) { open = on; if (on) render(); }
export function initSun() {
  $("sunForm").onsubmit = event => { event.preventDefault(); render(); };
  onFlight(what => { if (open && (what === "plan" || Date.now() - drawnAt > 60000)) render(); });
}
