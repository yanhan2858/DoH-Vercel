import { Buffer } from "node:buffer";
import { MAX_DNS_BYTES } from "./dns.ts";

export const HTTPS = 65;
export const ECH = 5;

type WireName = Buffer<ArrayBuffer>;
export type WireRecord = {
  owner: WireName;
  type: number;
  rrclass: number;
  ttl: number;
  start: number;
  data: number;
  end: number;
  cname?: WireName;
  service?: { priority: number; target: WireName; params: Map<number, number> };
};

export function readPacket(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint16(2);
  if ((flags & 0x7800) || view.getUint16(4) !== 1) throw new Error("Unsupported DNS message");

  const names = new Map<number, WireName>();
  const pointers: [position: number, target: number][] = [];
  function name(start: number, end: number, compressed = true) {
    let offset = start;
    const labels: number[] = [];
    let suffix: WireName;
    while (true) {
      if (offset >= end) throw new Error("Truncated DNS name");
      const size = bytes[offset];
      if (size === 0) {
        suffix = Buffer.of(0);
        names.set(offset++, suffix);
        break;
      }
      if (compressed && (size & 0xc0) === 0xc0 && offset + 2 <= end) {
        const target = view.getUint16(offset) & 0x3fff;
        const prior = names.get(target);
        if (!prior || target >= start) throw new Error("Unknown DNS name pointer");
        suffix = prior;
        names.set(offset, suffix);
        pointers.push([offset, target]);
        offset += 2;
        break;
      }
      if (size > 63 || offset + 1 + size >= end || offset - start + size >= 255) {
        throw new Error("Invalid DNS label");
      }
      labels.push(offset);
      offset += 1 + size;
    }
    for (const label of labels.reverse()) {
      const size = bytes[label] + 1;
      if (size + suffix.length > 255) throw new Error("DNS name too long");
      suffix = Buffer.concat([bytes.subarray(label, label + size), suffix]);
      names.set(label, suffix);
    }
    return { wire: suffix, end: offset };
  }

  const questionName = name(12, bytes.length);
  const question = {
    name: questionName.wire,
    type: view.getUint16(questionName.end),
    rrclass: view.getUint16(questionName.end + 2),
  };
  const questionEnd = questionName.end + 4;
  let offset = questionEnd;
  const answers: WireRecord[] = [];
  const authorities: WireRecord[] = [];
  const records: WireRecord[] = [];
  let opt: WireRecord | undefined;
  const answerCount = view.getUint16(6);
  const authorityEnd = answerCount + view.getUint16(8);
  const recordCount = authorityEnd + view.getUint16(10);
  for (let index = 0; index < recordCount; index++) {
    const owner = name(offset, bytes.length);
    const data = owner.end + 10;
    const record: WireRecord = {
      owner: owner.wire,
      type: view.getUint16(owner.end),
      rrclass: view.getUint16(owner.end + 2),
      ttl: view.getUint32(owner.end + 4),
      start: offset,
      data,
      end: data + view.getUint16(owner.end + 8),
    };
    if (record.end > bytes.length) throw new Error("Truncated DNS record");
    records.push(record);
    if (index < answerCount) answers.push(record);
    else if (index < authorityEnd) authorities.push(record);
    offset = record.end;
    if (record.type === 41) {
      if (opt || index < authorityEnd || bytes[record.start] !== 0) {
        throw new Error("Invalid OPT record");
      }
      opt = record;
      continue;
    }
    if (record.type === HTTPS || record.type === 64) {
      const target = name(data + 2, record.end, false);
      const params = new Map<number, number>();
      let previous = -1;
      for (let pos = target.end; pos < record.end;) {
        if (pos + 4 > record.end) throw new Error("Truncated SvcParam");
        const key = view.getUint16(pos);
        const next = pos + 4 + view.getUint16(pos + 2);
        if (key <= previous || next > record.end) throw new Error("Invalid SvcParam");
        params.set(key, pos);
        previous = key;
        pos = next;
      }
      record.service = { priority: view.getUint16(data), target: target.wire, params };
      continue;
    }

    // RFC 3597 lists the legacy RDATA formats that can contain compressed names.
    const readName = (pos: number) => name(pos, record.end);
    switch (record.type) {
      case 2: case 3: case 4: case 5: case 7: case 8: case 9: case 12: case 39: {
        const target = readName(data);
        if (target.end !== record.end) throw new Error("Invalid DNS target");
        if (record.type === 5) record.cname = target.wire;
        break;
      }
      case 6:
        if (readName(readName(data).end).end + 20 !== record.end) throw new Error("Invalid SOA");
        break;
      case 14: case 17:
        readName(readName(data).end);
        break;
      case 15: case 18: case 21: case 36:
        readName(data + 2);
        break;
      case 26:
        readName(readName(data + 2).end);
        break;
      case 24: case 46:
        readName(data + 18);
        break;
      case 30: case 47:
        readName(data);
        break;
      case 33:
        readName(data + 6);
        break;
      case 35: {
        let pos = data + 4;
        for (let field = 0; field < 3; field++) pos += 1 + view.getUint8(pos);
        readName(pos);
        break;
      }
    }
  }
  if (offset !== bytes.length) throw new Error("Trailing DNS bytes");
  return { bytes, view, flags, question, questionEnd, answers, authorities, records, opt, pointers };
}

export type WirePacket = ReturnType<typeof readPacket>;

export function nameKey(name: WireName): string {
  return name.toString("latin1").replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function encodeQuestion(name: WireName, type: number): Uint8Array<ArrayBuffer> {
  // RFC 8484 recommends a zero DNS ID for independent DoH requests.
  const query = Buffer.alloc(12 + name.length + 4);
  query[2] = 1;
  query[5] = 1;
  query.set(name, 12);
  query.writeUInt16BE(type, query.length - 4);
  query.writeUInt16BE(1, query.length - 2);
  return query;
}

export function matchingAnswer(packet: WirePacket, query: WirePacket): boolean {
  return (packet.flags & 0xfa0f) === 0x8000 && !(packet.opt && packet.opt.ttl >>> 16) &&
    packet.view.getUint16(0) === query.view.getUint16(0) &&
    packet.question.type === query.question.type && packet.question.rrclass === 1 &&
    nameKey(packet.question.name) === nameKey(query.question.name);
}

export function paramValue(packet: WirePacket, position: number) {
  return packet.bytes.subarray(position + 4, position + 4 + packet.view.getUint16(position + 2));
}

function echParam(config: Uint8Array<ArrayBuffer>): Buffer<ArrayBuffer> {
  const param = Buffer.alloc(4 + config.length);
  param.writeUInt16BE(ECH, 0);
  param.writeUInt16BE(config.length, 2);
  param.set(config, 4);
  return param;
}

export function synthesizeHttps(
  packet: WirePacket,
  config: Uint8Array<ArrayBuffer>,
  ttl: number,
): Uint8Array<ArrayBuffer> {
  // The caller guarantees an empty answer and that OPT is the only possible additional record.
  const param = echParam(config);
  const opt = packet.opt && packet.bytes.subarray(packet.opt.start);
  const size = packet.questionEnd + 15 + param.length + (opt?.length ?? 0);
  if (size > MAX_DNS_BYTES) return packet.bytes;
  const result = Buffer.alloc(size);
  result.set(packet.bytes.subarray(0, packet.questionEnd));
  result.writeUInt16BE(packet.flags & ~0x0400, 2); // The synthesized answer is not authoritative.
  result.writeUInt16BE(1, 6);
  result.writeUInt16BE(0, 8);

  const start = packet.questionEnd;
  result.writeUInt16BE(0xc00c, start);
  result.writeUInt16BE(HTTPS, start + 2);
  result.writeUInt16BE(1, start + 4);
  result.writeUInt32BE(ttl, start + 6);
  result.writeUInt16BE(3 + param.length, start + 10);
  result.writeUInt16BE(1, start + 12); // ServiceMode, followed by root TargetName.
  result.set(param, start + 15);
  if (opt) result.set(opt, start + 15 + param.length);
  return result;
}

export function insertEch(
  packet: WirePacket,
  records: WireRecord[],
  config: Uint8Array<ArrayBuffer>,
  ttl: number,
): Uint8Array<ArrayBuffer> {
  const param = echParam(config);

  const inserts = records.filter((record) => !record.service!.params.has(ECH)).map((record) => {
    const next = [...record.service!.params].find(([key]) => key > ECH);
    return { record, at: next?.[1] ?? record.end };
  });
  const size = packet.bytes.length + inserts.length * param.length;
  if (size > MAX_DNS_BYTES) return packet.bytes;

  // Locate old positions in the enlarged message, including both ends of every pointer.
  function moved(position: number): number {
    let low = 0;
    let high = inserts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (inserts[mid].at <= position) low = mid + 1;
      else high = mid;
    }
    return position + low * param.length;
  }

  const result = Buffer.alloc(size);
  let last = 0;
  let dest = 0;
  for (const { at } of inserts) {
    result.set(packet.bytes.subarray(last, at), dest);
    dest += at - last;
    result.set(param, dest);
    dest += param.length;
    last = at;
  }
  result.set(packet.bytes.subarray(last), dest);
  for (const [position, target] of packet.pointers) {
    const movedTarget = moved(target);
    if (movedTarget > 0x3fff) return packet.bytes;
    result.writeUInt16BE(0xc000 | movedTarget, moved(position));
  }
  for (const { record } of inserts) {
    result.writeUInt16BE(record.end - record.data + param.length, moved(record.data - 2));
  }
  for (const record of records) result.writeUInt32BE(ttl, moved(record.data - 6));
  return result;
}
