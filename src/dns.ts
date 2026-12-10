import { Buffer } from "node:buffer";

export const DNS_MEDIA_TYPE = "application/dns-message";
export const MAX_DNS_BYTES = 65_535;
const HEADER_BYTES = 12;

export class MessageTooLarge extends Error {}

export function decodeQuery(value: string): Uint8Array<ArrayBuffer> {
  if (value.length > Math.ceil(MAX_DNS_BYTES * 4 / 3)) {
    throw new MessageTooLarge();
  }
  if (!value || /[^A-Za-z0-9_-]/.test(value)) {
    throw new Error("Invalid base64url");
  }
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) {
    throw new Error("Invalid base64url");
  }
  return bytes;
}

// Scan the wire encoding without decoding names or interpreting record-specific data.
function skipName(message: Uint8Array, start: number): number {
  let offset = start;
  while (offset < message.length) {
    const label = message[offset++];
    if (label === 0) return offset - start <= 255 ? offset : -1;
    if ((label & 0xc0) === 0xc0 && offset < message.length) {
      const pointer = ((label & 0x3f) << 8) | message[offset++];
      return pointer >= HEADER_BYTES && pointer < start && offset - start <= 255
        ? offset : -1;
    }
    if (label > 63 || offset - start + label >= 255) return -1;
    offset += label;
  }
  return -1;
}

export function isDnsMessage(message: Uint8Array, reply: boolean): boolean {
  if (message.length < HEADER_BYTES || message.length > MAX_DNS_BYTES ||
      Boolean(message[2] & 0x80) !== reply) return false;

  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  const questions = view.getUint16(4);
  if ((message[2] & 0x78) === 0 && questions > 1) return false;
  const records = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
  let offset = HEADER_BYTES;

  for (let index = 0; index < questions; index++) {
    const end = skipName(message, offset);
    if (end < 0 || end + 4 > message.length) return false;
    offset = end + 4;
  }
  for (let index = 0; index < records; index++) {
    const end = skipName(message, offset);
    if (end < 0 || end + 10 > message.length) return false;
    offset = end + 10 + view.getUint16(end + 8);
    if (offset > message.length) return false;
  }
  return offset === message.length;
}

function cancel(stream: ReadableStream | ReadableStreamDefaultReader | null): void {
  void stream?.cancel().catch(() => {});
}

export function discardBody(message: Request | Response): void {
  cancel(message.body);
}

export async function readDnsBody(
  message: Request | Response,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const contentLength = message.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MAX_DNS_BYTES) {
    discardBody(message);
    throw new MessageTooLarge();
  }
  if (!message.body) return new Uint8Array();

  const reader = message.body.getReader();
  const abort = () => cancel(reader);
  const chunks: Uint8Array[] = [];
  let size = 0;
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_DNS_BYTES) throw new MessageTooLarge();
      if (value.byteLength) chunks.push(value);
    }
  } catch (error) {
    cancel(reader);
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
