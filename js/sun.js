// Where the sun is, after the NOAA solar equations (good to about a minute for sunrise). No page code in here.
const rad = Math.PI / 180;
/** Azimuth from true north and elevation above the horizon, in degrees, without refraction. */
export function sunPosition(lat, lon, date) {
  const T = (date.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;
  const L = (280.46646 + T * (36000.76983 + T * .0003032)) % 360, M = (357.52911 + T * (35999.05029 - .0001537 * T)) * rad, e = .016708634 - T * (.000042037 + .0000001267 * T);
  const C = Math.sin(M) * (1.914602 - T * (.004817 + .000014 * T)) + Math.sin(2 * M) * (.019993 - .000101 * T) + Math.sin(3 * M) * .000289;
  const node = (125.04 - 1934.136 * T) * rad, long = (L + C - .00569 - .00478 * Math.sin(node)) * rad;
  const tilt = (23.439291 - .0130042 * T + .00256 * Math.cos(node)) * rad, declination = Math.asin(Math.sin(tilt) * Math.sin(long));
  const y = Math.tan(tilt / 2) ** 2, l = L * rad;
  const equation = 4 / rad * (y * Math.sin(2 * l) - 2 * e * Math.sin(M) + 4 * e * y * Math.sin(M) * Math.cos(2 * l) - .5 * y * y * Math.sin(4 * l) - 1.25 * e * e * Math.sin(2 * M));
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60, hour = ((minutes + equation + 4 * lon) / 4 - 180) * rad, p = lat * rad;
  const elevation = Math.asin(Math.sin(p) * Math.sin(declination) + Math.cos(p) * Math.cos(declination) * Math.cos(hour));
  const azimuth = Math.atan2(Math.sin(hour), Math.cos(hour) * Math.sin(p) - Math.tan(declination) * Math.cos(p)) / rad + 180;
  return { azimuth: (azimuth + 360) % 360, elevation: elevation / rad };
}
/** Sun height at which its edge meets the horizon: refraction and its radius, and further down from high up. */
export const horizon = (altitudeFt = 0) => -.833 - .0293 * Math.sqrt(Math.max(0, altitudeFt) * .3048);
/** "day", "twilight" (civil) or "night". */
export function light(lat, lon, date, altitudeFt = 0) {
  const { elevation } = sunPosition(lat, lon, date), edge = horizon(altitudeFt);
  return elevation >= edge ? "day" : elevation >= edge - 5.167 ? "twilight" : "night";
}
/** Sunrise and sunset on the UTC day of `date`, centred on local noon. Null when the sun does not cross the horizon. */
export function sunTimes(lat, lon, date) {
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()), noon = day + (12 - lon / 15) * 3600000;
  const up = t => sunPosition(lat, lon, new Date(t)).elevation - horizon();
  const cross = (from, to) => { if (up(from) * up(to) > 0) return null; for (let i = 0; i < 24; i++) { const mid = (from + to) / 2; if (up(from) * up(mid) <= 0) to = mid; else from = mid; } return new Date((from + to) / 2); };
  const top = up(noon);
  return { sunrise: cross(noon - 12 * 3600000, noon), sunset: cross(noon, noon + 12 * 3600000), always: top < 0 ? "night" : up(noon + 12 * 3600000) > 0 ? "day" : null };
}
/** How far the sun is from straight ahead (right is positive), and whether it would dazzle on that heading. */
export function glare(heading, sun) {
  const off = ((sun.azimuth - heading + 540) % 360 + 360) % 360 - 180;
  return { off, level: sun.elevation < -.8 || sun.elevation > 25 || Math.abs(off) > 35 ? "none" : sun.elevation <= 15 && Math.abs(off) <= 20 ? "strong" : "some" };
}
