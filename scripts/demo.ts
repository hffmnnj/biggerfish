#!/usr/bin/env bun

interface DemoCase {
  query: string;
  purpose: string;
  note?: string;
}

interface Result {
  position: number;
  original_position?: number;
  title?: string;
  url?: string;
  site_name?: string;
}

interface SearchBody {
  query: string;
  results: Result[];
  ranking: {
    applied: boolean;
    reason: string;
    fallback: string | null;
    model: string;
    rubric: string;
    latency_ms: number;
    usage: { cost: number | null };
  };
}

const API = (process.env.BIGGERFISH_URL || "http://127.0.0.1:4137").replace(/\/$/, "");

const cases: DemoCase[] = [
  {
    query: "opencode v2 plugin tools codemode",
    purpose: "Find the official OpenCode V2 documentation for registering custom tools in Code Mode",
  },
  {
    query: "best open source search engine",
    purpose: "Find a production-ready self-hosted search engine to embed in a small app",
  },
  {
    query: "liquid d1.3 decision model",
    purpose: "Find official documentation and model details for Liquid D1.3",
  },
  {
    query: "systemd user service environment variables",
    purpose: "Find official systemd documentation for setting environment variables in a user service",
  },
  {
    query: "postgres 18 uuidv7 built-in functions",
    purpose: "Find official PostgreSQL documentation for generating UUIDv7 values",
  },
];

function cell(result: Result | undefined): string {
  if (!result) return "—";
  const site = result.site_name ? `[${result.site_name}] ` : "";
  const title = (result.title || result.url || "").replace(/\|/g, "\\|").slice(0, 78);
  return `${site}${title}`;
}

async function runSearch(item: DemoCase): Promise<SearchBody> {
  const url = `${API}/v1/search?${new URLSearchParams({ query: item.query, purpose: item.purpose, profile: "fast" })}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  return await response.json() as SearchBody;
}

const lines: string[] = [
  "# BiggerFish live demo: TinyFish before vs after",
  "",
  `Generated against ${API} on ${new Date().toISOString()}. Each section uses one live TinyFish result page; **before** is the same page sorted by TinyFish's native \`original_position\`, **after** is BiggerFish's returned order. Uses the Liquid-only \`fast\` profile. The exact model appears in each receipt.`,
  "",
];

for (const item of cases) {
  const body = await runSearch(item);
  const before = [...body.results].sort((a, b) => (a.original_position ?? a.position) - (b.original_position ?? b.position));
  const after = body.results;
  lines.push(`## Query: \`${item.query}\``, "");
  lines.push(`Intent: ${item.purpose}`, "");
  lines.push("| Rank | Before: native TinyFish | After: BiggerFish |", "| ---: | --- | --- |");
  for (let index = 0; index < Math.max(before.length, after.length); index++) {
    lines.push(`| ${index + 1} | ${cell(before[index])} | ${cell(after[index])} |`);
  }
  lines.push("");
  lines.push(`Receipt: applied=${body.ranking.applied}, reason=${body.ranking.reason}, model=${body.ranking.model}, rubric=${body.ranking.rubric}, latency=${body.ranking.latency_ms}ms, cost=${body.ranking.usage.cost ?? "unknown"}.`, "");
}

console.log(lines.join("\n").trimEnd());
