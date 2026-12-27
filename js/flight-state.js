// The flight as every app sees it: the plan, its route, the live aircraft and where it is along the route.
import { buildRoute, locate } from "./route.js";

export const flight = { ofp: null, route: null, aircraft: null, along: null };
const listeners = new Set();
const tell = what => { for (const f of listeners) f(what); };
/** Calls back with "plan" or "aircraft" after a change. */
export const onFlight = listener => { listeners.add(listener); };
const flying = d => d && !(Math.abs(d.latitude) < .01 && Math.abs(d.longitude) < .01);
function place() {
  const d = flight.aircraft, at = flying(d) && flight.route ? locate(flight.route, { lat: d.latitude, lon: d.longitude }, flight.along?.alongNm ?? null) : null;
  flight.along = at && at.offNm < 150 ? at : null; // further away it is another flight
}
export function setPlan(ofp) { if (ofp === flight.ofp) return; flight.ofp = ofp; flight.route = ofp ? buildRoute(ofp) : null; flight.along = null; place(); tell("plan"); }
export function setAircraft(d) { const had = flight.aircraft; flight.aircraft = flying(d) ? d : null; if (!had && !flight.aircraft) return; place(); tell("aircraft"); }

/** When the aircraft is, or will be, at the start of the rest of the route: { atNm, time }. */
export function routeClock(takeoff = null) {
  if (flight.along && !flight.aircraft.onGround) return { atNm: flight.along.alongNm, time: Date.now(), live: true };
  return { atNm: 0, time: takeoff ?? Math.max(Date.now(), flight.ofp?.takesOff?.getTime() ?? flight.ofp?.departs?.getTime() ?? 0), live: false };
}
