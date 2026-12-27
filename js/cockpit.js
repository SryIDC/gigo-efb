// The In-flight and Fuel & Load apps: flight instruments and the aircraft's weights, from live data.
import { $, h, nf, stat, empty, read, write, fill } from "./ui.js";
import { drawPfd, drawNd, fitCanvas } from "./instruments.js";
import { flight } from "./flight-state.js";
import { fuelCheck } from "./route.js";
import { needLive, onLiveData } from "./live.js";

const RANGES = [5, 10, 20, 40, 80, 160, 320], KEY = "flightdeck.nd.range.v1";
let data = null, shown = null, traffic = [], route = [], plan = null, open = false, frame = 0, range = RANGES.includes(read(KEY, 40)) ? read(KEY, 40) : 40, last = 0;
const turn = (a, b) => ((b - a + 540) % 360 + 360) % 360 - 180;
/** Values that move the picture glide to the newest sample, so it does not step. */
const SMOOTH = ["pitch", "bank", "indicatedAirspeedKt", "indicatedAltitudeFt", "verticalSpeedFpm", "latitude", "longitude", "groundSpeedKt"], ROUND = ["headingTrue", "headingMag", "trackTrue"];
function glide(part) {
  if (!data) { shown = null; return; }
  if (!shown || Math.abs(shown.latitude - data.latitude) > .05 || Math.abs(shown.longitude - data.longitude) > .05) { shown = { ...data }; return; }
  const next = { ...data };
  for (const k of SMOOTH) if (Number.isFinite(shown[k]) && Number.isFinite(data[k])) next[k] = shown[k] + (data[k] - shown[k]) * part;
  for (const k of ROUND) if (Number.isFinite(shown[k]) && Number.isFinite(data[k])) next[k] = shown[k] + turn(shown[k], data[k]) * part;
  shown = next;
}
function draw(now) {
  frame = 0; if (!open) return;
  glide(1 - Math.exp(-Math.min(200, now - last) / 90)); last = now;
  const a = fitCanvas($("pfd")), b = fitCanvas($("nd"));
  if (a) drawPfd(a.g, a.w, a.h, shown);
  if (b) drawNd(b.g, b.w, b.h, shown, { route, traffic, rangeNm: range });
  // Without the simulator nothing moves, so once is enough.
  if (data) frame = requestAnimationFrame(draw);
}
const redraw = () => { if (open && !frame) frame = requestAnimationFrame(draw); };
export function showCockpit(on) { open = on; needLive("cockpit", on); redraw(); }
export function setCockpitRoute(points, ofp) { route = points; plan = ofp; redraw(); renderLoad(); }
/** Called with the one-second samples. */
export function setCockpitAircraft(d) { const had = !!data; data = d ? { ...data, ...d } : null; if (!d) traffic = []; if (had !== !!d || !frame) redraw(); if (!$("page-aircraft").hidden) renderLoad(); trackFuel(d); }

let before = null, flow = null;
/** Fuel flow from the weight that has gone, so it is right for any aircraft. */
function trackFuel(d) {
  const kg = d?.fuelKg, now = Date.now(); if (!Number.isFinite(kg)) { before = flow = null; return; }
  if (!before || kg > before.kg + 1) before = { kg, at: now }; else if (now - before.at > 20000) { flow = (before.kg - kg) / ((now - before.at) / 3600000); before = { kg, at: now }; }
}
const kg = v => (Number.isFinite(v) ? `${nf(v)} kg` : "—");
function level(name, value, limit, colour) {
  const bar = h("i", {}); bar.style.width = `${limit ? Math.max(0, Math.min(1, value / limit)) * 100 : 0}%`; bar.style.background = colour;
  return h("div", { className: "level" }, h("div", { className: "row between" }, h("span", {}, name), h("b", {}, limit ? `${kg(value)} of ${kg(limit)}` : kg(value))), h("div", { className: "bar" }, bar));
}
/** In flight: fuel against the plan at this point of the route, and what will be left at the end. */
function fuelAhead(d) {
  const f = plan?.units === "lb" ? .45359237 : 1, r = !d.onGround && flight.along && fuelCheck(flight.route, flight.along.alongNm, d.fuelKg / f); if (!r) return null;
  const least = ((plan.fuel.Reserve || 0) + (plan.fuel.Alternate || 0)) * f, arrival = r.arrival * f, low = least > 0 && arrival < least;
  return h("div", {}, h("h3", {}, "Fuel against the plan"), h("div", { className: "stats" }, stat("Planned here", kg(r.planned * f)), stat("Difference", `${r.difference >= 0 ? "+" : "−"}${nf(Math.abs(r.difference * f))} kg`), stat(`Expected at ${plan.destination.icao}`, kg(arrival)), stat("Alternate and reserve", kg(least))),
    h("p", { className: low ? "warn-text" : "muted" }, low ? `You are expected to land with ${kg(least - arrival)} less than your alternate and reserve fuel.` : "The expected figure assumes the rest of the flight burns what the plan says."));
}
export function renderLoad() {
  const d = data, box = $("loadLive"); if (!box) return;
  if (!d || !Number.isFinite(d.weightKg)) return void box.replaceChildren(empty("Connect the simulator to see the fuel and weights of the aircraft you are flying."));
  const payload = [d.fuelKg, d.emptyKg].every(Number.isFinite) ? Math.max(0, d.weightKg - d.fuelKg - d.emptyKg) : null, planned = plan?.units === "lb" ? plan.fuel.Block * .45359237 : plan?.fuel.Block;
  fill(box, h("h2", {}, d.aircraftTitle || "Aircraft"), ...(Number.isFinite(d.fuelKg) ? [level("Fuel", d.fuelKg, d.fuelCapacityKg || planned, "var(--green)")] : []), level("Weight", d.weightKg, d.maxTakeoffKg, "var(--accent)"),
    h("div", { className: "stats" }, stat("Payload", kg(payload)), stat("Empty weight", kg(d.emptyKg)), stat("Maximum weight", kg(d.maxTakeoffKg)), stat("Centre of gravity", Number.isFinite(d.cgPercent) ? `${d.cgPercent.toFixed(1)}%` : "—"),
      stat("Fuel flow", flow > 1 ? `${nf(flow)} kg/h` : "—"), stat("Endurance", flow > 1 ? `${Math.floor(d.fuelKg / flow)} h ${String(Math.floor(d.fuelKg / flow % 1 * 60)).padStart(2, "0")} min` : "—")),
    fuelAhead(d),
    planned && d.onGround ? h("p", { className: Math.abs(d.fuelKg - planned) < planned * .03 ? "muted" : "muted warn-text" }, `Your plan calls for ${kg(planned)} of block fuel. On board now: ${kg(d.fuelKg)}.`) : null);
}
export function initCockpit() {
  onLiveData(update => { if (update.type === "traffic") traffic = update.traffic; else if (data) { Object.assign(data, update.position); redraw(); } });
  const zoom = step => { range = RANGES[Math.max(0, Math.min(RANGES.length - 1, RANGES.indexOf(range) + step))]; write(KEY, range); redraw(); };
  $("ndIn").onclick = () => zoom(-1); $("ndOut").onclick = () => zoom(1);
  new ResizeObserver(redraw).observe($("pfd").parentElement);
  renderLoad();
}
