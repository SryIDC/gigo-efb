// ATC Ahead: the controllers you will meet, in order, with the time you reach each one.
import { $, h, nf, stat, empty, fill } from "../ui.js";
import { flight, onFlight, routeClock } from "../flight-state.js";
import { feed } from "../vatsim-feed.js";
import { loadZones } from "../atc-callouts.js";
import { forecast, coverage, arrivalFlow, bookedControllers } from "../atc-ahead.js";
import { secondsLeft } from "../route.js";

const zulu = t => `${new Date(t).toISOString().slice(11, 16)}Z`;
let open = false, timer = 0, run = 0, takeoff = null, at = 0;

const codes = icao => [icao, ...(/^K[A-Z]{3}$/.test(icao) ? [icao.slice(1)] : [])], belongs = (callsign, icao) => codes(icao).includes(String(callsign).split("_")[0]);
/** Everyone at an airport: online now, and booked around the time. */
function airportCard(title, icao, time, data, bookings) {
  const online = (data.controllers || []).filter(c => c.facility >= 2 && c.facility <= 5 && belongs(c.callsign, icao) && Number(c.frequency) < 137).sort((a, b) => a.facility - b.facility);
  const later = bookedControllers(bookings).filter(b => belongs(b.callsign, icao) && b.from <= time + 30 * 60000 && b.to > time - 10 * 60000 && !online.some(c => c.callsign === b.callsign));
  const atis = (data.atis || []).filter(a => belongs(a.callsign, icao));
  return h("article", { className: "card span-6" }, h("div", { className: "row between" }, h("h2", {}, `${title} · ${icao}`), h("span", { className: "muted" }, `about ${zulu(time)}`)),
    online.length || later.length ? h("div", { className: "list" }, ...online.map(c => h("div", { className: "item" }, h("span", {}, h("b", {}, c.callsign)), h("b", { className: "mono" }, c.frequency), h("span", { className: "chip ok" }, "Online"))),
      ...later.map(b => h("div", { className: "item" }, h("span", {}, h("b", {}, b.callsign)), h("span", { className: "muted" }, `${zulu(b.from)}–${zulu(b.to)}`), h("span", { className: "chip" }, "Booked")))) : empty("No local controllers online or booked. Use UNICOM 122.800 unless a centre covers it."),
    ...atis.map(a => h("details", {}, h("summary", {}, h("b", {}, `${a.callsign}${a.atis_code ? ` · information ${a.atis_code}` : ""}`), h("span", { className: "mono" }, a.frequency)), h("div", { className: "raw" }, (a.text_atis || []).join(" ") || "No text."))));
}
async function refresh(force = false) {
  const mine = ++run, box = $("atcAheadBody"), state = $("atcAheadState");
  if (!flight.route) { state.textContent = "No flight"; state.className = "chip"; box.replaceChildren(h("article", { className: "card" }, empty("Import a SimBrief plan to see the controllers along its route."))); return; }
  if (!box.childElementCount || force) state.textContent = "Loading…";
  const clock = routeClock(takeoff), { route, ofp } = flight;
  $("atcAheadTakeoff").value = new Date(clock.live ? clock.time : takeoff ?? clock.time).toISOString().slice(11, 16); $("atcAheadTakeoff").disabled = clock.live;
  try {
    const [zones, data, bookings] = await Promise.all([loadZones(), feed("data", force ? 5000 : 45000), feed("bookings", 10 * 60000).catch(() => null)]);
    const sections = await forecast({ route, zones, controllers: data.controllers || [], bookings: bookings || [], startNm: clock.atNm, startAt: clock.time });
    if (mine !== run) return;
    const landing = clock.time + (secondsLeft(route, clock.atNm, flight.aircraft?.groundSpeedKt) ?? 0) * 1000;
    const flow = arrivalFlow(data.pilots, ofp.destination.icao, [ofp.destination.lat, ofp.destination.lon], landing, { own: ofp.callsign });
    const soon = sections.find(s => s.callsign), change = clock.live ? sections[1] : null;
    state.textContent = `Updated ${zulu(Date.now())}`; state.className = "chip ok"; at = Date.now();
    fill(box,
      h("article", { className: "card" }, h("div", { className: "stats" }, stat("Flight time with ATC", `${Math.round(coverage(sections) * 100)}%`), stat(clock.live ? "Next change" : "First controller", clock.live ? (change ? `${change.name || "UNICOM"} · ${zulu(change.fromTime)}` : "None before landing") : soon ? soon.name : "None"), stat("Estimated landing", zulu(landing)), stat("Others landing within 30 min", String(flow.list.length)), stat("Ahead of you", String(flow.ahead))),
        !bookings && h("p", { className: "muted" }, "Bookings could not be loaded, so only controllers online now are shown.")),
      h("article", { className: "card" }, h("h2", {}, "Along the route"), h("ol", { className: "timeline" }, ...sections.map(s => h("li", { className: s.status },
        h("time", {}, zulu(s.fromTime)), h("div", {}, h("b", {}, s.name || "UNICOM"), h("small", { className: "muted" }, s.callsign ? `${s.callsign} · ${nf(Math.max(0, s.toNm - s.fromNm))} NM` : `122.800 · ${nf(s.toNm - s.fromNm)} NM with nobody online or booked`)),
        s.frequency ? h("b", { className: "mono" }, s.frequency) : null, h("span", { className: `chip${s.status === "online" ? " ok" : ""}` }, s.status === "online" ? (s.confirmed ? "Online, booked for then" : "Online now") : s.status === "booked" ? "Booked" : "No ATC")))),
        h("p", { className: "muted" }, "“Online now” controllers may have left by the time you arrive; “booked” ones may not turn up. Boundaries: VAT-Spy and SimAware projects.")),
      airportCard("Departure", ofp.origin.icao, clock.live ? Date.now() : clock.time, data, bookings), airportCard("Arrival", ofp.destination.icao, landing, data, bookings),
      flow.list.length ? h("article", { className: "card" }, h("h2", {}, `Arrivals at ${ofp.destination.icao} around yours`), h("div", { className: "table" }, h("table", {}, h("thead", {}, h("tr", {}, ["Callsign", "Type", "Distance NM", "Estimate"].map(t => h("th", {}, t)))), h("tbody", {}, flow.list.map(p => h("tr", {}, [p.callsign, p.aircraft, nf(p.remainingNm), zulu(p.eta)].map(v => h("td", {}, v)))))))) : null);
  } catch (error) { if (mine === run) { state.textContent = "Not available"; state.className = "chip warn"; box.replaceChildren(h("article", { className: "card" }, empty(`Could not work out the forecast: ${error.message}`))); } }
}
export function showAtcAhead(on) { open = on; clearInterval(timer); if (on) { if (Date.now() - at > 30000) refresh(); timer = setInterval(() => { if (!document.hidden) refresh(); }, 60000); } }
export function initAtcAhead() {
  $("atcAheadRefresh").onclick = () => refresh(true);
  $("atcAheadTakeoff").onchange = event => {
    const [hour, minute] = event.target.value.split(":").map(Number); if (!Number.isFinite(minute)) return;
    const d = new Date(); d.setUTCHours(hour, minute, 0, 0); if (d.getTime() < Date.now() - 3600000) d.setUTCDate(d.getUTCDate() + 1);
    takeoff = d.getTime(); refresh();
  };
  onFlight(what => { if (what === "plan") { takeoff = null; at = 0; $("atcAheadBody").replaceChildren(); if (open) refresh(); } });
}
