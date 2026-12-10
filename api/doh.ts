import { readPath, readUpstreams } from "../src/config.ts";
import {
  decodeQuery, discardBody, DNS_MEDIA_TYPE, isDnsMessage, MessageTooLarge, readDnsBody,
} from "../src/dns.ts";

function respond(status: number, body: BodyInit | null = null): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (status === 200) headers.set("Content-Type", DNS_MEDIA_TYPE);
  if (status === 405) headers.set("Allow", "GET, POST");
  return new Response(body, { status, headers });
}

function isDnsContentType(message: Request | Response): boolean {
  return message.headers.get("content-type")?.toLowerCase() === DNS_MEDIA_TYPE;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    let path: string;
    try {
      path = readPath(process.env);
    } catch {
      return respond(500);
    }
    if (url.pathname !== path) return respond(404);
    if (request.method !== "GET" && request.method !== "POST") return respond(405);
    if (request.method === "POST" && !isDnsContentType(request)) return respond(415);

    let query: Uint8Array<ArrayBuffer>;
    try {
      if (request.method === "GET") {
        const values = url.searchParams.getAll("dns");
        if (values.length !== 1) return respond(400);
        query = decodeQuery(values[0]);
      } else {
        query = await readDnsBody(request, request.signal);
      }
    } catch (error) {
      return respond(error instanceof MessageTooLarge ? 413 : 400);
    }
    if (!isDnsMessage(query, false)) return respond(400);

    let config: ReturnType<typeof readUpstreams>;
    try {
      config = readUpstreams(process.env);
    } catch {
      return respond(500);
    }

    let status = 502;
    for (const upstream of config.urls) {
      if (request.signal.aborted) return respond(400);
      const deadline = AbortSignal.timeout(config.timeout);
      const signal = AbortSignal.any([request.signal, deadline]);
      try {
        const response = await fetch(upstream, {
          method: "POST",
          headers: { Accept: DNS_MEDIA_TYPE, "Content-Type": DNS_MEDIA_TYPE },
          body: query,
          redirect: "error",
          signal,
        });
        if (!response.ok || !isDnsContentType(response)) {
          discardBody(response);
          throw new Error("Invalid upstream HTTP response");
        }
        const reply = await readDnsBody(response, signal);
        if (!isDnsMessage(reply, true)) throw new Error("Invalid upstream DNS message");
        return respond(200, reply);
      } catch {
        status = deadline.aborted ? 504 : 502;
      }
    }
    return respond(request.signal.aborted ? 400 : status);
  },
};
