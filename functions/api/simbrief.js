export async function onRequestGet(context) {
  const url = new URL(context.request.url);
  const user = (url.searchParams.get("user") || "").trim();
  if (!user || user.length > 100 || !/^[a-zA-Z0-9_.-]+$/.test(user)) {
    return Response.json({ error: "Enter a valid SimBrief username or numeric Pilot ID." }, { status: 400 });
  }
  const isPilotId = /^\d{1,7}$/.test(user);
  const endpoint = new URL("https://www.simbrief.com/api/xml.fetcher.php");
  endpoint.searchParams.set(isPilotId ? "userid" : "username", user);
  endpoint.searchParams.set("client", "FLIGHTDECK-EFB");
  endpoint.searchParams.set("json", "v2");
  try {
    const response = await fetch(endpoint.toString(), {
      headers: { "Accept": "application/json", "User-Agent": "FLIGHTDECK-EFB/0.3" }
    });
    const body = await response.text();
    if (!response.ok) {
      return Response.json({ error: response.status === 400 ? "SimBrief did not find a valid user/flight plan. Generate an OFP first and verify your username or Pilot ID." : "SimBrief returned HTTP " + response.status }, { status: response.status });
    }
    let data;
    try { data = JSON.parse(body); }
    catch { return Response.json({ error: "SimBrief response was not valid JSON. Try again or use manual OFP import." }, { status: 502 }); }
    return Response.json(data, {
      headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
    });
  } catch {
    return Response.json({ error: "Could not connect to SimBrief. Check internet access and try again." }, { status: 502 });
  }
}