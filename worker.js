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
    if (url.pathname === "/api/vatsim/oauth/start") {
      if (!env.VATSIM_CONNECT_CLIENT_ID) return Response.json({ error: "VATSIM Connect OAuth client ID is not configured." }, { status: 503 });
      const state = crypto.randomUUID();
      const redirectUri = new URL("/api/vatsim/oauth/callback", url.origin).toString();
      const authorize = new URL("https://auth.vatsim.net/oauth/authorize");
      authorize.searchParams.set("response_type", "code");
      authorize.searchParams.set("client_id", env.VATSIM_CONNECT_CLIENT_ID);
      authorize.searchParams.set("redirect_uri", redirectUri);
      authorize.searchParams.set("scope", "full_name vatsim_details");
      authorize.searchParams.set("state", state);
      authorize.searchParams.set("prompt", "login");
      return new Response(null, { status: 302, headers: { "Location": authorize.toString(), "Set-Cookie": `vatsim_oauth_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/vatsim/oauth; Max-Age=600`, "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/api/vatsim/oauth/callback") {
      const stateCookie = (request.headers.get("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith("vatsim_oauth_state="))?.split("=")[1];
      const code = url.searchParams.get("code"), state = url.searchParams.get("state");
      if (!code || !state || state !== stateCookie) return new Response("VATSIM login failed: invalid OAuth state or missing code. Close this tab and try again.", { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
      if (!env.VATSIM_CONNECT_CLIENT_ID || !env.VATSIM_CONNECT_CLIENT_SECRET) return new Response("VATSIM Connect OAuth client ID/secret are not configured in Cloudflare Worker secrets.", { status: 503 });
      const redirectUri = new URL("/api/vatsim/oauth/callback", url.origin).toString();
      const tokenResponse = await fetch("https://auth.vatsim.net/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: env.VATSIM_CONNECT_CLIENT_ID, client_secret: env.VATSIM_CONNECT_CLIENT_SECRET, redirect_uri: redirectUri, code }) });
      const token = await tokenResponse.json();
      if (!tokenResponse.ok || !token.access_token) return new Response("VATSIM token exchange failed: " + (token.error_description || token.error || "OAuth error"), { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
      const userResponse = await fetch("https://auth.vatsim.net/api/user", { headers: { "Authorization": "Bearer " + token.access_token, "Accept": "application/json" } });
      const user = await userResponse.json();
      if (!userResponse.ok || !user?.data?.cid) return new Response("VATSIM account verification failed.", { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
      const sessionId = crypto.randomUUID();
      await env.VATSIM_EVENTS.put("oauth_session:" + sessionId, JSON.stringify({ cid: user.data.cid, name: user.data.personal?.name_full || "VATSIM Member", rating: user.data.vatsim?.pilotrating?.short || "", accessToken: token.access_token }), { expirationTtl: Math.min(Number(token.expires_in) || 3600, 86400) });
      return new Response('<!doctype html><meta charset="utf-8"><title>VATSIM connected</title><body style="font:16px system-ui;background:#10151d;color:#edf3f8;padding:40px"><h2>VATSIM account connected</h2><p>Authentication succeeded. Return to FLIGHTDECK Radar.</p><script>location.replace("/radar.html?auth=success")</script></body>', { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": `flightdeck_vatsim_session=${sessionId}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${Math.min(Number(token.expires_in) || 3600, 86400)}`, "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/api/vatsim/oauth/me") {
      const sessionId = (request.headers.get("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith("flightdeck_vatsim_session="))?.split("=")[1];
      if (!sessionId || !env.VATSIM_EVENTS) return Response.json({ connected: false }, { headers: { "Cache-Control": "no-store" } });
      const session = await env.VATSIM_EVENTS.get("oauth_session:" + sessionId, "json");
      return Response.json(session ? { connected: true, cid: session.cid, name: session.name, rating: session.rating } : { connected: false }, { headers: { "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/api/vatsim/oauth/logout") {
      const sessionId = (request.headers.get("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith("flightdeck_vatsim_session="))?.split("=")[1];
      if (sessionId && env.VATSIM_EVENTS) await env.VATSIM_EVENTS.delete("oauth_session:" + sessionId);
      return new Response(null, { status: 204, headers: { "Set-Cookie": "flightdeck_vatsim_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0", "Cache-Control": "no-store" } });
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