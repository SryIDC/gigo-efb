// Diversion: the nearest airports with enough runway, with their weather and the wind on the best runway.
import { $, h, nf, stat, empty, read, write, loadAirports } from "../ui.js";
import { flight, onFlight } from "../flight-state.js";
import { loadRunways, rankRunways } from "../runways.js";
import { distanceNm } from "../radar-data.js";
import { courseTo } from "../route.js";
import { decodeMetar, windText } from "../metar.js";

const KEY = "flightdeck.diversion.v1", options = { needFt: 6000, rangeNm: 200, ...read(KEY, {}) };
let api = null, go = () => {}, open = false, run = 0;
const reports = new Map(); // ICAO: { at, metar }

/** Large and medium airports in reach with a runway long enough, nearest first. */
export function candidates(data, from, needFt, rangeNm, limit = 8) {
  const out = [];
  for (const [icao, a] of Object.entries(data)) {
    if (a[3] === "S" || Math.abs(a[0] - from.lat) > rangeNm / 60 + .1) continue;
    if (!a[4].some(r => r[2] - Math.min(r[5], r[6]) >= needFt)) continue;
    const d = distanceNm([from.lat, from.lon], [a[0], a[1]]); if (d <= rangeNm) out.push({ icao, distanceNm: d, course: courseTo(from, { lat: a[0], lon: a[1] }), elevationFt: a[2], airport: a });
  }
  return out.sort((a, b) => a.distanceNm - b.distanceNm).slice(0, limit);
}
async function report(icao) {
  const held = reports.get(icao); if (held && Date.now() - held.at < 5 * 60000) return held.metar;
  const r = await api("weather", { icao }).catch(() => null), metar = r?.status === 200 ? r.body.metar : null; reports.set(icao, { at: Date.now(), metar }); return metar;
}
/** One airport. `raw` is its METAR, null when there is none, or undefined while it loads. */
function result(c, name, speed, raw) {
  const metar = raw ? decodeMetar(raw) : null, best = rankRunways(c.airport, raw, options.needFt)[0];
  return h("article", { className: "card span-6" }, h("div", { className: "row between" }, h("h2", {}, `${c.icao} · ${name || "Airport"}`), h("span", { className: `chip ${metar?.category || ""}` }, metar?.category || (raw === undefined ? "Loading…" : "No report"))),
    c.icao === flight.ofp?.alternate.icao && h("p", { className: "muted" }, "Your planned alternate."),
    h("div", { className: "stats" }, stat("Distance", `${nf(c.distanceNm)} NM`), stat("Course (true)", `${String(Math.round(c.course) % 360).padStart(3, "0")}°`), stat("Time", `${Math.max(1, Math.round(c.distanceNm / speed * 60))} min at ${nf(speed)} kt`), stat(raw ? "Best runway" : "Longest runway", `${best.ident} · ${nf(best.ldaFt * .3048)} m`), stat("Wind on it", best.wind ? windText(best.wind) : "—"), stat("Elevation", c.elevationFt === null ? "—" : `${nf(c.elevationFt)} ft`)),
    raw && h("div", { className: "raw" }, raw), h("div", { className: "row" }, h("button", { className: "btn small", onclick: () => go("weather", c.icao) }, "Weather"), h("button", { className: "btn small", onclick: () => go("taxi", c.icao) }, "Airport map")));
}
async function search() {
  const mine = ++run, box = $("divertBody"), state = $("divertState"), typed = $("divertFrom").value.trim().toUpperCase(), d = flight.aircraft;
  state.textContent = "Searching…"; state.className = "chip";
  try {
    const [data, names] = await Promise.all([loadRunways(), loadAirports()]);
    let from = null, label = "", around = typed;
    if (typed) { const a = data[typed] || names[typed]; if (!a) throw new Error(`${typed} is not a known airport.`); from = { lat: a[0], lon: a[1] }; label = typed; }
    else if (d) { from = { lat: d.latitude, lon: d.longitude }; label = "your position"; }
    else if (flight.ofp && data[flight.ofp.destination.icao]) { const a = data[flight.ofp.destination.icao]; from = { lat: a[0], lon: a[1] }; label = around = flight.ofp.destination.icao; }
    if (!from) { state.textContent = "No position"; box.replaceChildren(h("article", { className: "card" }, empty("Connect the simulator, import a plan, or enter an airport to search around."))); return; }
    const list = candidates(data, from, options.needFt, options.rangeNm).filter(c => c.icao !== around);
    if (mine !== run) return;
    const speed = d && !d.onGround && d.groundSpeedKt > 100 ? d.groundSpeedKt : 400;
    state.textContent = `${list.length} found near ${label}`; state.className = `chip${list.length ? " ok" : " warn"}`;
    if (!list.length) return void box.replaceChildren(h("article", { className: "card" }, empty("No airport with that much runway in range. Shorten the runway or widen the range.")));
    // The airports show at once. Each report is filled in when it arrives.
    const cards = list.map(c => result(c, names[c.icao]?.[2], speed)); box.replaceChildren(...cards);
    list.forEach(async (c, i) => { const raw = await report(c.icao); if (mine === run) cards[i].replaceWith(result(c, names[c.icao]?.[2], speed, raw)); });
  } catch (error) { if (mine === run) { state.textContent = "Not available"; state.className = "chip warn"; box.replaceChildren(h("article", { className: "card" }, empty(error.message))); } }
}
export function showDiversion(on) { open = on; if (on) search(); }
export function initDiversion(request, openAirport) {
  api = request; go = openAirport;
  $("divertForm").onsubmit = event => { event.preventDefault(); search(); };
  for (const [id, key] of [["divertNeed", "needFt"], ["divertRange", "rangeNm"]]) { $(id).value = String(options[key]); $(id).onchange = event => { options[key] = Number(event.target.value); write(KEY, options); search(); }; }
  onFlight(what => { if (what === "plan" && open) search(); });
}
