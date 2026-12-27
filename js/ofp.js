// Turns a SimBrief OFP (json=v2, or the older json=1 layout) into one flat shape.
import { findRunway } from "./performance.js";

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

const airport = a => ({ icao: text(a.icao_code || a.icao).toUpperCase(), name: text(a.name), runway: text(a.plan_rwy || a.runway), elevationFt: number(a.elevation), lat: number(a.pos_lat), lon: number(a.pos_long) });

/** SimBrief's runway analysis ("tlr"). Weights are in the plan's units, distances in feet. Empty values arrive as {} or []. */
function runwayAnalysis(tlr, origin, destination) {
  if (!tlr || typeof tlr !== "object") return null;
  const conditions = c => ({ runway: text(c.planned_runway), weight: number(c.planned_weight), windDirection: number(c.wind_direction), windSpeed: number(c.wind_speed), temperatureC: number(c.temperature), altimeter: number(c.altimeter), surface: text(c.surface_condition) });
  const runway = r => ({
    ident: text(r.identifier), lengthFt: number(r.length), toraFt: number(r.length_tora), todaFt: number(r.length_toda), asdaFt: number(r.length_asda), ldaFt: number(r.length_lda),
    elevationFt: number(r.elevation), courseTrue: number(r.true_course), headwindKt: number(r.headwind_component), crosswindKt: number(r.crosswind_component)
  });
  const landing = d => ({ weight: number(d.weight), flap: text(d.flap_setting), brakes: text(d.brake_setting), reversers: text(d.reverser_credit), vref: number(d.speeds_vref), actualFt: number(d.actual_distance), factoredFt: number(d.factored_distance) });
  const off = tlr.takeoff || {}, on = tlr.landing || {};
  const takeoff = {
    conditions: conditions(off.conditions || {}),
    runways: list(off.runway).map(r => ({
      ...runway(r), flap: text(r.flap_setting), thrust: text(r.thrust_setting), bleed: text(r.bleed_setting), antiIce: text(r.anti_ice_setting),
      flexC: number(r.flex_temperature), maxWeight: number(r.max_weight), v1: number(r.speeds_v1), vr: number(r.speeds_vr), v2: number(r.speeds_v2),
      otherSpeed: number(r.speeds_other), otherSpeedName: text(r.speeds_other_id), decideFt: number(r.distance_decide), rejectFt: number(r.distance_reject), continueFt: number(r.distance_continue)
    })).filter(r => r.ident)
  };
  const planned = findRunway(takeoff.runways, takeoff.conditions.runway || origin.runway);
  // The takeoff monitor reads the planned runway's speeds from here.
  Object.assign(takeoff, { v1: planned?.v1 ?? null, vr: planned?.vr ?? null, v2: planned?.v2 ?? null });
  const arrival = {
    conditions: conditions(on.conditions || {}), dry: landing(on.distance_dry || {}), wet: landing(on.distance_wet || {}),
    runways: list(on.runway).map(r => ({ ...runway(r), maxWeightDry: number(r.max_weight_dry), maxWeightWet: number(r.max_weight_wet) })).filter(r => r.ident)
  };
  arrival.conditions.runway ||= destination.runway;
  const result = { takeoff: takeoff.runways.length ? takeoff : null, landing: arrival.runways.length ? arrival : null };
  return result.takeoff || result.landing ? result : null;
}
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
    limits: { takeoff: number(weights.max_tow), landing: number(weights.max_ldw), zeroFuel: number(weights.max_zfw) },
    departs: toDate(times.sched_out || times.est_out),
    takesOff: toDate(times.est_off || times.sched_off),
    arrives: toDate(times.sched_in || times.est_in),
    enrouteSec: toSeconds(times.est_time_enroute),
    blockSec: toSeconds(times.est_block || times.sched_block),
    generated: toDate(params.time_generated),
    performance: runwayAnalysis(data.tlr || data.TLR, origin, destination),
    metar: { origin: text(data.origin.metar || weather.orig_metar), destination: text(data.destination.metar || weather.dest_metar) },
    fixes: fixes.map(f => ({
      ident: text(f.ident), airway: text(f.via_airway), altitudeFt: number(f.altitude_feet),
      distanceNm: number(f.distance), elapsedSec: toSeconds(f.time_total), fuelOnBoard: number(f.fuel_plan_onboard), stage: text(f.stage), windDir: number(f.wind_dir), windKt: number(f.wind_spd), groundSpeedKt: number(f.groundspeed),
      lat: number(f.pos_lat), lon: number(f.pos_long)
    }))
  };
}
