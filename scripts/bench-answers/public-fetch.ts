import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Deliberately IPv4-only: resolve and pin a public address; never delegate DNS to
// a second client. Redirects are followed only after re-screening every hop.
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

function validatePublicUrl(url: URL, deny: (s: string) => boolean): URL | null {
  if (deny(url.href) || url.href.length > 4096) return null;
  const host = url.hostname.toLowerCase();
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || isIP(host.replace(/^\[|\]$/g, "")) ||
      !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|localhost\.localdomain)$/.test(host) ||
      (url.port && url.port !== (url.protocol === "https:" ? "443" : "80")) ||
      hasCredentialParameters(url)) return null;
  return url;
}

export function eligibleUrl(raw: string, known: Set<string>, deny: (s: string) => boolean): URL | null {
  if (!known.has(raw)) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  return validatePublicUrl(url, deny);
}

type FetchResult = { status: string; text?: string; http_status?: number; duration_ms: number; final_url?: string };

function decodeEntities(text: string): string {
  return text.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&mdash;/g, "—").replace(/&ndash;/g, "–")
    .replace(/&#(x?)([0-9a-fA-F]{1,6});/g, (_m, hex: string, code: string) => {
      const value = Number.parseInt(code, hex ? 16 : 10);
      return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : "";
    });
}

function htmlToText(html: string): string {
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav\s*>/gi, " ")
    .replace(/<header\b[^>]*>[\s\S]*?<\/header\s*>/gi, " ")
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer\s*>/gi, " ")
    .replace(/<aside\b[^>]*>[\s\S]*?<\/aside\s*>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ");
  text = decodeEntities(text);
  return text.replace(/\s+/g, " ").trim();
}

async function pdfToText(buffer: Buffer): Promise<string | null> {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(join(tmpdir(), "biggerfish-pdf-"));
    const file = join(dir, "page.pdf");
    await writeFile(file, buffer);
    const { stdout } = await execFileAsync("pdftotext", ["-q", file, "-"], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 });
    const text = stdout.replace(/\s+/g, " ").trim();
    return text || null;
  } catch { return null; }
  finally {
    if (dir) {
      await unlink(join(dir, "page.pdf")).catch(() => {});
      await rmdir(dir).catch(() => {});
    }
  }
}

async function requestHop(url: URL, address: string, timeoutMs: number, maxBytes: number): Promise<{
  status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; tooLarge: boolean;
}> {
  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => { if (settled) return; settled = true; clearTimeout(timer); fn(); };
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, {
      method: "GET", agent: false, family: 4, rejectUnauthorized: true,
      headers: {
        accept: "text/html, application/xhtml+xml, text/plain;q=0.9, application/pdf;q=0.9, */*;q=0.1",
        "user-agent": "BiggerFish-answer-benchmark/1.1",
      },
      lookup: (_host, _options, callback) => callback(null, address, 4),
    }, response => {
      const status = response.statusCode ?? 0;
      const headers = response.headers;
      const contentType = String(headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      if (status < 200 || status >= 300) {
        response.destroy();
        finish(() => resolve({ status, headers, body: Buffer.alloc(0), tooLarge: false }));
        return;
      }
      if (!(contentType === "text/html" || contentType === "text/plain" || contentType === "application/xhtml+xml" ||
            contentType === "application/xml" || contentType === "text/xml" || contentType === "application/pdf")) {
        response.destroy();
        finish(() => resolve({ status, headers, body: Buffer.alloc(0), tooLarge: false }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let tooLarge = false;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          tooLarge = true;
          response.destroy();
          finish(() => resolve({ status, headers, body: Buffer.concat(chunks), tooLarge: true }));
          return;
        }
        chunks.push(chunk);
      });
      response.on("error", () => finish(() => reject(new Error("response_error"))));
      response.on("end", () => finish(() => resolve({ status, headers, body: Buffer.concat(chunks), tooLarge: false })));
    });
    const timer = setTimeout(() => { req.destroy(); finish(() => reject(new Error("timeout"))); }, timeoutMs);
    req.on("error", () => finish(() => reject(new Error("network_error"))));
    req.end();
  });
}

export async function publicFetch(raw: string, known: Set<string>, deny: (s: string) => boolean): Promise<FetchResult> {
  const start = performance.now();
  const result = (status: string, rest: { text?: string; http_status?: number; final_url?: string } = {}) => ({
    status, ...rest, duration_ms: Math.round(performance.now() - start),
  });
  let url = eligibleUrl(raw, known, deny);
  if (!url) return result("url_denied");
  const deadline = start + 15_000;
  for (let hop = 0; hop <= 4; hop++) {
    const host = url.hostname.toLowerCase();
    let addresses: { address: string; family: number }[];
    try {
      addresses = await Promise.race([
        lookup(host, { all: true, verbatim: true }),
        new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error("dns_timeout")), 4000); timer.unref(); }),
      ]);
    } catch { return result("dns_failed"); }
    const address = addresses.find(a => a.family === 4 && publicIPv4(a.address))?.address;
    if (!address) return result("no_public_ipv4");
    const remaining = Math.max(500, Math.min(15_000, Math.floor(deadline - performance.now())));
    if (deadline - performance.now() <= 0) return result("timeout");
    const isPdfUrl = /\.pdf(?:$|[?#])/i.test(url.pathname) || url.pathname.toLowerCase().endsWith(".pdf");
    const maxBytes = isPdfUrl ? 6 * 1024 * 1024 : 3 * 1024 * 1024;
    let hopResult: Awaited<ReturnType<typeof requestHop>>;
    try { hopResult = await requestHop(url, address, remaining, maxBytes); }
    catch (error) {
      const message = error instanceof Error ? error.message : "network_error";
      return result(message === "timeout" ? "timeout" : message === "response_error" ? "response_error" : "network_error");
    }
    const status = hopResult.status;
    if (status >= 300 && status < 400) {
      const locationRaw = hopResult.headers.location;
      const location = Array.isArray(locationRaw) ? locationRaw[0] : locationRaw;
      if (!location || hop === 4) return result("redirect_denied", { http_status: status });
      let next: URL;
      try { next = new URL(location, url); } catch { return result("redirect_denied", { http_status: status }); }
      next.hash = "";
      const validated = validatePublicUrl(next, deny);
      if (!validated) return result("redirect_denied", { http_status: status });
      url = validated;
      continue;
    }
    if (status < 200 || status >= 300) return result("http_error", { http_status: status });
    const contentType = String(hopResult.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    const isPdf = contentType === "application/pdf" || isPdfUrl || hopResult.body.subarray(0, 4).toString("latin1") === "%PDF";
    const allowed = isPdf || contentType === "text/html" || contentType === "text/plain" || contentType === "application/xhtml+xml" ||
      contentType === "application/xml" || contentType === "text/xml";
    if (!allowed) return result("content_type_denied", { http_status: status });
    if (hopResult.tooLarge) return result("body_too_large", { http_status: status });
    if (isPdf) {
      const pdfText = await pdfToText(hopResult.body);
      if (!pdfText) return result("pdf_extract_failed", { http_status: status });
      return result("ok", { text: pdfText.slice(0, 30000), http_status: status, final_url: url.href });
    }
    let text = hopResult.body.toString("utf8");
    if (contentType === "text/html" || contentType === "application/xhtml+xml" || (contentType === "" && text.trimStart().startsWith("<"))) {
      text = htmlToText(text);
    } else {
      text = decodeEntities(text).replace(/\s+/g, " ").trim();
    }
    return result("ok", { text: text.slice(0, 30000), http_status: status, final_url: url.href });
  }
  return result("redirect_denied");
}
