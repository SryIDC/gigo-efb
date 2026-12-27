// VATSIM Connect sign-in. The session is a signed cookie, so no database is needed
// and the VATSIM access token is discarded once the member's identity has been read.
const AUTH = "https://auth.vatsim.net";
const SESSION = "flightdeck_vatsim_session", STATE = "vatsim_oauth_state";
const MAX_AGE = 86400;
const NO_STORE = { "cache-control": "no-store" };
const json = (body, status = 200) => Response.json(body, { status, headers: NO_STORE });
const text = (body, status) => new Response(body, { status, headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } });
const cookie = (request, name) => (request.headers.get("Cookie") || "").split(";").map(v => v.trim()).find(v => v.startsWith(`${name}=`))?.slice(name.length + 1);
const setCookie = (name, value, age, path = "/") => `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=${path}; Max-Age=${age}`;

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const key = secret => crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

export async function sealSession(data, secret) {
  const body = b64(new TextEncoder().encode(JSON.stringify(data)));
  return `${body}.${b64(new Uint8Array(await crypto.subtle.sign("HMAC", await key(secret), new TextEncoder().encode(body))))}`;
}
export async function openSession(value, secret, now = Date.now()) {
  try {
    const [body, signature] = value.split(".");
    if (!await crypto.subtle.verify("HMAC", await key(secret), unb64(signature), new TextEncoder().encode(body))) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64(body)));
    return data.exp > now ? data : null;
  } catch { return null; }
}

/** The signed-in member for this request, or null. */
export async function currentMember(request, env) {
  const secret = env.VATSIM_CONNECT_CLIENT_SECRET;
  return secret ? openSession(cookie(request, SESSION) || "", secret) : null;
}

export async function vatsimAuth(request, env) {
  const url = new URL(request.url);
  const route = url.pathname.slice("/api/vatsim/oauth/".length);
  const id = env.VATSIM_CONNECT_CLIENT_ID, secret = env.VATSIM_CONNECT_CLIENT_SECRET;
  const redirectUri = `${url.origin}/api/vatsim/oauth/callback`;

  if (route === "logout") {
    if (request.method !== "POST") return text("Method Not Allowed", 405);
    return new Response(null, { status: 204, headers: { ...NO_STORE, "Set-Cookie": setCookie(SESSION, "", 0) } });
  }
  if (request.method !== "GET") return text("Method Not Allowed", 405);
  if (route === "me") {
    const session = await currentMember(request, env);
    return json(session
      ? { configured: true, connected: true, cid: session.cid, name: session.name, rating: session.rating }
      : { configured: Boolean(id && secret), connected: false });
  }
  if (route !== "start" && route !== "callback") return text("Not found", 404);
  if (!id || !secret) return text("VATSIM sign-in is not set up on this server yet.", 503);

  if (route === "start") {
    const state = crypto.randomUUID();
    const authorize = new URL(`${AUTH}/oauth/authorize`);
    authorize.search = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: redirectUri, scope: "full_name vatsim_details", state });
    return new Response(null, { status: 302, headers: { ...NO_STORE, Location: authorize.toString(), "Set-Cookie": setCookie(STATE, state, 600, "/api/vatsim/oauth") } });
  }

  const code = url.searchParams.get("code"), state = url.searchParams.get("state");
  if (!code || !state || state !== cookie(request, STATE)) return text("VATSIM sign-in was cancelled or expired. Close this tab and try again.", 400);
  try {
    const tokenResponse = await fetch(`${AUTH}/oauth/token`, {
      method: "POST", headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: id, client_secret: secret, redirect_uri: redirectUri, code })
    });
    const token = await tokenResponse.json();
    if (!tokenResponse.ok || !token.access_token) return text("VATSIM did not accept the sign-in. Try again.", 502);
    const userResponse = await fetch(`${AUTH}/api/user`, { headers: { Accept: "application/json", Authorization: `Bearer ${token.access_token}` } });
    const user = (await userResponse.json())?.data;
    if (!userResponse.ok || !user?.cid) return text("VATSIM account verification failed.", 502);
    const session = await sealSession({ cid: user.cid, name: user.personal?.name_full || "VATSIM member", rating: user.vatsim?.pilotrating?.short || "", exp: Date.now() + MAX_AGE * 1000 }, secret);
    const headers = new Headers({ ...NO_STORE, "Content-Type": "text/html; charset=utf-8" });
    headers.append("Set-Cookie", setCookie(SESSION, session, MAX_AGE));
    headers.append("Set-Cookie", setCookie(STATE, "", 0, "/api/vatsim/oauth"));
    return new Response('<!doctype html><meta charset="utf-8"><title>VATSIM connected</title><p>VATSIM account connected. Returning to FLIGHTDECK…</p><script>location.replace("/#radar")</script>', { headers });
  } catch { return text("VATSIM could not be reached. Try again shortly.", 502); }
}
