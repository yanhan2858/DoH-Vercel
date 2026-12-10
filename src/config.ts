export const CLOUDFLARE_DOH = "https://cloudflare-dns.com/dns-query";
const CLOUDFLARE_SECURITY_DOH = "https://security.cloudflare-dns.com/dns-query";

export function readPath(env: NodeJS.ProcessEnv): string {
  const path = env.DOH_PATH ?? "/dns-query";
  // Keep the path syntax in sync with vercel.json and reserve the Function namespace.
  if (!/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path) ||
      /\s/.test(path) || path.toLowerCase() === "/api" ||
      path.toLowerCase().startsWith("/api/")) {
    throw new Error("Invalid DOH_PATH");
  }
  return path;
}

function httpsUrl(value: string | undefined): URL {
  if (!value?.startsWith("https://") || /[\s\\#]/.test(value)) {
    throw new Error("Invalid upstream URL");
  }
  const url = new URL(value);
  if (url.username || url.password) {
    throw new Error("Invalid upstream URL");
  }
  return url;
}

export function readUpstreams(env: NodeJS.ProcessEnv) {
  const timeout = Number(env.UPSTREAM_TIMEOUT_MS ?? "3000");
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 10_000) {
    throw new Error("Invalid UPSTREAM_TIMEOUT_MS");
  }
  const fallback = env.ENABLE_FALLBACK ?? "false";
  if (fallback !== "true" && fallback !== "false") {
    throw new Error("Invalid ENABLE_FALLBACK");
  }
  const urls = [httpsUrl(env.UPSTREAM_DOH ?? CLOUDFLARE_DOH)];
  if (fallback === "true") urls.push(httpsUrl(env.FALLBACK_DOH ?? CLOUDFLARE_SECURITY_DOH));
  return { urls, timeout };
}
