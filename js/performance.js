// Takeoff and landing performance from SimBrief's runway analysis. No page code in here.
// SimBrief's figures hold for the conditions it planned with. Changed inputs are compared with
// those conditions. Another mass, surface or shorter runway withholds the figures; worse weather
// leaves them on show with a caution. Nothing is ever estimated.
import { runwayWind, decodeMetar } from "./metar.js";

const known = Number.isFinite;
const less = (a, b) => (known(a) && known(b) ? a - b : null);
const side = value => String(value ?? "").toUpperCase().replace(/^(RWY|RW)?\s*0*/, "");

/** Finds a runway by name. A name without its side matches only when there is no doubt. */
export function findRunway(runways, ident) {
  const want = side(ident);
  if (!want) return null;
  const exact = runways.find(r => side(r.ident) === want);
  if (exact || /[LCR]$/.test(want)) return exact || null;
  const near = runways.filter(r => side(r.ident).replace(/[LCR]$/, "") === want);
  return near.length === 1 ? near[0] : null;
}

/** Pressure altitude, density altitude and difference from the standard atmosphere. */
export function atmosphere(elevationFt, qnh, oatC) {
  if (!known(elevationFt) || !known(qnh) || qnh <= 0) return { pressureFt: null, densityFt: null, isaC: null };
  const pressureFt = elevationFt + 145366.45 * (1 - (qnh / 1013.25) ** 0.190284);
  if (!known(oatC)) return { pressureFt, densityFt: null, isaC: null };
  const isaC = oatC - (15 - 0.0019812 * pressureFt);
  return { pressureFt, densityFt: pressureFt + 118.8 * isaC, isaC };
}

const hPa = value => (!known(value) || value <= 0 ? null : Math.round(value < 100 ? value * 33.8639 : value));

const reportQnh = report => { const m = /^([\d.]+) (hPa|inHg)$/.exec(report.qnh || ""); return m ? hPa(Number(m[1])) : null; };

/**
 * Temperature, QNH and wind along and across a runway from a METAR. METAR winds are true, so the
 * runway's true course is used when known. Gusts count as tailwind and crosswind but never as
 * headwind, and a variable wind counts as all tailwind and all crosswind. The surface is set only
 * by reported precipitation: a dry report does not prove a dry runway.
 */
export function metarInputs(raw, ident, courseTrue = null) {
  const report = decodeMetar(raw), wind = /\b(\d{3}|VRB)P?(\d{2,3})(?:GP?(\d{2,3}))?(KT|MPS|KMH)\b/.exec(String(raw || "").toUpperCase());
  const number = /^(\d{1,2})[LRC]?$/.exec(side(ident)), course = courseTrue ?? (number ? number[1] * 10 : null);
  let headwindKt = null, crosswindKt = null;
  if (wind) {
    const factor = { KT: 1, MPS: 1.94384, KMH: 0.539957 }[wind[4]], steady = wind[2] * factor, gust = (wind[3] || wind[2]) * factor;
    if (gust === 0) headwindKt = crosswindKt = 0;
    else if (wind[1] === "VRB") { headwindKt = -Math.ceil(gust); crosswindKt = Math.ceil(gust); }
    else if (known(course)) {
      const angle = (wind[1] - course) * Math.PI / 180, along = Math.cos(angle);
      headwindKt = Math.round(along * (along < 0 ? gust : steady)) + 0; crosswindKt = Math.round(Math.abs(Math.sin(angle)) * gust);
    }
  }
  const falling = report.weather.filter(w => !w.startsWith("VC")).join(" ");
  const surface = /SN|SG|PL|GR|GS|IC|FZ(DZ|RA)/.test(falling) ? "contaminated" : /RA|DZ|UP/.test(falling) ? "wet" : null;
  return { temperatureC: report.temp, qnh: reportQnh(report), headwindKt, crosswindKt, surface };
}

/** The form values for one end of the flight ("takeoff" or "landing"), on the planned or another runway. */
export function planInputs(ofp, phase, ident) {
  const takeoff = phase === "takeoff", airport = takeoff ? ofp.origin : ofp.destination;
  const data = ofp.performance?.[phase], conditions = data?.conditions || {};
  const name = ident || conditions.runway || airport.runway, runway = findRunway(data?.runways || [], name);
  const raw = ofp.metar[takeoff ? "origin" : "destination"], report = decodeMetar(raw);
  const calm = /\b00000(KT|MPS)\b/.test(raw);
  return {
    runway: runway?.ident || name || "",
    mass: conditions.weight ?? ofp.weights[takeoff ? "Takeoff" : "Landing"],
    lengthFt: runway ? (takeoff ? runway.toraFt : runway.ldaFt) ?? runway.lengthFt : null,
    elevationFt: runway?.elevationFt ?? airport.elevationFt,
    temperatureC: conditions.temperatureC ?? report.temp,
    qnh: hPa(conditions.altimeter) ?? reportQnh(report),
    headwindKt: runway?.headwindKt ?? (calm ? 0 : runwayWind(raw, name)?.along ?? null),
    surface: /wet/i.test(conditions.surface || "") ? "wet" : !conditions.surface || /dry/i.test(conditions.surface) ? "dry" : "contaminated"
  };
}

/** Compares inputs with the plan. Problems mean its figures do not apply; cautions mean the weather is worse. */
function compare(input, plan, unit, phase, limits) {
  const problems = [], cautions = [], check = (list, label, value, limit, bad, suffix) => {
    if (!known(value)) problems.push(`Enter the ${label}.`);
    else if (known(limit) && bad(value, limit)) list.push(`The ${label} is ${value} ${suffix}; SimBrief's figures are for ${limit} ${suffix}.`);
  };
  // Takeoff speeds change with mass in both directions. The landing table covers any lower mass.
  check(problems, "mass", input.mass, limits.mass, (v, p) => (phase === "takeoff" ? Math.abs(v - p) > p * 0.01 : v > p), unit);
  check(problems, "elevation", input.elevationFt, plan.elevationFt, (v, p) => v > p + 100, "ft"); // runways at one airport differ a little
  check(cautions, "temperature", input.temperatureC, limits.temperatureC, (v, p) => v > p, "°C");
  check(cautions, "QNH", input.qnh, plan.qnh, (v, p) => v < p, "hPa");
  check(cautions, "headwind", input.headwindKt, plan.headwindKt, (v, p) => v < p, "kt");
  return { problems, cautions };
}

const base = (input, plan) => ({ ...atmosphere(input.elevationFt, input.qnh, input.temperatureC), plan, problems: [], cautions: [], figures: null });

export function takeoffPerformance(ofp, input) {
  const plan = planInputs(ofp, "takeoff", input.runway), data = ofp.performance?.takeoff;
  const runway = findRunway(data?.runways || [], input.runway), out = { ...base(input, plan), runway };
  const limits = [runway?.maxWeight, ofp.limits.takeoff].filter(known);
  out.maxMass = limits.length ? Math.min(...limits) : null;
  out.massMargin = less(out.maxMass, input.mass);
  if (!runway) { out.problems.push(data ? "SimBrief has no takeoff data for this runway." : "This plan has no takeoff runway analysis."); return out; }
  // A flex takeoff is worked out at the assumed temperature, so it covers any day up to that.
  Object.assign(out, compare(input, plan, ofp.units, "takeoff", { mass: plan.mass, temperatureC: Math.max(runway.flexC ?? -Infinity, plan.temperatureC ?? -Infinity) }));
  if (input.surface !== plan.surface) out.problems.push(`The runway is ${input.surface}; SimBrief planned ${plan.surface}.`);
  if (known(input.lengthFt) && known(plan.lengthFt) && input.lengthFt < plan.lengthFt - 5) out.problems.push("The runway is shorter than SimBrief planned.");
  if (out.problems.length) return out;
  const stopMarginFt = less(runway.asdaFt ?? runway.lengthFt, runway.rejectFt), goMarginFt = less(runway.todaFt ?? runway.lengthFt, runway.continueFt);
  out.figures = { ...runway, stopMarginFt, goMarginFt };
  // SimBrief leaves the speeds empty on a runway the aircraft cannot use.
  const speeds = [runway.v1, runway.vr, runway.v2].every(known);
  out.ok = speeds && ![stopMarginFt, goMarginFt, out.massMargin].some(m => known(m) && m < 0);
  if (!speeds) out.problems.push("SimBrief gives no takeoff speeds for this runway in these conditions.");
  return out;
}

export function landingPerformance(ofp, input) {
  const plan = planInputs(ofp, "landing", input.runway), data = ofp.performance?.landing;
  const runway = findRunway(data?.runways || [], input.runway), table = input.surface === "contaminated" ? null : data?.[input.surface];
  const out = { ...base(input, plan), runway };
  const limits = [runway?.[input.surface === "wet" ? "maxWeightWet" : "maxWeightDry"], ofp.limits.landing].filter(known);
  out.maxMass = limits.length ? Math.min(...limits) : null;
  out.massMargin = less(out.maxMass, input.mass);
  if (!data) { out.problems.push("This plan has no landing runway analysis."); return out; }
  if (!runway) { out.problems.push("SimBrief has no landing data for this runway."); return out; }
  if (!table || !known(table.factoredFt)) { out.problems.push(`SimBrief has no landing data for a ${input.surface} runway.`); return out; }
  // The landing table is for the planned runway, so its conditions are the ones to compare with.
  const planned = planInputs(ofp, "landing");
  Object.assign(out, compare(input, planned, ofp.units, "landing", { mass: Math.max(table.weight ?? 0, planned.mass ?? 0) || null, temperatureC: planned.temperatureC }));
  if (!known(input.lengthFt)) out.problems.push("Enter the landing distance available.");
  if (out.problems.length) return out;
  const marginFt = less(input.lengthFt, table.factoredFt);
  out.figures = { ...table, marginFt };
  out.ok = marginFt >= 0 && !(known(out.massMargin) && out.massMargin < 0);
  return out;
}
