import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { sealSession, openSession, vatsimAuth } from "../lib/vatsim-auth.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeMetar } from "../js/metar.js";
import { parseOfp, toSeconds, toDate } from "../js/ofp.js";
import { simbrief, weather, events, vatsim } from "../lib/upstream.mjs";

const reply = (body, status = 200) => Promise.resolve(new Response(body, { status }));
const sample = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url)));

test("METAR: metric report", () => {
  const m = decodeMetar("VOMM 251930Z 04008KT 6000 -RA FEW018 SCT100 26/23 Q1012 NOSIG");
  assert.equal(m.wind, "040° at 8 kt");
  assert.equal(m.visibility, "6000 m");
  assert.equal(m.temp, 26);
  assert.equal(m.qnh, "1012 hPa");
  assert.deepEqual(m.weather, ["-RA"]);
  assert.equal(m.category, "MVFR");
});

test("METAR: US units, negative temperature, low ceiling", () => {
  const m = decodeMetar("KBOS 010000Z 36015G25KT 1 1/2SM SN OVC008 M02/M04 A2992 RMK SLP132");
  assert.equal(m.wind, "360° at 15 kt, gusting 25");
  assert.equal(m.visibility, "1.5 SM");
  assert.equal(m.temp, -2);
  assert.equal(m.dew, -4);
  assert.equal(m.qnh, "29.92 inHg");
  assert.equal(m.category, "IFR");
});

test("METAR: CAVOK, calm, and TEMPO groups ignored", () => {
  const m = decodeMetar("VABB 251930Z 00000KT CAVOK 24/20 Q1013 TEMPO 0500 FG");
  assert.equal(m.wind, "Calm");
  assert.equal(m.category, "VFR");
  assert.deepEqual(m.weather, []);
});

test("OFP parsing reads SimBrief field names", () => {
  const p = parseOfp(sample);
  assert.equal(p.origin.icao, "VABB");
  assert.equal(p.alternate.icao, "VOBL");
  assert.equal(p.callsign, "AIC672");
  assert.equal(p.fuel.Block, 5770);
  assert.equal(p.weights["Zero fuel"], 58000);
  assert.equal(p.enrouteSec, 5040);
  assert.equal(p.fixes.length, 2);
});

test("OFP parsing accepts the other layout", () => {
  const p = parseOfp({ origin: { icao_code: "EGLL" }, destination: { icao_code: "LFPG" }, alternates: [{ icao_code: "LFOB" }], navlog: [{ ident: "A" }] });
  assert.equal(p.alternate.icao, "LFOB");
  assert.equal(p.fixes.length, 1);
  assert.equal(toSeconds("01:24:00"), 5040);
  assert.equal(toDate("2026-12-25T19:00:00Z").getUTCHours(), 19);
  assert.throws(() => parseOfp({}));
});

test("SimBrief request accepts a Pilot ID", async () => {
  let asked;
  const r = await simbrief({ userid: "123456" }, url => { asked = url; return reply(JSON.stringify(sample)); });
  assert.equal(r.status, 200);
  assert.match(asked, /userid=123456/);
});

test("SimBrief request rejects bad input and reports upstream errors", async () => {
  assert.equal((await simbrief({ userid: "abc" })).status, 400);
  assert.equal((await simbrief({})).status, 400);
  const r = await simbrief({ userid: "1" }, () => reply('{"fetch":{"status":"Error: Unknown UserID"}}', 400));
  assert.equal(r.body.error, "Error: Unknown UserID");
});

test("weather uses VATSIM JSON METAR response", async () => {
  let asked;
  const payload = [{ id: "VOMM", metar: "METAR VOMM 251930Z 04008KT 6000 26/23 Q1012" }];
  const r = await weather({ icao: "vomm" }, url => { asked = url; return reply(JSON.stringify(payload)); });
  assert.match(asked, /metar\.vatsim\.net\/VOMM\?format=json/);
  assert.equal(r.status, 200);
  assert.equal(r.body.source, "VATSIM METAR API");
  assert.match(r.body.metar, /^VOMM/);
});

test("weather distinguishes API outage from missing report", async () => {
  assert.equal((await weather({ icao: "VOMM" }, () => Promise.reject(new Error("offline")))).status, 502);
  assert.equal((await weather({ icao: "ZZZZ" }, () => reply("[]"))).status, 404);
});

test("VATSIM events fetches and validates current event list", async () => {
  let asked;
  const payload = { data: [{ id: 10, name: "Fly-in", type: "Event", start_time: "2027-01-01T10:00:00Z", end_time: "2027-01-01T13:00:00Z", airports: [{ icao: "EGLL" }] }] };
  const r = await events(url => { asked = url; return reply(JSON.stringify(payload)); });
  assert.equal(asked, "https://my.vatsim.net/api/v2/events/latest");
  assert.equal(r.status, 200);
  assert.equal(r.body.events[0].name, "Fly-in");
  assert.equal((await events(() => reply('{"events":[]}', 200))).status, 502);
  assert.equal((await events(() => Promise.reject(new Error("offline")))).status, 502);
});
test("radar maths: distance, progress and schedule", async () => {
  const { distanceNm, progress, schedule, registration, frequencies } = await import("../js/radar-data.js");
  const zagreb = [45.743, 16.069], frankfurt = [50.026, 8.543];
  assert.ok(Math.abs(distanceNm(zagreb, frankfurt) - 399) < 6);
  const now = new Date("2026-12-25T19:52:00Z");
  const way = progress({ latitude: 48.5, longitude: 11, groundspeed: 447 }, zagreb, frankfurt, now);
  assert.ok(way.flown > 200 && way.flown < way.total && way.eta > now);
  const t = schedule("1855", "0153", now);
  assert.equal(t.std.toISOString(), "2026-12-25T18:55:00.000Z");
  assert.equal(t.sta.toISOString(), "2026-12-25T20:48:00.000Z");
  assert.equal(schedule("2350", "0100", new Date("2026-12-26T00:10:00Z")).std.getUTCDate(), 25);
  assert.equal(registration("PBN/A1 REG/B5176 SEL/ABCD"), "B5176");
  const radios = [{ callsign: "CCA837", transceivers: [{ frequency: 122880000 }, { frequency: 124850000 }] }, { callsign: "EDGG_CTR", transceivers: [{ latDeg: 50, lonDeg: 9 }] }];
  const f = frequencies("CCA837", [49, 10], radios, [{ callsign: "EDGG_CTR", frequency: "124.850", facility: 6, visual_range: 300 }]);
  assert.deepEqual(f, [{ frequency: "122.880", station: null }, { frequency: "124.850", station: "EDGG_CTR" }]);
});

test("checklists follow the aircraft type", async () => {
  const { profiles, profileFor } = await import("../js/checklists.js");
  for (const [type, key] of [["A20N", "a320"], ["B738", "b737"], ["B38M", "b737"], ["B77W", "b777"], ["B789", "b787"], ["A359", "a350"], ["E190", "ejet"], ["AT76", "turboprop"], ["C172", "ga"], ["ZZZZ", "generic"], ["", "generic"]]) {
    assert.equal(profileFor(type), key, type);
  }
  for (const profile of Object.values(profiles)) {
    for (const phase of profile.phases) {
      assert.ok(phase.items.every(i => i.length === 2 && i[0] && i[1]), phase.name);
      assert.equal(new Set(phase.items.map(i => i[0])).size, phase.items.length, "duplicate item in " + phase.name);
    }
  }
});

test("SimConnect bridge reads telemetry, ignores stale sessions and disconnects cleanly", async () => {
  const { createSimBridge } = createRequire(import.meta.url)("../electron/sim.cjs");
  const handles = [];
  const fake = () => {
    const h = new EventEmitter();
    h.fields = [];
    h.addToDataDefinition = (_id, name) => h.fields.push(name);
    h.requestDataOnSimObject = () => {};
    h.close = () => h.emit("close");
    handles.push(h);
    return h;
  };
  const sc = { open: async () => ({ handle: fake() }), Protocol: {}, SimConnectDataType: {}, SimConnectConstants: {}, SimConnectPeriod: {} };
  const bridge = createSimBridge(() => {}, async () => sc);
  await Promise.all([bridge.connect(), bridge.connect()]);
  assert.equal(handles.length, 1);
  const numbers = [47.4, 8.5, 41000, 39000, 39000, 270, 450, 280, -500];
  handles[0].emit("simObjectData", { requestID: 1, data: { readFloat64: () => numbers.shift(), readInt32: () => 0, readString32: () => "SWR1", readString256: () => "Microsoft Airbus A320" } });
  assert.equal(bridge.status().data.altitudeFt, 41000);
  assert.equal(bridge.status().data.indicatedAltitudeFt, 39000);
  assert.equal(bridge.status().data.pressureAltitudeFt, 39000);
  assert.equal(bridge.status().data.callsign, "SWR1");
  assert.equal(bridge.disconnect().message, "Disconnected.");
  assert.equal(bridge.status().data, null);
  const pending = bridge.connect();
  bridge.disconnect();
  await pending;
  assert.equal(bridge.status().connected, false);
  const failing = createSimBridge(() => {}, async () => ({ ...sc, open: async () => { throw new Error("ENOENT"); } }));
  assert.equal((await failing.connect()).state, "error");
});

test("VATSIM sessions are signed, expire and cannot be edited", async () => {
  const sealed = await sealSession({ cid: "1", exp: Date.now() + 1000 }, "secret");
  assert.equal((await openSession(sealed, "secret")).cid, "1");
  assert.equal(await openSession(sealed, "other"), null);
  assert.equal(await openSession("e30." + sealed.split(".")[1], "secret"), null);
  assert.equal(await openSession(sealed, "secret", Date.now() + 5000), null);
});

test("VATSIM sign-in rejects a wrong state and reports missing setup", async () => {
  const call = (path, env, init) => vatsimAuth(new Request("https://x.test/api/vatsim/oauth/" + path, init), env);
  const env = { VATSIM_CONNECT_CLIENT_ID: "id", VATSIM_CONNECT_CLIENT_SECRET: "s" };
  assert.equal((await call("start", {})).status, 503);
  assert.match((await call("start", env)).headers.get("location"), /^https:\/\/auth\.vatsim\.net\/oauth\/authorize\?/);
  assert.equal((await call("callback?code=a&state=b", env)).status, 400);
  assert.deepEqual(await (await call("me", {})).json(), { configured: false, connected: false });
  assert.equal((await call("logout", env)).status, 405);
  assert.equal((await call("logout", env, { method: "POST" })).status, 204);
});

test("VATSIM public network and audio-client feeds are routed and returned", async () => {
  const network = { general: { update_timestamp: "2026-12-26T10:00:00Z" }, pilots: [{ callsign: "AAL123", latitude: 1, longitude: 2, flight_plan: { departure: "VOMM", arrival: "VIDP" } }], controllers: [{ callsign: "VOMM_TWR", frequency: "118.100" }], atis: [], servers: [], prefiles: [], facilities: [], ratings: [], pilot_ratings: [], military_ratings: [] };
  const audio = [{ callsign: "VOMM_TWR", transceivers: [{ id: 1, frequency: 118100000, latDeg: 12.99, lonDeg: 80.18, heightMslM: 15, heightAglM: 12 }] }];
  let urls = [];
  const fetcher = url => { urls.push(url); return reply(JSON.stringify(url.endsWith("transceivers-data.json") ? audio : network)); };
  const n = await vatsim({ feed: "data" }, fetcher);
  const a = await vatsim({ feed: "transceivers" }, fetcher);
  assert.equal(n.status, 200); assert.equal(n.body.pilots[0].callsign, "AAL123");
  assert.equal(n.body.controllers[0].frequency, "118.100");
  assert.equal(a.status, 200); assert.equal(a.body[0].transceivers[0].frequency, 118100000);
  assert.deepEqual(urls, ["https://data.vatsim.net/v3/vatsim-data.json", "https://data.vatsim.net/v3/transceivers-data.json"]);
  assert.equal((await vatsim({ feed: "unknown" }, fetcher)).status, 400);
  assert.equal((await vatsim({ feed: "data" }, () => reply("bad json"))).status, 502);
});
