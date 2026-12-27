// Debrief: records every flight by itself and shows how it went.
import { $, h, nf, stat, empty, toast, notify, read, write, loadAirports } from "../ui.js";
import { onFlight, flight } from "../flight-state.js";
import { createRecorder, toCsv, toKml } from "../recorder.js";
import { listFlights, loadTrack, saveFlight, deleteFlight, saveCurrent, loadCurrent } from "../flight-store.js";
import { loadRunways } from "../runways.js";
import { distanceNm } from "../radar-data.js";
import { lineChart } from "../charts.js";

const KEY = "flightdeck.recorder.v1", options = { on: true, ...read(KEY, {}) };
const time = s => (Number.isFinite(s) ? `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, "0")}m` : "—"), zulu = t => (t ? `${new Date(t).toISOString().slice(11, 16)}Z` : "—");
let recorder = null, open = false, landing = null, logged = () => {}, picked = null, shownAt = 0;

/** The airport at a position: the nearest within 5 NM. */
async function airportAt(at) {
  if (!at) return "";
  const [runways, names] = await Promise.all([loadRunways().catch(() => ({})), loadAirports().catch(() => ({}))]);
  for (const data of [runways, names]) { let best = "", d = 5; for (const [icao, a] of Object.entries(data)) if (Math.abs(a[0] - at[0]) < .1) { const x = distanceNm(at, [a[0], a[1]]); if (x < d) { d = x; best = icao; } } if (best) return best; }
  return "";
}
async function finished(f) {
  const [dep, arr] = await Promise.all([f.startedInAir ? "" : airportAt(f.from), airportAt(f.to)]), planned = flight.ofp;
  const done = { ...f, dep, arr, callsign: f.callsign || planned?.callsign || "", type: planned && planned.origin.icao === dep ? planned.aircraft : "", landing: landing && f.onAt && Math.abs(landing.time - f.onAt) < 90000 ? { vs: landing.vs, score: landing.score, label: landing.label, bounces: landing.bounces } : null };
  landing = null;
  try { await saveFlight(done); } catch (error) { toast(`The flight could not be saved: ${error.message}`); return; }
  if (f.airSec >= 120) logged(done);
  notify({ page: "debrief", title: "Flight recorded", text: `${dep || "Somewhere"} to ${arr || "somewhere"}, ${time(f.airSec)} in the air.`, tag: "debrief" });
  picked = done.id; if (open) render();
}
export function noteLanding(event) { landing = event; }
function status() {
  const f = recorder?.flight, chip = $("debriefState"); shownAt = Date.now();
  chip.textContent = !options.on ? "Off" : f ? (f.airborne ? "Recording · in the air" : "Recording · on the ground") : "Waiting for a flight"; chip.className = `chip${f ? " ok" : ""}`;
  $("debriefLive").replaceChildren(...(f ? [stat("Off blocks", zulu(f.outAt)), stat("Takeoff", zulu(f.offAt)), stat("Distance", `${nf(f.distanceNm)} NM`), stat("Block time", time((Date.now() - f.outAt) / 1000))] : []));
  $("debriefStop").hidden = !f?.offAt;
}
function save(name, type, text) { const url = URL.createObjectURL(new Blob([text], { type })), a = h("a", { href: url, download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }

async function detail(f) {
  const points = await loadTrack(f.id), start = f.outAt, x = p => (p[0] - start) / 60000, name = `${f.dep || "XXXX"}-${f.arr || "XXXX"}-${new Date(f.outAt).toISOString().slice(0, 10)}`, a = f.approach;
  const draw = (title, column, unit) => lineChart({ title, series: [{ name: title, points: points.filter(p => p[column] !== null).map(p => [x(p), p[column]]) }], xText: v => `${Math.round(v)} min`, yText: v => `${nf(v)} ${unit}` });
  const low = f.landingIndex != null ? points.slice(0, f.landingIndex).filter(p => p[4] !== null) : [], from = low.length ? low.findLastIndex(p => p[4] > 3000) + 1 : 0, end = low.at(-1)?.[0], last = low.slice(from);
  return [
    h("article", { className: "card" }, h("div", { className: "row between" }, h("h2", {}, `${f.dep || "—"} to ${f.arr || "—"}${f.callsign ? ` · ${f.callsign}` : ""}`), !f.complete && h("span", { className: "chip warn" }, "Ended early")),
      h("div", { className: "stats" }, stat("Off blocks", f.startedInAir ? "—" : zulu(f.outAt)), stat("Takeoff", f.startedInAir ? "—" : zulu(f.offAt)), stat("Landing", zulu(f.onAt)), stat("On blocks", f.complete ? zulu(f.inAt) : "—"), stat("Block time", time(f.blockSec)), stat("Air time", time(f.airSec)), stat("Distance flown", `${nf(f.distanceNm)} NM`), stat("Highest", `${nf(f.maxAltitudeFt)} ft`), stat("Fuel used", f.fuelUsedKg === null ? "—" : `${nf(f.fuelUsedKg)} kg`), stat("Landings", String(f.landings)), f.landing && stat("Touchdown", `${nf(Math.abs(f.landing.vs))} fpm · ${f.landing.label}`)),
      h("div", { className: "row" }, h("button", { className: "btn small", onclick: () => save(`${name}.kml`, "application/vnd.google-earth.kml+xml", toKml(points, name)) }, "Save for Google Earth"), h("button", { className: "btn small", onclick: () => save(`${name}.csv`, "text/csv", toCsv(points)) }, "Save as CSV"), h("button", { className: "btn small", onclick: async () => { if (!confirm("Delete this recorded flight?")) return; await deleteFlight(f.id); picked = null; render(); } }, "Delete"))),
    a ? h("article", { className: "card" }, h("div", { className: "row between" }, h("h2", {}, "Approach"), h("span", { className: `chip ${a.stable ? "ok" : "warn"}` }, a.stable ? "Stable" : "Not stable")),
      h("div", { className: "list" }, ...a.gates.map(g => h("div", { className: "item" }, h("span", {}, h("b", {}, `${nf(g.height)} ft above ground`), h("br"), h("small", { className: "muted" }, g.stable ? `${nf(g.ias)} kt, ${nf(g.vs)} fpm. Within limits from here down.` : `${g.reasons.join(". ")}.`)), h("span", { className: `chip ${g.stable ? "ok" : "warn"}` }, g.stable ? "Stable" : "Not stable")))),
      h("div", { className: "stats" }, stat("Average path", a.angle === null ? "—" : `${a.angle.toFixed(1)}°`), stat("Final speed", `${nf(a.finalSpeedKt)} kt`)),
      last.length > 5 && lineChart({ title: "Height above ground on the approach", reverse: true, series: [{ name: "Height", points: last.map(p => [(end - p[0]) / 1000, p[4]]) }], xText: v => `${Math.round(v)} s`, yText: v => `${nf(v)} ft` }),
      h("p", { className: "muted" }, "Checked against common stabilised-approach limits: no more than 1,000 fpm down, within 15 kt of the final speed, gear down, flaps set. Steep approaches will be flagged.")) : null,
    points.length > 5 ? h("article", { className: "card" }, draw("Altitude", 3, "ft"), draw("Ground speed", 6, "kt")) : null].filter(Boolean);
}
async function render() {
  status();
  let list = []; try { list = await listFlights(); } catch { $("debriefList").replaceChildren(empty("This browser does not allow storing flights.")); return; }
  const now = list.find(f => f.id === picked) || list[0]; picked = now?.id ?? null;
  $("debriefList").replaceChildren(...(list.length ? list.map(f => h("button", { type: "button", className: `item${f.id === picked ? " active" : ""}`, onclick: () => { picked = f.id; render(); } }, h("span", {}, h("b", {}, `${f.dep || "—"} → ${f.arr || "—"}`), h("br"), h("small", { className: "muted" }, `${new Date(f.outAt).toLocaleDateString(undefined, { dateStyle: "medium" })} · ${time(f.airSec)}`)), f.approach && h("span", { className: `chip ${f.approach.stable ? "ok" : "warn"}` }, f.approach.stable ? "Stable" : "Not stable"))) : [empty("Flights appear here by themselves once you have flown with the simulator connected.")]));
  const cards = now ? await detail(now) : []; if (now?.id === (picked ?? undefined) || !now) $("debriefDetail").replaceChildren(...cards);
}
export function showDebrief(on) { open = on; if (on) render(); }
export async function initDebrief(onLogged) {
  logged = onLogged; $("debriefOn").checked = options.on;
  $("debriefOn").onchange = event => { options.on = event.target.checked; write(KEY, options); status(); };
  $("debriefStop").onclick = () => { recorder.stop(); status(); };
  const keep = f => { saveCurrent(f).catch(() => {}); };
  recorder = createRecorder({ onFinish: finished, onSave: keep, resume: await loadCurrent().catch(() => null) });
  onFlight(what => { if (what !== "aircraft" || !options.on) return; recorder.sample(flight.aircraft); if (open && Date.now() - shownAt > 2000) status(); });
}
