import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeMetar } from "../js/metar.js";
import { parseOfp, toSeconds, toDate } from "../js/ofp.js";
import { simbrief, weather } from "../lib/upstream.mjs";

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

test("weather falls back to VATSIM for the METAR", async () => {
  const r = await weather({ icao: "vomm" }, url => url.includes("vatsim") ? reply("VOMM 251930Z 04008KT 6000 26/23 Q1012") : reply("", 500));
  assert.equal(r.body.source, "VATSIM");
  assert.match(r.body.metar, /^VOMM/);
});

test("weather tells an outage apart from a missing report", async () => {
  assert.equal((await weather({ icao: "VOMM" }, () => Promise.reject(new Error("offline")))).status, 502);
  assert.equal((await weather({ icao: "ZZZZ" }, () => reply(""))).status, 404);
});
