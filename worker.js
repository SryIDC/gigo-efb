import { simbrief, weather, events, vatsimStream } from "./lib/upstream.mjs";
import { vatsimAuth, currentMember } from "./lib/vatsim-auth.mjs";

const NO_STORE = { "cache-control": "no-store" };
const json = (body, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** Compares without revealing, through timing, how much of the secret matched. */
function sameText(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let difference = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i % y.length];
  return difference === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const only = method => request.method === method ? null : new Response("Method Not Allowed", { status: 405 });

    const handler = { "/api/simbrief": simbrief, "/api/weather": weather, "/api/events": () => events() }[url.pathname];
    if (handler) {
      const denied = only("GET");
      if (denied) return denied;
      const result = await handler(Object.fromEntries(url.searchParams));
      return json(result.body, result.status);
    }
    if (url.pathname === "/api/vatsim") return only("GET") || vatsimStream(Object.fromEntries(url.searchParams));
    if (url.pathname.startsWith("/api/vatsim/oauth/")) return vatsimAuth(request, env);
    if (url.pathname === "/api/vatsim/webhook") {
      const denied = only("POST");
      if (denied) return denied;
      const key = env.VATSIM_WEBHOOK_KEY;
      if (!key) return json({ error: "Webhook secret is not configured." }, 503);
      const auth = request.headers.get("Authorization") || "";
      if (!sameText(auth.replace(/^Token /, ""), key)) return json({ error: "Unauthorized" }, 401);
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
      // These records hold rating changes and suspensions, so members only see their own.
      const member = await currentMember(request, env);
      if (!member) return json({ error: "Connect your VATSIM ID on the Live radar page first." }, 401);
      const stored = await env.VATSIM_EVENTS.get("recent-events", "json") || [];
      return json({ events: stored.filter(event => String(event.memberId) === String(member.cid)) });
    }
    return env.ASSETS.fetch(request);
  }
};
