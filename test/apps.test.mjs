import test from "node:test";
import assert from "node:assert/strict";
import { runwayEnds, runwayEnd, rankRunways, loadRunways } from "../js/runways.js";
import { buildRoute, locate, plannedAt, positionAt, fuelCheck } from "../js/route.js";
import { topOfDescent, pathAltitude, descentGuidance, fpmFor } from "../js/descent.js";
import { sunPosition, sunTimes, light, glare } from "../js/sun.js";
import { trueAirspeed, windTriangle, holdEntry, coldCorrection, convert } from "../js/calc.js";
import { forecast, coverage, arrivalFlow, bookedControllers } from "../js/atc-ahead.js";
import { createRecorder, analyseApproach, toCsv, toKml } from "../js/recorder.js";
import { windOn } from "../js/metar.js";
import { vatsim } from "../lib/upstream.mjs";
import { parseCsv, compile } from "../scripts/build-runways.mjs";

const near = (a, b, by, what = "") => assert.ok(Math.abs(a - b) <= by, `${what} ${a} is not within ${by} of ${b}`);

test("runways: real data, true headings and displaced thresholds", async () => {
  const data = await loadRunways();
  assert.ok(Object.keys(data).length > 8000);
  const jfk = runwayEnd(data.KJFK, "4L"); near(jfk.heading, 31, 1); assert.equal(jfk.ldaFt, 12079 - 463);
  const back = runwayEnd(data.KJFK, "22R"); near(back.heading, 211, 1); assert.equal(back.ldaFt, 12079 - 3424);
  assert.equal(runwayEnd(data.VOMM, "99"), null);
  for (const [icao, a] of Object.entries(data)) for (const r of runwayEnds(a)) assert.ok(r.heading >= 0 && r.heading < 360 && r.lengthFt >= 3500, icao);
  const best = rankRunways(data.VOMM, "VOMM 251930Z 07012KT 6000 26/23 Q1012", 6000);
  assert.equal(best[0].ident, "07"); near(best[0].wind.headKt, 12, 0);
  assert.equal(rankRunways(data.VOMM, "VOMM 251930Z 00000KT 6000 26/23 Q1012")[0].lengthFt, 12011);
});
test("runways: the build reads quoted CSV, pads numbers and drops headings that cannot be right", () => {
  assert.deepEqual(parseCsv('a,b\n"x, ""y""",2\n'), [{ a: 'x, "y"', b: "2" }]);
  const airports = "ident,type,latitude_deg,longitude_deg,elevation_ft,icao_code,gps_code\nABCD,large_airport,10,20,30,ABCD,\n";
  const names = "airport_ident,length_ft,width_ft,surface,closed,le_ident,he_ident,le_heading_degT,le_displaced_threshold_ft,he_displaced_threshold_ft,le_latitude_deg,le_longitude_deg,he_latitude_deg,he_longitude_deg\n";
  const out = compile(airports, names + "ABCD,5000,100,ASPH,0,9,27,91,,,,,,\nABCD,5000,100,ASPH,0,18,36,90,,,,,,\nABCD,5000,100,GRASS,0,01,19,10,,,,,,\n");
  assert.deepEqual(out.ABCD[4].map(r => [r[0], r[4]]), [["09", 91], ["18", null]]);
});
test("wind: gusts and variable winds count against you only", () => {
  assert.deepEqual(windOn("X 010000Z 09010G20KT", 90), { headKt: 10, crossKt: 0, speedKt: 20, variable: false });
  assert.equal(windOn("X 010000Z 09010G20KT", 270).headKt, -20); assert.equal(windOn("X 010000Z 18010KT", 90).crossKt, 10);
  assert.equal(windOn("X 010000Z VRB04KT", 90).headKt, -4); assert.equal(windOn("X 010000Z", 90), null);
});

const place = (ident, lat, lon, extra) => ({ ident, icao: ident, lat, lon, ...extra });
const ofp = { origin: place("AAAA", 0, 0, { elevationFt: 100 }), destination: place("BBBB", 0, 10, { elevationFt: 200 }), enrouteSec: 6000, fuel: { Takeoff: 6000, Landing: 2000 },
  fixes: [place("ONE", 0, 2, { altitudeFt: 30000, elapsedSec: 1200, fuelOnBoard: 5000 }), place("TWO", 0, 8, { altitudeFt: 30000, elapsedSec: 4800, fuelOnBoard: 2600 }), place("BBBB", 0, 10, { altitudeFt: 300, elapsedSec: 6000, fuelOnBoard: 2000 })] };
const route = buildRoute(ofp);
test("route: distances, position on it and the plan's values there", () => {
  assert.equal(route.points.length, 4); near(route.totalNm, 600.4, .5);
  const at = locate(route, { lat: .1, lon: 5 });
  near(at.offNm, 6, .05); near(at.alongNm, 300.2, .5); assert.equal(at.next.ident, "TWO"); near(at.nextNm, 180, .5);
  near(plannedAt(route, at.alongNm, "elapsedSec"), 3000, 5); assert.equal(plannedAt(route, 9999, "fuelOnBoard"), 2000);
  near(positionAt(route, 300.2).lon, 5, .01);
  const fuel = fuelCheck(route, at.alongNm, 3500); near(fuel.planned, 3800, 5); near(fuel.arrival, 1700, 5);
  assert.equal(buildRoute({ origin: { lat: null }, destination: {}, fixes: [] }), null);
  // Behind the start and past the end stay on the route.
  assert.equal(locate(route, { lat: 0, lon: -1 }).alongNm, 0); near(locate(route, { lat: 0, lon: 11 }).remainingNm, 0, .01);
});
test("route: across the date line", () => {
  const r = buildRoute({ origin: place("A", 0, 179), destination: place("B", 0, -179), fixes: [], fuel: {} });
  near(r.totalNm, 120, .3); near(Math.abs(positionAt(r, 60).lon), 180, .02); near(locate(r, { lat: 0, lon: -179.5 }).alongNm, 90, .3);
});
test("descent: a 3 degree path and live guidance", () => {
  const plan = { targetFt: 3000, targetNm: 10, angle: 3 };
  near(topOfDescent(plan, 35000), 10 + 32000 / 318.4 + 5, .1);
  near(pathAltitude(plan, topOfDescent(plan, 35000)), 35000, 5); assert.equal(pathAltitude(plan, 5), 3000);
  near(pathAltitude(plan, topOfDescent(plan, 9000)), 9000, 5); near(fpmFor(3, 300), 1592, 2);
  const g = descentGuidance(plan, { altitudeFt: 35000, groundSpeedKt: 480, distanceNm: 155.5 });
  near(g.toTodNm, 40, .1); near(g.minutesToTod, 5, .1);
  const late = descentGuidance(plan, { altitudeFt: 20000, groundSpeedKt: 420, distanceNm: 40 });
  assert.ok(late.aboveFt > 5000); near(late.requiredFpm, 17000 / (30 / 420 * 60), 1);
});
test("sun: published times and positions", () => {
  // London, 21 June 2026: sunrise 03:43, sunset 20:21 UTC. Sydney, 21 December 2026: 18:41 (the day before) and 09:05.
  const london = sunTimes(51.5074, -.1278, new Date("2026-06-21T12:00Z")), minutes = d => d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
  near(minutes(london.sunrise), 3 * 60 + 43, 1.5); near(minutes(london.sunset), 20 * 60 + 21, 1.5);
  const sydney = sunTimes(-33.8688, 151.2093, new Date("2026-12-21T02:00Z")); near(minutes(sydney.sunrise), 18 * 60 + 41, 2); near(minutes(sydney.sunset), 9 * 60 + 5, 2);
  assert.equal(sunTimes(78, 15, new Date("2026-06-21T12:00Z")).always, "day"); assert.equal(sunTimes(78, 15, new Date("2026-12-21T12:00Z")).always, "night");
  const noon = sunPosition(0, 0, new Date("2026-03-20T12:07Z")); near(noon.elevation, 90, 1);
  assert.equal(light(51.5, 0, new Date("2026-06-21T12:00Z")), "day"); assert.equal(light(51.5, 0, new Date("2026-12-21T00:00Z")), "night");
  assert.equal(glare(270, { azimuth: 265, elevation: 5 }).level, "strong"); assert.equal(glare(90, { azimuth: 265, elevation: 5 }).level, "none"); near(glare(350, { azimuth: 10, elevation: 5 }).off, 20, 1e-9);
});
test("calculator: known answers", () => {
  near(trueAirspeed(250, 10000).tasKt, 287, 2); near(trueAirspeed(280, 35000).mach, .815, .01); near(trueAirspeed(150, 0).tasKt, 150, .1);
  const w = windTriangle(90, 450, 0, 50); near(w.heading, 83.6, .1); near(w.groundSpeedKt, 447.2, .2); assert.equal(windTriangle(0, 20, 90, 50), null);
  assert.equal(holdEntry(360, 10).entry, "Direct"); assert.equal(holdEntry(360, 150).entry, "Teardrop"); assert.equal(holdEntry(360, 150).first, 150);
  assert.equal(holdEntry(360, 220).entry, "Parallel"); assert.equal(holdEntry(360, 220, false).entry, "Teardrop"); assert.equal(holdEntry(360, 220, false).first, 210); assert.equal(holdEntry(360, 100).entry, "Direct");
  // ICAO Doc 8168 table, aerodrome at sea level: 1,000 ft at -20 °C is 140 ft, 500 ft at -30 °C is 100 ft (rounded up).
  near(coldCorrection(1000, 0, -20), 140, 5); near(coldCorrection(500, 0, -30), 95, 5); assert.equal(coldCorrection(1000, 0, 20), 0);
  near(convert("Weight", 1000, "kg", "lb"), 2204.6, .1); near(convert("Pressure", 29.92, "inHg", "hPa"), 1013.2, .1);
});

test("ATC ahead: online now, then booked, then nobody", async () => {
  const area = { WEST: [0, 5], EAST: [5, 8] };
  const zones = { async at(d, list) { return list.filter(c => { const a = area[c.callsign.split("_")[0]]; return a && d.at[0] >= a[0] && d.at[0] < a[1]; }).map(c => ({ ...c, name: c.callsign })); } };
  const startAt = Date.UTC(2026, 11, 27, 12), bookings = [{ callsign: "EAST_CTR", start: "2026-12-27 12:30:00", end: "2026-12-27 15:00:00" }, { callsign: "EAST_S_CTR", start: "2026-12-27 20:00:00", end: "2026-12-27 21:00:00" }];
  const s = await forecast({ route, zones, controllers: [{ callsign: "WEST_CTR", facility: 6, frequency: "125.900" }], bookings, startAt });
  assert.deepEqual(s.map(x => [x.callsign, x.status]), [["WEST_CTR", "online"], ["EAST_CTR", "booked"], [null, "none"]]);
  assert.equal(s[0].frequency, "125.900"); assert.equal(s[1].frequency, null); near(s[1].fromNm, 300, 12); near((s[1].fromTime - startAt) / 60000, 50, 3); near(coverage(s), .8, .03);
  assert.equal(bookedControllers([{ callsign: "X_OBS", start: "2026-12-27 12:30:00", end: "2026-12-27 15:00:00" }, { callsign: "Y_TWR" }]).length, 0);
});
test("ATC ahead: arrivals around your own", () => {
  const now = new Date("2026-12-27T12:00Z"), pilot = (callsign, lon, arrival = "BBBB", groundspeed = 400) => ({ callsign, latitude: 0, longitude: lon, groundspeed, flight_plan: { arrival, aircraft_short: "A320" } });
  const flow = arrivalFlow([pilot("NEAR", 8), pilot("LATER", 6), pilot("FAR", -30), pilot("OTHER", 8, "CCCC"), pilot("PARKED", 10, "BBBB", 0), pilot("ME", 7)], "BBBB", [0, 10], now.getTime() + 25 * 60000, { own: "ME", now });
  assert.deepEqual(flow.list.map(p => p.callsign), ["NEAR", "LATER"]); assert.equal(flow.ahead, 1);
});
test("VATSIM bookings feed", async () => {
  let asked; const r = await vatsim({ feed: "bookings" }, url => { asked = url; return Promise.resolve(new Response("[]")); });
  assert.equal(asked, "https://atc-bookings.vatsim.net/api/booking"); assert.equal(r.status, 200); assert.equal((await vatsim({ feed: "constructor" }, () => assert.fail("must not fetch"))).status, 400);
});

/** A flight along the equator: taxi, climb, cruise, approach with the given sink, stop. */
function fly(recorder, { sink = 700, gearDown = 1500, t0 = 1e12, skipFrom = null } = {}) {
  let t = t0, lon = 0, alt = 0, fuel = 5000;
  const step = (seconds, gs, vs, ground, extra = {}) => { for (let i = 0; i < seconds; i++) { t += 1000; lon += gs / 3600 / 60; alt = ground ? 0 : Math.max(5, alt + vs / 60); fuel -= .5; if (skipFrom === null || t < skipFrom) recorder.sample({ latitude: 0.5, longitude: lon + 1, altitudeFt: alt, indicatedAltitudeFt: alt, altitudeAglFt: alt, headingTrue: 90, groundSpeedKt: gs, indicatedAirspeedKt: gs, verticalSpeedFpm: ground ? 0 : vs, onGround: ground, fuelKg: fuel, gear: alt < gearDown ? 1 : 0, flaps: alt < 2000 ? 4 : 0, callsign: "TEST", aircraftTitle: "Test", ...extra }, t); } };
  step(30, 0, 0, true); step(120, 15, 0, true); step(600, 250, 1000, false); step(600, 400, 0, false); step(Math.round(7000 / 1000 * 60), 250, -1000, false); step(Math.round(3000 / sink * 60), 140, -sink, false); step(120, 15, 0, true); step(120, 0, 0, true);
  return t;
}
test("recorder: block and air time, distance, fuel and a stable approach", () => {
  const done = []; fly(createRecorder({ onFinish: f => done.push(f) }));
  assert.equal(done.length, 1); const f = done[0];
  assert.equal(f.complete, true); assert.equal(f.landings, 1); near(f.airSec, 600 + 600 + 420 + 257, 8); near(f.blockSec, f.airSec + 240, 10);
  near(f.distanceNm, 250 * 1020 / 3600 + 400 / 6 + 140 * 257 / 3600 + 1, 2); assert.ok(f.fuelUsedKg > 900); near(f.maxAltitudeFt, 10000, 20);
  assert.equal(f.approach.stable, true, JSON.stringify(f.approach)); assert.equal(f.approach.gates.length, 2); near(f.approach.angle, Math.atan(700 / 60 / (140 * 1.68781)) * 180 / Math.PI, .1);
  assert.equal(toCsv(f.points).split("\n").length, f.points.length + 1); assert.match(toKml(f.points, "A<B"), /<name>A B<\/name>/);
});
test("recorder: an unstable approach says why", () => {
  const done = []; fly(createRecorder({ onFinish: f => done.push(f) }), { sink: 1500, gearDown: 800 });
  const gate = done[0].approach.gates[0]; assert.equal(gate.stable, false); assert.match(gate.reasons.join(), /Sink rate reached 1500 fpm/); assert.match(gate.reasons.join(), /Gear was not down/);
});
test("recorder: moving to another place ends the flight, and a restart carries on", () => {
  const done = []; let saved = null;
  const first = createRecorder({ onFinish: f => done.push(f), onSave: f => { saved = f && structuredClone(f); } });
  fly(first, { skipFrom: 1e12 + 900000 }); assert.equal(done.length, 0); assert.ok(saved.offAt);
  const at = saved.points.at(-1), d = { latitude: at[1], longitude: at[2] + .05, altitudeFt: 9000, groundSpeedKt: 400, onGround: false, verticalSpeedFpm: 0 };
  const second = createRecorder({ resume: saved, onFinish: f => done.push(f) }); second.sample(d, at[0] + 60000); assert.equal(second.flight.id, first.flight.id);
  second.sample({ ...d, latitude: 40 }, at[0] + 61000); assert.equal(done.length, 1); assert.equal(done[0].complete, false);
  assert.equal(analyseApproach([]), null);
});
