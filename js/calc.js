// The flight computer's sums. Standard atmosphere, compressible flow. No page code in here.
const rad = Math.PI / 180, A0 = 661.4786, FT_PER_M = 3.28084;
const norm = d => (d % 360 + 360) % 360;
/** Pressure ratio at a pressure altitude, up to the lower stratosphere. */
export function pressureRatio(ft) { return ft <= 36089.24 ? (1 - 6.8755856e-6 * ft) ** 5.2558797 : .2233609 * Math.exp((36089.24 - ft) / 20805.8); }
export const isaTemperature = ft => Math.max(-56.5, 15 - .0019812 * ft);
/** Mach and true airspeed from calibrated airspeed, pressure altitude and outside temperature. */
export function trueAirspeed(casKt, pressureFt, oatC = isaTemperature(pressureFt)) {
  const impact = (1 + .2 * (casKt / A0) ** 2) ** 3.5 - 1, mach = Math.sqrt(5 * ((impact / pressureRatio(pressureFt) + 1) ** (2 / 7) - 1));
  return { mach, tasKt: mach * A0 * Math.sqrt((oatC + 273.15) / 288.15) };
}
/** Heading and ground speed to make a track good. Null when the wind is too strong for it. */
export function windTriangle(trackDeg, tasKt, windDir, windKt) {
  const angle = (windDir - trackDeg) * rad, s = windKt * Math.sin(angle) / tasKt;
  if (!(tasKt > 0) || Math.abs(s) > 1) return null;
  const drift = Math.asin(s), groundSpeedKt = tasKt * Math.cos(drift) - windKt * Math.cos(angle);
  return groundSpeedKt > 0 ? { heading: norm(trackDeg + drift / rad), correction: drift / rad, groundSpeedKt } : null;
}
/** ICAO entry for a hold, from the heading on reaching the fix. */
export function holdEntry(inbound, headingNow, right = true) {
  let off = ((headingNow - inbound + 540) % 360 + 360) % 360 - 180;
  if (!right) off = -off;
  const outbound = norm(inbound + 180), entry = off > 110 ? "Teardrop" : off < -70 ? "Parallel" : "Direct";
  return { entry, outbound, first: entry === "Teardrop" ? norm(outbound + (right ? -30 : 30)) : outbound, near: Math.min(Math.abs(off - 110), Math.abs(off + 70), 180 - Math.abs(off)) <= 5 };
}
/** Feet to add to a published height when it is colder than standard (ICAO Doc 8168). */
export function coldCorrection(heightFt, elevationFt, temperatureC) {
  const sea = temperatureC + .00198 * elevationFt;
  return sea >= 15 ? 0 : heightFt * (15 - sea) / (273 + sea - .5 * .00198 * (heightFt + elevationFt));
}
/** Fuel, distance and time: gives the values that follow from the ones known. */
export function legTime(distanceNm, groundSpeedKt, flowPerHour = null) { const hours = distanceNm / groundSpeedKt; return groundSpeedKt > 0 ? { minutes: hours * 60, fuel: flowPerHour === null ? null : hours * flowPerHour } : null; }
export const UNITS = {
  Weight: { kg: 1, lb: .45359237, "tonne": 1000 }, Distance: { NM: 1852, km: 1000, "statute mile": 1609.344 }, Height: { ft: 1 / FT_PER_M, m: 1 },
  Speed: { kt: 1.852, "km/h": 1, mph: 1.609344, "m/s": 3.6 }, Pressure: { hPa: 1, inHg: 33.86389, mmHg: 1.333224 }, Volume: { litre: 1, "US gallon": 3.785411784, "imperial gallon": 4.54609 }
};
export const convert = (kind, value, from, to) => value * UNITS[kind][from] / UNITS[kind][to];
