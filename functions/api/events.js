import { events } from "../../lib/upstream.mjs";

export async function onRequestGet() {
  const result = await events();
  return Response.json(result.body, { status: result.status, headers: { "cache-control": "no-store" } });
}
