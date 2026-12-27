import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { move, distanceM, bearing, turnAngle, metresPerDegree, pointOnLine, runwayFrame, onRunway } from "../js/geo.js";
import { calibrate, buildSimAirport, standLabel, matchNames, useNames } from "../js/sim-airport.js";
import { parseClearance, clearanceFromMessage, planTaxiRoute, taxiProgress, surfaceAt, buildTaxiGraph, surfaceFeatures, standAhead, findStands } from "../js/taxi-route.js";
import { createTaxiAlerts, runwayRemaining } from "../js/taxi-alerts.js";
import { simLayout, ORIGIN, place } from "./sim-layout.mjs";
const require = createRequire(import.meta.url);
const near = (actual, expected, within, what = "") => assert.ok(Math.abs(actual - expected) <= within, `${what} ${actual} is not within ${within} of ${expected}`);

test("WGS84 distances match published values", () => {
  // Length of a degree on the ellipsoid (NGA): 110,574 m / 111,320 m at the equator, 111,132 / 78,847 at 45°.
  const [lon0, lat0] = metresPerDegree(0), [lon45, lat45] = metresPerDegree(45);
  near(lat0, 110574, 1); near(lon0, 111320, 1); near(lat45, 111132, 2); near(lon45, 78847, 2);
  const p = move([80.17, 12.99], 3000, -4000);
  near(distanceM([80.17, 12.99], p), 5000, 0.02); near(bearing([80.17, 12.99], p), 143.13, 0.02);
  assert.equal(turnAngle(350, 10), 20); assert.equal(turnAngle(10, 350), -20);
  near(distanceM([179.999, 0], [-179.999, 0]), 222.64, 0.1);
});

test("simulator layout lands where it should, whichever way its axes and scale are meant", () => {
  const plain = simLayout();
  assert.deepEqual([calibrate(plain).axes, calibrate(plain).scale, calibrate(plain).heading], ["x east", "wgs84", "true"]);
  assert.ok(calibrate(plain).errorM < 0.05);
  for (const change of [{ swap: true }, { sphere: true }, { swap: true, sphere: true }, { magnetic: 12 }]) {
    const layout = simLayout(change), airport = buildSimAirport(layout);
    assert.ok(airport.calibration.errorM < 0.05, JSON.stringify([change, airport.calibration]));
    // Taxiway point 3 is 1500 m west and 200 m south of the reference in the real world.
    near(distanceM(airport.graph.nodes[3].coord, place(-1500, -200)), 0, 0.3, JSON.stringify(change));
  }
});

test("stand names are read from the simulator's codes", () => {
  assert.equal(standLabel({ name: 12, number: 12, suffix: 0 }), "A12");
  assert.equal(standLabel({ name: 13, number: 4, suffix: 14 }), "B4C");
  assert.equal(standLabel({ name: 5, number: 7, suffix: 0 }), "SE7");
  assert.equal(standLabel({ name: 1, number: 0, suffix: 0 }), "");
});

test("route from the simulator's data: exact start, exact holding point, no closed or service roads", () => {
  const { graph, features } = buildSimAirport(simLayout());
  assert.ok(features.some(f => f.properties.aeroway === "service") && features.some(f => f.properties.aeroway === "closed"));
  assert.ok(!graph.edges.some(e => e.name === "X"), "a closed taxiway is not routed over");
  const route = planTaxiRoute(graph, parseClearance("K A B hold short runway 07"), { coord: place(700, -440), heading: 0 });
  assert.equal(route.error, undefined);
  // The painted holding point is 107.5 m from the centreline. The CAT III one behind it is not used.
  near(distanceM(route.hold.coord, place(-1500, -107.5)), 0, 0.2);
  assert.equal(route.hold.mapped, true);
  near(route.lengthM, 240 + 2200 + 92.5, 0.5);
  assert.deepEqual(route.legs.map(l => l.token), ["K", "A", "B"]);
});

test("routes start and end at stands", () => {
  const { graph } = buildSimAirport(simLayout());
  const out = planTaxiRoute(graph, parseClearance("Gate A12 K A B 07"));
  assert.equal(out.from, "stand"); near(distanceM(out.line[0], place(700, -540)), 0, 0.2);
  const inbound = planTaxiRoute(graph, parseClearance("B A K stand A12"), { coord: place(-1500, 0), heading: 180 });
  assert.equal(inbound.error, undefined);
  assert.equal(inbound.stand.label, "A12"); near(distanceM(inbound.line.at(-1), place(700, -540)), 0, 0.2);
  assert.match(planTaxiRoute(graph, parseClearance("A K gate Z99")).error, /Stand Z99/);
});

test("the way the aircraft faces decides which way round it goes", () => {
  // Taxiway L is a loop off A. Both ways reach B; only one does not need a turn on the spot.
  const { graph } = buildSimAirport(simLayout());
  const from = (x, heading) => planTaxiRoute(graph, parseClearance("A B 07"), { coord: place(x, -200), heading });
  near(from(200, 270).lengthM, 1700 + 92.5, 0.5);
  const sharp = from(200, 270).line;
  for (let i = 2; i < sharp.length; i++) assert.ok(Math.abs(turnAngle(bearing(sharp[i - 2], sharp[i - 1]), bearing(sharp[i - 1], sharp[i]))) < 135);
});

test("a taxiway that crosses a runway without a shared point is still seen as a crossing", () => {
  const { graph } = buildSimAirport(simLayout());
  const route = planTaxiRoute(graph, parseClearance("A E N"), { coord: place(700, -200), heading: 270 });
  assert.deepEqual(route.crossings.map(c => [c.name, c.cleared, c.mapped]), [["07/25", false, true]]);
  const p = taxiProgress(route, place(500, -150));
  assert.equal(p.stop.token, "07/25"); near(p.stopM, 42.5, 1);
  assert.equal(planTaxiRoute(graph, parseClearance("A E cross 07 N"), { coord: place(700, -200), heading: 270 }).crossings[0].cleared, true);
});

test("progress stays on the right pass when a route uses a taxiway twice", () => {
  const line = [place(0, 0), place(1000, 0), place(1000, 100), place(0, 1)];
  near(pointOnLine(line, place(500, 0.2), 480).alongM, 500, 1);
  assert.ok(pointOnLine(line, place(100, 1.5), 1900).alongM > 1500);
});

test("surface readout gives the name and the distance off the centreline", () => {
  const { graph } = buildSimAirport(simLayout());
  const s = surfaceAt(graph, place(200, -202.5));
  assert.equal(s.name, "A"); near(Math.abs(s.side), 2.5, 0.02);
  // South of the line is on the right when facing east, and on the left when facing west.
  near(surfaceAt(graph, place(200, -202.5), 90).side, 2.5, 0.02); near(surfaceAt(graph, place(200, -202.5), 270).side, -2.5, 0.02);
  near(surfaceAt(graph, place(0, -3), 90).side, 3, 0.05); near(surfaceAt(graph, place(0, -3), 270).side, -3, 0.05);
  assert.equal(surfaceAt(graph, place(700, -540)).name, "Stand A12");
  const r = surfaceAt(graph, place(0, 3)); assert.equal(r.kind, "runway"); near(Math.abs(r.side), 3, 0.05);
});

test("spoken and typed ATC clearances", () => {
  const pick = c => c && [c.tokens, c.hold, c.cross, c.to];
  assert.deepEqual(pick(clearanceFromMessage("AIC672, taxi to holding point runway 07 via K, A, B. Contact tower 118.1")), [["K", "A", "B"], "07", [], ""]);
  assert.deepEqual(pick(clearanceFromMessage("BAW12 runway 27L, taxi via Alpha, Bravo 2, cross runway 27R, hold short of runway 27L")), [["A", "B2"], "27L", ["27R"], ""]);
  assert.deepEqual(pick(clearanceFromMessage("Speedbird taxi to stand 512 via Lima Kilo")), [["L", "K"], "", [], "512"]);
  assert.deepEqual(pick(clearanceFromMessage("AIC672 taxi holding point B1 runway 07 via K A B")), [["K", "A", "B"], "B1", [], ""]);
  assert.equal(clearanceFromMessage("AIC672 contact ground 121.9"), null);
  assert.equal(clearanceFromMessage("Cleared to VOMM via flight planned route"), null);
  assert.deepEqual(parseClearance("alpha one, hold short runway one eight left").tokens, ["A1"]);
  assert.equal(parseClearance("alpha one, hold short runway one eight left").hold, "18L");
});

test("alerts: approaching, holding short, on the runway, wrong surface and traffic", () => {
  const { graph } = buildSimAirport(simLayout()), alerts = createTaxiAlerts();
  const own = (x, y, headingTrue, groundSpeedKt, more = {}) => { const [longitude, latitude] = place(x, y); return { longitude, latitude, headingTrue, groundSpeedKt, onGround: true, ...more }; };
  const route = planTaxiRoute(graph, parseClearance("A B 07"), { coord: place(200, -200), heading: 270 });
  const see = (d, extra = {}) => alerts.update(d, { graph, progress: taxiProgress(route, [d.longitude, d.latitude]), ...extra });
  assert.deepEqual(see(own(200, -200, 270, 15)), []);
  const hold = see(own(-1500, -130, 0, 12));
  assert.equal(hold[0].text, "Hold short runway 07"); assert.equal(hold[0].level, "warning"); assert.equal(hold[0].fresh, true);
  assert.equal(see(own(-1500, -125, 0, 12))[0].fresh, false, "each event is announced once");
  assert.equal(alerts.update(own(-1500, -85, 0, 12), { graph })[0].text, "Approaching runway 07/25");
  // Cleared onto the runway and lined up: no "off route", just which runway and how much is left.
  assert.deepEqual(see(own(-1400, 0, 90, 30)).map(a => a.level), ["info"]);
  const lined = alerts.update(own(-1400, 0, 90, 5), { graph });
  assert.match(lined[0].text, /On runway 07 · 2900 m remaining/);
  alerts.reset();
  for (const kt of [38, 42, 43]) assert.deepEqual(alerts.update(own(200, -200, 270, kt), { graph }), []);
  assert.match(alerts.update(own(120, -200, 270, 50), { graph })[0].text, /on a taxiway/);
  alerts.reset(); // leaving the runway at 55 kt and slowing down is not a takeoff
  for (const [x, y, kt] of [[0, 0, 60], [500, -90, 55], [500, -150, 48], [400, -200, 42]]) assert.ok(!alerts.update(own(x, y, 225, kt), { graph }).some(a => a.id === "taxiway"));
  alerts.reset();
  const [longitude, latitude] = place(110, -200);
  assert.match(alerts.update(own(200, -200, 270, 12, { wingspanM: 34 }), { graph, traffic: [{ id: 9, longitude, latitude, onGround: true, wingspanM: 34, callsign: "SIA1" }] })[0].text, /Traffic ahead · SIA1 · 90 m/);
  assert.deepEqual(alerts.update(own(200, -200, 90, 12, { wingspanM: 34 }), { graph, traffic: [{ id: 9, longitude, latitude, onGround: true, wingspanM: 34 }] }), []);
});

test("runway geometry: ends, distance left and edges", () => {
  const { graph } = buildSimAirport(simLayout()), r = graph.runways[0];
  near(runwayRemaining(r, place(-1500, 0), 90), 3000, 0.5); near(runwayRemaining(r, place(-1400, 0), 270), 100, 0.5);
  assert.equal(onRunway(r, place(0, 22)), true); assert.equal(onRunway(r, place(0, 23.5)), false);
  near(runwayFrame(r, place(100, 5)).across, -5, 0.01);
});

// ---------- reading it from the simulator ----------
class Reader { // the part of node-simconnect's buffer that is used
  constructor(b) { this.b = b; this.o = 0; }
  remaining() { return this.b.length - this.o; }
  take(n, f) { if (this.remaining() < n) throw new RangeError("short"); const v = f(this.o); this.o += n; return v; }
  readFloat64() { return this.take(8, o => this.b.readDoubleLE(o)); } readFloat32() { return this.take(4, o => this.b.readFloatLE(o)); }
  readInt32() { return this.take(4, o => this.b.readInt32LE(o)); } readUint32() { return this.take(4, o => this.b.readUInt32LE(o)); }
  readString32() { return this.take(32, o => this.b.toString("utf8", o, o + 32).replace(/\0.*$/, "")); }
}
const pack = (...items) => new Reader(Buffer.concat(items.map(([t, v]) => { const b = Buffer.alloc({ d: 8, f: 4, i: 4, s: 32 }[t]); t === "d" ? b.writeDoubleLE(v) : t === "f" ? b.writeFloatLE(v) : t === "i" ? b.writeInt32LE(v) : b.write(v); return b; })));
const FacilityDataType = { AIRPORT: 0, RUNWAY: 1, TAXI_POINT: 14, TAXI_PARKING: 15, TAXI_PATH: 16, TAXI_NAME: 17, PAVEMENT: 23 };
function fakeSim(layout, { old = false } = {}) {
  const h = new EventEmitter(), defs = new Map(); let send = 0;
  h.addToFacilityDefinition = (id, text) => { if (!defs.has(id)) defs.set(id, []); defs.get(id).push(text); return ++send; };
  h.requestFacilityData = (id, request, icao) => {
    const mine = ++send, full = defs.get(id).includes("LEFT_HALF_WIDTH");
    setImmediate(() => {
      const emit = (type, data, extra = {}) => h.emit("facilityData", { userRequestId: request, uniqueRequestId: 0, parentUniqueRequestId: 0, type: FacilityDataType[type], itemIndex: 0, data, ...extra });
      if (icao !== layout.icao) return h.emit("facilityDataEnd", { userRequestId: request });
      emit("AIRPORT", pack(["d", layout.lat], ["d", layout.lon], ["f", layout.magvar], ["s", layout.name]));
      layout.runways.forEach((r, i) => {
        emit("RUNWAY", pack(["d", r.lat], ["d", r.lon], ["f", r.heading], ["f", r.length], ["f", r.width], ["i", 0], ["i", 7], ["i", 0], ["i", 25], ["i", 0]), { uniqueRequestId: 50 + i, itemIndex: i });
        if (full) for (const t of r.thresholds) emit("PAVEMENT", pack(["f", t]), { parentUniqueRequestId: 50 + i });
      });
      // Out of order on purpose: the index says where each one belongs.
      layout.points.map((p, i) => [p, i]).reverse().forEach(([p, i]) => emit("TAXI_POINT", pack(["i", p.type], ["f", p.x], ["f", p.z]), { itemIndex: i }));
      layout.parking.forEach((p, i) => emit("TAXI_PARKING", pack(["i", p.type], ["i", p.name], ["i", p.suffix], ["i", p.number], ["f", p.heading], ["f", p.radius], ["f", p.x], ["f", p.z]), { itemIndex: i }));
      layout.paths.forEach((p, i) => emit("TAXI_PATH", pack(["i", p.type], ["f", p.width], ...(full && !old ? [["f", p.left], ["f", p.right]] : []), ["i", p.runway ? 7 : 0], ["i", 0], ["i", p.start], ["i", p.end], ["i", p.name]), { itemIndex: i }));
      layout.names.forEach((n, i) => emit("TAXI_NAME", pack(["s", n]), { itemIndex: i }));
      h.emit("facilityDataEnd", { userRequestId: request });
    });
    return mine;
  };
  return h;
}
test("simulator reader decodes a whole airport, and copes with an older simulator", async () => {
  const { createFacilityReader, runwayName } = require("../electron/sim-facilities.cjs");
  const wanted = simLayout();
  for (const old of [false, true]) {
    const reader = createFacilityReader(fakeSim(wanted, { old }), { FacilityDataType }), layout = await reader.read("VOXX");
    assert.equal(layout.points.length, wanted.points.length); near(layout.points[3].x, wanted.points[3].x, 0.001);
    assert.deepEqual(layout.runways[0].ends, ["07", "25"]); assert.deepEqual(layout.names, wanted.names);
    assert.deepEqual(layout.paths.map(p => [p.type, p.start, p.end, p.name]), wanted.paths.map(p => [p.type, p.start, p.end, p.name]));
    assert.equal(planTaxiRoute(buildSimAirport(layout).graph, parseClearance("K A B 07"), { coord: place(700, -440), heading: 0 }).hold.mapped, true);
    assert.equal(await reader.read("ZZZZ"), null);
  }
  assert.equal(runwayName(9, 2), "09R"); assert.equal(runwayName(37, 0), "N");
});
test("simulator bridge streams position and traffic only while the map is open", async () => {
  const { createSimBridge } = require("../electron/sim.cjs");
  const h = new EventEmitter(), asked = [], updates = [];
  Object.assign(h, { addToDataDefinition() {}, close() {}, requestDataOnSimObject: (r, _d, _o, period) => asked.push([r, period]), requestDataOnSimObjectType: r => asked.push([r, "type"]) });
  const sc = { open: async () => ({ handle: h }), Protocol: {}, SimConnectDataType: {}, SimConnectConstants: {}, SimConnectPeriod: { NEVER: 0, VISUAL_FRAME: 2, SECOND: 4 }, SimObjectType: { AIRCRAFT: 2 }, FacilityDataType };
  const bridge = createSimBridge(() => {}, async () => sc, u => updates.push(u));
  bridge.setLive(true); await bridge.connect();
  assert.deepEqual(asked, [[1, 4], [2, 2], [3, "type"]]);
  const live = [["d", 13], ["d", 80], ["d", 90], ["d", 12], ["i", 1]];
  h.emit("simObjectData", { requestID: 2, data: pack(...live) });
  assert.deepEqual(updates[0], { type: "position", position: { latitude: 13, longitude: 80, headingTrue: 90, groundSpeedKt: 12, onGround: true } });
  h.emit("simObjectDataByType", { requestID: 3, objectID: 77, entryNumber: 1, outOf: 1, data: pack(...live, ["d", 60], ["s", "SIA1"]) });
  assert.equal(updates[1].traffic[0].callsign, "SIA1"); assert.equal(updates[1].traffic[0].wingspanM, 60);
  bridge.setLive(false); assert.deepEqual(asked.at(-1), [2, 0]);
  bridge.disconnect(); await assert.rejects(bridge.airport("VOMM"), /not connected/);
});

const way = (ref, points) => ({ type: "Feature", properties: { aeroway: "taxiway", ref, width: 20 }, geometry: { type: "LineString", coordinates: points.map(p => place(...p)) } });
test("real taxiway and stand names replace made-up ones only where they clearly match", () => {
  const layout = simLayout(); layout.names[1] = ""; layout.names[3] = "TA"; // A is unnamed, K has a made-up name
  const airport = buildSimAirport(layout), route = text => planTaxiRoute(airport.graph, parseClearance(text), place(700, -440));
  assert.match(route("K A B 07").error, /Taxiway K/);
  const osm = buildTaxiGraph([way("A", [[-1500, -203], [1500, -203]]), way("K", [[702, -200], [702, -500]]), way("Q", [[700, 300], [700, 600]]), { type: "Feature", properties: { aeroway: "parking_position", ref: "31" }, geometry: { type: "Point", coordinates: place(702, -543) } }]);
  assert.deepEqual(matchNames(airport, osm), { unnamed: 7, different: 3 }); // seven pieces of A; two of K and one stand
  useNames(airport, true);
  assert.equal(route("K A B 07").error, undefined); assert.equal(findStands(airport.graph, "31").length, 1);
  useNames(airport, false);
  assert.equal(route("TA A B 07").error, undefined); assert.equal(findStands(airport.graph, "A12").length, 1);
});
test("mapped stand lines give the exact lead-in and stopping point", () => {
  const p = (x, y) => { const [lon, lat] = place(x, y); return { lon, lat }; }, line = (id, tags, points) => ({ type: "way", id, tags, geometry: points.map(q => p(...q)) });
  // Drawn from the stand towards the taxiway on purpose. The bare point beside it is the less exact copy.
  const graph = buildTaxiGraph(surfaceFeatures([line(1, { aeroway: "taxiway", ref: "K" }, [[0, 0], [100, 0], [200, 0]]), line(2, { aeroway: "parking_position", ref: "31" }, [[100, 60], [100, 20], [100, 0]]), { type: "node", id: 3, ...p(103, 70), tags: { aeroway: "gate", ref: "31" } }]));
  assert.equal(graph.stands.length, 1);
  near(distanceM(graph.stands[0].coord, place(100, 60)), 0, 0.05); near(turnAngle(graph.stands[0].heading, 0), 0, 0.1);
  const route = planTaxiRoute(graph, parseClearance("K stand 31"), { coord: place(0, 0), heading: 90 });
  near(route.lengthM, 160, 0.3); near(distanceM(route.line.at(-1), place(100, 60)), 0, 0.05);
  const g = standAhead(graph, place(101.2, 40), 0);
  near(g.toGoM, 20, 0.05); near(g.side, 1.2, 0.05); assert.equal(g.stand.label, "31");
  assert.equal(standAhead(graph, place(101, 40), 180), null, "facing away is not parking");
  assert.equal(standAhead(graph, place(115, 40), 0), null, "a neighbouring stand is not this one");
});
