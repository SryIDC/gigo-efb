import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { APPS, DOCK } from "../js/apps.js";
import { timeOfDay } from "../js/wallpaper.js";
import { roundCorners } from "../js/geo.js";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("every page is an app on the home screen, and every app has a page", () => {
  const pages = [...html.matchAll(/<section class="page" id="page-([a-z]+)"/g)].map(m => m[1]).sort();
  assert.deepEqual(APPS.map(a => a.page).sort(), pages);
  assert.equal(new Set(APPS.map(a => a.name)).size, APPS.length);
  assert.ok(DOCK.every(page => pages.includes(page)));
});
test("icons can be drawn several times without sharing gradient names", () => {
  const ids = [...APPS, ...APPS].flatMap(a => [...a.icon().matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
  assert.equal(new Set(ids).size, ids.length);
  for (const app of APPS) {
    const svg = app.icon(), own = new Set([...svg.matchAll(/ id="([^"]+)"/g)].map(m => m[1]));
    for (const [, used] of svg.matchAll(/url\(#([^)]+)\)/g)) assert.ok(own.has(used), `${app.name}: ${used}`);
    assert.doesNotMatch(svg, /NaN|undefined|\$/);
  }
});
test("the wallpaper follows the local time of day", () => {
  assert.deepEqual([3, 6, 12, 18, 22].map(h => timeOfDay(new Date(2026, 0, 1, h))), ["night", "dawn", "day", "dusk", "night"]);
});
test("a rounded route keeps its ends and stays close to the real one", () => {
  const line = [[80, 13], [80.001, 13], [80.001, 12.999]], round = roundCorners(line, 30);
  assert.deepEqual(round[0], line[0]); assert.deepEqual(round.at(-1), line.at(-1));
  assert.ok(round.length > 8);
  for (const [lon, lat] of round) assert.ok(lon >= 80 - 1e-9 && lon <= 80.001 + 1e-9 && lat <= 13 + 1e-9 && lat >= 12.999 - 1e-9);
});
