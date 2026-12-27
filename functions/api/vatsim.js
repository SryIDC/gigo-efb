import { vatsimStream } from "../../lib/upstream.mjs";

export async function onRequestGet({ request }) {
  return vatsimStream(Object.fromEntries(new URL(request.url).searchParams));
}
