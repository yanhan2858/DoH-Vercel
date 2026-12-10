import { Buffer } from "node:buffer";
import { CLOUDFLARE_DOH } from "./config.ts";
import { ECH, HTTPS, encodeQuestion, matchingAnswer, nameKey, paramValue, readPacket } from "./dns-wire.ts";
import { fetchDnsMessage } from "./upstream.ts";

const publicName = "cloudflare-ech.com";
const seedName = Buffer.concat([Buffer.of(14), Buffer.from("cloudflare-ech"), Buffer.of(3), Buffer.from("com"), Buffer.of(0)]);
const seedQuery = encodeQuestion(seedName, HTTPS);
const seedQuestion = readPacket(seedQuery);

type EchConfig = { bytes: Uint8Array<ArrayBuffer>; expires: number };
let cached: EchConfig | undefined;

export function expiresAt(ttl: number, age: string | null, startedAt: number): number {
  if (age !== null && !/^\d+$/.test(age)) throw new Error("Invalid upstream Age");
  return startedAt + 1000 * (ttl - Number(age ?? 0));
}

// Validate the RFC 9849 framing and require a usable, Cloudflare-named X25519 config.
function isCloudflareConfig(bytes: Uint8Array<ArrayBuffer>): boolean {
  if (bytes.length < 6) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0) !== bytes.length - 2) return false;

  for (let offset = 2; offset < bytes.length;) {
    if (offset + 4 > bytes.length || view.getUint16(offset) !== 0xfe0d) return false;
    const end = offset + 4 + view.getUint16(offset + 2);
    let pos = offset + 4;
    if (end > bytes.length || pos + 5 > end) return false;
    const kem = view.getUint16(pos + 1);
    const keySize = view.getUint16(pos + 3);
    const keyStart = pos + 5;
    pos = keyStart + keySize;
    if (kem !== 0x0020 || keySize !== 32 || pos + 2 > end ||
        !bytes.subarray(keyStart, pos).some((value) => value !== 0)) return false;

    const suitesEnd = pos + 2 + view.getUint16(pos);
    pos += 2;
    if (suitesEnd >= end || suitesEnd === pos || (suitesEnd - pos) % 4 !== 0) return false;
    let supportedSuite = false;
    for (; pos < suitesEnd; pos += 4) {
      const aead = view.getUint16(pos + 2);
      if (view.getUint16(pos) === 1 && aead >= 1 && aead <= 3) supportedSuite = true;
    }
    if (!supportedSuite || pos + 2 > end) return false;
    const nameEnd = pos + 2 + bytes[pos + 1];
    if (nameEnd + 2 > end ||
        Buffer.from(bytes.subarray(pos + 2, nameEnd)).toString("latin1").toLowerCase() !== publicName) {
      return false;
    }
    pos = nameEnd + 2;
    if (pos + view.getUint16(nameEnd) !== end) return false;
    const extensionTypes = new Set<number>();
    while (pos < end) {
      if (pos + 4 > end) return false;
      const type = view.getUint16(pos);
      if ((type & 0x8000) || extensionTypes.has(type)) return false;
      extensionTypes.add(type);
      pos += 4 + view.getUint16(pos + 2);
    }
    if (pos !== end) return false;
    offset = end;
  }
  return true;
}

export async function getEchConfig(signal: AbortSignal): Promise<EchConfig | undefined> {
  signal.throwIfAborted();
  const startedAt = performance.now();
  if (cached && cached.expires > startedAt + 1000) return cached;

  const { message, age } = await fetchDnsMessage(CLOUDFLARE_DOH, seedQuery, signal);
  const packet = readPacket(message);
  if (!matchingAnswer(packet, seedQuestion)) return;
  const service = packet.answers.filter((record) =>
    record.type === HTTPS && record.rrclass === 1 && nameKey(record.owner) === nameKey(seedName));
  if (!service.length || service.some((record) => !record.service?.priority)) return;
  const ttl = service.reduce((min, record) => Math.min(min, record.ttl), 3600);
  const expires = expiresAt(ttl, age, startedAt);
  if (expires <= performance.now() + 1000) return;

  for (const record of service) {
    const param = record.service?.params.get(ECH);
    if (param === undefined) continue;
    const bytes = paramValue(packet, param);
    if (!isCloudflareConfig(bytes)) continue;
    const fresh = { bytes: Uint8Array.from(bytes), expires };
    // A slower concurrent refresh must not replace a fresher entry.
    if (!cached || cached.expires <= expires) cached = fresh;
    return fresh;
  }
}
