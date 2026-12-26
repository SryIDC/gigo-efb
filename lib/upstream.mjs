// SimBrief and weather requests, shared by the Cloudflare Worker, the Pages
// Function and the Electron main process so all three behave the same.
const UA = "FLIGHTDECK-EFB/1.0";
const fail = (status, error) => ({ status, body: { error } });

async function get(fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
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

export async function weather(params, fetchImpl = fetch) {
  const icao = String(params.icao || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{3}$/.test(icao)) return fail(400, "Enter a 4-character ICAO code.");

  const awc = async type => {
    const res = await get(fetchImpl, `https://aviationweather.gov/api/data/${type}?ids=${icao}&format=raw`);
    if (!res.ok) throw new Error("weather service error");
    return res.text.trim();
  };
  const [metarResult, tafResult] = await Promise.allSettled([awc("metar"), awc("taf")]);
  let metar = metarResult.status === "fulfilled" ? lines(metarResult.value)[0] || "" : "";
  const taf = tafResult.status === "fulfilled" ? tafResult.value : "";
  let source = "aviationweather.gov";
  let reached = metarResult.status === "fulfilled";
  if (!metar) {
    try {
      const res = await get(fetchImpl, `https://metar.vatsim.net/${icao}`);
      reached ||= res.ok;
      const line = res.ok ? lines(res.text)[0] || "" : "";
      if (line.includes(icao)) { metar = line; source = "VATSIM"; }
    } catch {}
  }
  if (!metar && !taf && !reached) return fail(502, "Could not reach the weather service. Check your connection.");
  if (!metar && !taf) return fail(404, `No weather report found for ${icao}.`);
  return { status: 200, body: { icao, metar: metar.replace(/^(METAR|SPECI)\s+/, ""), taf, source } };
}

const VATSIM_FEEDS = { data: "vatsim-data.json", transceivers: "transceivers-data.json" };

export async function vatsim(params, fetchImpl = fetch) {
  const file = VATSIM_FEEDS[params.feed];
  if (!file) return fail(400, "Unknown VATSIM feed.");
  try {
    const res = await get(fetchImpl, `https://data.vatsim.net/v3/${file}`);
    if (!res.ok) return fail(502, "The VATSIM data service returned an error.");
    return { status: 200, body: JSON.parse(res.text) };
  } catch {
    return fail(502, "Could not reach VATSIM.");
  }
}
