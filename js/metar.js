// Decodes the main groups of a raw METAR. Unknown values are null, never guessed.
const num = s => Number(s.replace("M", "-"));

/** Head or tail and crosswind on a runway, from its number. METAR winds are true and runway numbers magnetic, so this is approximate. */
export function runwayWind(raw, runway) {
  const wind = /\b(\d{3})(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)\b/.exec(raw || ""), number = /^(\d{1,2})[LRC]?$/.exec(runway || "");
  if (!wind || !number) return null;
  const angle = (wind[1] - number[1] * 10) * Math.PI / 180, speed = Number(wind[3] || wind[2]) * (wind[4] === "MPS" ? 1.94384 : 1), along = Math.round(speed * Math.cos(angle)), cross = Math.round(speed * Math.sin(angle));
  return { along, cross, text: `${Math.abs(along)} kt ${along < 0 ? "tail" : "head"}, ${Math.abs(cross)} kt cross${cross ? ` from the ${cross > 0 ? "right" : "left"}` : ""}` };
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
