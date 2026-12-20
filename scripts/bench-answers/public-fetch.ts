import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

// Deliberately IPv4-only: resolve and pin a public address; never delegate DNS to
// a second client or follow redirects. Special-purpose ranges are fail-closed.
export function publicIPv4(ip: string): boolean {
  if (isIP(ip) !== 4) return false;
  const parts = ip.split(".").map(Number);
  const [a, b, c] = parts as [number, number, number, number];
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && ((b === 31 && c === 196) || (b === 52 && c === 193) || (b === 175 && c === 48))) ||
    (a === 192 && b === 88 && c === 99) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
}

export function credentialParameter(name: string): boolean {
  return /token|key|secret|password|auth|signature|credential|session|user(?:id|name)?|(?:^|[_-])uid(?:$|[_-])|email|account/i.test(name);
}

export function hasCredentialParameters(url: URL): boolean {
  return [...url.searchParams.keys()].some(credentialParameter);
}

export function eligibleUrl(raw: string, known: Set<string>, deny: (s: string) => boolean): URL | null {
  if (!known.has(raw) || deny(raw) || raw.length > 4096) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || isIP(host.replace(/^\[|\]$/g, "")) ||
      !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|localhost\.localdomain)$/.test(host) ||
      (url.port && url.port !== (url.protocol === "https:" ? "443" : "80")) ||
      hasCredentialParameters(url)) return null;
  return url;
}

export async function publicFetch(raw: string, known: Set<string>, deny: (s: string) => boolean): Promise<{ status: string; text?: string; http_status?: number; duration_ms: number }> {
  const start = performance.now();
  const result = (status: string, rest: { text?: string; http_status?: number } = {}) => ({ status, ...rest, duration_ms: Math.round(performance.now() - start) });
  const url = eligibleUrl(raw, known, deny);
  if (!url) return result("url_denied");
  let addresses: { address: string; family: number }[];
  try {
    // lookup is timeout-bounded, but cannot be cancelled; no HTTP request occurs after a timeout.
    addresses = await Promise.race([
      lookup(url.hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("dns_timeout")), 5000); timer.unref(); }),
    ]);
  } catch { return result("dns_failed"); }
  const address = addresses.find(a => a.family === 4 && publicIPv4(a.address))?.address;
  if (!address) return result("no_public_ipv4");
  return await new Promise(resolve => {
    let done = false;
    const finish = (status: string, rest?: { text?: string; http_status?: number }) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result(status, rest));
    };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, {
      method: "GET", agent: false, family: 4, rejectUnauthorized: true,
      headers: { accept: "text/html, text/plain;q=0.9", "user-agent": "BiggerFish-answer-benchmark/1.0" },
      // Preserve URL hostname for Host/SNI/certificate verification, pin the screened address.
      lookup: (_host, _options, callback) => callback(null, address, 4),
    }, response => {
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400) { response.destroy(); finish("redirect_denied", { http_status: status }); return; }
      if (status < 200 || status >= 300) { response.destroy(); finish("http_error", { http_status: status }); return; }
      const contentType = String(response.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (contentType !== "text/plain" && contentType !== "text/html") { response.destroy(); finish("content_type_denied", { http_status: status }); return; }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 128 * 1024) { response.destroy(); finish("body_too_large", { http_status: status }); return; }
        chunks.push(chunk);
      });
      response.on("error", () => finish("response_error", { http_status: status }));
      response.on("end", () => {
        let body = Buffer.concat(chunks).toString("utf8");
        if (contentType === "text/html") body = body.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ").replace(/<[^>]*>/g, " ");
        finish("ok", { text: body.replace(/\s+/g, " ").slice(0, 30000), http_status: status });
      });
    });
    const timer = setTimeout(() => { req.destroy(); finish("timeout"); }, 15_000);
    req.on("error", () => finish("network_error"));
    req.end();
  });
}
