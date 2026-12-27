// Calculator: the flight computer. Every answer updates as you type.
import { $, h, nf, stat } from "../ui.js";
import { trueAirspeed, isaTemperature, windTriangle, holdEntry, coldCorrection, legTime, UNITS, convert } from "../calc.js";
import { atmosphere } from "../performance.js";

const deg = v => `${String(Math.round(v) % 360 || 360).padStart(3, "0")}°`, time = m => (m >= 60 ? `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")} min` : `${m.toFixed(1)} min`);
/** Each: title, inputs [key, label, starting value, options], and what they give. */
const TOOLS = [
  ["Wind and heading", [["track", "Track °", 90], ["tas", "True airspeed kt", 450], ["dir", "Wind from °", 270], ["wind", "Wind kt", 50]], v => { const r = windTriangle(v.track, v.tas, v.dir, v.wind); return r ? [["Heading", deg(r.heading)], ["Correction", `${Math.abs(r.correction).toFixed(1)}° ${r.correction < 0 ? "left" : "right"}`], ["Ground speed", `${nf(r.groundSpeedKt)} kt`]] : [["Result", "Not possible in this wind"]]; }],
  ["Airspeed and Mach", [["cas", "Calibrated airspeed kt", 280], ["alt", "Pressure altitude ft", 35000], ["oat", "Outside temperature °C (blank: standard)", "", { optional: true }]], v => { const r = trueAirspeed(v.cas, v.alt, v.oat ?? undefined); return [["True airspeed", `${nf(r.tasKt)} kt`], ["Mach", r.mach.toFixed(3)], ["Standard temperature", `${isaTemperature(v.alt).toFixed(1)} °C`]]; }],
  ["Holding entry", [["inbound", "Inbound course °", 360], ["heading", "Your heading at the fix °", 150], ["turns", "Turns", "right", { choices: ["right", "left"] }]], v => { const r = holdEntry(v.inbound, v.heading, v.turns === "right"); return [["Entry", r.entry], ["First heading", deg(r.first)], ["Outbound", deg(r.outbound)], ...(r.near ? [["Close to a boundary", "Either entry is fine"]] : [])]; }],
  ["Cold temperature", [["height", "Height above aerodrome ft", 1000], ["elev", "Aerodrome elevation ft", 0], ["temp", "Aerodrome temperature °C", -20]], v => { const c = coldCorrection(v.height, v.elev, v.temp); return [["Add", `${nf(Math.ceil(c / 10) * 10)} ft`], ["Fly at", `${nf(v.elev + v.height + Math.ceil(c / 10) * 10)} ft`]]; }],
  ["Density altitude", [["elev", "Elevation ft", 0], ["qnh", "QNH hPa", 1013], ["temp", "Temperature °C", 30]], v => { const a = atmosphere(v.elev, v.qnh, v.temp); return a.pressureFt === null ? [["Result", "Enter a valid QNH"]] : [["Pressure altitude", `${nf(a.pressureFt)} ft`], ["Density altitude", `${nf(a.densityFt)} ft`], ["Against standard", `${a.isaC >= 0 ? "+" : ""}${a.isaC.toFixed(1)} °C`]]; }],
  ["Time and fuel", [["distance", "Distance NM", 300], ["gs", "Ground speed kt", 450], ["flow", "Fuel per hour", 2400]], v => { const r = legTime(v.distance, v.gs, v.flow); return r ? [["Time", time(r.minutes)], ["Fuel", nf(r.fuel)]] : [["Result", "Enter a ground speed"]]; }]
];
function tool([title, inputs, work]) {
  const out = h("div", { className: "stats" }), fields = {};
  const update = () => {
    const values = {}; let missing = false;
    for (const [key, , , o = {}] of inputs) { const raw = fields[key].value; values[key] = o.choices ? raw : raw === "" ? null : Number(raw); if (values[key] === null && !o.optional) missing = true; }
    out.replaceChildren(...(missing ? [stat("Result", "Fill in every field")] : work(values).map(([a, b]) => stat(a, b))));
  };
  const form = h("div", { className: "fields" }, ...inputs.map(([key, label, start, o = {}]) => { fields[key] = o.choices ? h("select", { oninput: update }, ...o.choices.map(c => h("option", { value: c }, c[0].toUpperCase() + c.slice(1)))) : h("input", { type: "number", step: "any", value: start, oninput: update }); return h("label", { className: "field" }, label, fields[key]); }));
  update(); return h("article", { className: "card span-6" }, h("h2", {}, title), form, out);
}
function converter() {
  const out = h("div", { className: "stats" }), kind = h("select", { oninput: () => { choose(); update(); } }, ...Object.keys(UNITS).map(k => h("option", { value: k }, k))), value = h("input", { type: "number", step: "any", value: 1000, oninput: () => update() }), from = h("select", { oninput: () => update() });
  const choose = () => from.replaceChildren(...Object.keys(UNITS[kind.value]).map(u => h("option", { value: u }, u)));
  const update = () => out.replaceChildren(...Object.keys(UNITS[kind.value]).filter(u => u !== from.value).map(u => stat(u, value.value === "" ? "—" : convert(kind.value, Number(value.value), from.value, u).toLocaleString("en-US", { maximumFractionDigits: 2 }))));
  choose(); update();
  return h("article", { className: "card" }, h("h2", {}, "Units"), h("div", { className: "fields" }, h("label", { className: "field" }, "What", kind), h("label", { className: "field" }, "Value", value), h("label", { className: "field" }, "Unit", from)), out);
}
let built = false;
export function showCalculator(on) { if (on && !built) { built = true; $("page-calculator").replaceChildren(...TOOLS.map(tool), converter()); } }
