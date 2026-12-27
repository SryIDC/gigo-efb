import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseOfp } from "../js/ofp.js";
import { atmosphere, findRunway, planInputs, metarInputs, takeoffPerformance, landingPerformance } from "../js/performance.js";

// Field names and values follow a real SimBrief json=v2 plan, including its {} and [] for "empty".
const strip = (identifier, extra) => ({ identifier, length: "12188", length_tora: "12188", length_toda: "12385", length_asda: "12188", length_lda: "12188", elevation: "1202", headwind_component: "0", crosswind_component: "1", ...extra });
const off = { flap_setting: "1", thrust_setting: "FLEX", bleed_setting: "ON", anti_ice_setting: "OFF", flex_temperature: "65", max_weight: "75500", speeds_v1: "129", speeds_vr: "129", speeds_v2: "134", speeds_other: "203", speeds_other_id: "GREEN DOT", distance_decide: "5943", distance_reject: "7555", distance_continue: "7518" };
const conditions = extra => ({ wind_direction: "355", wind_speed: "1", altimeter: "30.38", surface_condition: "dry", ...extra });
const distances = extra => ({ weight: "59000", flap_setting: "FULL", brake_setting: "MAX MAN", reverser_credit: "YES", speeds_vref: "125", ...extra });
const data = {
  params: { units: "kgs" }, aircraft: { icaocode: "A319" },
  origin: { icao_code: "LKPR", plan_rwy: "06", elevation: "1234", metar: "LKPR 032100Z 06010KT CAVOK 12/08 Q1029 NOSIG" },
  destination: { icao_code: "LKPD", plan_rwy: "09", elevation: "741" },
  weights: { est_zfw: "55400", max_zfw: "58500", est_tow: "59179", max_tow: "63557", est_ldw: "58122", max_ldw: "62500" },
  tlr: {
    takeoff: { conditions: conditions({ planned_runway: "06", planned_weight: "59179", temperature: "12" }), runway: [strip("06", off), strip("13L", { ...off, flex_temperature: {}, max_weight: {}, speeds_v1: [], speeds_vr: {}, speeds_v2: {}, length_asda: "10000", distance_reject: "10423" })] },
    landing: { conditions: conditions({ planned_runway: "09", planned_weight: "58122", temperature: "9" }), distance_dry: distances({ actual_distance: "2607", factored_distance: "3546" }), distance_wet: distances({ actual_distance: "3421", factored_distance: "4483" }), runway: [strip("09", { length_lda: "8202", elevation: "736", headwind_component: "2", max_weight_dry: "62500", max_weight_wet: "61000" })] }
  }
};
const ofp = parseOfp(data);
const takeoff = change => takeoffPerformance(ofp, { ...planInputs(ofp, "takeoff"), ...change });
const landing = change => landingPerformance(ofp, { ...planInputs(ofp, "landing"), ...change });

test("performance: a plan fills every input", () => {
  assert.deepEqual(planInputs(ofp, "takeoff"), { runway: "06", mass: 59179, lengthFt: 12188, elevationFt: 1202, temperatureC: 12, qnh: 1029, headwindKt: 0, surface: "dry" });
  assert.deepEqual(planInputs(ofp, "landing"), { runway: "09", mass: 58122, lengthFt: 8202, elevationFt: 736, temperatureC: 9, qnh: 1029, headwindKt: 2, surface: "dry" });
  assert.equal(ofp.performance.takeoff.v1, 129); // read by the takeoff monitor
});
test("performance: planned takeoff gives speeds and margins", () => {
  const r = takeoff();
  assert.deepEqual(r.problems, []); assert.equal(r.ok, true);
  assert.deepEqual([r.figures.v1, r.figures.vr, r.figures.v2, r.figures.flexC], [129, 129, 134, 65]);
  assert.equal(r.figures.stopMarginFt, 4633); // SimBrief's own distance_margin for this runway
  assert.equal(r.figures.goMarginFt, 4867);
  assert.equal(r.maxMass, 63557); assert.equal(r.massMargin, 4378);
});
test("performance: figures are withheld for another mass, surface or runway length", () => {
  for (const change of [{ mass: 62000 }, { mass: 50000 }, { temperatureC: null }, { surface: "wet" }, { lengthFt: 9000 }]) {
    const r = takeoff(change);
    assert.equal(r.figures, null, JSON.stringify(change)); assert.equal(r.problems.length, 1, JSON.stringify(change));
  }
  const better = takeoff({ temperatureC: 8, headwindKt: 6, mass: 59000 });
  assert.ok(better.figures); assert.deepEqual(better.cautions, []);
});
test("performance: worse weather keeps the figures with a caution", () => {
  for (const change of [{ temperatureC: 66 }, { qnh: 1000 }, { headwindKt: -5 }]) {
    const r = takeoff(change);
    assert.ok(r.figures, JSON.stringify(change)); assert.equal(r.cautions.length, 1, JSON.stringify(change));
  }
  assert.deepEqual(takeoff({ temperatureC: 30 }).cautions, []); // below the 65 °C flex temperature
  assert.equal(landing({ temperatureC: 30 }).cautions.length, 1);
});
test("performance: live METAR inputs", () => {
  assert.deepEqual(metarInputs("LKPR 032100Z 06510G20KT 9999 -RA BKN020 12/08 Q1009", "06", 65), { temperatureC: 12, qnh: 1009, headwindKt: 10, crosswindKt: 0, surface: "wet" });
  assert.equal(metarInputs("LKPR 032100Z 24510G20KT CAVOK 12/08 Q1009", "06", 65).headwindKt, -20);
  assert.equal(metarInputs("LKPR 032100Z 15510G20KT CAVOK 12/08 Q1009", "06", 65).crosswindKt, 20);
  assert.equal(metarInputs("KBOS 010000Z 36015KT 10SM CLR M02/M04 A2992", "36L").qnh, 1013);
  assert.equal(metarInputs("KBOS 010000Z 36015KT 1SM SN OVC008 M02/M04 A2992", "36L").surface, "contaminated");
  assert.equal(metarInputs("LKPR 032100Z VRB03KT 9999 VCSH 12/08 Q1009", "06").headwindKt, -3);
  assert.equal(metarInputs("LKPR 032100Z VRB03KT 9999 VCSH 12/08 Q1009", "06").surface, null);
  assert.deepEqual(metarInputs("LKPR 032100Z 00000KT CAVOK 12/08 Q1009", "06"), { temperatureC: 12, qnh: 1009, headwindKt: 0, crosswindKt: 0, surface: null });
  assert.deepEqual(metarInputs("LKPR 032100Z AUTO /////KT", "06"), { temperatureC: null, qnh: null, headwindKt: null, crosswindKt: null, surface: null });
});
test("performance: a runway SimBrief cannot clear is outside limits", () => {
  const r = takeoffPerformance(ofp, planInputs(ofp, "takeoff", "13L"));
  assert.equal(r.ok, false); assert.equal(r.figures.v1, null); assert.equal(r.figures.stopMarginFt, -423);
});
test("performance: landing dry, wet, contaminated, short and heavy", () => {
  assert.equal(landing().figures.marginFt, 8202 - 3546); assert.equal(landing().ok, true);
  assert.equal(landing({ surface: "wet" }).figures.marginFt, 8202 - 4483); assert.equal(landing({ surface: "wet" }).maxMass, 61000);
  assert.equal(landing({ surface: "contaminated" }).figures, null);
  assert.equal(landing({ lengthFt: 3000 }).ok, false);
  assert.equal(landing({ mass: 59000 }).ok, true); assert.equal(landing({ mass: 60000 }).figures, null);
});
test("performance: a plan without runway analysis still fills what it knows", () => {
  const plain = parseOfp({ ...data, tlr: undefined }), input = planInputs(plain, "takeoff");
  assert.equal(plain.performance, null);
  assert.deepEqual([input.mass, input.elevationFt, input.temperatureC, input.qnh, input.headwindKt, input.lengthFt], [59179, 1234, 12, 1029, 10, null]);
  const r = takeoffPerformance(plain, input);
  assert.equal(r.figures, null); assert.equal(r.massMargin, 63557 - 59179); assert.ok(r.densityFt !== null);
  assert.equal(parseOfp({ ...data, tlr: [] }).performance, null);
});
test("performance: atmosphere and runway names", () => {
  const isa = atmosphere(0, 1013.25, 15);
  assert.ok(Math.abs(isa.pressureFt) < 1 && Math.abs(isa.densityFt) < 1);
  assert.ok(Math.abs(atmosphere(5000, 1013.25, 30).densityFt - 7950) < 60);
  const list = ["04L", "04R", "13", "31L"].map(ident => ({ ident }));
  assert.equal(findRunway(list, "RW13").ident, "13"); assert.equal(findRunway(list, "31").ident, "31L");
  assert.equal(findRunway(list, "04"), null); assert.equal(findRunway(list, "4R").ident, "04R"); assert.equal(findRunway(list, "31R"), null);
});
test("performance: without runway analysis, length and wind come from the runway data", async () => {
  const { loadRunways } = await import("../js/runways.js"), field = (await loadRunways()).LKPR;
  const input = planInputs(parseOfp({ ...data, tlr: undefined }), "takeoff", "06", field);
  assert.equal(input.lengthFt, 12189); assert.equal(input.headwindKt, 10);
  assert.equal(planInputs(ofp, "takeoff", "06", field).lengthFt, 12188); // SimBrief's own figure comes first
});
