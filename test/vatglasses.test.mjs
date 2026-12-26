import test from "node:test";
import assert from "node:assert/strict";
import { buildOnlineSectorFeatures } from "../js/vatglasses.js";

test("VATGlasses sectors match live controllers, altitude and polygon coordinates", () => {
  const dataset = {
    groups: { ctr: { colour: "#123456" } },
    airspace: { sector1: { id: "Test CTR", group: "ctr", sectors: [{ min: 0, max: 30000, points: [["513000", "-0010000"], ["513000", "-0003000"], ["510000", "-0003000"], ["513000", "-0010000"]] }] } },
    positions: { ctr: { pre: ["EG"], type: "CTR", callsign: "Test Center" } },
    ownership: { default: { airspace: { sector1: "ctr" } } }
  };
  const controllers = [{ callsign: "EG_CTR", name: "Test Center", frequency: "124.850" }];
  const features = buildOnlineSectorFeatures(dataset, controllers, [], 250);
  assert.equal(features.length, 1);
  assert.equal(features[0].properties.sector, "Test CTR");
  assert.equal(features[0].properties.callsign, "EG_CTR");
  assert.equal(features[0].properties.frequency, "124.850");
  assert.equal(features[0].properties.colour, "#123456");
  assert.equal(features[0].geometry.coordinates[0].length, 4);
  assert.equal(buildOnlineSectorFeatures(dataset, controllers, [], 350).length, 0);
});
test("VATGlasses ignores unmatched owners and malformed polygon coordinates", () => {
  const dataset = { airspace: { a: { sectors: [{ points: [["bad"], ["bad"], ["bad"]] }] } }, positions: { ctr: { pre: ["EG"], type: "CTR" } }, ownership: { default: { airspace: { a: "ctr" } } } };
  assert.deepEqual(buildOnlineSectorFeatures(dataset, [{ callsign: "LON_APP" }], [], 100), []);
});
