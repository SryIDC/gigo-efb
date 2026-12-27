import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { move } from "../js/geo.js";
import { parseClearance, surfaceFeatures, buildTaxiGraph, planTaxiRoute, taxiProgress, surfaceAt } from "../js/taxi-route.js";
import { createFlightMonitor, scoreLanding } from "../js/flight-monitor.js";
import { weather, vatsimStream } from "../lib/upstream.mjs";
import { sealSession } from "../lib/vatsim-auth.mjs";
import worker from "../worker.js";
const require = createRequire(import.meta.url);

// ---------- taxi assistant ----------
// Runway 07/25 runs west to east. Taxiway A is parallel, 200 m south. B, C and D join the two
// at the west end, the middle and the east end. Taxilane K leaves the apron and meets A.
const pos = (x, y) => move([80.17, 12.99], x, y);
const at = (x, y) => { const [lon, lat] = pos(x, y); return { lat, lon }; };
let nextId = 1;
const way = (tags, points) => ({ type: "way", id: nextId++, tags, geometry: points.map(p => at(...p)) });
const row = y => Array.from({ length: 31 }, (_, i) => [-1500 + i * 100, y]);
const airport = (extra = []) => [
  way({ aeroway: "runway", ref: "07/25" }, row(0)), way({ aeroway: "taxiway", ref: "A" }, row(-200)),
  way({ aeroway: "taxiway", ref: "B" }, [[-1500, -200], [-1500, -100], [-1500, 0]]),
  way({ aeroway: "taxiway", name: "Taxiway C" }, [[0, -200], [0, -100], [0, 0]]),
  way({ aeroway: "taxiway", ref: "D" }, [[1500, -200], [1500, -100], [1500, 0]]),
  way({ aeroway: "taxilane", ref: "K" }, [[700, -500], [700, -400], [700, -300], [700, -200]]),
  way({ aeroway: "taxiway", ref: "Z" }, [[0, 0], [0, 100], [0, 200]]), ...extra
];
const graphOf = elements => buildTaxiGraph(surfaceFeatures(elements));
const near = (actual, expected, within = 5) => assert.ok(Math.abs(actual - expected) <= within, `${actual} is not within ${within} of ${expected}`);

test("clearance text: full phrases, filler words, runways and repeats", () => {
  const parse = text => { const { tokens, hold } = parseClearance(text); return { tokens, hold }; };
  assert.deepEqual(parse("H K M RWY 18L"), { tokens: ["H", "K", "M", "18L"], hold: "" });
  assert.deepEqual(parse("Taxi via H, K, M, hold short of runway 18L"), { tokens: ["H", "K", "M"], hold: "18L" });
  assert.deepEqual(parseClearance("a → b → a - 7").tokens, ["A", "B", "A", "07"]);
  assert.deepEqual(parse("  "), { tokens: [], hold: "" });
});

test("taxi route follows the clearance from the aircraft and stops short of the runway", () => {
  const graph = graphOf(airport());
  const route = planTaxiRoute(graph, parseClearance("K A B RWY 07"), pos(700, -450));
  assert.equal(route.error, undefined);
  assert.deepEqual(route.legs.map(l => l.token), ["K", "A", "B"]);
  // 250 m of K from the aircraft itself, 2200 m of A and 200 m of B, less the 90 m stop.
  near(route.lengthM, 250 + 2200 + 200 - 90, 3);
  assert.equal(route.hold.mapped, false);
  near(route.hold.coord[1], pos(-1500, -90)[1], 1e-5);
  assert.deepEqual(route.crossings, []);
  // A cleared taxiway decides the way, even when another one is shorter.
  assert.ok(planTaxiRoute(graph, parseClearance("K A C 07"), pos(700, -450)).lengthM < route.lengthM);
});

test("taxi route uses a mapped holding position and reports runway crossings", () => {
  const graph = graphOf(airport([{ type: "node", id: 9000, ...at(-1500, -120), tags: { aeroway: "holding_position", ref: "B1" } }]));
  const route = planTaxiRoute(graph, { tokens: ["K", "A", "B"], hold: "25" }, pos(700, -450));
  assert.equal(route.hold.mapped, true);
  assert.equal(route.hold.label, "B1");
  near(route.hold.coord[1], pos(0, -120)[1], 1e-5);
  assert.deepEqual(planTaxiRoute(graph, parseClearance("A C Z")).crossings.map(c => [c.name, c.cleared]), [["07/25", false]]);
  assert.equal(planTaxiRoute(graph, parseClearance("A C cross runway 07 Z")).crossings[0].cleared, true);
});

test("taxi route refuses unknown and unconnected taxiways instead of guessing", () => {
  const graph = graphOf(airport([way({ aeroway: "taxiway", ref: "X" }, [[3000, 3000], [3100, 3000]])]));
  assert.match(planTaxiRoute(graph, parseClearance("A Q")).error, /Taxiway Q is not in the data/);
  assert.match(planTaxiRoute(graph, parseClearance("A 18L")).error, /Runway 18L is not in the data/);
  assert.match(planTaxiRoute(graph, parseClearance("A X")).error, /do not connect/);
  assert.match(planTaxiRoute(graphOf([]), parseClearance("A")).error, /no taxiway centrelines/);
});

test("taxi progress names the surface, the next turn and the distance left", () => {
  const graph = graphOf(airport());
  const route = planTaxiRoute(graph, parseClearance("K A B 07"), pos(700, -500));
  const p = taxiProgress(route, pos(200, -203));
  near(p.offM, 3, 1);
  assert.equal(p.next, "B");
  near(p.nextM, 1700, 10);
  assert.equal(p.turn, "right");
  assert.equal(p.stop.token, "07");
  assert.equal(surfaceAt(graph, pos(200, -203)).name, "A");
  assert.equal(surfaceAt(graph, pos(200, 0)).name, "RWY 07/25");
  assert.equal(surfaceAt(graph, pos(200, -400)).name, "");
});

test("a large airport is routed quickly", () => {
  const big = [];
  for (let r = 0; r < 60; r++) big.push(way({ aeroway: "taxiway", ref: `T${r}` }, Array.from({ length: 200 }, (_, i) => [i * 20, r * 60])));
  for (let c = 0; c < 20; c++) big.push(way({ aeroway: "taxiway", ref: `L${c}` }, Array.from({ length: 60 }, (_, r) => [c * 200, r * 60])));
  const started = performance.now(), graph = graphOf(big);
  assert.equal(planTaxiRoute(graph, parseClearance("T0 L5 T30 L12 T59")).error, undefined);
  assert.ok(performance.now() - started < 1500);
});

test("surface import keeps every member of a relation and lists a shared way once", () => {
  const ring = x => [[x, 0], [x + 50, 0], [x + 50, 50], [x, 50], [x, 0]].map(p => at(...p));
  const relation = { type: "relation", id: 5, tags: { aeroway: "apron" }, members: [{ type: "way", ref: 71, role: "outer", geometry: ring(0) }, { type: "way", ref: 72, role: "outer", geometry: ring(100) }, { type: "way", ref: 73, role: "inner", geometry: ring(10) }] };
  assert.equal(surfaceFeatures([{ type: "way", id: 71, tags: { aeroway: "apron" }, geometry: ring(0) }, relation]).length, 2);
});

// ---------- flight monitor ----------
const fly = (steps, events = {}) => {
  const seen = { takeoff: [], landing: [], goAround: [] };
  const monitor = createFlightMonitor({ onTakeoff: e => seen.takeoff.push(e), onLanding: e => seen.landing.push(e), onGoAround: e => seen.goAround.push(e), ...events });
  let now = 1e12;
  for (const [seconds, sample] of steps) for (let i = 0; i < seconds; i++) {
    now += 1000;
    monitor.sample(sample && { latitude: 13, longitude: 80, altitudeFt: 1000, headingTrue: 70, groundSpeedKt: 140, indicatedAirspeedKt: 140, verticalSpeedFpm: 0, onGround: false, altitudeAglFt: null, touchdownFps: 0, ...(typeof sample === "function" ? sample(i) : sample) }, now);
  }
  return seen;
};
const roll = { onGround: true, altitudeFt: 50, groundSpeedKt: 110 }, slow = { onGround: true, altitudeFt: 50, groundSpeedKt: 10 };

test("landing: one report, with the simulator's touchdown rate and bounces", () => {
  const seen = fly([[20, { verticalSpeedFpm: -700 }], [1, { ...roll, touchdownFps: 2.5 }], [2, { verticalSpeedFpm: 100, touchdownFps: 2.5 }], [8, { ...roll, touchdownFps: 4 }], [5, { ...slow, touchdownFps: 4 }]]);
  assert.equal(seen.landing.length, 1);
  assert.equal(seen.takeoff.length, 0, "a bounce is not a takeoff");
  assert.equal(seen.landing[0].vs, -240);
  assert.equal(seen.landing[0].bounces, 1);
  assert.equal(seen.landing[0].measured, true);
});
test("landing: falls back to the last airborne sample, and touch and go gives a landing and a takeoff", () => {
  const seen = fly([[20, { verticalSpeedFpm: -150 }], [3, roll], [8, { verticalSpeedFpm: 900 }]]);
  assert.equal(seen.landing[0].vs, -150);
  assert.equal(seen.landing[0].measured, false);
  assert.equal(seen.landing[0].touchAndGo, true);
  assert.equal(seen.takeoff.length, 1);
});
test("takeoff is confirmed once, and loading a flight or a menu records nothing", () => {
  const seen = fly([[5, slow], [15, roll], [10, { verticalSpeedFpm: 1500 }]]);
  assert.equal(seen.takeoff.length, 1);
  assert.equal(seen.takeoff[0].label, "Butter");
  assert.deepEqual(fly([[10, {}], [2, { latitude: 0, longitude: 0 }], [10, slow]]).landing, []);
  assert.deepEqual(fly([[10, {}], [10, { ...slow, latitude: 40 }]]).landing, []);
  assert.deepEqual(fly([[10, {}], [1, null], [10, slow]]).landing, []);
});
test("go-around needs a sustained descent and climb, over seconds rather than one sample", () => {
  const approach = [20, i => ({ altitudeFt: 1500 - i * 12, altitudeAglFt: 1400 - i * 12, verticalSpeedFpm: -720 })];
  const levelOff = [4, i => ({ altitudeFt: 1270, altitudeAglFt: 1170, verticalSpeedFpm: -200 + i * 150 })];
  const climb = [15, i => ({ altitudeFt: 1270 + i * 30, altitudeAglFt: 1170 + i * 30, verticalSpeedFpm: 1800 })];
  assert.equal(fly([approach, levelOff, climb]).goAround.length, 1);
  assert.equal(fly([approach, levelOff, [30, { altitudeFt: 1270, altitudeAglFt: 1170 }]]).goAround.length, 0);
  assert.equal(fly([approach, [10, roll], climb]).goAround.length, 0);
});
test("landing score falls with rate and bounces", () => {
  assert.equal(scoreLanding({ fpm: 100 }).label, "Butter");
  assert.equal(scoreLanding({ fpm: -180 }).label, "Smooth");
  assert.equal(scoreLanding({ fpm: 700 }).label, "Rough");
  assert.equal(scoreLanding({ fpm: 100, bounces: 2 }).score, scoreLanding({ fpm: 100 }).score - 16);
});

// ---------- vPilot bridge ----------
test("vPilot bridge needs its token, sorts messages and writes the plugin settings", async () => {
  const { createVpilotBridge, loadToken } = require("../electron/vpilot-bridge.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gigo-vpilot-"));
  try {
    const token = loadToken(path.join(dir, "token")), configFile = path.join(dir, "FLIGHTDECK", "vpilot-bridge.ini");
    assert.equal(loadToken(path.join(dir, "token")), token, "the token survives a restart");
    fs.mkdirSync(path.dirname(configFile)); fs.writeFileSync(configFile, "token=old\r\ncustom=1\r\n");
    const events = [], bridge = createVpilotBridge({ token, port: 0, configFile });
    const { port, running } = await bridge.start(e => events.push(e));
    assert.equal(running, true);
    const ini = fs.readFileSync(configFile, "utf8");
    assert.match(ini, new RegExp(`token=${token}`)); assert.match(ini, /custom=1/); assert.doesNotMatch(ini, /token=old/);
    const call = (method, url, headers = {}, body) => new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, res => { let text = ""; res.on("data", c => (text += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text })); });
      req.on("error", reject); req.end(body);
    });
    const open = await call("GET", "/messages");
    assert.equal(open.status, 401); assert.equal(open.headers["access-control-allow-origin"], undefined);
    assert.equal((await call("POST", "/message", { "x-flightdeck-token": "wrong" }, "{}")).status, 401);
    const send = body => call("POST", "/message", { "x-flightdeck-token": token }, JSON.stringify(body));
    assert.equal((await send({ type: "selcal", from: "EGGX_FSS", message: "SELCAL alert" })).status, 202);
    assert.equal((await send({ type: "status", from: "BAW1", message: "vPilot connected" })).status, 202);
    assert.equal((await send({ type: "radio" })).status, 400);
    assert.deepEqual(bridge.list().map(m => m.type), ["selcal"]);
    assert.deepEqual(bridge.status().network, { connected: true, callsign: "BAW1" });
    assert.equal(bridge.markRead()[0].unread, false);
    // Replies: refused without the plugin's token, handed over once, and reported back.
    assert.equal((await call("GET", "/outbox")).status, 401);
    const poll = call("GET", "/outbox", { "x-flightdeck-token": token }), reply = bridge.send({ type: "private", to: "eggx_fss", text: "Thanks\n and bye" });
    const [id, type, to, text] = (await poll).text.split("\t");
    assert.deepEqual([type, to, Buffer.from(text, "base64").toString()], ["private", "EGGX_FSS", "Thanks and bye"]);
    await call("POST", "/sent", { "x-flightdeck-token": token }, JSON.stringify({ id, error: "" }));
    assert.deepEqual(await reply, { ok: true }); assert.equal(bridge.list()[0].mine, true);
    assert.match((await bridge.send({ type: "private", to: "not a callsign", text: "x" })).error, /callsign/);
    await send({ type: "status", connected: false, from: "BAW1", message: "status" });
    assert.match((await bridge.send({ type: "radio", text: "x" })).error, /not connected to VATSIM/);
    assert.equal(bridge.stop().running, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("vPilot installer finds vPilot, installs, updates and moves a stray file aside", () => {
  const { createVpilotInstaller, PLUGIN } = require("../electron/vpilot-install.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gigo-install-"));
  try {
    const source = path.join(dir, PLUGIN), home = path.join(dir, "Local", "vPilot"), installer = createVpilotInstaller({ source, env: { LOCALAPPDATA: path.join(dir, "Local") } });
    assert.match(installer.install().error, /without the plugin/);
    fs.writeFileSync(source, "v1"); assert.equal(installer.install().needsFolder, true);
    fs.mkdirSync(path.join(home, "Plugins"), { recursive: true }); fs.writeFileSync(path.join(home, "vPilot.exe"), "");
    const stray = path.join(home, "Plugins", "RossCarlson.Vatsim.Vpilot.Plugins.dll"); fs.writeFileSync(stray, "x");
    assert.equal(installer.status().stray.length, 1);
    const done = installer.install({ moveStray: true });
    assert.equal(done.ok && done.current && !done.stray.length && fs.existsSync(stray + ".disabled"), true);
    fs.writeFileSync(source, "v2"); assert.equal(installer.status().installed && !installer.status().current, true);
    assert.equal(installer.install().current, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- server ----------
const METAR = JSON.stringify([{ id: "VOMM", metar: "VOMM 251930Z 04008KT 6000 26/23 Q1012" }]);
test("weather adds the TAF and still works without it", async () => {
  const answer = taf => url => Promise.resolve(url.includes("/taf") ? taf() : new Response(METAR));
  assert.match((await weather({ icao: "VOMM" }, answer(() => new Response("TAF VOMM 251700Z 2518/2624 05008KT 6000\n  TEMPO 2520/2522 3000 BR\n")))).body.taf, /^TAF VOMM[\s\S]+TEMPO/);
  for (const bad of [() => new Response("", { status: 503 }), () => new Response("<html>"), () => Promise.reject(new Error("offline"))]) {
    const r = await weather({ icao: "VOMM" }, answer(bad));
    assert.equal(r.status, 200); assert.equal(r.body.taf, "");
  }
});
test("Worker streams the VATSIM feed unparsed", async () => {
  const r = await vatsimStream({ feed: "data" }, async () => new Response('{"pilots":[]}'));
  assert.equal(await r.text(), '{"pilots":[]}'); assert.match(r.headers.get("content-type"), /json/);
  assert.equal((await vatsimStream({ feed: "x" })).status, 400);
  assert.equal((await vatsimStream({ feed: "data" }, async () => { throw new Error("offline"); })).status, 502);
});
test("Worker shows VATSIM account events only to the member they are about", async () => {
  const store = [{ memberId: 1, action: "a" }, { memberId: 2, action: "b" }];
  const env = { VATSIM_CONNECT_CLIENT_SECRET: "s", VATSIM_WEBHOOK_KEY: "key", VATSIM_EVENTS: { get: async () => store, put: async () => {} } };
  const get = headers => worker.fetch(new Request("https://x.test/api/vatsim/events", { headers }), env);
  assert.equal((await get({})).status, 401);
  const session = await sealSession({ cid: "2", exp: Date.now() + 60000 }, "s");
  assert.deepEqual((await (await get({ Cookie: `flightdeck_vatsim_session=${session}` })).json()).events, [store[1]]);
  const hook = auth => worker.fetch(new Request("https://x.test/api/vatsim/webhook", { method: "POST", headers: { Authorization: auth }, body: '{"resource":1,"actions":[]}' }), env);
  assert.equal((await hook("Token wrong")).status, 401); assert.equal((await hook("Token key")).status, 200); assert.equal((await hook("key")).status, 200);
});

// ---------- guards for bugs that came back more than once ----------
test("map line caps and joins are layout properties, or MapLibre drops the whole layer", () => {
  for (const file of ["js/taxi.js", "js/app.js", "js/radar.js"]) {
    assert.doesNotMatch(fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), /paint:\s*\{[^}]*"line-(cap|join)"/, file);
  }
});
test("custom launcher accepts real Windows program paths", () => {
  const source = fs.readFileSync(new URL("../electron/main.cjs", import.meta.url), "utf8");
  const [, body, flags] = source.match(/if \(!\/(.+?)\/(i)\.test\(file\)\)/);
  const allowed = new RegExp(body, flags);
  assert.ok(allowed.test("C:\\Program Files\\Tool\\app.exe")); assert.ok(!allowed.test("C:\\notes.txt"));
});
