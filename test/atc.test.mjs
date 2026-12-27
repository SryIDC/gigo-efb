import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVatspy, createAtcZones, createZoneWatcher, sayFrequency, inside } from "../js/atc-zones.js";
import { zoneName } from "../js/ui.js";

// A few lines in the VATSpy.dat format, with square test boundaries.
const vatspy = parseVatspy(`[Countries]
India|VO|Control
Testland|TT|
[Airports]
;comment
VOMM|Chennai Intl|12.99|80.17|MAA|VOMF|0
TTAA|New Town-Old Field Intl|50|0|NTO|TTTT|0
[FIRs]
VOMF|Chennai||VOMF
VOMF-S|Lower South (East) - Chennai|VOMF_S|VOMF-S
TTTT|Test Radar|TST|TTTT
[UIRs]
GRP|Group Upper Control|VOMF,TTTT`);
const square = (id, w, s, e, n) => ({ type: "Feature", properties: { id }, geometry: { type: "MultiPolygon", coordinates: [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]] } });
const boundaries = { features: [square("VOMF", 75, 5, 90, 20), square("VOMF-S", 75, 5, 90, 10), square("TTTT", -5, 45, 5, 55)] };
const zones = createAtcZones({ vatspy, boundaries, approach: async p => (p === "NTO" ? { properties: { name: "Newtown Director" }, geometry: square("x", -1, 49, 1, 51).geometry } : null) });
const c = (callsign, facility, frequency) => ({ callsign, facility, frequency });
const online = [c("VOMF_CTR", 6, "125.900"), c("VOMM_APP", 5, "127.900"), c("VOMM_TWR", 4, "118.100"), c("VOMM_GND", 3, "121.900"), c("VOMM_DEL", 2, "121.750"), c("VOMM_ATIS", 4, "126.400"), c("AB_OBS", 0, "199.998"), c("VOMF_S_CTR", 6, "199.998")];
const d = (lon, lat, more = {}) => ({ at: [lon, lat], onGround: false, altitudeFt: 36000, altitudeAglFt: 36000, groundSpeedKt: 450, verticalSpeedFpm: 0, ...more });
const names = async (where, list = online) => (await zones.at(where, list)).map(s => `${s.name} ${s.frequency}`);

test("the controller to talk to, from the stand to the cruise", async () => {
  const chennai = [80.17, 12.99];
  assert.equal((await names(d(...chennai, { onGround: true, groundSpeedKt: 0, altitudeFt: 50 })))[0], "Chennai Delivery 121.750");
  assert.equal((await names(d(...chennai, { onGround: true, groundSpeedKt: 12, altitudeFt: 50 })))[0], "Chennai Ground 121.900");
  assert.equal((await names(d(...chennai, { altitudeFt: 1500, altitudeAglFt: 1450 })))[0], "Chennai Tower 118.100");
  assert.equal((await names(d(80.3, 13.2, { altitudeFt: 9000, altitudeAglFt: 9000 })))[0], "Chennai Approach 127.900");
  assert.deepEqual(await names(d(80.3, 13.2)), ["Chennai Control 125.900"]);
  assert.deepEqual(await names(d(60, 13)), []);
});
test("names: country endings, own endings, sectors, groups, approach areas and short codes", async () => {
  assert.deepEqual(await names(d(0, 50), [c("TST_CTR", 6, "130.000")]), ["Test Radar 130.000"]);
  assert.deepEqual(await names(d(80, 7), [c("VOMF_S_CTR", 6, "132.7")]), ["Chennai Control 132.700"]);
  assert.deepEqual(await names(d(80, 15), [c("VOMF_S_CTR", 6, "132.7")]), [], "a sector covers only its own part");
  assert.deepEqual(await names(d(0, 50), [c("GRP_FSS", 1, "131.8")]), ["Group Upper Control 131.800"]);
  assert.deepEqual(await names(d(0.9, 50.9, { altitudeFt: 5000 }), [c("NTO_APP", 5, "119.1")]), ["Newtown Director 119.100"]);
  assert.deepEqual(await names(d(1.2, 50, { altitudeFt: 5000 }), [c("NTO_APP", 5, "119.1")]), [], "outside the published area");
  assert.deepEqual(await names(d(0, 50, { onGround: true, groundSpeedKt: 5, altitudeFt: 0 }), [c("NTO_TWR", 4, "118.5")]), ["New Town Tower 118.500"]);
  assert.deepEqual(await names(d(0, 50, { altitudeFt: 3000, altitudeAglFt: 9000, verticalSpeedFpm: 1500 }), [c("NTO_APP", 5, "119.1"), c("NTO_DEP", 5, "120.2")]), ["New Town Departure 120.200", "Newtown Director 119.100"]);
});
test("callouts: once on entering, not on a brush with the boundary, again after a while", () => {
  const w = createZoneWatcher({ again: 60000 }), a = { callsign: "A_CTR", frequency: "1" }, b = { callsign: "B_CTR", frequency: "2" };
  assert.equal(w.update(a, 0), null); assert.equal(w.update(a, 5000), a); assert.equal(w.update(a, 10000), null);
  assert.equal(w.update(b, 15000), null); assert.equal(w.update(a, 20000), null, "one sample across the line is ignored");
  w.update(b, 25000); assert.equal(w.update(b, 30000), b);
  w.update(a, 35000); assert.equal(w.update(a, 40000), null, "back within a minute stays quiet");
  w.update(null, 45000); w.update(null, 50000); w.update(b, 200000); assert.equal(w.update(b, 205000), b);
});
test("frequencies are read the way controllers say them", () => {
  assert.equal(sayFrequency("125.900"), "one two five decimal niner");
  assert.equal(sayFrequency("118.105"), "one one eight decimal one zero five");
  assert.equal(sayFrequency("122.000"), "one two two decimal zero");
});
test("boundaries with holes", () => {
  const g = { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]] };
  assert.equal(inside(g, [2, 2]), true); assert.equal(inside(g, [5, 5]), false); assert.equal(inside(g, [11, 5]), false);
});
test("the clock names the time zone", () => {
  const winter = new Date("2026-12-27T09:00:00Z"), summer = new Date("2026-07-01T09:00:00Z");
  for (const [zone, name] of [["Asia/Calcutta", "IST"], ["Asia/Kolkata", "IST"], ["Asia/Dubai", "GST"], ["Europe/Berlin", "CET"], ["America/New_York", "EST"], ["Asia/Singapore", "SGT"], ["Australia/Sydney", "AEDT"]]) assert.equal(zoneName(winter, zone), name);
  assert.equal(zoneName(summer, "Europe/Berlin"), "CEST"); assert.equal(zoneName(summer, "America/New_York"), "EDT");
  assert.match(zoneName(winter, "America/Sao_Paulo"), /^UTC-3$/);
});
