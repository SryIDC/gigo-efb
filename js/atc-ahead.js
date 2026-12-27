// Who will control the flight, place by place along the route: controllers online now, and VATSIM
// bookings for the time the aircraft gets there. Also how busy the arrival will be. No page code in here.
import { positionAt, plannedAt } from "./route.js";
import { progress } from "./radar-data.js";

const FACILITY = { FSS: 1, DEL: 2, GND: 3, TWR: 4, APP: 5, DEP: 5, CTR: 6 };
const utc = text => Date.parse(`${String(text).replace(" ", "T")}Z`);
/** Bookings as controllers without a frequency. */
export function bookedControllers(bookings) {
  return (Array.isArray(bookings) ? bookings : []).map(b => ({ callsign: String(b.callsign || "").toUpperCase(), facility: FACILITY[String(b.callsign || "").toUpperCase().split("_").at(-1)], frequency: "", booked: true, from: utc(b.start), to: utc(b.end) }))
    .filter(b => b.facility && Number.isFinite(b.from) && Number.isFinite(b.to));
}

/**
 * Sections of the route with the controller expected there. `startNm` is where the aircraft is and
 * `startAt` when it is (or will be) there. Someone online now is only shown as "online"; whether
 * they stay is unknown unless a booking says so.
 */
export async function forecast({ route, zones, controllers = [], bookings = [], startNm = 0, startAt = Date.now(), stepNm = 12 }) {
  const booked = bookedControllers(bookings), begin = plannedAt(route, startNm, "elapsedSec") ?? startNm / 440 * 3600, sections = [];
  const count = Math.max(2, Math.min(160, Math.ceil((route.totalNm - startNm) / stepNm) + 1));
  for (let i = 0; i < count; i++) {
    const atNm = startNm + (route.totalNm - startNm) * i / (count - 1), place = positionAt(route, atNm);
    const time = startAt + ((plannedAt(route, atNm, "elapsedSec") ?? atNm / 440 * 3600) - begin) * 1000, altitudeFt = plannedAt(route, atNm, "altitudeFt") ?? 30000;
    const near = Math.min(atNm, route.totalNm - atNm) < 6;
    const d = { at: [place.lon, place.lat], altitudeFt, altitudeAglFt: near ? 1500 : altitudeFt, onGround: false, verticalSpeedFpm: atNm < route.totalNm * .2 ? 1000 : 0 };
    const now = await zones.at(d, controllers), later = await zones.at(d, booked.filter(b => b.from <= time && b.to > time));
    // The most local position wins, and at the same level someone online beats a booking.
    const all = [...now.map(c => ({ ...c, status: "online" })), ...later.filter(l => !now.some(n => n.callsign === l.callsign)).map(c => ({ ...c, status: "booked" }))];
    const rank = c => ({ 4: 0, 5: 1, 6: 2, 1: 3 })[c.facility] ?? 4, first = all.sort((a, b) => rank(a) - rank(b) || (a.status === "online" ? 0 : 1) - (b.status === "online" ? 0 : 1))[0] || null;
    const last = sections.at(-1);
    if (last && last.callsign === (first?.callsign ?? null)) { last.toNm = atNm; last.toTime = time; if (later.some(l => l.callsign === last.callsign)) last.confirmed = true; continue; }
    if (last) { last.toNm = atNm; last.toTime = time; }
    sections.push({ callsign: first?.callsign ?? null, name: first?.name ?? null, frequency: first?.status === "online" ? first.frequency : null, status: first?.status ?? "none", confirmed: !!first && later.some(l => l.callsign === first.callsign), fromNm: atNm, toNm: atNm, fromTime: time, toTime: time });
  }
  return sections;
}
/** Share of the flight time from here with a controller. */
export function coverage(sections) {
  const total = sections.reduce((s, x) => s + x.toTime - x.fromTime, 0);
  return total ? sections.filter(x => x.callsign).reduce((s, x) => s + x.toTime - x.fromTime, 0) / total : 0;
}

/** Everyone else landing at an airport around `eta`, in order of estimated arrival. */
export function arrivalFlow(pilots, icao, field, eta, { own = "", windowMin = 30, now = new Date() } = {}) {
  const list = [];
  for (const p of pilots || []) {
    if (p.flight_plan?.arrival !== icao || !(p.groundspeed >= 80) || (own && p.callsign === own)) continue;
    const at = progress(p, field, field, now), minutes = at?.minutes; // straight line, so a little early
    if (Number.isFinite(minutes) && Math.abs(now.getTime() + minutes * 60000 - eta) <= windowMin * 60000) list.push({ callsign: p.callsign, aircraft: p.flight_plan.aircraft_short || "", remainingNm: at.remaining, eta: now.getTime() + minutes * 60000 });
  }
  list.sort((a, b) => a.eta - b.eta);
  return { list, ahead: list.filter(x => x.eta <= eta).length };
}
