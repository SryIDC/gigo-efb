export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const username = (url.searchParams.get("username") || "").trim();
  const userId = (url.searchParams.get("userid") || "").trim();
  const staticId = (url.searchParams.get("static_id") || "").trim();
  if (staticId && !/^[a-zA-Z0-9_]{1,80}$/.test(staticId)) {
    return Response.json({ error: "Invalid SimBrief Static ID format." }, { status: 400 });
  }
  if ((username && userId) || (!username && !userId)) {
    return Response.json({ error: "Provide either username or userid, not both." }, { status: 400 });
  }
  if (username && (username.length > 80 || !/^[a-zA-Z0-9_.@+-]+$/.test(username))) {
    return Response.json({ error: "Invalid SimBrief username/alias format." }, { status: 400 });
  }
  if (userId && !/^\d{1,7}$/.test(userId)) {
    return Response.json({ error: "SimBrief Pilot ID must contain 1–7 digits." }, { status: 400 });
  }
  const endpoint = new URL("https://www.simbrief.com/api/xml.fetcher.php");
  endpoint.searchParams.set(username ? "username" : "userid", username || userId);
  endpoint.searchParams.set("client", "FLIGHTDECK-EFB");
  endpoint.searchParams.set("json", "v2");
  if (staticId) endpoint.searchParams.set("static_id", staticId);
  try {
    const response = await fetch(endpoint.toString(), {
      headers: { "Accept": "application/json", "User-Agent": "FLIGHTDECK-EFB/1.0" }
    });
    const body = await response.text();
    if (!response.ok) {
      const message = body.match(/<message>(.*?)<\/message>/i)?.[1] || body.replace(/<[^>]+>/g, " ").trim();
      return Response.json({ error: message || "SimBrief could not find a generated OFP for this user." }, { status: response.status, headers: { "Cache-Control": "no-store" } });
    }
    let data;
    try { data = JSON.parse(body); }
    catch { return Response.json({ error: "SimBrief returned unexpected data. Try again or use manual OFP import." }, { status: 502 }); }
    if (!data || typeof data !== "object" || !data.origin || !data.destination) {
      return Response.json({ error: data?.fetch?.message || "SimBrief response did not contain a flight plan. Generate an OFP first." }, { status: 502 });
    }
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "Could not reach SimBrief. Check internet access and retry." }, { status: 502 });
  }
}
