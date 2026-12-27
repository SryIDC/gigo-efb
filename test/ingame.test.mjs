import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createTouchdownWatcher, runwayTouch } from "../js/touchdown.js";
import { runwayWind } from "../js/metar.js";
import { nextFix } from "../js/instruments.js";
import { place } from "./sim-layout.mjs";
const require = createRequire(import.meta.url);
const { createGameBridge, cleanLive } = require("../electron/game-bridge.cjs"), { createGameInstaller, PACKAGE, APP_DIR } = require("../electron/game-install.cjs");
let WebSocket = null;
try { WebSocket = require("ws"); } catch (error) { if (process.env.CI) throw error; }
const needsWs = { skip: WebSocket ? false : "run npm install to test the in-game link" };

const runway = { name: "07/25", ends: ["07", "25"], centre: place(0, 0), heading: 90, length: 3000, width: 45, thresholds: [0, 200] };
const opened = (url, headers) => new Promise(done => { const s = new WebSocket(url, { headers }); s.on("open", () => done(s)); s.on("error", () => done(null)); });
const next = (socket, type) => new Promise(done => { const on = data => { const m = JSON.parse(data); if (m.t === type) { socket.off("message", on); done(m); } }; socket.on("message", on); });

test("the game bridge refuses web pages and wrong keys, and accepts the game", needsWs, async () => {
  const bridge = createGameBridge({ port: 0 }), { port } = await bridge.start(), url = `ws://127.0.0.1:${port}/game`;
  assert.equal(await opened(`${url}?token=${bridge.token}`, { Origin: "https://evil.example" }), null);
  assert.equal(await opened(`${url}?token=wrong`, { Origin: "coui://html_ui" }), null);
  assert.equal(await opened(url), null, "no key and no origin");
  for (const s of [await opened(`${url}?token=${bridge.token}`), await opened(url, { Origin: "coui://html_ui" })]) { assert.ok(s); s.terminate(); }
  bridge.stop();
});
test("the game bridge shares state, answers requests and passes clean aircraft data", needsWs, async () => {
  const events = [], bridge = createGameBridge({ port: 0, version: "1.0", publish: e => events.push(e), actions: { double: async ({ n }) => n * 2, fail: async () => { throw new Error("No."); } } });
  const { port } = await bridge.start(); bridge.set("flight", { callsign: "AIC672" });
  const s = await opened(`ws://127.0.0.1:${port}/game?token=${bridge.token}`), send = m => s.send(typeof m === "string" ? m : JSON.stringify(m));
  let wait = next(s, "welcome"); send({ t: "hello", version: "1.0" }); assert.equal((await wait).state.flight.callsign, "AIC672"); assert.equal(bridge.status().connected, true);
  wait = next(s, "set"); bridge.set("flight", { callsign: "AIC672" }); bridge.set("checks", { a: 1 }); assert.equal((await wait).key, "checks", "an unchanged value is not sent again");
  wait = next(s, "answer"); send({ t: "ask", id: 1, name: "double", args: { n: 21 } }); assert.equal((await wait).data, 42);
  wait = next(s, "answer"); send({ t: "ask", id: 2, name: "fail" }); assert.equal((await wait).error, "No.");
  wait = next(s, "answer"); send({ t: "ask", id: 3, name: "constructor" }); assert.match((await wait).error, /does not know/);
  send("not json"); wait = next(s, "answer"); send({ t: "live", d: { latitude: 13, longitude: 80, pitch: "x", bank: 5, evil: 1 } }); send({ t: "ask", id: 4, name: "double", args: { n: 1 } }); await wait;
  assert.deepEqual(events.find(e => e.type === "live").data, { latitude: 13, longitude: 80, pitch: null, bank: 5 });
  s.close(); await new Promise(done => setTimeout(done, 80));
  assert.equal(events.at(-1).status.connected, false); assert.ok(events.some(e => e.type === "live" && e.data === null), "the aircraft is gone with the link");
  assert.equal(cleanLive({ latitude: 200, longitude: 1 }), null); bridge.stop();
});
test("a tablet that the game does not draw stays linked, and only a dead one is dropped", needsWs, async () => {
  const events = [], bridge = createGameBridge({ port: 0, publish: e => events.push(e), pingMs: 20, silentMs: 150, staleMs: 60 }), { port } = await bridge.start(), wait = ms => new Promise(done => setTimeout(done, ms));
  const s = await opened(`ws://127.0.0.1:${port}/game?token=${bridge.token}`); s.send(JSON.stringify({ t: "live", d: { latitude: 13, longitude: 80 } }));
  await wait(400); assert.equal(bridge.status().connected, true, "it says nothing, but it answers the ping");
  assert.deepEqual(events.filter(e => e.type === "live").map(e => e.data && e.data.latitude), [13, null], "old positions are not shown as live");
  s.pong = () => {}; s._receiver.removeAllListeners("ping"); await wait(400); assert.equal(bridge.status().connected, false, "a crashed game does not answer");
  s.terminate(); bridge.stop();
});
test("without the in-game link the rest of the app carries on", async () => {
  const bridge = createGameBridge({ port: 0, load: () => { throw new Error("Cannot find module 'ws'"); } }), status = await bridge.start();
  assert.equal(status.running, false); assert.equal(status.connected, false); assert.match(status.error, /npm install/);
  bridge.set("flight", { callsign: "AIC672" }); bridge.stop();
  const none = createGameInstaller({ source: path.join(os.tmpdir(), "no-such-folder"), link: () => ({ port: 1, token: "" }), env: {} });
  assert.equal(none.status().available, false); assert.match(none.install().error, /without the in-game version/);
});
test("the in-game version installs into the folder that the simulator itself names", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "msfs-")), source = path.join(base, "source"), steam = path.join(base, "Roaming", "Microsoft Flight Simulator 2024"), community = path.join(base, "Drive D", "MSFS", "Community");
  fs.mkdirSync(path.join(source, APP_DIR), { recursive: true }); fs.mkdirSync(steam, { recursive: true }); fs.mkdirSync(community, { recursive: true });
  fs.writeFileSync(path.join(source, "manifest.json"), "{}"); fs.writeFileSync(path.join(source, "layout.json"), "{}"); fs.writeFileSync(path.join(source, APP_DIR, "FlightEFB.js"), "one"); fs.writeFileSync(path.join(source, APP_DIR, "link.js"), "default");
  let token = "abc"; const installer = createGameInstaller({ source, link: () => ({ port: 1234, token }), env: { APPDATA: path.join(base, "Roaming"), LOCALAPPDATA: path.join(base, "Local") } });
  assert.equal(installer.install().needsFolder, true);
  fs.writeFileSync(path.join(steam, "UserCfg.opt"), `{Video\n}\nInstalledPackagesPath "${path.join(base, "Drive D", "MSFS")}"\n`);
  const other = path.join(community, "someone-elses-addon"); fs.mkdirSync(other);
  const done = installer.install(), target = path.join(community, PACKAGE); assert.equal(done.ok, true); assert.equal(done.current, true);
  assert.match(fs.readFileSync(path.join(target, APP_DIR, "link.js"), "utf8"), /"port":1234,"token":"abc"/);
  const layout = JSON.parse(fs.readFileSync(path.join(target, "layout.json"), "utf8")).content;
  assert.deepEqual(layout.map(f => f.path).sort(), [`${APP_DIR}/FlightEFB.js`, `${APP_DIR}/link.js`]); for (const f of layout) assert.equal(fs.statSync(path.join(target, f.path)).size, f.size);
  fs.writeFileSync(path.join(source, APP_DIR, "FlightEFB.js"), "two"); assert.equal(installer.status().current, false, "a new version is noticed"); installer.install(); assert.equal(installer.status().current, true);
  token = "def"; assert.equal(installer.status().current, false, "so is a changed key");
  assert.equal(installer.remove().installed, false); assert.ok(fs.existsSync(other), "other add-ons stay");
  fs.rmSync(base, { recursive: true });
});
test("touchdown is measured from the threshold and the centreline, in both directions", () => {
  assert.deepEqual(runwayTouch([runway], place(-1100, 2), 91), { runway: "07", pastThresholdM: 400, offCentreM: -2, remainingM: 2600 });
  // Landing the other way: 200 m displaced threshold, and north is now on the right.
  assert.deepEqual(runwayTouch([runway], place(900, 2), 271), { runway: "25", pastThresholdM: 400, offCentreM: 2, remainingM: 2400 });
  assert.equal(runwayTouch([runway], place(0, 300), 90), null);
});
test("touchdown takes the attitude just before the wheels meet and the highest load just after", () => {
  const out = [], watch = createTouchdownWatcher(t => out.push(t)), [longitude, latitude] = place(-1100, 0), d = { latitude, longitude, headingTrue: 93, trackTrue: 90, indicatedAirspeedKt: 136, groundSpeedKt: 131, windDir: 60, windKt: 9 };
  for (let t = 0; t < 6000; t += 20) watch.sample({ ...d, onGround: false, pitch: 4.21, bank: -1.1, gForce: 1 }, [runway], t);
  for (let t = 6000; t < 7300; t += 20) watch.sample({ ...d, onGround: true, pitch: 2, bank: 0, gForce: t === 6140 ? 1.42 : 1.1 }, [runway], t);
  assert.equal(out.length, 1); assert.equal(out[0].pitch.toFixed(1), "4.2"); assert.equal(out[0].peakG.toFixed(2), "1.42"); assert.equal(Math.round(out[0].crab), 3); assert.equal(out[0].runway, "07");
  for (let t = 7300; t < 8000; t += 20) watch.sample({ ...d, onGround: t > 7500 }, [runway], t);
  assert.equal(out.length, 1, "a bounce is not a second landing");
});
test("runway wind splits into head or tail and crosswind", () => {
  assert.deepEqual(runwayWind("VOMM 270800Z 04008KT 6000 26/23 Q1012", "07"), { along: 7, cross: -4, text: "7 kt head, 4 kt cross from the left" });
  assert.match(runwayWind("VABB 270800Z 04008G20KT", "27R").text, /13 kt tail, 15 kt cross from the right/);
  assert.equal(runwayWind("VOMM 270800Z VRB02KT", "07"), null); assert.equal(runwayWind("VOMM 270800Z 04008KT", ""), null);
});
test("the next waypoint is the end of the leg being flown", () => {
  const route = [{ ident: "A", lat: 0, lon: 0 }, { ident: "B", lat: 0, lon: 5 }, { ident: "C", lat: 5, lon: 5 }];
  assert.equal(nextFix(route, { latitude: .1, longitude: 2 }).ident, "B"); assert.equal(nextFix(route, { latitude: 2, longitude: 5.1 }).ident, "C"); assert.equal(nextFix(route, null), null);
});
test("the in-game styles use nothing newer than the game's browser", () => {
  const css = fs.readFileSync(new URL("../ingame/src/style.css", import.meta.url), "utf8").replace(/\/\*.*?\*\//gs, "");
  assert.doesNotMatch(css, /display:grid|[^-]gap:|backdrop-filter|inset:|aspect-ratio|clamp\(|min\(|max\(|:is\(|:where\(|color-mix|@container|:focus-visible|position:sticky/);
});
test("the in-game styles stay clear of the tablet's own", () => {
  const css = fs.readFileSync(new URL("../ingame/src/style.css", import.meta.url), "utf8").replace(/\/\*.*?\*\//gs, "");
  // Names that the simulator's stylesheet gives a look of its own. Its .dock squeezed ours to a thin bar.
  assert.doesNotMatch(css, /\.(dock|title|status-bar|efb|efb-view|efb-container|app-container|notification)(?![\w-])/);
  assert.match(css, /\.flight-efb-app\{position:relative/, "an absolute page covers the tablet's own bar at the bottom");
});
