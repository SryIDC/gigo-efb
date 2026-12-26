import { weather } from "../../lib/upstream.mjs";

export async function onRequestGet({ request }) {
  const result = await weather(Object.fromEntries(new URL(request.url).searchParams));
  return Response.json(result.body, { status: result.status, headers: { "cache-control": "no-store" } });
}
