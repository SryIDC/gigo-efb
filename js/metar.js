// Decodes the main groups of a raw METAR. Unknown values are null, never guessed.
const num = s => Number(s.replace("M", "-"));

/**
 * The wind on a runway with this true course. headKt is negative for a tailwind, crossKt positive
 * from the right. Gusts count as tailwind and crosswind but never as headwind, and a variable wind
 * counts as all tailwind and all crosswind. Null when the report has no wind.
 */
export function windOn(raw, course) {
  const wind = /\b(\d{3}|VRB)P?(\d{2,3})(?:GP?(\d{2,3}))?(KT|MPS|KMH)\b/.exec(String(raw || "").toUpperCase());
  if (!wind || !Number.isFinite(course)) return null;
  const factor = { KT: 1, MPS: 1.94384, KMH: 0.539957 }[wind[4]], steady = wind[2] * factor, gust = (wind[3] || wind[2]) * factor, speedKt = Math.round(gust);
  if (!speedKt) return { headKt: 0, crossKt: 0, speedKt, variable: false };
  if (wind[1] === "VRB") return { headKt: -Math.ceil(gust), crossKt: Math.ceil(gust), speedKt, variable: true };
  const angle = (wind[1] - course) * Math.PI / 180, along = Math.cos(angle);
  return { headKt: Math.round(along * (along < 0 ? gust : steady)) + 0, crossKt: Math.round(Math.sin(angle) * gust) + 0, speedKt, variable: false };
}
export function windText({ headKt, crossKt, variable }) {
  if (variable) return `Variable, up to ${crossKt} kt any way`;
  return `${Math.abs(headKt)} kt ${headKt < 0 ? "tail" : "head"}, ${Math.abs(crossKt)} kt cross${crossKt ? ` from the ${crossKt > 0 ? "right" : "left"}` : ""}`;
}
/** The same from a runway's name. Runway numbers are magnetic, so this is approximate unless the true course is given. */
export function runwayWind(raw, runway, course = null) {
  const number = /^(\d{1,2})[LRC]?$/.exec(runway || ""), wind = number && windOn(raw, course ?? number[1] * 10);
  return wind && !wind.variable ? { along: wind.headKt, cross: wind.crossKt, text: windText(wind) } : null;
}
export function decodeMetar(raw) {
  // Trend and remark sections describe other times, so they are cut off first.
  const body = String(raw || "").toUpperCase().replace(/=$/, "").split(/\s(?:RMK|TEMPO|BECMG|NOSIG)\b/)[0];
  const out = { time: null, wind: null, visibility: null, visibilityM: null, weather: [], clouds: [], ceilingFt: null, temp: null, dew: null, qnh: null, category: null };
  let m;
  if ((m = body.match(/\b(\d{2})(\d{2})(\d{2})Z\b/))) out.time = { day: +m[1], hour: +m[2], minute: +m[3] };
  if ((m = body.match(/\b(\d{3}|VRB)P?(\d{2,3})(?:GP?(\d{2,3}))?(KT|MPS|KMH)\b/))) {
    const dir = m[1] === "VRB" ? "Variable" : `${m[1]}°`;
    const unit = { KT: "kt", MPS: "m/s", KMH: "km/h" }[m[4]];
    out.wind = +m[2] === 0 && !m[3] ? "Calm" : `${dir} at ${+m[2]} ${unit}${m[3] ? `, gusting ${+m[3]}` : ""}`;
  }
  if (/\bCAVOK\b/.test(body)) { out.visibility = "10 km or more (CAVOK)"; out.visibilityM = 10000; }
  else if ((m = body.match(/(?:^|\s)([PM])?(?:(\d{1,2}) )?(\d{1,2})(?:\/(\d))?SM\b/))) {
    const miles = (m[2] ? +m[2] : 0) + (m[4] ? +m[3] / +m[4] : +m[3]);
    out.visibility = `${m[1] === "P" ? "More than " : m[1] === "M" ? "Less than " : ""}${+miles.toFixed(2)} SM`;
    out.visibilityM = Math.round(miles * 1609.34);
  } else if ((m = body.match(/(?:KT|MPS|KMH)(?: \d{3}V\d{3})? (\d{4})(?:NDV)?(?=\s|$)/))) {
    out.visibilityM = +m[1] === 9999 ? 10000 : +m[1];
    out.visibility = +m[1] === 9999 ? "10 km or more" : `${+m[1]} m`;
  }
  out.weather = [...body.matchAll(/(?:^|\s)([-+]|VC)?((?:MI|BC|PR|DR|BL|SH|TS|FZ)?(?:DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+|TS)(?=\s|$)/g)].map(x => (x[1] || "") + x[2]);
  for (const c of body.matchAll(/\b(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)(CB|TCU)?/g)) {
    const feet = c[2] === "///" ? null : +c[2] * 100;
    out.clouds.push(`${c[1]}${feet === null ? "" : ` ${feet.toLocaleString("en-US")} ft`}${c[3] ? ` ${c[3]}` : ""}`);
    if (feet !== null && ["BKN", "OVC", "VV"].includes(c[1])) out.ceilingFt = Math.min(out.ceilingFt ?? Infinity, feet);
  }
  if (!out.clouds.length && /\b(CAVOK|NSC|NCD|SKC|CLR)\b/.test(body)) out.clouds.push("No significant cloud");
  if ((m = body.match(/(?:^|\s)(M?\d{2})\/(M?\d{2})?(?=\s|$)/))) { out.temp = num(m[1]); out.dew = m[2] ? num(m[2]) : null; }
  if ((m = body.match(/\bQ(\d{4})\b/))) out.qnh = `${+m[1]} hPa`;
  else if ((m = body.match(/\bA(\d{4})\b/))) out.qnh = `${(+m[1] / 100).toFixed(2)} inHg`;

  if (out.visibilityM !== null || out.ceilingFt !== null) {
    const sm = out.visibilityM === null ? Infinity : out.visibilityM / 1609.34;
    const ceil = out.ceilingFt ?? Infinity;
    out.category = sm < 1 || ceil < 500 ? "LIFR" : sm < 3 || ceil < 1000 ? "IFR" : sm <= 5 || ceil <= 3000 ? "MVFR" : "VFR";
  }
  return out;
}
