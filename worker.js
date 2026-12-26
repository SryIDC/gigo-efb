import { simbrief, weather, vatsim } from "./lib/upstream.mjs";
import { vatsimAuth } from "./lib/vatsim-auth.mjs";

const NO_STORE = { "cache-control": "no-store" };
const json = (body, status = 200) => Response.json(body, { status, headers: NO_STORE });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const only = method => request.method === method ? null : new Response("Method Not Allowed", { status: 405 });

    const handler = { "/api/simbrief": simbrief, "/api/weather": weather, "/api/vatsim": vatsim }[url.pathname];
    if (handler) {
      const denied = only("GET");
      if (denied) return denied;
      const result = await handler(Object.fromEntries(url.searchParams));
      return json(result.body, result.status);
    }
    if (url.pathname.startsWith("/api/vatsim/oauth/")) return vatsimAuth(request, env);
    if (url.pathname === "/api/vatsim/webhook") {
      const denied = only("POST");
      if (denied) return denied;
      const key = env.VATSIM_WEBHOOK_KEY;
      if (!key) return json({ error: "Webhook secret is not configured." }, 503);
      const auth = request.headers.get("Authorization") || "";
      if (auth !== key && auth !== `Token ${key}`) return json({ error: "Unauthorized" }, 401);
      let payload;
      try { payload = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
      if (!Number.isSafeInteger(Number(payload?.resource)) || !Array.isArray(payload?.actions)) {
        return json({ error: "Invalid VATSIM webhook structure" }, 400);
      }
      const wanted = ["rating", "pilotrating", "region_id", "division_id", "subdivision_id", "lastratingchange", "susp_date"];
      const events = payload.actions
        .filter(a => ["member_created_action", "member_changed_action"].includes(a?.action))
        .map(a => ({
          id: crypto.randomUUID(), memberId: Number(payload.resource), action: a.action,
          authority: String(a.authority || "VATSIM"), comment: String(a.comment || "").slice(0, 180),
          changes: (Array.isArray(a.deltas) ? a.deltas : []).filter(d => wanted.includes(d?.field))
            .map(d => ({ field: d.field, before: d.before ?? null, after: d.after ?? null })),
          timestamp: Number(a.timestamp) || Date.now() / 1000
        }));
      if (!events.length) return json({ accepted: true, stored: 0 });
      if (!env.VATSIM_EVENTS) return json({ error: "VATSIM_EVENTS KV namespace is not bound." }, 503);
      const previous = await env.VATSIM_EVENTS.get("recent-events", "json") || [];
      await env.VATSIM_EVENTS.put("recent-events", JSON.stringify([...previous, ...events].slice(-100)), { expirationTtl: 60 * 60 * 24 * 90 });
      return json({ accepted: true, stored: events.length });
    }
    if (url.pathname === "/api/vatsim/events") {
      const denied = only("GET");
      if (denied) return denied;
      if (!env.VATSIM_EVENTS) return json({ error: "VATSIM event storage is not configured yet." }, 503);
      return json({ events: await env.VATSIM_EVENTS.get("recent-events", "json") || [] });
    }
    return env.ASSETS.fetch(request);
  }
};
