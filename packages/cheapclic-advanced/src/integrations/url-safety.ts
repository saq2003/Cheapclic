/**
 * Shared SSRF and URL scheme validation helpers for outbound adapters and redirects.
 */

const PRIVATE_HOSTNAME_RE = /^(?:localhost|.*\.localhost|metadata\.google\.internal|metadata\.internal)$/i;

function isPrivateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (!bare.includes(":")) return false;
  const lower = bare.toLowerCase();
  if (lower === "::1" || lower === "::" || lower === "0:0:0:0:0:0:0:1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd") || lower.startsWith("fe80:")) return true;
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice("::ffff:".length);
    if (isPrivateIpv4(mapped)) return true;
  }
  return false;
}

export function readEnvMap(): Record<string, string | undefined> {
  if (typeof process !== "undefined" && process.env) {
    return process.env;
  }
  return {};
}

export function assertSafeExternalUrl(
  rawUrl: string,
  opts: { allowInsecureLocal?: boolean; label?: string } = {},
): URL {
  const label = opts.label ?? "URL";
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`invalid ${label}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain embedded credentials`);
  }
  const hostname = parsed.hostname.toLowerCase();
  const isLocalHost = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
  if (parsed.protocol === "http:") {
    if (opts.allowInsecureLocal && isLocalHost) return parsed;
    throw new Error(`${label} must use https`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label} must use https`);
  }
  if (!opts.allowInsecureLocal && (PRIVATE_HOSTNAME_RE.test(hostname) || isPrivateIpv4(hostname) || isPrivateIpv6(hostname))) {
    throw new Error(`${label} must not target private or metadata hosts`);
  }
  return parsed;
}

export function assertSafeRedirectUrl(rawUrl: string, label = "redirect URL"): URL {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    throw new Error(`invalid ${label}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`invalid ${label}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain embedded credentials`);
  }
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]");
  if (parsed.protocol !== "https:" && !isLocalHttp) {
    throw new Error(`${label} must be https`);
  }
  return parsed;
}

export async function readBodyLimited(res: Response, maxBytes = 1024): Promise<string> {
  try {
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        const take = Math.min(value.byteLength, maxBytes - total);
        chunks.push(value.subarray(0, take));
        total += take;
        if (total >= maxBytes) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return new TextDecoder().decode(merged);
    }
    if (typeof res.text === "function") {
      return (await res.text()).slice(0, maxBytes);
    }
  } catch {
    return "";
  }
  return "";
}
