const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/simbrief") {
      if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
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
      if (userId && !/^\\d{1,7}$/.test(userId)) {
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
          const message = body.match(/<message>(.*?)<\\/message>/i)?.[1] || body.replace(/<[^>]+>/g, " ").trim();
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
    if (url.pathname === "/api/vatsim/webhook") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      const configuredKey = env.VATSIM_WEBHOOK_KEY;
      if (!configuredKey) return Response.json({ error: "Webhook secret is not configured." }, { status: 503 });
      const auth = request.headers.get("Authorization") || "";
      if (auth !== configuredKey && auth !== `Token ${configuredKey}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      let payload;
      try { payload = await request.json(); } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
      if (!Number.isSafeInteger(Number(payload?.resource)) || !Array.isArray(payload?.actions)) {
        return Response.json({ error: "Invalid VATSIM webhook structure" }, { status: 400 });
      }
      const events = [];
      for (const action of payload.actions) {
        if (!["member_created_action", "member_changed_action"].includes(action?.action)) continue;
        const changes = (Array.isArray(action.deltas) ? action.deltas : [])
          .filter(d => ["rating", "pilotrating", "region_id", "division_id", "subdivision_id", "lastratingchange", "susp_date"].includes(d.field))
          .map(d => ({ field: d.field, before: d.before ?? null, after: d.after ?? null }));
        events.push({
          id: crypto.randomUUID(), memberId: Number(payload.resource),
          action: action.action, authority: String(action.authority || "VATSIM"),
          comment: String(action.comment || "").slice(0, 180),
          changes, timestamp: Number(action.timestamp) || Date.now() / 1000
        });
      }
      if (!events.length) return Response.json({ accepted: true, stored: 0 });
      if (!env.VATSIM_EVENTS) return Response.json({ error: "VATSIM_EVENTS KV namespace is not bound." }, { status: 503 });
      const key = "recent-events";
      const previous = await env.VATSIM_EVENTS.get(key, "json") || [];
      const combined = [...previous, ...events].slice(-100);
      await env.VATSIM_EVENTS.put(key, JSON.stringify(combined), { expirationTtl: 60 * 60 * 24 * 90 });
      return Response.json({ accepted: true, stored: events.length });
    }
    if (url.pathname === "/api/vatsim/events") {
      if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
      if (!env.VATSIM_EVENTS) return Response.json({ error: "VATSIM event storage is not configured yet." }, { status: 503, headers: JSON_HEADERS });
      const events = await env.VATSIM_EVENTS.get("recent-events", "json") || [];
      return Response.json({ events }, { headers: JSON_HEADERS });
    }
    return env.ASSETS.fetch(request);
  }
};