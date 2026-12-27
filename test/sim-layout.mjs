// A made-up airport in the simulator's own format, with every position known exactly.
// Runway 07/25 is 3000 m, heading 090 true. A is parallel to it, 200 m south. B joins them at
// the west end with two holding points. E crosses the runway in one straight piece and meets N
// on the far side. K leads to stand A12. X is closed and there is a service road.
import { move, offset } from "../js/geo.js";
export const ORIGIN = [80.17, 12.99];
export const place = (x, y) => move(ORIGIN, x, y);
const REFERENCE = place(-350, -900);
export function simLayout({ swap = false, sphere = false, magnetic = 0 } = {}) {
  const S = 6371000 * Math.PI / 180;
  // Metres as this simulator would store them, for the true place (x, y).
  const bias = (x, y) => {
    const [lon, lat] = place(x, y);
    const [e, n] = sphere ? [(lon - REFERENCE[0]) * S * Math.cos(REFERENCE[1] * Math.PI / 180), (lat - REFERENCE[1]) * S] : offset(REFERENCE, [lon, lat]);
    return swap ? { x: n, z: e } : { x: e, z: n };
  };
  const points = [], names = ["", "A", "B", "K", "E", "N", "X"], paths = [], parking = [];
  const p = (x, y, type = 1) => points.push({ type, ...bias(x, y) }) - 1;
  const link = (type, name, ids, width = 23, runway = "") => { for (let i = 1; i < ids.length; i++) paths.push({ type, width, left: width / 2, right: width / 2, runway, start: ids[i - 1], end: ids[i], name: names.indexOf(name) }); };
  // The airport's reference point is off the runway, as real ones are, so a wrong scale shows.
  const r1 = p(-1500, 0), r2 = p(0, 0), r3 = p(1500, 0);
  const a = [-1500, -1000, -400, 0, 500, 700, 1100, 1500].map(x => p(x, -200));
  link(2, "", [r1, r2, r3], 45, "07"); link(1, "A", a);
  const ils = p(-1500, -150, 4), hold = p(-1500, -107.5, 2);
  link(1, "B", [a[0], ils, hold, r1]);
  const e1 = p(500, -107.5, 2), e2 = p(500, 107.5, 2), e3 = p(500, 200);
  link(1, "E", [a[4], e1, e2, e3]); link(1, "N", [p(0, 200), e3, p(1000, 200)]);
  const k1 = p(700, -400), k2 = p(700, -500);
  link(1, "K", [a[5], k1, k2], 15);
  parking.push({ type: 9, name: 12, suffix: 0, number: 12, heading: 0, radius: 21, ...bias(700, -540) }, { type: 9, name: 12, suffix: 0, number: 14, heading: 0, radius: 21, ...bias(800, -540) }, { type: 13, name: 1, suffix: 0, number: 1, heading: 0, radius: 5, ...bias(600, -600) });
  paths.push({ type: 3, width: 6, left: 3, right: 3, runway: "", start: k2, end: 0, name: 0 });
  const k3 = p(800, -500); link(1, "", [k2, k3], 15); paths.push({ type: 3, width: 6, left: 3, right: 3, runway: "", start: k3, end: 1, name: 0 });
  link(5, "X", [a[2], p(-400, -400)]); link(6, "", [p(300, -620), p(1000, -620)], 6);
  return { icao: "VOXX", name: "Test Intl", lat: REFERENCE[1], lon: REFERENCE[0], magvar: magnetic, runways: [{ lat: ORIGIN[1], lon: ORIGIN[0], heading: 90 - magnetic, length: 3000, width: 45, surface: 0, ends: ["07", "25"], thresholds: [0, 150] }], points, parking, paths, names };
}
