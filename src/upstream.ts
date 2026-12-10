import { discardBody, DNS_MEDIA_TYPE, isDnsMessage, readDnsBody } from "./dns.ts";

export function isDnsContentType(message: Request | Response): boolean {
  return message.headers.get("content-type")?.toLowerCase() === DNS_MEDIA_TYPE;
}

export async function fetchDnsMessage(
  url: string | URL,
  query: Uint8Array<ArrayBuffer>,
  signal: AbortSignal,
) {
  const response = await fetch(url, {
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
  const message = await readDnsBody(response, signal);
  if (!isDnsMessage(message, true)) throw new Error("Invalid upstream DNS message");
  return { message, age: response.headers.get("age") };
}
