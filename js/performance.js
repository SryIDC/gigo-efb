// Takeoff and landing performance from SimBrief's runway analysis. No page code in here.
// SimBrief's figures hold for the conditions it planned with. Changed inputs are compared with
// those conditions, and a figure that no longer applies is withheld, never estimated.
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

/** The form values for one end of the flight ("takeoff" or "landing"), on the planned or another runway. */
export function planInputs(ofp, phase, ident) {
  const takeoff = phase === "takeoff", airport = takeoff ? ofp.origin : ofp.destination;
  const data = ofp.performance?.[phase], conditions = data?.conditions || {};
  const name = ident || conditions.runway || airport.runway, runway = findRunway(data?.runways || [], name);
  const raw = ofp.metar[takeoff ? "origin" : "destination"], report = decodeMetar(raw);
  const pressure = /^([\d.]+) (hPa|inHg)$/.exec(report.qnh || "");
  const calm = /\b00000(KT|MPS)\b/.test(raw);
  return {
    runway: runway?.ident || name || "",
    mass: conditions.weight ?? ofp.weights[takeoff ? "Takeoff" : "Landing"],
    lengthFt: runway ? (takeoff ? runway.toraFt : runway.ldaFt) ?? runway.lengthFt : null,
    elevationFt: runway?.elevationFt ?? airport.elevationFt,
    temperatureC: conditions.temperatureC ?? report.temp,
    qnh: hPa(conditions.altimeter) ?? (pressure ? hPa(Number(pressure[1])) : null),
    headwindKt: runway?.headwindKt ?? (calm ? 0 : runwayWind(raw, name)?.along ?? null),
    surface: /wet/i.test(conditions.surface || "") ? "wet" : !conditions.surface || /dry/i.test(conditions.surface) ? "dry" : "contaminated"
  };
}

/** Why the planned figures do not cover these inputs. Empty when they do. */
function differences(input, plan, unit, phase, tableMass) {
  const out = [], differs = (label, value, limit, bad, suffix) => {
    if (!known(value)) out.push(`Enter the ${label}.`);
    else if (known(limit) && bad(value, limit)) out.push(`The ${label} is ${value} ${suffix}; SimBrief planned ${limit} ${suffix}.`);
  };
  // Takeoff speeds change with mass in both directions. The landing table covers any lower mass.
  differs("mass", input.mass, phase === "takeoff" ? plan.mass : Math.max(tableMass ?? 0, plan.mass ?? 0) || null, (v, p) => (phase === "takeoff" ? Math.abs(v - p) > p * 0.01 : v > p), unit);
  differs("temperature", input.temperatureC, plan.temperatureC, (v, p) => v > p, "°C");
  differs("QNH", input.qnh, plan.qnh, (v, p) => v < p, "hPa");
  differs("headwind", input.headwindKt, plan.headwindKt, (v, p) => v < p, "kt");
  differs("elevation", input.elevationFt, plan.elevationFt, (v, p) => v > p + 100, "ft"); // runways at one airport differ a little
  return out;
}

const base = (input, plan) => ({ ...atmosphere(input.elevationFt, input.qnh, input.temperatureC), plan });

export function takeoffPerformance(ofp, input) {
  const plan = planInputs(ofp, "takeoff", input.runway), data = ofp.performance?.takeoff;
  const runway = findRunway(data?.runways || [], input.runway), out = { ...base(input, plan), runway, problems: [], figures: null };
  const limits = [runway?.maxWeight, ofp.limits.takeoff].filter(known);
  out.maxMass = limits.length ? Math.min(...limits) : null;
  out.massMargin = less(out.maxMass, input.mass);
  if (!runway) { out.problems.push(data ? "SimBrief has no takeoff data for this runway." : "This plan has no takeoff runway analysis."); return out; }
  out.problems = differences(input, plan, ofp.units, "takeoff");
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
  const out = { ...base(input, plan), runway, problems: [], figures: null };
  const limits = [runway?.[input.surface === "wet" ? "maxWeightWet" : "maxWeightDry"], ofp.limits.landing].filter(known);
  out.maxMass = limits.length ? Math.min(...limits) : null;
  out.massMargin = less(out.maxMass, input.mass);
  if (!data) { out.problems.push("This plan has no landing runway analysis."); return out; }
  if (!runway) { out.problems.push("SimBrief has no landing data for this runway."); return out; }
  if (!table || !known(table.factoredFt)) { out.problems.push(`SimBrief has no landing data for a ${input.surface} runway.`); return out; }
  // The landing table is for the planned runway, so its conditions are the ones to compare with.
  const planned = planInputs(ofp, "landing");
  out.problems = differences(input, planned, ofp.units, "landing", table.weight);
  if (!known(input.lengthFt)) out.problems.push("Enter the landing distance available.");
  if (out.problems.length) return out;
  const marginFt = less(input.lengthFt, table.factoredFt);
  out.figures = { ...table, marginFt };
  out.ok = marginFt >= 0 && !(known(out.massMargin) && out.massMargin < 0);
  return out;
}
