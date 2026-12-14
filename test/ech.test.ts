import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, mock, test } from "node:test";
import handler from "../api/doh.ts";
import { encodeQuestion, paramValue, readPacket } from "../src/dns-wire.ts";

const main = "https://primary.example/dns-query";
const bootstrap = "https://cloudflare-dns.com/dns-query";
const security = "https://security.cloudflare-dns.com/dns-query";
const media = "application/dns-message";
const endpoint = "https://resolver.example/kiminohoshi";
const cfV4 = Buffer.of(104, 16, 1, 20);
const cfV6 = Buffer.from("26064700000000000000000000000001", "hex");
const root = Buffer.of(0);
const compressed = pointer(12);
const originalEnv = { ...process.env };
const nativeFetch = globalThis.fetch;
let now = 0;

beforeEach(() => {
  now += 10_000_000;
  mock.method(performance, "now", () => now);
  process.env.DOH_PATH = "/kiminohoshi";
  process.env.UPSTREAM_DOH = main;
  process.env.ENABLE_FALLBACK = "false";
  process.env.ENABLE_TOTAL_ECH = "true";
  process.env.TOTAL_ECH_DOMAINS = "site.example";
  process.env.UPSTREAM_TIMEOUT_MS = "1000";
  delete process.env.FALLBACK_DOH;
});
afterEach(() => {
  mock.restoreAll();
  for (const key of ["DOH_PATH", "UPSTREAM_DOH", "FALLBACK_DOH", "UPSTREAM_TIMEOUT_MS", "ENABLE_FALLBACK", "ENABLE_TOTAL_ECH", "TOTAL_ECH_DOMAINS"]) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  globalThis.fetch = nativeFetch;
});

function word(value: number) {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function pointer(position: number) {
  return word(0xc000 | position);
}

function name(value: string) {
  return Buffer.concat([...value.split(".").map((label) => Buffer.concat([Buffer.of(label.length), Buffer.from(label)])), root]);
}

function rr(type: number, data: Uint8Array, owner = compressed, ttl = 600, rrclass = 1) {
  const header = Buffer.alloc(10);
  header.writeUInt16BE(type);
  header.writeUInt16BE(rrclass, 2);
  header.writeUInt32BE(ttl, 4);
  header.writeUInt16BE(data.length, 8);
  return Buffer.concat([owner, header, data]);
}

function opt(padding = 0) {
  return rr(41, Buffer.concat([word(12), word(padding), Buffer.alloc(padding)]), root, 0, 1232);
}

function param(key: number, value: Uint8Array) {
  return Buffer.concat([word(key), word(value.length), value]);
}

function https(params: Buffer[] = [], owner = compressed, target = root, priority = 1, ttl = 600) {
  return rr(65, Buffer.concat([word(priority), target, ...params]), owner, ttl);
}

function response(
  query: Uint8Array,
  answers: Buffer[] = [],
  additional: Buffer[] = [],
  flags = 0x8180,
) {
  const bytes = Buffer.from(query);
  bytes.writeUInt16BE(flags, 2);
  bytes.writeUInt16BE(answers.length, 6);
  bytes.writeUInt16BE(additional.length, 10);
  return Buffer.concat([bytes, ...answers, ...additional]);
}

function negativeReply(query: Uint8Array, {
  zone = "example", ttl = 90, minimum = 30, flags = 0x8580, extraAuthority = [],
}: { zone?: string; ttl?: number; minimum?: number; flags?: number; extraAuthority?: Buffer[] } = {}) {
  const fields = Buffer.alloc(20);
  fields.writeUInt32BE(minimum, 16);
  const soa = rr(6, Buffer.concat([name("ns.example"), name("admin.example"), fields]), name(zone), ttl);
  const head = Buffer.from(query);
  head.writeUInt16BE(flags, 2);
  head.writeUInt16BE(1 + extraAuthority.length, 8);
  head.writeUInt16BE(1, 10);
  return Buffer.concat([head, soa, ...extraAuthority, opt(7)]);
}

function validEch(publicName = "cloudflare-ech.com") {
  const contents = Buffer.concat([
    Buffer.of(7), word(0x0020), word(32), Buffer.alloc(32, 0x45),
    word(8), word(1), word(1), word(1), word(3),
    Buffer.of(0, publicName.length), Buffer.from(publicName), word(0),
  ]);
  return Buffer.concat([word(contents.length + 4), word(0xfe0d), word(contents.length), contents]);
}

function binary(bytes: Uint8Array<ArrayBuffer>, age?: string) {
  return new Response(bytes, { headers: { "Content-Type": media, ...(age === undefined ? {} : { Age: age }) } });
}

function installUpstream(options: {
  mainReply: Buffer<ArrayBuffer>;
  a?: Buffer[];
  aaaa?: Buffer[];
  aaaaNoData?: (query: Uint8Array<ArrayBuffer>) => Buffer<ArrayBuffer>;
  seed?: (query: Uint8Array<ArrayBuffer>) => Response;
}) {
  const calls: { url: string; type: number; name: Buffer }[] = [];
  globalThis.fetch = async (url, init) => {
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const query = init?.body as Uint8Array<ArrayBuffer>;
    const { question } = readPacket(query);
    calls.push({ url: String(url), type: question.type, name: question.name });
    if (String(url) === bootstrap) {
      assert.equal(question.type, 65);
      assert.deepEqual(question.name, name("cloudflare-ech.com"));
      return options.seed?.(query) ?? binary(response(query, [https([param(5, validEch())], compressed, root, 1, 30)]));
    }
    assert.equal(String(url), main);
    if (question.type === 1) return binary(response(query, options.a ?? [rr(1, cfV4)]));
    if (question.type === 28) {
      return binary(options.aaaaNoData?.(query) ?? response(query, options.aaaa ?? [rr(28, cfV6)]));
    }
    return binary(options.mainReply);
  };
  return calls;
}

async function request(query: Uint8Array<ArrayBuffer>, method: "GET" | "POST" = "POST") {
  const req = method === "POST"
    ? new Request(endpoint, { method, headers: { "Content-Type": media }, body: query })
    : new Request(endpoint + "?dns=" + Buffer.from(query).toString("base64url"));
  const res = await handler.fetch(req);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), media);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return Buffer.from(await res.arrayBuffer());
}

const query = encodeQuestion(name("site.example"), 65);

test("plain A, AAAA and TXT via /kiminohoshi remain byte-transparent with ECH enabled", async () => {
  for (const [type, data] of [[1, cfV4], [28, cfV6], [16, Buffer.of(2, 111, 107)]] as const) {
    const original = encodeQuestion(name("site.example"), type);
    const reply = response(original, [rr(type, data)], [opt(4)]);
    let attempts = 0;
    globalThis.fetch = async (_, init) => {
      attempts++;
      assert.deepEqual(Buffer.from(init?.body as Uint8Array), Buffer.from(original));
      return binary(reply);
    };
    for (const method of ["GET", "POST"] as const) assert.deepEqual(await request(original, method), reply);
    assert.equal(attempts, 2);
  }
});

test("default HTTPS upstreams and fallback policy", async () => {
  delete process.env.UPSTREAM_DOH;
  delete process.env.ENABLE_TOTAL_ECH;
  process.env.ENABLE_FALLBACK = "true";
  const urls: string[] = [];
  const nxdomain = response(query, [], [], 0x8183);
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return binary(nxdomain);
  };
  assert.deepEqual(await request(query), nxdomain);
  assert.deepEqual(urls, [bootstrap]);
  urls.length = 0;
  const success = response(query, [https()]);
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return urls.length === 1 ? new Response(null, { status: 503 }) : binary(success);
  };
  assert.deepEqual(await request(query), success);
  assert.deepEqual(urls, [bootstrap, security]);
});

test("injects ordered ECH in GET and POST, keeps other SvcParams and EDNS, reuses config", async () => {
  const params = [param(1, Buffer.of(2, 104, 50)), param(3, word(443)), param(4, cfV4),
    param(6, cfV6), param(65400, Buffer.of(0xc0, 0x0c))];
  const wireQuery = Buffer.from(query);
  wireQuery.writeUInt16BE(12345);
  const upstreamReply = response(wireQuery, [https(params)], [opt(7)]);
  const calls = installUpstream({ mainReply: upstreamReply });
  for (const method of ["GET", "POST"] as const) {
    const bytes = await request(wireQuery, method);
    const parsed = readPacket(bytes);
    const first = parsed.answers[0];
    assert.equal(bytes.readUInt16BE(0), 12345);
    assert.ok(first.ttl > 0 && first.ttl <= 30);
    assert.deepEqual([...first.service!.params.keys()], [1, 3, 4, 5, 6, 65400]);
    for (const p of [...params, param(5, validEch())]) {
      assert.deepEqual(paramValue(parsed, first.service!.params.get(p.readUInt16BE(0))!), p.subarray(4));
    }
    assert.deepEqual(bytes.subarray(parsed.opt!.data), upstreamReply.subarray(readPacket(upstreamReply).opt!.data));
  }
  assert.equal(calls.filter((call) => call.url === bootstrap).length, 1);
  assert.deepEqual(calls.map((call) => call.type), [65, 1, 28, 65, 65, 1, 28]);
});

test("explicitly approved SOA-backed NODATA becomes an HTTPS ServiceMode reply in GET and POST", async () => {
  process.env.TOTAL_ECH_DOMAINS = "unrelated.example, SITE.EXAMPLE.";
  const original = Buffer.from(query);
  original.writeUInt16BE(23012);
  const upstream = negativeReply(original, { minimum: 18 });
  const calls = installUpstream({
    mainReply: upstream, aaaa: [], seed: (ask) =>
      binary(response(ask, [https([param(5, validEch())], compressed, root, 1, 300)])),
  });
  for (const method of ["GET", "POST"] as const) {
    const rewritten = await request(original, method);
    const packet = readPacket(rewritten);
    assert.equal(rewritten.readUInt16BE(0), 23012);
    assert.equal(packet.flags, 0x8180);
    assert.equal(packet.answers.length, 1);
    assert.equal(packet.authorities.length, 0);
    const [answer] = packet.answers;
    assert.equal(answer.type, 65);
    assert.deepEqual(answer.owner, name("site.example"));
    assert.equal(answer.service!.priority, 1);
    assert.deepEqual(answer.service!.target, root);
    assert.deepEqual([...answer.service!.params.keys()], [5]);
    assert.deepEqual(paramValue(packet, answer.service!.params.get(5)!), validEch());
    assert.ok(answer.ttl > 0 && answer.ttl <= 18);
    assert.deepEqual(rewritten.subarray(packet.opt!.start), opt(7));
  }
  assert.equal(calls.filter(({ url }) => url === bootstrap).length, 1);
});

test("both exact hostnames in a comma-separated list receive ECH", async () => {
  process.env.TOTAL_ECH_DOMAINS = " SITE.EXAMPLE., www.site.example ";
  for (const hostname of ["site.example", "www.site.example"]) {
    const ask = encodeQuestion(name(hostname), 65);
    const calls = installUpstream({ mainReply: response(ask, [https()]) });
    for (const method of ["GET", "POST"] as const) {
      const packet = readPacket(await request(ask, method));
      const ech = packet.answers[0].service!.params.get(5);
      assert.ok(ech);
      assert.deepEqual(paramValue(packet, ech), validEch());
    }
    assert.deepEqual(
      calls.filter(({ url }) => url === main).map(({ type }) => type),
      [65, 1, 28, 65, 1, 28],
    );
  }

  const unlisted = encodeQuestion(name("other.site.example"), 65);
  const upstream = response(unlisted, [https()]);
  const calls = installUpstream({ mainReply: upstream });
  assert.deepEqual(await request(unlisted), upstream);
  assert.deepEqual(calls.map(({ type }) => type), [65]);
});

test("ECH is off when its flag is unset or false, even for a listed hostname", async () => {
  for (const setting of [undefined, "false"]) {
    if (setting === undefined) delete process.env.ENABLE_TOTAL_ECH;
    else process.env.ENABLE_TOTAL_ECH = setting;
    for (const upstream of [negativeReply(query), response(query, [https()])]) {
      const calls = installUpstream({ mainReply: upstream });
      assert.deepEqual(await request(query), upstream);
      assert.deepEqual(calls.map(({ type }) => type), [65]);
    }
  }
});

test("an empty or nonmatching list gates synthesis and insertion", async () => {
  for (const domains of [undefined, "", "  ", "example", "*.example", "www.site.example", "site.example，other.example"]) {
    if (domains === undefined) delete process.env.TOTAL_ECH_DOMAINS;
    else process.env.TOTAL_ECH_DOMAINS = domains;
    for (const upstream of [negativeReply(query), response(query, [https()])]) {
      const calls = installUpstream({ mainReply: upstream });
      assert.deepEqual(await request(query), upstream);
      assert.deepEqual(calls.map(({ type }) => type), [65]);
    }
  }
});

test("never synthesizes from NXDOMAIN, signed denial, expired negative TTL or an unrelated SOA", async () => {
  const nsec = rr(47, Buffer.concat([name("other.example"), Buffer.of(0, 1, 0x40)]));
  for (const upstream of [
    negativeReply(query, { flags: 0x8583 }),
    negativeReply(query, { flags: 0x85a0 }),
    negativeReply(query, { zone: "other.example" }),
    negativeReply(query, { minimum: 0 }),
    negativeReply(query, { extraAuthority: [nsec] }),
  ]) {
    const calls = installUpstream({ mainReply: upstream });
    assert.deepEqual(await request(query), upstream);
    assert.deepEqual(calls.map(({ type }) => type), [65]);
  }
});

test("cannot synthesize if the approved hostname lacks confirmable Cloudflare address evidence", async () => {
  const upstream = negativeReply(query);
  const calls = installUpstream({
    mainReply: upstream, a: [rr(1, Buffer.of(192, 0, 2, 1))], aaaa: [],
  });
  assert.deepEqual(await request(query), upstream);
  assert.deepEqual(calls.map(({ type }) => type), [65, 1, 28]);
});

test("synthesis reuses only fresh address evidence for the explicitly approved name", async () => {
  const upstream = negativeReply(query);
  const good = installUpstream({ mainReply: upstream, aaaaNoData: (ask) => negativeReply(ask, { minimum: 5 }) });
  assert.ok(readPacket(await request(query)).answers[0].ttl <= 5);
  const changed = installUpstream({ mainReply: upstream, a: [rr(1, Buffer.of(192, 0, 2, 1))], aaaa: [] });
  assert.equal(readPacket(await request(query, "GET")).answers.length, 1);
  assert.deepEqual(good.map(({ type }) => type), [65, 1, 28, 65]);
  assert.deepEqual(changed.map(({ type }) => type), [65]);
  now += 6000;
  assert.deepEqual(await request(query), upstream);
  assert.deepEqual(changed.map(({ type }) => type), [65, 65, 1, 28]);
});

test("preserves CNAME, HTTPS AliasMode, SVCB and relocated owner/RDATA pointers", async () => {
  const cname = rr(5, name("alias.example"));
  const alias = https([], name("alias.example"), name("edge.example"), 0);
  const target = https([], name("edge.example"));
  const txtOffset = query.length + cname.length + alias.length + target.length;
  const txt = rr(16, Buffer.of(1, 65), name("after.example"));
  const ns = rr(2, pointer(txtOffset), pointer(txtOffset));
  const svcb = rr(64, Buffer.concat([word(1), root, param(1, Buffer.of(2, 104, 50))]));
  const raw = response(query, [cname, alias, target], [txt, ns, svcb]);
  const calls = installUpstream({ mainReply: raw });
  const output = await request(query);
  const parsed = readPacket(output);
  const before = readPacket(raw);
  assert.deepEqual(parsed.answers[0].cname, name("alias.example"));
  assert.equal(parsed.answers[1].service!.priority, 0);
  assert.deepEqual(parsed.answers[1].service!.target, name("edge.example"));
  assert.equal(parsed.answers[2].service!.params.has(5), true);
  assert.deepEqual(parsed.records[4].owner, name("after.example"));
  assert.deepEqual(parsed.pointers.slice(-3, -1).map(([, target]) => target), [txtOffset + validEch().length + 4, txtOffset + validEch().length + 4]);
  assert.deepEqual(output.subarray(parsed.records[5].data), raw.subarray(before.records[5].data));
  assert.ok(calls.filter(({ type }) => type === 1 || type === 28).every((call) => call.name.equals(name("edge.example"))));
});

test("uses the ServiceMode endpoint's actual addresses and allows a normal empty IPv6 answer", async () => {
  process.env.ENABLE_FALLBACK = "true";
  const reply = response(query, [https([], compressed, name("endpoint.example"))]);
  const calls = installUpstream({ mainReply: reply, aaaa: [] });
  const output = readPacket(await request(query));
  assert.equal(output.answers[0].service!.params.has(5), true);
  assert.ok(calls.filter(({ type }) => type === 1 || type === 28).every((call) => call.name.equals(name("endpoint.example"))));
});

test("accepts the RFC wire format in a published Cloudflare HTTPS record", async () => {
  // Historical sample from https://blog.cloudflare.com/new-standards/ (test only).
  const published = Buffer.from(
    "AEX+DQBB2gAgACD1W1B+GxY3nZ53Rigpsp0xlL6+80qcvZtgwjsIs4YoOwAEAAEAAQASY2xvdWRmbGFyZS1lY2guY29tAAA=",
    "base64",
  );
  installUpstream({
    mainReply: response(query, [https()]),
    a: [],
    seed: (ask) => binary(response(ask, [https([param(5, published)])])),
  });
  const parsed = readPacket(await request(query));
  const key = parsed.answers[0].service!.params.get(5);
  assert.notEqual(key, undefined);
  assert.deepEqual(paramValue(parsed, key!), published);
});

test("requires Cloudflare addresses and rejects mixed endpoints, misleading hints and mismatched DNS replies", async () => {
  const targets = [https(), https([param(4, cfV4)])];
  for (const [record, a, aaaa] of [
    [targets[0], [rr(1, Buffer.of(192, 0, 2, 1))], []],
    [targets[0], [rr(1, cfV4)], [rr(28, Buffer.from("20010db8000000000000000000000001", "hex"))]],
    [targets[1], [], []],
    [https([param(4, Buffer.of(192, 0, 2, 1))]), [rr(1, cfV4)], []],
    [targets[0], [rr(1, cfV4, name("unrelated.example"))], []],
  ] as const) {
    const reply = response(query, [record]);
    const calls = installUpstream({ mainReply: reply, a: [...a], aaaa: [...aaaa] });
    assert.deepEqual(await request(query), reply);
    assert.equal(calls.some(({ url }) => url === bootstrap), false);
  }
});

test("preserves existing ECH, AliasMode-only, NODATA, NXDOMAIN, SERVFAIL and signed replies without probes", async () => {
  process.env.ENABLE_FALLBACK = "true";
  const signed = rr(46, Buffer.concat([word(65), Buffer.alloc(16), root, Buffer.of(1)]));
  for (const reply of [
    response(query, [https([param(5, validEch())])]),
    response(query, [https([], compressed, name("alias.example"), 0)]),
    response(query),
    response(query, [], [], 0x8183),
    response(query, [], [], 0x8182),
    response(query, [https(), signed]),
    response(query, [https()], [], 0x81a0),
  ]) {
    const calls = installUpstream({ mainReply: reply });
    assert.deepEqual(await request(query), reply);
    assert.deepEqual(calls.map((call) => call.type), [65]);
  }
});

test("DNSSEC-aware HTTPS queries stay transparent even when the reply looks eligible", async () => {
  const aware = Buffer.from(query);
  aware.writeUInt16BE(1, 10);
  const withDo = Buffer.concat([aware, rr(41, Buffer.alloc(0), root, 0x8000, 1232)]);
  const reply = response(query, [https()]);
  const calls = installUpstream({ mainReply: reply });
  assert.deepEqual(await request(withDo), reply);
  assert.deepEqual(calls.map((call) => call.type), [65]);
});

test("does not infer addresses from a different scope when the request contains EDNS Client Subnet", async () => {
  const withOpt = Buffer.from(query);
  withOpt.writeUInt16BE(1, 10);
  const ecs = rr(41, Buffer.concat([word(8), word(7), word(1), Buffer.of(24, 0, 192, 0, 2)]), root, 0, 1232);
  const reply = response(query, [https()]);
  const calls = installUpstream({ mainReply: reply });
  assert.deepEqual(await request(Buffer.concat([withOpt, ecs])), reply);
  assert.deepEqual(calls.map((call) => call.type), [65]);
});

test("rejects invalid, untrusted or expired ECH and never serves an expired cache entry", async () => {
  const reply = response(query, [https()]);
  const live = installUpstream({ mainReply: reply, seed: (ask) =>
    binary(response(ask, [https([param(5, validEch())], compressed, root, 1, 10)]), "4") });
  assert.ok(readPacket(await request(query)).answers[0].ttl <= 6);
  now += 7_000;
  for (const seed of [
    () => new Response(null, { status: 503 }),
    (ask: Uint8Array<ArrayBuffer>) => binary(response(ask, [https([param(5, validEch("untrusted.example"))])])),
    (ask: Uint8Array<ArrayBuffer>) => binary(response(ask, [https([param(5, validEch().subarray(0, -1))])])),
    (ask: Uint8Array<ArrayBuffer>) => binary(response(ask, [https([param(5, validEch())], compressed, root, 1, 10)]), "10"),
  ]) {
    const calls = installUpstream({ mainReply: reply, seed });
    assert.deepEqual(await request(query), reply);
    assert.equal(calls.filter(({ url }) => url === bootstrap).length, 1);
  }
  assert.equal(live.filter(({ url }) => url === bootstrap).length, 1);
});

test("auxiliary timeout returns the original HTTP 200 with no upstream failover", async () => {
  process.env.UPSTREAM_TIMEOUT_MS = "100";
  process.env.ENABLE_FALLBACK = "true";
  const reply = response(query, [https()]);
  const calls: string[] = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    if (calls.length === 1) return binary(reply);
    await delay(1500, undefined, { signal: init?.signal ?? undefined });
    assert.fail("The address probes must be aborted");
  };
  assert.deepEqual(await request(query), reply);
  assert.deepEqual(calls, [main, main, main]);
});

test("preserves a valid maximum-size reply and any reply whose moved pointer would exceed 14 bits", async () => {
  const record = https();
  const optLength = 65_535 - query.length - record.length - opt().length;
  const maximum = response(query, [record], [opt(optLength)]);
  const padding = opt(0x3ff0 - query.length - record.length - opt().length);
  const longPointer = response(query, [record], [padding, rr(16, Buffer.of(1, 65), name("after.example")),
    rr(2, pointer(0x3ff0))]);
  for (const reply of [maximum, longPointer]) {
    installUpstream({ mainReply: reply });
    assert.deepEqual(await request(query), reply);
  }
});
