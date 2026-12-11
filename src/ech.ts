import { BlockList } from "node:net";
import type { Buffer } from "node:buffer";
import {
  ECH, HTTPS, encodeQuestion, insertEch, matchingAnswer, nameKey, paramValue, readPacket, synthesizeHttps,
} from "./dns-wire.ts";
import type { WirePacket, WireRecord } from "./dns-wire.ts";
import { expiresAt, getEchConfig } from "./ech-config.ts";
import { fetchDnsMessage } from "./upstream.ts";

// https://www.cloudflare.com/ips/
const ipv4 = new BlockList();
const ipv6 = new BlockList();
const synthesisEvidence = new Map<string, number>();
for (const cidr of [
  "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "104.16.0.0/13",
  "104.24.0.0/14", "108.162.192.0/18", "131.0.72.0/22", "141.101.64.0/18",
  "162.158.0.0/15", "172.64.0.0/13", "173.245.48.0/20", "188.114.96.0/20",
  "190.93.240.0/20", "197.234.240.0/22", "198.41.128.0/17",
]) {
  const [address, prefix] = cidr.split("/");
  ipv4.addSubnet(address, Number(prefix), "ipv4");
}
for (const cidr of [
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32",
  "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
]) {
  const [address, prefix] = cidr.split("/");
  ipv6.addSubnet(address, Number(prefix), "ipv6");
}

function isCloudflare(address: Uint8Array, size: number): boolean {
  if (address.length !== size) return false;
  if (size === 4) return ipv4.check(address.join("."), "ipv4");
  const groups: string[] = [];
  for (let pos = 0; pos < address.length; pos += 2) {
    groups.push(((address[pos] << 8) | address[pos + 1]).toString(16));
  }
  return ipv6.check(groups.join(":"), "ipv6");
}

function resolveRrset(packet: WirePacket, type: number) {
  let owner = packet.question.name;
  let ttl = Infinity;
  const visited = new Set<string>();
  while (visited.size < 12) {
    const key = nameKey(owner);
    if (visited.has(key)) return;
    visited.add(key);
    const owned = packet.answers.filter((record) => record.rrclass === 1 && nameKey(record.owner) === key);
    const cnames = owned.filter((record) => record.type === 5);
    const records = owned.filter((record) => record.type === type);
    const aliases = type === HTTPS ? records.filter((record) => record.service?.priority === 0) : [];
    if (cnames.length > 1 || (cnames.length && records.length) || aliases.length > 1) return;
    const alias = cnames[0] ?? aliases[0];
    if (!alias) return { records, ttl: records.reduce((min, record) => Math.min(min, record.ttl), ttl) };
    const next = alias.cname ?? alias.service?.target;
    if (!next || next.length === 1) return;
    owner = next;
    ttl = Math.min(ttl, alias.ttl);
  }
}

function safeHints(packet: WirePacket, record: WireRecord): boolean {
  const params = record.service!.params;
  const mandatory = params.get(0);
  if (mandatory !== undefined) {
    const value = paramValue(packet, mandatory);
    if (!value.length || value.length % 2 !== 0) return false;
    let previous = 0;
    for (let pos = 0; pos < value.length; pos += 2) {
      const key = (value[pos] << 8) | value[pos + 1];
      if (key <= previous || !params.has(key)) return false;
      previous = key;
    }
  }
  for (const [key, size] of [[4, 4], [6, 16]]) {
    const position = params.get(key);
    if (position === undefined) continue;
    const hints = paramValue(packet, position);
    if (!hints.length || hints.length % size !== 0) return false;
    for (let pos = 0; pos < hints.length; pos += size) {
      if (!isCloudflare(hints.subarray(pos, pos + size), size)) return false;
    }
  }
  return true;
}

function hasClientSubnet(packet: WirePacket): boolean {
  if (!packet.opt) return false;
  for (let pos = packet.opt.data; pos < packet.opt.end;) {
    if (pos + 4 > packet.opt.end) return true;
    if (packet.view.getUint16(pos) === 8) return true;
    pos += 4 + packet.view.getUint16(pos + 2);
    if (pos > packet.opt.end) return true;
  }
  return false;
}

function isApproved(name: Buffer<ArrayBuffer>, configured: string): boolean {
  const labels: string[] = [];
  for (let pos = 0; name[pos]; pos += name[pos] + 1) {
    const label = name.subarray(pos + 1, pos + 1 + name[pos]).toString("latin1");
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) return false;
    labels.push(label.toLowerCase());
  }
  const hostname = labels.join(".");
  return labels.length >= 2 && configured.split(",").some((domain) =>
    domain.trim().replace(/\.$/, "").toLowerCase() === hostname);
}

function negativeTtl(packet: WirePacket): number | undefined {
  // Only synthesize a plain SOA-backed NODATA response, with no aliases or DNSSEC denial records.
  if (packet.answers.length || packet.authorities.length !== 1 ||
      packet.records.length !== 1 + Number(Boolean(packet.opt))) return;
  const [soa] = packet.authorities;
  if (soa.type !== 6 || soa.rrclass !== 1 || soa.owner.length === 1) return;
  const zone = nameKey(soa.owner);
  const questionName = packet.question.name;
  for (let pos = 0; questionName[pos]; pos += questionName[pos] + 1) {
    if (nameKey(questionName.subarray(pos)) === zone) {
      return Math.min(60, soa.ttl, packet.view.getUint32(soa.end - 4));
    }
  }
}

async function addressEvidence(
  name: Buffer<ArrayBuffer>,
  upstream: URL,
  signal: AbortSignal,
  type: 1 | 28,
) {
  const query = encodeQuestion(name, type);
  const startedAt = performance.now();
  const { message, age } = await fetchDnsMessage(upstream, query, signal);
  const packet = readPacket(message);
  if (!matchingAnswer(packet, readPacket(query))) return;
  const result = resolveRrset(packet, type);
  if (!result) return;
  if (!result.records.length) {
    // A successful recursive NODATA response does not disqualify the other family.
    if (!(packet.flags & 0x0080) && !(packet.flags & 0x0400)) return;
    const ttl = negativeTtl(packet);
    return {
      hasAddresses: false,
      expires: expiresAt(Math.min(result.ttl, ttl ?? Infinity), age, startedAt),
      cacheable: ttl !== undefined,
    };
  }
  if (!result.records.every((record) =>
    isCloudflare(message.subarray(record.data, record.end), type === 1 ? 4 : 16))) return;
  return { hasAddresses: true, expires: expiresAt(result.ttl, age, startedAt), cacheable: true };
}

async function verifyTarget(name: Buffer<ArrayBuffer>, upstream: URL, signal: AbortSignal, synthesize: boolean) {
  // Only an explicitly configured hostname can reach the synthesis cache.
  const key = JSON.stringify([upstream.href, nameKey(name)]);
  const known = synthesize ? synthesisEvidence.get(key) : undefined;
  if (known !== undefined && known > performance.now() + 1000) return known;

  const [a, aaaa] = await Promise.all([
    addressEvidence(name, upstream, signal, 1),
    addressEvidence(name, upstream, signal, 28),
  ]);
  if (!a || !aaaa || (!a.hasAddresses && !aaaa.hasAddresses)) return;
  const now = performance.now();
  const expiry = Math.min(a.expires, aaaa.expires);
  if (synthesize && a.cacheable && aaaa.cacheable && expiry > now + 1000) {
    synthesisEvidence.delete(key);
    if (synthesisEvidence.size >= 128) {
      const oldest = synthesisEvidence.keys().next().value;
      if (oldest !== undefined) synthesisEvidence.delete(oldest);
    }
    synthesisEvidence.set(key, Math.min(expiry, now + 60_000));
  }
  return expiry;
}

export async function maybeInjectEch(
  query: Uint8Array<ArrayBuffer>,
  reply: { message: Uint8Array<ArrayBuffer>; age: string | null },
  upstream: URL,
  signal: AbortSignal,
  startedAt: number,
  approvedDomains: string | undefined,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!approvedDomains) return reply.message;
  try {
    const request = readPacket(query);
    if (request.question.type !== HTTPS || request.question.rrclass !== 1 ||
        (request.flags & 0x0030) || (request.opt && request.opt.ttl & 0x8000) ||
        hasClientSubnet(request) || !isApproved(request.question.name, approvedDomains)) return reply.message;
    const packet = readPacket(reply.message);
    if (!matchingAnswer(packet, request) || (packet.flags & 0x0020) ||
        [...request.records, ...packet.records].some((record) => record.type === 24 || record.type === 250) ||
        packet.records.some((record) => record.type === 46 && packet.view.getUint16(record.data) === HTTPS)) {
      return reply.message;
    }

    const rrset = resolveRrset(packet, HTTPS);
    if (!rrset) return reply.message;
    const synthesize = rrset.records.length === 0;
    const recordTtl = synthesize ? negativeTtl(packet) : rrset.ttl;
    if (recordTtl === undefined) return reply.message;
    const missing = rrset.records.filter((record) => !record.service!.params.has(ECH));
    if (!synthesize && (!missing.length || !missing.every((record) => safeHints(packet, record)))) {
      return reply.message;
    }

    const targets = new Map<string, Buffer<ArrayBuffer>>();
    if (synthesize) targets.set(nameKey(packet.question.name), packet.question.name);
    for (const record of missing) {
      const target = record.service!.target;
      const name = target.length === 1 ? record.owner : target;
      targets.set(nameKey(name), name);
    }
    if (targets.size > 4) return reply.message;
    let expires = expiresAt(recordTtl, reply.age, startedAt);
    if (expires <= performance.now() + 1000) return reply.message;

    const evidence = await Promise.all([...targets.values()].map((name) =>
      verifyTarget(name, upstream, signal, synthesize)));
    for (const expiry of evidence) {
      if (expiry === undefined) return reply.message;
      expires = Math.min(expires, expiry);
    }
    if (expires <= performance.now() + 1000) return reply.message;
    const config = await getEchConfig(signal);
    signal.throwIfAborted();
    if (!config) return reply.message;
    const ttl = Math.floor((Math.min(expires, config.expires) - performance.now()) / 1000);
    if (ttl < 1) return reply.message;
    return synthesize
      ? synthesizeHttps(packet, config.bytes, ttl)
      : insertEch(packet, rrset.records, config.bytes, ttl);
  } catch {
    return reply.message;
  }
}
