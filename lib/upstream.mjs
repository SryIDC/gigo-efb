// SimBrief and weather requests, shared by the Cloudflare Worker, the Pages
// Function and the Electron main process so all three behave the same.
const UA = "FLIGHTDECK-EFB/1.0";
const fail = (status, error) => ({ status, body: { error } });

async function get(fetchImpl, url, timeout = 15000) {
  const res = await fetchImpl(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(timeout) });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

export async function simbrief(params, fetchImpl = fetch) {
  const username = String(params.username || "").trim();
  const userid = String(params.userid || "").trim();
  const staticId = String(params.static_id || "").trim();
  if (Boolean(username) === Boolean(userid)) return fail(400, "Provide a Pilot ID or a username, not both.");
  if (userid && !/^\d{1,7}$/.test(userid)) return fail(400, "SimBrief Pilot ID must be 1 to 7 digits.");
  if (username && !/^[\w.@+ -]{1,80}$/.test(username)) return fail(400, "That SimBrief username is not valid.");
  if (staticId && !/^\w{1,80}$/.test(staticId)) return fail(400, "That Static ID is not valid.");

  const url = new URL("https://www.simbrief.com/api/xml.fetcher.php");
  url.searchParams.set(userid ? "userid" : "username", userid || username);
  url.searchParams.set("json", "v2");
  if (staticId) url.searchParams.set("static_id", staticId);
  try {
    const res = await get(fetchImpl, url.toString());
    let data = null;
    try { data = JSON.parse(res.text); } catch {}
    if (!res.ok) {
      const message = data?.fetch?.status || res.text.match(/<status>(.*?)<\/status>/i)?.[1];
      return fail(res.status, message || "SimBrief has no generated flight plan for this pilot.");
    }
    if (!data?.origin || !data?.destination) return fail(502, data?.fetch?.status || "SimBrief returned no flight plan. Generate one first.");
    return { status: 200, body: data };
  } catch {
    return fail(502, "Could not reach SimBrief. Check your connection and try again.");
  }
}

const lines = text => text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

/** Forecast from aviationweather.gov. It is an extra: a failure never hides the METAR. */
async function taf(fetchImpl, icao) {
  try {
    const res = await get(fetchImpl, `https://aviationweather.gov/api/data/taf?ids=${encodeURIComponent(icao)}&format=raw`, 6000);
    const report = res.ok ? lines(res.text).join("\n") : "";
    return /^TAF\b/.test(report) && report.includes(icao) ? report : "";
  } catch { return ""; }
}

export async function weather(params, fetchImpl = fetch) {
  const icao = String(params.icao || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{3}$/.test(icao)) return fail(400, "Enter a 4-character ICAO code.");

  // VATSIM's public METAR endpoint supports JSON and returns [{ id, metar }].
  // Use this as the authoritative METAR source; never substitute a default airport.
  const forecast = taf(fetchImpl, icao);
  try {
    const res = await get(fetchImpl, `https://metar.vatsim.net/${encodeURIComponent(icao)}?format=json`);
    if (!res.ok) return fail(502, "VATSIM weather service returned an error.");
    let payload;
    try { payload = JSON.parse(res.text); } catch { return fail(502, "VATSIM returned invalid weather data."); }
    const rows = Array.isArray(payload) ? payload : [payload];
    const report = rows.find(row => String(row?.id || row?.icao || "").toUpperCase() === icao && typeof row?.metar === "string");
    if (!report?.metar?.trim()) return fail(404, `No METAR available from VATSIM for ${icao}.`);
    return { status: 200, body: { icao, metar: report.metar.trim().replace(/^(METAR|SPECI)\s+/, ""), taf: await forecast, source: "VATSIM METAR API" } };
  } catch {
    return fail(502, "Could not reach VATSIM METAR API. Check your connection and try again.");
  }
}

const VATSIM_FEEDS = { data: "https://data.vatsim.net/v3/vatsim-data.json", transceivers: "https://data.vatsim.net/v3/transceivers-data.json", bookings: "https://atc-bookings.vatsim.net/api/booking" };

export async function vatsim(params, fetchImpl = fetch) {
  const file = Object.hasOwn(VATSIM_FEEDS, params.feed ?? "") ? VATSIM_FEEDS[params.feed] : null;
  if (!file) return fail(400, "Unknown VATSIM feed.");
  try {
    const res = await get(fetchImpl, file);
    if (!res.ok) return fail(502, "The VATSIM data service returned an error.");
    return { status: 200, body: JSON.parse(res.text) };
  } catch {
    return fail(502, "Could not reach VATSIM.");
  }
}

/**
 * The same feeds for the Worker, passed straight through. They are several megabytes, so
 * parsing them for every visitor every 15 seconds would waste the Worker's CPU allowance.
 */
export async function vatsimStream(params, fetchImpl = fetch) {
  const file = Object.hasOwn(VATSIM_FEEDS, params.feed ?? "") ? VATSIM_FEEDS[params.feed] : null;
  if (!file) return Response.json({ error: "Unknown VATSIM feed." }, { status: 400 });
  try {
    const res = await fetchImpl(file, {
      headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000), cf: { cacheTtl: 15, cacheEverything: true }
    });
    if (!res.ok) return Response.json({ error: "The VATSIM data service returned an error." }, { status: 502 });
    return new Response(res.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=10" } });
  } catch {
    return Response.json({ error: "Could not reach VATSIM." }, { status: 502 });
  }
}

/** Fetch current and upcoming VATSIM network events from the public Events API. */
export async function events(fetchImpl = fetch) {
  try {
    const res = await get(fetchImpl, "https://my.vatsim.net/api/v2/events/latest");
    if (!res.ok) return fail(502, "VATSIM Events service returned an error.");
    let payload;
    try { payload = JSON.parse(res.text); } catch { return fail(502, "VATSIM Events returned invalid JSON."); }
    if (!Array.isArray(payload?.data)) return fail(502, "VATSIM Events response did not contain an event list.");
    return { status: 200, body: { events: payload.data, source: "VATSIM Events API" } };
  } catch { return fail(502, "Could not reach VATSIM Events API. Check your connection and try again."); }
}
