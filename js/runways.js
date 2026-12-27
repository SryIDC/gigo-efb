// Runway lengths, true headings and wind for airports worldwide. No page code in here.
import { windOn } from "./metar.js";

let data = null;
/** About 1 MB, so it waits until something needs it. */
export function loadRunways() {
  data ??= import("./data/runways.js").then(m => m.default).catch(error => { data = null; throw error; });
  return data;
}
/** Every runway end: { ident, heading (true), exact, lengthFt, ldaFt, widthFt, lat, lon }. lat and lon are the threshold's, or null. */
export function runwayEnds(airport) {
  return (airport?.[4] || []).flatMap(([a, b, lengthFt, widthFt, heading, shiftA, shiftB, lat1, lon1, lat2, lon2]) => {
    const exact = heading !== null, first = heading ?? Number(a.slice(0, 2)) * 10;
    const end = (ident, h, shift, from, to) => {
      const part = lengthFt ? shift / lengthFt : 0, placed = Number.isFinite(from[0]);
      return { ident, heading: h % 360, exact, lengthFt, ldaFt: lengthFt - shift, widthFt, lat: placed ? from[0] + (to[0] - from[0]) * part : null, lon: placed ? from[1] + (to[1] - from[1]) * part : null };
    };
    return [end(a, first, shiftA, [lat1, lon1], [lat2, lon2]), end(b, first + 180, shiftB, [lat2, lon2], [lat1, lon1])];
  });
}
export const runwayEnd = (airport, ident) => runwayEnds(airport).find(r => r.ident === String(ident || "").toUpperCase().padStart(/^\d[LRC]?$/i.test(ident || "") ? String(ident).length + 1 : 0, "0")) || null;

/** Runway ends with their wind, the most into wind first. In light wind, under 5 kt, the longest comes first. */
export function rankRunways(airport, metar, needFt = 0) {
  const ends = runwayEnds(airport).map(r => ({ ...r, wind: metar ? windOn(metar, r.heading) : null, enough: r.ldaFt >= needFt }));
  const light = ends.every(r => !r.wind || r.wind.speedKt < 5);
  return ends.sort((a, b) => b.enough - a.enough || (light ? 0 : b.wind.headKt - a.wind.headKt) || b.ldaFt - a.ldaFt);
}
