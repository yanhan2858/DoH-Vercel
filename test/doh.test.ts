import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, test } from "node:test";
import handler from "../api/doh.ts";

const hostname = "https://doh.example";
const defaultPath = "/hikari";
const primary = "https://primary.example/dns-query";
const fallback = "https://fallback.example/dns-query";
const media = "application/dns-message";
const queryA = Buffer.from("a19e01000001000000000000076578616d706c6503636f6d0000010001", "hex");
const opt = Buffer.from("00002904d0000080000008000c000400000000", "hex");
const settings = ["DOH_PATH", "UPSTREAM_DOH", "FALLBACK_DOH", "UPSTREAM_TIMEOUT_MS", "ENABLE_FALLBACK", "ENABLE_TOTAL_ECH", "TOTAL_ECH_DOMAINS"];
const savedEnv = new Map(settings.map((key) => [key, process.env[key]]));
const nativeFetch = globalThis.fetch;

beforeEach(() => {
  for (const key of settings) delete process.env[key];
  process.env.UPSTREAM_DOH = primary;
  globalThis.fetch = () => assert.fail("Unexpected upstream request");
});
afterEach(() => {
  for (const [key, original] of savedEnv) {
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
  globalThis.fetch = nativeFetch;
});

function makeQuery(type = 1, edns = false) {
  const packet = Buffer.from(queryA);
  packet.writeUInt16BE(type, packet.length - 4);
  if (!edns) return packet;
  packet[11] = 1;
  return Buffer.concat([packet, opt]);
}

function makeReply(query: Uint8Array, rcode = 0, record?: Buffer) {
  const packet = Buffer.from(query);
  packet[2] |= 0x80;
  packet[3] = 0xa0 | rcode; // RA, AD, and RCODE
  if (!record) return packet;
  packet[7] = 1;
  const questionEnd = queryA.length;
  return Buffer.concat([packet.subarray(0, questionEnd), record, packet.subarray(questionEnd)]);
}

function upstreamReply(body: Uint8Array<ArrayBuffer> = makeReply(queryA)) {
  return new Response(body, {
    headers: {
      "Content-Type": media,
      "Cache-Control": "max-age=600",
      "Set-Cookie": "upstream=1",
    },
  });
}

function get(query = queryA, path = defaultPath) {
  return new Request(`${hostname}${path}?dns=${query.toString("base64url")}`);
}

function post(body: BodyInit = queryA, path = defaultPath, headers: HeadersInit = { "Content-Type": media }) {
  const options: RequestInit & { duplex: "half" } = { method: "POST", headers, body, duplex: "half" };
  return new Request(hostname + path, options);
}

async function expectStatus(request: Request, status: number) {
  const response = await handler.fetch(request);
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  if (status !== 200) assert.equal(await response.text(), "");
  return response;
}

test("GET and POST use /hikari with all project variables unset", async () => {
  for (const key of settings) delete process.env[key];
  const reply = makeReply(queryA);
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push(String(input));
    assert.equal(init?.method, "POST");
    assert.deepEqual(Buffer.from(init?.body as Uint8Array), queryA);
    return upstreamReply(reply);
  };

  for (const request of [get(), post()]) {
    const response = await expectStatus(request, 200);
    assert.equal(response.headers.get("content-type"), media);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), reply);
  }
  await expectStatus(get(queryA, "/dns-query"), 404);
  await expectStatus(post(queryA, "/dns-query"), 404);
  await expectStatus(get(queryA, "/kiminohoshi"), 404);

  globalThis.fetch = async (input) => {
    calls.push(String(input));
    return new Response(null, { status: 503 });
  };
  await expectStatus(get(), 502);
  assert.deepEqual(calls, Array(3).fill("https://cloudflare-dns.com/dns-query"));
});

for (const [type, name, rdata] of [
  [1, "A", "c0000201"],
  [28, "AAAA", "20010db8000000000000000000000001"],
  [5, "CNAME", "c00c"],
  [16, "TXT", "03646f68"],
  [15, "MX", "000ac00c"],
  [65, "HTTPS", "000100"],
  [64, "SVCB", "000100"],
] as const) {
  test(`GET and POST preserve ${name}, ID, flags, TTL, and EDNS bytes`, async () => {
    const query = makeQuery(type, true);
    const data = Buffer.from(rdata, "hex");
    const record = Buffer.from("c00c00000001000002580000", "hex");
    record.writeUInt16BE(type, 2);
    record.writeUInt16BE(data.length, 10);
    const reply = makeReply(query, 0, Buffer.concat([record, data]));
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), primary);
      assert.equal(init?.method, "POST");
      assert.equal(init?.redirect, "error");
      assert.deepEqual(Buffer.from(init?.body as Uint8Array), query);
      assert.deepEqual([...new Headers(init?.headers)], [["accept", media], ["content-type", media]]);
      return upstreamReply(reply);
    };
    const getRequest = get(query);
    getRequest.headers.set("Cookie", "private=1");
    getRequest.headers.set("Authorization", "Bearer private");
    getRequest.headers.set("X-Forwarded-For", "192.0.2.50");
    for (const request of [getRequest, post(query)]) {
      const response = await expectStatus(request, 200);
      assert.equal(response.headers.get("content-type"), media);
      assert.equal(response.headers.get("set-cookie"), null);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), reply);
    }
  });
}

for (const [rcode, name] of [[3, "NXDOMAIN"], [2, "SERVFAIL"]] as const) {
  test(`${name} is an HTTP 200 DNS reply and does not trigger fallback`, async () => {
    process.env.ENABLE_FALLBACK = "true";
    process.env.FALLBACK_DOH = fallback;
    const reply = makeReply(queryA, rcode);
    globalThis.fetch = async (input) => {
      assert.equal(String(input), primary);
      return upstreamReply(reply);
    };
    const response = await expectStatus(get(), 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), reply);
  });
}

test("reject missing, duplicate, padded, noncanonical and invalid base64url", async () => {
  const encoded = queryA.toString("base64url");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const badPadBits = encoded.slice(0, -1) + alphabet[alphabet.indexOf(encoded.at(-1)!) + 1];
  for (const search of ["", "?dns=", "?dns=AA+", "?dns=%2F", "?dns=A", `?dns=${encoded}=`,
    `?dns=${badPadBits}`, `?dns=${encoded}&dns=${encoded}`]) {
    await expectStatus(new Request(`${hostname}${defaultPath}${search}`), 400);
  }
});

test("reject malformed DNS headers, names, counts, records and trailing bytes", async () => {
  const truncatedRecord = makeQuery(1, true).subarray(0, -1);
  const badName = Buffer.from(queryA);
  badName[12] = 64;
  const pointerToSelf = Buffer.from(queryA);
  pointerToSelf.writeUInt16BE(0xc00c, 12);
  const badCount = Buffer.from(queryA);
  badCount[5] = 2;
  for (const payload of [Buffer.alloc(11), badName, pointerToSelf, badCount, queryA.subarray(0, -1),
    makeReply(queryA), truncatedRecord, Buffer.concat([queryA, Buffer.of(0)])]) {
    await expectStatus(post(payload), 400);
  }
});

function streamingBody(size: number, cancelled: () => void) {
  let remaining = size;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!remaining) return controller.close();
      const chunk = new Uint8Array(Math.min(remaining, 8192));
      remaining -= chunk.length;
      controller.enqueue(chunk);
    },
    cancel: cancelled,
  });
}

test("reject oversized GET and POST, including a stream with misleading Content-Length", async () => {
  await expectStatus(get(Buffer.alloc(65_536)), 413);
  await expectStatus(post(queryA, defaultPath, { "Content-Type": media, "Content-Length": "65536" }), 413);
  let cancelled = false;
  const stream = streamingBody(1_000_000, () => { cancelled = true; });
  await expectStatus(post(stream, defaultPath, { "Content-Type": media, "Content-Length": "28" }), 413);
  assert.equal(cancelled, true);
});

test("accept an exactly 65535-byte POST request and upstream reply", async () => {
  const paddingLength = 65_535 - queryA.length - 15;
  const padded = Buffer.alloc(65_535);
  makeQuery().copy(padded);
  padded[11] = 1;
  const edns = Buffer.from("0000291000000000000000000c0000", "hex");
  edns.writeUInt16BE(paddingLength + 4, 9);
  edns.writeUInt16BE(paddingLength, 13);
  edns.copy(padded, queryA.length);
  const reply = makeReply(padded);
  globalThis.fetch = async (_input, init) => {
    assert.deepEqual(Buffer.from(init?.body as Uint8Array), padded);
    return upstreamReply(reply);
  };
  const response = await expectStatus(post(padded), 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), reply);
});

test("respond 405 with Allow for unsupported methods and 415 for an invalid Content-Type", async () => {
  for (const method of ["PUT", "HEAD", "OPTIONS", "DELETE"]) {
    const response = await expectStatus(new Request(`${hostname}${defaultPath}`, { method }), 405);
    assert.equal(response.headers.get("allow"), "GET, POST");
  }
  await expectStatus(post(queryA, defaultPath, { "Content-Type": "application/dns-json" }), 415);
  await expectStatus(post(queryA, defaultPath, {}), 415);
});

test("custom path requires an exact match and internal API ignores forged path metadata", async () => {
  process.env.DOH_PATH = "/secure/resolver_1";
  globalThis.fetch = async () => upstreamReply();
  await expectStatus(get(queryA, "/secure/resolver_1"), 200);
  await expectStatus(post(queryA, "/secure/resolver_1"), 200);
  for (const path of [defaultPath, "/dns-query", "/secure/resolver_1/", "/secure/Resolver_1", "/api/doh", "/api/doh.ts"]) {
    const request = get(queryA, path);
    request.headers.set("X-Original-Url", "/secure/resolver_1");
    request.headers.set("X-Matched-Path", "/secure/resolver_1");
    await expectStatus(request, 404);
  }
  process.env.DOH_PATH = "/api/doh";
  await expectStatus(get(queryA, "/api/doh"), 500);
});

test("existing /kiminohoshi configuration still overrides the default for GET and POST", async () => {
  process.env.DOH_PATH = "/kiminohoshi";
  const reply = makeReply(queryA);
  globalThis.fetch = async () => upstreamReply(reply);
  for (const request of [get(queryA, "/kiminohoshi"), post(queryA, "/kiminohoshi")]) {
    const response = await expectStatus(request, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), reply);
  }
  await expectStatus(get(), 404);
  await expectStatus(post(), 404);
});

test("configured router blocks the internal API and restores the public path without query overrides", () => {
  const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const [block, preserve, rewrite] = config.routes;
  for (const path of ["/api/doh", "/api/doh.ts"]) assert.match(path, new RegExp(block.src));
  assert.equal(block.status, 404);
  assert.equal(preserve.continue, true);
  assert.deepEqual(preserve.transforms, [{ type: "request.path", op: "set", args: "/$1" }]);
  for (const path of [defaultPath, "/secure/resolver_1", "/kiminohoshi"]) {
    assert.equal(new RegExp(preserve.src).exec(path)?.[1], path.slice(1));
    assert.match(path, new RegExp(rewrite.src));
  }
  assert.equal(rewrite.dest, "/api/doh");
  assert.equal(config.functions["api/doh.ts"].supportsCancellation, true);
});

test("reject non-HTTPS or credentialed config without leaking it, and ignore a client-supplied upstream", async () => {
  for (const value of ["http://internal.example", "https://secret:password@internal.example", "https://host.example/#private", ""]) {
    process.env.UPSTREAM_DOH = value;
    await expectStatus(get(), 500);
  }
  process.env.UPSTREAM_DOH = primary;
  globalThis.fetch = async (input) => {
    assert.equal(String(input), primary);
    return upstreamReply();
  };
  const url = new URL(get().url);
  url.searchParams.set("upstream", "https://untrusted.example");
  await expectStatus(new Request(url), 200);
});

test("502 for network failure, redirect, non-success HTTP status, wrong type or malformed reply", async () => {
  for (const response of [
    Response.redirect("https://another.example"),
    new Response("unavailable", { status: 503 }),
    new Response("wrong type"),
    upstreamReply(queryA),
    upstreamReply(Buffer.alloc(11)),
    upstreamReply(makeReply(queryA).subarray(0, -1)),
  ]) {
    globalThis.fetch = async () => response;
    await expectStatus(get(), 502);
  }
  globalThis.fetch = async () => { throw new Error("private network detail"); };
  await expectStatus(get(), 502);
});

test("502 and cancel an oversized upstream body without Content-Length", async () => {
  let cancelled = false;
  globalThis.fetch = async () => new Response(streamingBody(1_000_000, () => { cancelled = true; }),
    { headers: { "Content-Type": media } });
  await expectStatus(get(), 502);
  assert.equal(cancelled, true);
});

test("abort upstream while waiting for headers and return 504", async () => {
  process.env.UPSTREAM_TIMEOUT_MS = "20";
  globalThis.fetch = async (_input, init) => {
    await delay(1000, undefined, { signal: init?.signal ?? undefined });
    assert.fail("The upstream request should be aborted");
  };
  await expectStatus(get(), 504);
});

test("abort a stalled upstream response body and return 504", async () => {
  process.env.UPSTREAM_TIMEOUT_MS = "20";
  let cancelled = false;
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    globalThis.fetch = async () => new Response(new ReadableStream({
      pull() { return new Promise(() => {}); },
      cancel() { cancelled = true; },
    }), { headers: { "Content-Type": media } });
    await expectStatus(get(), 504);
    assert.equal(cancelled, true);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("client cancellation aborts upstream and skips fallback", async () => {
  process.env.ENABLE_FALLBACK = "true";
  process.env.FALLBACK_DOH = fallback;
  const client = new AbortController();
  const attempts: string[] = [];
  globalThis.fetch = async (input, init) => {
    attempts.push(String(input));
    client.abort();
    assert.equal(init?.signal?.aborted, true);
    init?.signal?.throwIfAborted();
    return upstreamReply();
  };
  await expectStatus(new Request(get(), { signal: client.signal }), 400);
  assert.deepEqual(attempts, [primary]);
});

test("fallback retries once with the same DNS bytes after HTTP failure or timeout", async () => {
  process.env.ENABLE_FALLBACK = "true";
  process.env.FALLBACK_DOH = fallback;
  process.env.UPSTREAM_TIMEOUT_MS = "20";
  for (const timeout of [false, true]) {
    const attempts: string[] = [];
    const query = makeQuery(28, true);
    const reply = makeReply(query);
    globalThis.fetch = async (input, init) => {
      attempts.push(String(input));
      assert.deepEqual(Buffer.from(init?.body as Uint8Array), query);
      if (attempts.length === 1) {
        if (timeout) await delay(1000, undefined, { signal: init?.signal ?? undefined });
        return new Response(null, { status: 429 });
      }
      assert.equal(init?.signal?.aborted, false);
      return upstreamReply(reply);
    };
    const response = await expectStatus(post(query), 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), reply);
    assert.deepEqual(attempts, [primary, fallback]);
  }
});

test("disabled fallback is ignored and two upstream failures stop after the second attempt", async () => {
  process.env.FALLBACK_DOH = fallback;
  const attempts: string[] = [];
  globalThis.fetch = async (input) => {
    attempts.push(String(input));
    return new Response(null, { status: 500 });
  };
  await expectStatus(get(), 502);
  assert.deepEqual(attempts, [primary]);
  attempts.length = 0;
  process.env.ENABLE_FALLBACK = "true";
  await expectStatus(get(), 502);
  assert.deepEqual(attempts, [primary, fallback]);
});
