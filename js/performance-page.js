// The Performance app: imports a SimBrief plan, fills in the takeoff and landing forms and shows the results.
import { $, h, nf, stat, toast } from "./ui.js";
import { loadRunways, runwayEnds, runwayEnd } from "./runways.js";
import { planInputs, metarInputs, takeoffPerformance, landingPerformance } from "./performance.js";

const M_PER_FT = 0.3048, known = Number.isFinite;
const FIELDS = { Mass: "mass", Length: "lengthFt", Elevation: "elevationFt", Temperature: "temperatureC", Qnh: "qnh", Headwind: "headwindKt" };
const PHASES = { to: "takeoff", ld: "landing" };
let ofp = null, live = {}, fields = {}, calculated = () => {};

const unit = (value, name) => (known(value) ? `${nf(value)} ${name}` : "—");
const distance = feet => (known(feet) ? `${nf(feet * M_PER_FT)} m / ${nf(feet)} ft` : "—");
const signed = (value, name) => (known(value) ? `${value > 0 ? "+" : ""}${nf(value)} ${name}` : "—");

function fill(prefix, ident) {
  const values = ofp ? planInputs(ofp, PHASES[prefix], ident, fields[prefix]) : { surface: "dry" };
  for (const [id, key] of Object.entries(FIELDS)) {
    const value = key === "lengthFt" && known(values[key]) ? Math.round(values[key] * M_PER_FT) : values[key];
    $(prefix + id).value = value ?? "";
  }
  $(`${prefix}Surface`).value = values.surface;
  return values.runway;
}
function fillRunways(prefix) {
  const names = (ofp?.performance?.[PHASES[prefix]]?.runways || runwayEnds(fields[prefix])).map(r => r.ident), planned = fill(prefix);
  if (planned && !names.includes(planned)) names.unshift(planned);
  $(`${prefix}Runway`).replaceChildren(...(names.length ? names.map(name => h("option", { value: name }, name === planned ? `${name} (planned)` : name)) : [h("option", { value: "" }, "—")]));
  $(`${prefix}Runway`).value = planned || "";
}
const analysed = (prefix, ident) => ofp?.performance?.[PHASES[prefix]]?.runways.find(r => r.ident === ident);
const liveFor = prefix => { const ident = $(`${prefix}Runway`).value; return live[prefix] ? metarInputs(live[prefix], ident, analysed(prefix, ident)?.courseTrue ?? runwayEnd(fields[prefix], ident)?.heading) : null; };
/** Puts the live report into the weather fields. Mass and runway fields stay as they are. */
function fillLive(prefix) {
  const weather = liveFor(prefix);
  for (const id of ["Temperature", "Qnh", "Headwind"]) $(prefix + id).value = weather[FIELDS[id]] ?? "";
  if (weather.surface) $(`${prefix}Surface`).value = weather.surface;
}
/** Another runway changes its length, elevation and wind, not the mass or the rest of the weather. */
function changeRunway(prefix, ident) {
  const values = planInputs(ofp, PHASES[prefix], ident, fields[prefix]), wind = live[prefix] ? liveFor(prefix) : values;
  $(`${prefix}Length`).value = known(values.lengthFt) ? Math.round(values.lengthFt * M_PER_FT) : "";
  $(`${prefix}Elevation`).value = values.elevationFt ?? "";
  $(`${prefix}Headwind`).value = wind.headwindKt ?? "";
}
function showSource(prefix) {
  $(`${prefix}Weather`).textContent = live[prefix] ? `Live VATSIM METAR: ${live[prefix]}` : ofp ? "Weather from the SimBrief plan." : "";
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
  state.textContent = withheld ? "Not available" : !result.ok ? "Outside limits" : result.cautions.length ? "Weather worse than planned" : "Within limits";
  state.className = `chip ${!withheld && result.ok && !result.cautions.length ? "ok" : "warn"}`;
  $(`${prefix}Problems`).replaceChildren(...[...result.problems, ...result.cautions].map(text => h("div", { className: "item" }, h("span", {}, text))));
  $(`${prefix}Out`).replaceChildren(...cards,
    stat("Maximum mass", unit(result.maxMass, ofp.units)), stat("Mass margin", signed(result.massMargin, ofp.units)),
    stat("Pressure altitude", unit(result.pressureFt, "ft")), stat("Density altitude", unit(result.densityFt, "ft")), stat("ISA deviation", signed(result.isaC, "°C")),
    live[prefix] ? stat("Live crosswind", unit(liveFor(prefix).crosswindKt, "kt")) : stat("Planned crosswind", unit(result.runway?.crosswindKt, "kt")));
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
  if (takeoff.ok && landing.ok && !takeoff.cautions.length && !landing.cautions.length) calculated();
}

/** Called whenever the flight changes. The same plan again leaves edited inputs alone. */
export function showPerformance(plan) {
  if (plan === ofp) return;
  ofp = plan; live = {}; fields = {};
  // Without SimBrief's analysis, runway lengths and headings come from the runway data.
  if (plan) loadRunways().then(data => {
    if (ofp !== plan) return;
    fields = { to: data[plan.origin.icao], ld: data[plan.destination.icao] };
    for (const prefix in PHASES) if (!plan.performance?.[PHASES[prefix]] && !live[prefix]) { const shown = $(`${prefix}Out`).childElementCount > 0; fillRunways(prefix); if (shown) calculate(); }
  }, () => {});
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
  for (const prefix in PHASES) { fillRunways(prefix); reset(prefix); showSource(prefix); }
}

/** Replaces the weather at both ends with the current VATSIM reports. If one fails, that end keeps what it had. */
async function importWeather(fetchMetar) {
  const plan = ofp, ends = { to: plan.origin.icao, ld: plan.destination.icao }, prefixes = Object.keys(ends);
  const results = await Promise.allSettled(prefixes.map(prefix => fetchMetar(ends[prefix])));
  if (plan !== ofp) throw new Error("The flight changed while the weather was loading. Try again.");
  const loaded = [], failed = [];
  results.forEach((result, i) => {
    const prefix = prefixes[i];
    if (result.status === "rejected") return failed.push(`${ends[prefix]}: ${result.reason.message} Its earlier weather is kept.`);
    live[prefix] = result.value; loaded.push(ends[prefix]);
    fillLive(prefix); showSource(prefix);
  });
  calculate();
  return { text: [loaded.length ? `Live VATSIM weather loaded for ${loaded.join(" and ")}.` : "", ...failed].filter(Boolean).join(" "), failed: failed.length > 0 };
}

export function initPerformance({ importPlan, fetchMetar, calculated: done }) {
  calculated = done;
  for (const prefix in PHASES) {
    fillRunways(prefix);
    $(`${prefix}Runway`).onchange = event => { if (ofp) changeRunway(prefix, event.target.value); reset(prefix); };
    // A result must never stand beside inputs it was not calculated from.
    for (const id of [...Object.keys(FIELDS), "Surface"]) $(prefix + id).addEventListener("input", () => reset(prefix));
  }
  $("perfAircraft").onchange = () => { for (const prefix in PHASES) reset(prefix); };
  $("calc").onclick = calculate;
  $("perfLive").onclick = async event => {
    const status = $("perfStatus"), button = event.currentTarget;
    status.classList.remove("error");
    if (!ofp) { status.textContent = "Import a SimBrief plan first, so the airports are known."; status.classList.add("error"); return; }
    button.disabled = true; status.textContent = "Fetching live weather…";
    try { const result = await importWeather(fetchMetar); status.textContent = result.text; status.classList.toggle("error", result.failed); }
    catch (error) { status.textContent = error.message; status.classList.add("error"); }
    finally { button.disabled = false; }
  };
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
