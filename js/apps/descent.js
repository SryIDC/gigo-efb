// Descent: top of descent, and whether the aircraft is on its path on the way down.
import { $, h, nf, stat, empty, notify, say, read, write } from "../ui.js";
import { flight, onFlight } from "../flight-state.js";
import { descentGuidance, topOfDescent, pathAltitude, fpmFor } from "../descent.js";
import { lineChart } from "../charts.js";

const KEY = "flightdeck.descent.v1", options = { angle: 3, aboveFt: 3000, targetNm: 10, alert: true, voice: false, ...read(KEY, {}) };
let open = false, drawnAt = 0, warned = "", stage = "";
const plan = () => ({ angle: options.angle, targetNm: options.targetNm, targetFt: (flight.ofp?.destination.elevationFt ?? 0) + options.aboveFt });
const height = d => d.indicatedAltitudeFt ?? d.altitudeFt;

function render() {
  const box = $("descentBody"), { route, ofp, aircraft: d, along } = flight;
  if (!route) return box.replaceChildren(h("article", { className: "card" }, empty("Import a SimBrief plan to work out the descent.")));
  const p = plan(), cruise = ofp.cruiseFt ?? 35000, live = d && along && !d.onGround, tod = topOfDescent(p, live ? Math.max(height(d), p.targetFt) : cruise);
  const planned = route.points.find(x => x.ident === "TOD"), plannedNm = planned ? route.totalNm - planned.atNm : null, span = Math.max(tod, plannedNm ?? 0) + 25;
  const guide = live ? descentGuidance(p, { altitudeFt: height(d), groundSpeedKt: d.groundSpeedKt, distanceNm: along.remainingNm }) : null, below = !!guide && height(d) <= p.targetFt + 200, before = guide && !below && guide.toTodNm > 0;
  const ladder = below ? [stat("Height", `${nf(height(d))} ft`), stat("Rate now", `${nf(d.verticalSpeedFpm)} fpm`)] : guide && !before ? [
    stat("Against the path", Math.abs(guide.aboveFt) < 100 ? "On it" : `${nf(Math.abs(guide.aboveFt))} ft ${guide.aboveFt > 0 ? "high" : "low"}`), stat("Rate to make the target", guide.requiredFpm ? `${nf(guide.requiredFpm)} fpm` : "—"), stat("Rate now", `${nf(d.verticalSpeedFpm)} fpm`)] : [
    stat("Top of descent", `${nf(tod)} NM out`), guide && stat("Distance to it", `${nf(guide.toTodNm)} NM`), guide && stat("Time to it", guide.minutesToTod === null ? "—" : `${Math.round(guide.minutesToTod)} min`)].filter(Boolean);
  const steps = []; for (let x = 0; x <= span; x += span / 90) steps.push([x, Math.min(before ? height(d) : cruise, pathAltitude(p, x))]);
  const profile = route.points.map(x => [route.totalNm - x.atNm, x.altitudeFt]).filter(x => x[0] <= span * 1.4 && Number.isFinite(x[1])).reverse();
  box.replaceChildren(
    h("article", { className: "card" }, h("div", { className: "row between" }, h("h2", {}, `Into ${ofp.destination.icao}`), h("span", { className: `chip${guide ? " ok" : ""}` }, guide ? (below ? "At or below the target" : before ? "Before top of descent" : "On the way down") : "Planning")),
      h("div", { className: "stats" }, ...ladder, !below && stat("Rate for the path", guide?.pathFpm ? `${nf(guide.pathFpm)} fpm` : `${nf(fpmFor(p.angle, 450))} fpm at 450 kt`), stat("Target", `${nf(p.targetFt)} ft at ${p.targetNm} NM`), stat("SimBrief’s top of descent", plannedNm === null ? "—" : `${nf(plannedNm)} NM out`), live && stat("Distance to go", `${nf(along.remainingNm)} NM`))),
    h("article", { className: "card" }, lineChart({ title: "Height against distance to go", reverse: true, series: [{ name: "Your path", points: steps }, { name: "SimBrief plan", plan: true, points: profile }], xText: v => `${Math.round(v)} NM`, yText: v => `${nf(v)} ft`, marker: live && along.remainingNm <= span ? { x: along.remainingNm, y: height(d), label: "You" } : null }),
      h("p", { className: "muted" }, "Distances follow the planned route. The path levels off for 5 NM at 10,000 ft to slow to 250 kt. Clearances and published restrictions come first.")));
  drawnAt = Date.now();
}
/** One warning about 10 NM before, and one at the point itself. */
function watch() {
  const { aircraft: d, along, ofp } = flight; if (!d || !along || d.onGround || !options.alert) return;
  if (height(d) < 12000 || d.verticalSpeedFpm > 500 || d.verticalSpeedFpm < -500) return; // still climbing, or already going down
  const g = descentGuidance(plan(), { altitudeFt: height(d), groundSpeedKt: d.groundSpeedKt, distanceNm: along.remainingNm }), next = g.toTodNm <= 0 ? "now" : g.toTodNm <= 10 ? "soon" : "";
  const id = `${ofp.origin.icao}${ofp.destination.icao}`; if (warned !== id) { warned = id; stage = ""; }
  if (!next || stage === "now" || stage === next) return;
  stage = next; const text = next === "now" ? "Top of descent" : `Top of descent in ${Math.round(g.toTodNm)} miles`;
  notify({ page: "descent", title: text, text: `Aim for ${nf(plan().targetFt)} ft, ${options.targetNm} NM before ${ofp.destination.icao}.`, tag: "tod" }); if (options.voice) say(`${text}.`);
}
export function showDescent(on) { open = on; if (on) render(); }
export function initDescent() {
  for (const [id, key] of [["descentAngle", "angle"], ["descentAbove", "aboveFt"], ["descentBefore", "targetNm"]]) {
    $(id).value = options[key];
    $(id).onchange = event => { const v = Number(event.target.value), min = Number(event.target.min), max = Number(event.target.max); options[key] = event.target.value !== "" && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : options[key]; event.target.value = options[key]; write(KEY, options); render(); };
  }
  for (const [id, key] of [["descentAlert", "alert"], ["descentVoice", "voice"]]) { $(id).checked = options[key]; $(id).onchange = event => { options[key] = event.target.checked; write(KEY, options); }; }
  onFlight(what => { if (what === "plan") stage = ""; else watch(); if (open && (what === "plan" || Date.now() - drawnAt > 2000)) render(); });
}
