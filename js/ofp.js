// Turns a SimBrief OFP (json=v2, or the older json=1 layout) into one flat shape.
const first = v => (Array.isArray(v) ? v[0] : v) || {};
const list = v => (Array.isArray(v) ? v : v ? [v] : []);
const text = v => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const number = v => (text(v) !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** Accepts Unix seconds or an ISO 8601 string. */
export function toDate(v) {
  const s = text(v);
  if (!s) return null;
  const d = /^\d+$/.test(s) ? new Date(Number(s) * 1000) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
/** Accepts seconds or HH:MM[:SS], returns seconds. */
export function toSeconds(v) {
  const s = text(v);
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  return m ? +m[1] * 3600 + +m[2] * 60 + +(m[3] || 0) : null;
}

const airport = a => ({ icao: text(a.icao_code || a.icao).toUpperCase(), name: text(a.name), runway: text(a.plan_rwy || a.runway), lat: number(a.pos_lat), lon: number(a.pos_long) });

export function parseOfp(data) {
  if (!data?.origin || !data?.destination) throw new Error("This file is not a SimBrief flight plan.");
  const { general = {}, aircraft = {}, atc = {}, fuel = {}, weights = {}, times = {}, params = {}, weather = {} } = data;
  const origin = airport(data.origin), destination = airport(data.destination);
  const fixes = list(data.navlog?.fix ?? data.navlog);
  const alternate = airport(first(data.alternate ?? data.alternates));
  return {
    origin, destination, alternate,
    callsign: text(atc.callsign) || text(general.icao_airline) + text(general.flight_number),
    aircraft: text(aircraft.icaocode || aircraft.icao_code || aircraft.icaotype),
    registration: text(aircraft.reg),
    route: text(general.route),
    cruiseFt: number(general.initial_altitude),
    costIndex: text(general.costindex),
    distanceNm: number(general.route_distance) ?? number(general.air_distance),
    passengers: number(weights.pax_count ?? general.passengers),
    units: text(params.units).toLowerCase().startsWith("lb") ? "lb" : "kg",
    fuel: {
      "Block": number(fuel.plan_ramp), "Taxi": number(fuel.taxi), "Trip": number(fuel.enroute_burn),
      "Contingency": number(fuel.contingency), "Alternate": number(fuel.alternate_burn),
      "Reserve": number(fuel.reserve), "Extra": number(fuel.extra), "Takeoff": number(fuel.plan_takeoff), "Landing": number(fuel.plan_landing)
    },
    weights: {
      "Payload": number(weights.payload), "Zero fuel": number(weights.est_zfw),
      "Takeoff": number(weights.est_tow), "Landing": number(weights.est_ldw)
    },
    departs: toDate(times.sched_out || times.est_out),
    arrives: toDate(times.sched_in || times.est_in),
    enrouteSec: toSeconds(times.est_time_enroute),
    blockSec: toSeconds(times.est_block || times.sched_block),
    generated: toDate(params.time_generated),
    metar: { origin: text(data.origin.metar || weather.orig_metar), destination: text(data.destination.metar || weather.dest_metar) },
    fixes: fixes.map(f => ({
      ident: text(f.ident), airway: text(f.via_airway), altitudeFt: number(f.altitude_feet),
      distanceNm: number(f.distance), elapsedSec: toSeconds(f.time_total), fuelOnBoard: number(f.fuel_plan_onboard),
      lat: number(f.pos_lat), lon: number(f.pos_long)
    }))
  };
}
