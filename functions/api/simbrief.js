import { simbrief } from "../../lib/upstream.mjs";

export async function onRequestGet({ request }) {
  const result = await simbrief(Object.fromEntries(new URL(request.url).searchParams));
  return Response.json(result.body, { status: result.status, headers: { "cache-control": "no-store" } });
}
