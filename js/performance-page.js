// The Performance app: imports a SimBrief plan, fills in the takeoff and landing forms and shows the results.
import { $, h, nf, stat, toast } from "./ui.js";
import { planInputs, takeoffPerformance, landingPerformance } from "./performance.js";

const M_PER_FT = 0.3048, known = Number.isFinite;
const FIELDS = { Mass: "mass", Length: "lengthFt", Elevation: "elevationFt", Temperature: "temperatureC", Qnh: "qnh", Headwind: "headwindKt" };
const PHASES = { to: "takeoff", ld: "landing" };
let ofp = null, calculated = () => {};

const unit = (value, name) => (known(value) ? `${nf(value)} ${name}` : "—");
const distance = feet => (known(feet) ? `${nf(feet * M_PER_FT)} m / ${nf(feet)} ft` : "—");
const signed = (value, name) => (known(value) ? `${value > 0 ? "+" : ""}${nf(value)} ${name}` : "—");

function fill(prefix, ident) {
  const values = ofp ? planInputs(ofp, PHASES[prefix], ident) : { surface: "dry" };
  for (const [id, key] of Object.entries(FIELDS)) {
    const value = key === "lengthFt" && known(values[key]) ? Math.round(values[key] * M_PER_FT) : values[key];
    $(prefix + id).value = value ?? "";
  }
  $(`${prefix}Surface`).value = values.surface;
  return values.runway;
}
function fillRunways(prefix) {
  const names = (ofp?.performance?.[PHASES[prefix]]?.runways || []).map(r => r.ident), planned = fill(prefix);
  if (planned && !names.includes(planned)) names.unshift(planned);
  $(`${prefix}Runway`).replaceChildren(...(names.length ? names.map(name => h("option", { value: name }, name === planned ? `${name} (planned)` : name)) : [h("option", { value: "" }, "—")]));
  $(`${prefix}Runway`).value = planned || "";
}
function inputs(prefix) {
  const out = { runway: $(`${prefix}Runway`).value, surface: $(`${prefix}Surface`).value };
  for (const [id, key] of Object.entries(FIELDS)) {
    const raw = $(prefix + id).value;
    out[key] = raw === "" ? null : key === "lengthFt" ? Number(raw) / M_PER_FT : Number(raw);
  }
  return out;
}

function reset(prefix) {
  $(`${prefix}State`).textContent = "Not calculated"; $(`${prefix}State`).className = "chip";
  $(`${prefix}Problems`).replaceChildren(); $(`${prefix}Out`).replaceChildren();
}
function show(prefix, result, cards) {
  const state = $(`${prefix}State`), withheld = !result.figures;
  state.textContent = withheld ? "Not available" : result.ok ? "Within limits" : "Outside limits";
  state.className = `chip ${!withheld && result.ok ? "ok" : "warn"}`;
  $(`${prefix}Problems`).replaceChildren(...result.problems.map(text => h("div", { className: "item" }, h("span", {}, text))));
  $(`${prefix}Out`).replaceChildren(...cards,
    stat("Maximum mass", unit(result.maxMass, ofp.units)), stat("Mass margin", signed(result.massMargin, ofp.units)),
    stat("Pressure altitude", unit(result.pressureFt, "ft")), stat("Density altitude", unit(result.densityFt, "ft")), stat("ISA deviation", signed(result.isaC, "°C")),
    stat("Planned crosswind", unit(result.runway?.crosswindKt, "kt")));
}

function calculate() {
  if (!ofp) return toast("Import a SimBrief plan first.");
  if ($("perfAircraft").value !== ofp.aircraft) return toast(`The imported plan is for ${ofp.aircraft || "another aircraft"}, not the selected type.`);
  const takeoff = takeoffPerformance(ofp, inputs("to")), landing = landingPerformance(ofp, inputs("ld"));
  const t = takeoff.figures, l = landing.figures;
  show("to", takeoff, t ? [
    stat("V1", unit(t.v1, "kt")), stat("VR", unit(t.vr, "kt")), stat("V2", unit(t.v2, "kt")),
    ...(known(t.otherSpeed) ? [stat(t.otherSpeedName || "Other speed", unit(t.otherSpeed, "kt"))] : []),
    stat("Flaps", t.flap), stat("Thrust", t.thrust), stat("Flex / assumed temp", unit(t.flexC, "°C")), stat("Bleeds", t.bleed), stat("Anti-ice", t.antiIce),
    stat("Distance to V1", distance(t.decideFt)), stat("Accelerate-stop", distance(t.rejectFt)), stat("Stop margin", distance(t.stopMarginFt)),
    stat("Accelerate-go", distance(t.continueFt)), stat("Go margin", distance(t.goMarginFt))] : []);
  show("ld", landing, l ? [
    stat("VREF", unit(l.vref, "kt")), stat("Flaps", l.flap), stat("Brakes", l.brakes), stat("Reverser credit", l.reversers),
    stat("Actual distance", distance(l.actualFt)), stat("Factored distance", distance(l.factoredFt)), stat("Runway margin", distance(l.marginFt)), stat("Distances for", unit(l.weight, ofp.units))] : []);
  if (t && l) calculated();
}

/** Called whenever the flight changes. The same plan again leaves edited inputs alone. */
export function showPerformance(plan) {
  if (plan === ofp) return;
  ofp = plan;
  const select = $("perfAircraft");
  if (ofp?.aircraft && ![...select.options].some(o => o.value === ofp.aircraft)) select.append(h("option", { value: ofp.aircraft }, ofp.aircraft));
  select.value = ofp?.aircraft || "";
  for (const node of document.querySelectorAll(".perf-unit")) node.textContent = ofp?.units || "kg";
  const complete = ofp?.performance?.takeoff && ofp.performance.landing;
  $("perfDataState").textContent = !ofp ? "No plan imported" : complete ? "SimBrief runway analysis" : "Runway analysis incomplete";
  $("perfDataState").className = `chip ${complete ? "ok" : "warn"}`;
  $("perfAircraftInfo").replaceChildren(...(ofp ? [
    stat("Flight", `${ofp.origin.icao} – ${ofp.destination.icao}`), stat("Callsign", ofp.callsign), stat("Registration", ofp.registration),
    stat("Zero fuel mass", unit(ofp.weights["Zero fuel"], ofp.units)), stat("Zero fuel margin", known(ofp.limits.zeroFuel) && known(ofp.weights["Zero fuel"]) ? signed(ofp.limits.zeroFuel - ofp.weights["Zero fuel"], ofp.units) : "—")] : []));
  for (const prefix in PHASES) { fillRunways(prefix); reset(prefix); }
}

export function initPerformance({ importPlan, calculated: done }) {
  calculated = done;
  for (const prefix in PHASES) {
    fillRunways(prefix);
    $(`${prefix}Runway`).onchange = event => { fill(prefix, event.target.value); reset(prefix); };
    // A result must never stand beside inputs it was not calculated from.
    for (const id of [...Object.keys(FIELDS), "Surface"]) $(prefix + id).addEventListener("input", () => reset(prefix));
  }
  $("perfAircraft").onchange = () => { for (const prefix in PHASES) reset(prefix); };
  $("calc").onclick = calculate;
  $("perfImportForm").onsubmit = async event => {
    event.preventDefault();
    const status = $("perfStatus"), button = $("perfImport");
    status.classList.remove("error"); button.disabled = true; status.textContent = "Fetching your latest plan…";
    try {
      const plan = await importPlan($("perfSbId").value.trim());
      calculate();
      const analysis = plan.performance;
      status.textContent = `Imported ${plan.origin.icao} to ${plan.destination.icao}. ${analysis?.takeoff && analysis.landing ? "Takeoff and landing are calculated below." : "This plan lacks takeoff or landing runway analysis. In SimBrief, turn Runway Analysis on, generate the plan again, then import it. Some aircraft types do not support it."}`;
    } catch (error) { status.textContent = `Import failed: ${error.message}`; status.classList.add("error"); }
    finally { button.disabled = false; }
  };
}
