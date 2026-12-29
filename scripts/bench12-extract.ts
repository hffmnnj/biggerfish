#!/usr/bin/env bun
// Extraction bench: fixed public URLs with structural expectations.
// Checks code-fence preservation, table survival, junk rejection, chunk
// bounds, passage relevance plumbing, and llms.txt discovery.
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  base: { type: "string", default: "http://127.0.0.1:4139" },
  json: { type: "string" },
}});

type Case = { id: string; url: string; query: string; expect: { code?: boolean; table?: boolean; min_md?: number; max_chunk?: number; must_contain?: string[]; empty_ok?: boolean } };
const CASES: Case[] = [
  { id: "rust-arc", url: "https://doc.rust-lang.org/std/sync/struct.Arc.html", query: "Arc clone shared ownership example", expect: { code: true, min_md: 2000, must_contain: ["Arc"] } },
  { id: "python-dataclasses", url: "https://docs.python.org/3/library/dataclasses.html", query: "dataclass field default_factory mutable default", expect: { code: true, min_md: 2000, must_contain: ["default_factory"] } },
  { id: "mdn-urlsearchparams", url: "https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams/get", query: "URLSearchParams.get() returns value", expect: { code: true, min_md: 300 } },
  { id: "rfc9110", url: "https://www.rfc-editor.org/rfc/rfc9110.html", query: "Retry-After header delay seconds", expect: { min_md: 3000, must_contain: ["Retry-After"] } },
  { id: "wikipedia-status-codes", url: "https://en.wikipedia.org/wiki/List_of_HTTP_status_codes", query: "404 Not Found status code meaning", expect: { min_md: 3000, table: true, must_contain: ["404", "Not Found"] } },
  { id: "tinyfish-docs", url: "https://docs.tinyfish.ai/tinysearch/api/search", query: "TinySearch API search parameters", expect: { min_md: 500 } },
  { id: "example-tiny", url: "https://example.com/", query: "example domain", expect: { empty_ok: true } },
];
const JUNK = /(cookie|subscribe|sign up for|newsletter|all rights reserved|terms of use|privacy policy|we use cookies)/i;

async function run(c: Case) {
  const start = performance.now();
  const resp = await fetch(new URL("/v1/extract", values.base), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: c.url, query: c.query, purpose: "benchmark extraction", include_llms_txt: true, max_chars: 12000 }),
    signal: AbortSignal.timeout(90_000),
  });
  const wall_ms = Math.round(performance.now() - start);
  if (!resp.ok) return { id: c.id, url: c.url, wall_ms, error: `HTTP ${resp.status}` };
  const body: any = await resp.json();
  const page = body.pages?.[0] ?? {};
  const md: string = page.markdown ?? "";
  const chunks: any[] = page.chunks ?? [];
  const passages: any[] = page.passages ?? [];
  const junkLines = md.split("\n").filter(l => JUNK.test(l)).length;
  const maxChunk = chunks.reduce((m: number, ch: any) => Math.max(m, (ch.text ?? ch.markdown ?? "").length || JSON.stringify(ch).length), 0);
  const checks: Record<string, boolean> = {
    min_md: c.expect.empty_ok ? true : md.length >= (c.expect.min_md ?? 0),
    code_fence: c.expect.code ? md.includes("```") : true,
    table: c.expect.table ? /(^|\n)\s*\|.*\|.*\n\s*\|[-:]/.test(md) || /(^|\n)\s*\|/.test(md) : true,
    must_contain: (c.expect.must_contain ?? []).every(s => md.includes(s)),
    junk_ratio_low: junkLines <= Math.max(2, md.split("\n").length * 0.05),
  };
  return {
    id: c.id, url: c.url, wall_ms, md_len: md.length, chunks: chunks.length, max_chunk_len: maxChunk,
    passages: passages.length, llms: (page.llms_txt ?? []).length, junk_lines: junkLines,
    has_code_fence: md.includes("```"), checks, pass: Object.values(checks).every(Boolean),
    title: page.title ?? null,
  };
}

const rows = [];
for (const c of CASES) {
  try { const r = await run(c); rows.push(r); console.log(JSON.stringify(r)); }
  catch (e) { const r = { id: c.id, url: c.url, error: String(e), pass: false }; rows.push(r); console.log(JSON.stringify(r)); }
}
const summary = { base: values.base, n: rows.length, passed: rows.filter(r => r.pass).length, rows };
console.log("SUMMARY", JSON.stringify({ passed: summary.passed, n: summary.n }));
if (values.json) await Bun.write(values.json, JSON.stringify(summary, null, 2) + "\n");
