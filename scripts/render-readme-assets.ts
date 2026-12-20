#!/usr/bin/env bun
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";

const root = resolve(import.meta.dir, "..");
const outDir = join(root, "docs", "assets");
mkdirSync(outDir, { recursive: true });
const tmpDir = "/var/tmp/james/opencode/bf-readme-assets";
mkdirSync(tmpDir, { recursive: true });
const results = JSON.parse(readFileSync(join(root, "docs", "search-rd-results.json"), "utf8"));
const arms = results.paired_answers?.arms ?? [];
const tiny = arms.find((a) => a.arm === "tinyfish");
const rust = arms.find((a) => a.arm === "candidate");
if (!tiny || !rust) throw new Error("paired_answers arms missing tinyfish/candidate");
const cleanDsqa = { tiny: tiny.quality.deepsearchqa.score * 100, rust: rust.quality.deepsearchqa.score * 100 };
const cleanBc = { tiny: tiny.quality.browsecomp.score * 100, rust: rust.quality.browsecomp.score * 100 };
const repeated = results.repeated_paired_runs?.aggregate ?? null;
const repArms = repeated?.arms ?? null;
const repAa = repeated?.conditional_aa ?? null;
const repRuns = results.repeated_paired_runs?.run_summaries ?? null;
const dsqa = repArms ? { tiny: repArms.tinyfish.deepsearchqa * 100, rust: repArms.candidate.deepsearchqa * 100 } : cleanDsqa;
const bc = repArms ? { tiny: repArms.tinyfish.browsecomp * 100, rust: repArms.candidate.browsecomp * 100 } : cleanBc;
const aa = results.conditional_aa?.scenario_aa_point_estimates?.[0] ?? {};
const estimate = Number(repAa?.estimate ?? aa.estimate ?? 0);
const dsqaDelta = Number(repAa?.dsqa_delta_points ?? aa.dsqa_delta ?? (dsqa.rust - dsqa.tiny));
const bcDelta = Number(repAa?.browsecomp_delta_points ?? aa.browsecomp_delta ?? (bc.rust - bc.tiny));
const dsqaCi = repAa?.dsqa_ci95_points ?? aa.dsqa_conditional_interval ?? [0, 0];
const bcCi = repAa?.browsecomp_ci95_points ?? aa.browsecomp_conditional_interval ?? [0, 0];
const repExactRust = Math.round(repArms?.candidate.exact_both ?? 0);
const repExactTiny = Math.round(repArms?.tinyfish.exact_both ?? 0);
const runEst = repRuns ? [repRuns.earlier_rust_revision?.conditional_aa?.estimate, repRuns.final_clean_source?.conditional_aa?.estimate].filter((v) => typeof v === "number") : [];
const fmt1 = (n) => Number(n).toFixed(1);
const fmt2 = (n) => Number(n).toFixed(2);
const signed = (n) => (n > 0 ? "+" : "") + (Math.abs(n) > 1 ? fmt1(n) : fmt2(n));
const usd = (n) => "$" + (n >= 0.001 ? n.toFixed(5) : n.toFixed(6));
const signedMinus = (n) => (n < 0 ? "−" : "") + fmt1(Math.abs(n));

// Illustrative model cost model from observed benchmark token volume (Dec 20, 2026).
const LLM_TOKENS = { input: 1950, output: 245 };   // refiner + planner per enriched Balanced search
const DECISION_TOKENS = { input: 6801 };           // Liquid D1.3 decision per enriched Balanced search
const llmCost = (inputPerM, outputPerM) => (LLM_TOKENS.input * inputPerM + LLM_TOKENS.output * outputPerM) / 1e6;
const decisionCost = (inputPerM) => (DECISION_TOKENS.input * inputPerM) / 1e6;
const tiers = {
  budget: {
    llm: { name: "Qwen4 35B A3B", id: "qwen/qwen4-35b-a3b", rates: "$0.02 / $0.15", cost: llmCost(0.02, 0.15) },
    decision: { name: "Perplexity Decider Flash 1.2", id: "perplexity/pplx-decider-flash-v1.2-20261016", rates: "$0.01 / M", cost: decisionCost(0.01) },
  },
  default: {
    llm: { name: "Meta Muse Ember 1.1", id: "meta/muse-ember-1.1", rates: "$0.07 / $0.35", cost: llmCost(0.07, 0.35) },
    decision: { name: "Liquid D1.3", id: "liquid/d1.3-20261210", rates: "$0.02 / M", cost: decisionCost(0.02) },
  },
  premium: {
    llm: { name: "Claude Sonnet 5.5", id: "anthropic/claude-sonnet-5.5", rates: "$2.00 / $10.00", cost: llmCost(2, 10) },
    decision: { name: "Cloudflare Clef 2", id: "cloudflare/clef-2-20261211", rates: "$0.24 / M", cost: decisionCost(0.24) },
  },
};
for (const tier of Object.values(tiers)) tier.total = tier.llm.cost + tier.decision.cost;

const baseCss = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: "Cantarell", "Adwaita Sans", "DejaVu Sans", sans-serif;
    background: #061318; color: #edf4ef; -webkit-font-smoothing: antialiased;
  }
  .mono { font-family: "Fira Code", "DejaVu Sans Mono", monospace; }
  .serif { font-family: "Instrument Serif", "DejaVu Serif", serif; font-weight: 400; }
`;

const hero = `<!doctype html><html><head><meta charset="utf-8"><style>
${baseCss}
.hero { width: 1400px; height: 470px; position: relative; overflow: hidden;
  background: radial-gradient(900px 500px at 86% 16%, #13423d 0%, rgba(19,66,61,0) 65%),
              radial-gradient(700px 500px at 5% 100%, #12302d 0%, rgba(18,48,45,0) 60%),
              linear-gradient(135deg, #07171b 0%, #081d22 48%, #061216 100%);
  padding: 34px 54px 30px; display: flex; flex-direction: column; justify-content: space-between;
}
.hero:before { content: ""; position: absolute; inset: 0; opacity: .22;
  background-image: linear-gradient(rgba(151,235,210,.16) 1px, transparent 1px), linear-gradient(90deg, rgba(151,235,210,.16) 1px, transparent 1px);
  background-size: 44px 44px; mask-image: linear-gradient(120deg, transparent 20%, black 100%);
}
.glow { position: absolute; border-radius: 50%; filter: blur(2px); pointer-events: none; }
.glow.one { width: 230px; height: 230px; right: 150px; top: -130px; background: radial-gradient(circle, rgba(132,232,202,.34), transparent 68%); }
.glow.two { width: 280px; height: 280px; left: -120px; bottom: -160px; background: radial-gradient(circle, rgba(255,195,132,.18), transparent 68%); }
.top { display: flex; align-items: center; justify-content: space-between; position: relative; z-index: 2; }
.brand { display: flex; align-items: center; gap: 12px; font-weight: 700; letter-spacing: .18em; font-size: 14px; color: #dcebe2; }
.meta { font-size: 11px; letter-spacing: .2em; color: #7ca79d; }
.main { display: flex; align-items: center; justify-content: space-between; gap: 44px; position: relative; z-index: 2; margin-top: 2px; }
.copy { width: 660px; }
.eyebrow { font-size: 11px; letter-spacing: .24em; color: #8fd9c2; margin-bottom: 10px; }
h1 { margin: 0; font-size: 104px; line-height: .84; letter-spacing: -.035em; color: #f4efe2; }
h1 em { color: #8ee7c8; font-style: italic; }
.sub { margin: 20px 0 0; max-width: 560px; font-size: 17px; line-height: 1.48; color: #b6cbc2; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
.chip { padding: 6px 11px; border: 1px solid rgba(146,224,202,.25); border-radius: 999px; font-size: 11px; color: #c6e7dc; background: rgba(9,33,34,.66); }
.chip.hot { border-color: rgba(255,198,138,.45); color: #ffd7ac; background: rgba(53,35,18,.36); }
.visual { position: relative; width: 560px; height: 300px; }
.panel { position: absolute; right: 7px; top: 13px; width: 462px; padding: 19px 20px; border-radius: 18px;
  background: linear-gradient(155deg, rgba(21,49,49,.94), rgba(8,25,28,.95)); border: 1px solid rgba(143,217,194,.22);
  box-shadow: 0 26px 60px rgba(0,0,0,.4), inset 0 1px 0 rgba(255,255,255,.06); transform: rotate(-1.1deg); }
.panel-head { display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: #8eb0a7; letter-spacing: .08em; text-transform: uppercase; }
.panel-head b { color: #a9ead4; font-weight: 600; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: #8ee7c8; display: inline-block; margin-right: 7px; box-shadow: 0 0 16px #8ee7c8; }
.query { margin-top: 15px; padding: 10px 12px; background: rgba(3,14,17,.7); border: 1px solid rgba(143,217,194,.14); border-radius: 10px; font-size: 12px; color: #b7cfc6; }
.result { margin-top: 14px; padding-top: 13px; border-top: 1px solid rgba(143,217,194,.13); }
.rtitle { font-size: 15px; font-weight: 700; color: #f1eee3; }
.rurl { margin-top: 3px; font-size: 11px; color: #7fa79b; }
.snippet { margin-top: 9px; max-width: 222px; font-size: 12px; line-height: 1.45; color: #9eb9af; }
.bars { display: flex; gap: 5px; align-items: end; height: 42px; width: 205px; margin-top: 12px; }
.bars i { display: block; width: 18%; border-radius: 4px 4px 2px 2px; background: linear-gradient(180deg, #8ee7c8, #3e907e); opacity: .9; }
.bars i:nth-child(1) { height: 82%; } .bars i:nth-child(2) { height: 64%; } .bars i:nth-child(3) { height: 54%; } .bars i:nth-child(4) { height: 40%; } .bars i:nth-child(5) { height: 30%; opacity: .5; }
.float { position: absolute; right: 0; bottom: 4px; width: 205px; padding: 15px 17px; border-radius: 15px; background: #f0e8d6; color: #0c2422; transform: rotate(2.4deg); box-shadow: 0 20px 44px rgba(0,0,0,.38); }
.float strong { display: block; font-family: "Instrument Serif", serif; font-weight: 400; font-size: 43px; line-height: .9; letter-spacing: -.03em; color: #0e3d37; }
.float span { display: block; margin-top: 7px; font-size: 10px; letter-spacing: .11em; text-transform: uppercase; color: #3e6259; line-height: 1.35; }
.float small { display: block; margin-top: 7px; font-size: 9px; color: #6e8277; }
.footer { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; font-size: 10px; color: #6e968b; letter-spacing: .03em; }
.footer b { color: #b3d8cc; font-weight: 600; }
</style></head><body>
<div class="hero">
  <div class="glow one"></div><div class="glow two"></div>
  <div class="top">
    <div class="brand">
      <svg width="34" height="34" viewBox="0 0 48 48"><circle cx="24" cy="24" r="22" fill="#0f3734" stroke="#77d9be" stroke-opacity=".4"/><path d="M8 25c6-8 15-10 22-6l6-5v11l5 4-5 4v9l-8-7c-8 3-15 1-20-10z" fill="#9bead1"/><circle cx="17" cy="23" r="2.1" fill="#071417"/></svg>
      BiggerFish
    </div>
    <div class="meta mono">RUST API · MCP SERVER · OPENCODE PLUGIN</div>
  </div>
  <div class="main">
    <div class="copy">
      <div class="eyebrow mono">CLEAN EVIDENCE SEARCH · RANKED · ATTACHED</div>
      <h1 class="serif">tiny fish<br><em>but better.</em></h1>
      <p class="sub">Clean extracted evidence, not page junk. TinyFish retrieves. Liquid D1.3 scores. Any model refines. Built in Rust with MCP and OpenCode out of the box.</p>
      <div class="chips mono">
        <span class="chip">Rust</span><span class="chip">MCP</span><span class="chip">llms.txt</span><span class="chip">clean Markdown</span><span class="chip hot">${fmt1(estimate)}* conditional AA</span>
      </div>
    </div>
    <div class="visual">
      <div class="panel">
        <div class="panel-head"><span><span class="dot"></span><b>Evidence, not noise</b></span><span class="mono">balanced</span></div>
        <div class="query">TinyFish TinySearch API reference purpose</div>
        <div class="result">
          <div class="rtitle">Improve Results With purpose</div>
          <div class="rurl mono">docs.tinyfish.ai/tinysearch/how-to/improve-with-purpose</div>
          <div class="snippet">purpose adds context to a search; it does not replace query. Keep it to a short phrase or sentence.</div>
          <div class="bars"><i></i><i></i><i></i><i></i><i></i></div>
        </div>
      </div>
      <div class="float"><strong>${fmt1(estimate)}</strong><span>conditional AA Search Index estimate*</span><small>mean of two paired runs · exploratory · not official</small></div>
    </div>
  </div>
  <div class="footer"><span><b>TinyFish</b> retrieval · <b>Liquid D1.3</b> decisions · <b>Muse Ember 1.1</b> default · any OpenAI/Anthropic-compatible model</span><span class="mono">github.com/hffmnnj/biggerfish</span></div>
</div>
</body></html>`;

const architecture = `<!doctype html><html><head><meta charset="utf-8"><style>
${baseCss}
.wrap { width: 1400px; height: 590px; background: linear-gradient(140deg, #07171b, #0a2227 60%, #071417); padding: 38px 48px; position: relative; overflow: hidden; }
.wrap:before { content: ""; position: absolute; inset: 0; opacity: .16; background-image: radial-gradient(rgba(147,233,208,.5) .8px, transparent .8px); background-size: 22px 22px; }
.head { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: end; margin-bottom: 30px; }
.eyebrow { font-size: 11px; letter-spacing: .23em; color: #8fd9c2; margin-bottom: 8px; }
h2 { margin: 0; font-size: 50px; font-weight: 400; letter-spacing: -.025em; line-height: 1; color: #f4efe2; }
.head p { margin: 0; color: #9cb8ae; font-size: 13px; max-width: 430px; line-height: 1.45; text-align: right; }
.flow { position: relative; z-index: 2; display: flex; align-items: stretch; gap: 9px; }
.stage { flex: 1; padding: 20px 17px 18px; border-radius: 15px; background: linear-gradient(160deg, rgba(22,54,52,.86), rgba(8,27,30,.9)); border: 1px solid rgba(143,217,194,.2); box-shadow: inset 0 1px 0 rgba(255,255,255,.05); min-height: 318px; }
.stage .num { font-size: 10px; letter-spacing: .16em; color: #75ad9f; }
.stage h3 { margin: 18px 0 8px; font-size: 20px; line-height: 1.05; letter-spacing: -.01em; color: #f0ecdf; }
.stage .tag { display: inline-block; margin-bottom: 10px; padding: 4px 7px; border-radius: 5px; background: rgba(142,231,200,.1); border: 1px solid rgba(142,231,200,.18); color: #98e6cd; font-size: 9px; letter-spacing: .06em; }
.stage p { margin: 0 0 9px; font-size: 11.5px; line-height: 1.45; color: #a7c0b7; }
.stage ul { margin: 0; padding: 0; list-style: none; }
.stage li { font-size: 10.5px; line-height: 1.5; color: #8fafa5; padding-left: 12px; position: relative; }
.stage li:before { content: "·"; position: absolute; left: 0; color: #77d9be; }
.arrow { width: 24px; display: flex; align-items: center; justify-content: center; color: #65bbaa; font-size: 21px; opacity: .85; }
.stage.final { background: linear-gradient(160deg, rgba(31,55,47,.95), rgba(14,33,31,.95)); border-color: rgba(255,202,146,.3); }
.stage.final .tag { color: #ffd7ac; background: rgba(255,198,138,.1); border-color: rgba(255,198,138,.25); }
.stage.final li:before { color: #ffc98e; }
.bottom { position: relative; z-index: 2; margin-top: 24px; display: flex; justify-content: space-between; align-items: center; padding-top: 17px; border-top: 1px solid rgba(143,217,194,.16); font-size: 11px; color: #82a69c; }
.bottom b { color: #cfebdf; font-weight: 600; }
</style></head><body>
<div class="wrap">
  <div class="head">
    <div><div class="eyebrow mono">PIPELINE</div><h2 class="serif">Search that shows its work.</h2></div>
    <p>Five bounded stages from question to clean, cited evidence. Optional failures fall back instead of failing the search.</p>
  </div>
  <div class="flow">
    <div class="stage"><div class="num mono">01</div><span class="tag mono">INPUT</span><h3>Question<br>+ intent</h3><p>Query, purpose, domain and date filters. Profile picks speed or depth.</p><ul><li>fast: Liquid only</li><li>balanced default</li><li>thorough / deep</li></ul></div>
    <div class="arrow">→</div>
    <div class="stage"><div class="num mono">02</div><span class="tag mono">RETRIEVE</span><h3>TinyFish<br>+ planner</h3><p>Primary search runs in parallel with a bounded AI query planner.</p><ul><li>up to 2 planned queries</li><li>round-robin merge</li><li>spam + leak filters</li></ul></div>
    <div class="arrow">→</div>
    <div class="stage"><div class="num mono">03</div><span class="tag mono">FORGE</span><h3>Clean page<br>evidence</h3><p>Up to 10 pages become boilerplate-free Markdown, chunks, passages and llms.txt excerpts.</p><ul><li>TinyFetch + pinned native fetch</li><li>frontmatter / junk stripped</li><li>auto llms.txt discovery</li></ul></div>
    <div class="arrow">→</div>
    <div class="stage"><div class="num mono">04</div><span class="tag mono">DECIDE</span><h3>Liquid D1.3<br>+ AI refine</h3><p>D1.3 scores result relevance, authority and passages. Any configured model may refine order or quote evidence.</p><ul><li>validated distributions</li><li>bounded candidate JSON</li><li>graceful fallbacks</li></ul></div>
    <div class="arrow">→</div>
    <div class="stage final"><div class="num mono">05</div><span class="tag mono">DELIVER</span><h3>Clean evidence<br>everywhere</h3><p>Ranked results with extractive snippets, passages, attachment Markdown and llms.txt links.</p><ul><li>REST API + /ui</li><li>MCP server</li><li>OpenCode plugin + websearch</li></ul></div>
  </div>
  <div class="bottom"><span><b>Rust 0.4.0</b> · Axum + Tokio + Reqwest + Scraper · single static binary</span><span class="mono">keys stay server-side · untrusted page content is never instructions</span></div>
</div>
</body></html>`;

const benchmark = `<!doctype html><html><head><meta charset="utf-8"><style>
${baseCss}
.wrap { width: 1400px; height: 650px; background: linear-gradient(135deg, #07171b, #0a2328 60%, #071417); padding: 40px 48px; position: relative; overflow: hidden; }
.wrap:before { content: ""; position: absolute; inset: 0; opacity: .14; background-image: linear-gradient(rgba(151,235,210,.2) 1px, transparent 1px), linear-gradient(90deg, rgba(151,235,210,.2) 1px, transparent 1px); background-size: 52px 52px; mask-image: linear-gradient(140deg, transparent 10%, black 100%); }
.head { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: end; margin-bottom: 24px; }
.eyebrow { font-size: 11px; letter-spacing: .23em; color: #8fd9c2; margin-bottom: 8px; }
h2 { margin: 0; font-size: 50px; font-weight: 400; letter-spacing: -.025em; line-height: 1; color: #f4efe2; }
.head p { margin: 0; color: #9cb8ae; font-size: 12.5px; max-width: 430px; line-height: 1.45; text-align: right; }
.grid { position: relative; z-index: 2; display: grid; grid-template-columns: 1.35fr 1fr; gap: 20px; }
.card { border-radius: 18px; padding: 24px 25px; background: linear-gradient(155deg, rgba(20,51,50,.9), rgba(8,26,29,.92)); border: 1px solid rgba(143,217,194,.2); box-shadow: inset 0 1px 0 rgba(255,255,255,.05); }
.card h3 { margin: 0 0 5px; font-size: 17px; color: #f0ecdf; }
.card .hint { color: #82a69c; font-size: 11px; margin-bottom: 19px; }
.metric { margin-bottom: 20px; }
.metric-top { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 9px; font-size: 13px; color: #d4e6de; }
.metric-top small { color: #85a89d; font-size: 10px; letter-spacing: .06em; }
.row { display: flex; align-items: center; gap: 10px; margin-top: 7px; }
.row .label { width: 105px; font-size: 10.5px; color: #9ebbb0; }
.track { flex: 1; height: 20px; border-radius: 5px; background: rgba(3,14,17,.62); overflow: hidden; }
.fill { height: 100%; border-radius: 5px; display: flex; align-items: center; justify-content: flex-end; padding-right: 7px; font-size: 10.5px; font-weight: 700; color: #061817; }
.fill.tiny { background: linear-gradient(90deg, #6e9389, #a9c6bb); }
.fill.rust { background: linear-gradient(90deg, #43a48e, #97edd1); }
.row .val { width: 58px; text-align: right; font-size: 11.5px; color: #d9ece4; }
.delta { margin-top: 5px; font-size: 10.5px; color: #8aa99e; }
.delta b.up { color: #8ee7c8; } .delta b.down { color: #ffc98e; }
.aa { display: flex; flex-direction: column; justify-content: space-between; }
.aa .big { font-size: 102px; line-height: .82; letter-spacing: -.045em; color: #8ee7c8; margin-top: 12px; }
.aa .label { font-size: 11px; letter-spacing: .13em; text-transform: uppercase; color: #a9c8bd; margin-top: 12px; }
.formula { margin-top: 18px; padding: 12px 14px; border-radius: 10px; background: rgba(3,14,17,.55); border: 1px solid rgba(143,217,194,.15); font-size: 12px; color: #cfe8df; }
.formula b { color: #8ee7c8; }
.facts { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-top: 16px; }
.fact { padding: 11px 12px; border-radius: 10px; background: rgba(3,14,17,.48); border: 1px solid rgba(143,217,194,.12); }
.fact strong { display: block; font-size: 23px; color: #f1eddf; font-family: "Instrument Serif", serif; font-weight: 400; letter-spacing: -.02em; }
.fact span { display: block; margin-top: 3px; font-size: 9.5px; line-height: 1.35; color: #89aaa0; text-transform: uppercase; letter-spacing: .07em; }
.foot { position: relative; z-index: 2; margin-top: 18px; font-size: 10px; line-height: 1.45; color: #779b91; }
</style></head><body>
<div class="wrap">
  <div class="head">
    <div><div class="eyebrow mono">REPEATED HOLDOUT · DEC 20, 2026</div><h2 class="serif">Benchmarked, not promised.</h2></div>
    <p>32 preselected questions · 2 independent paired runs<br>Same reader, judge and budgets for both arms</p>
  </div>
  <div class="grid">
    <div class="card">
      <h3>Quality on the same 32 questions</h3>
      <div class="hint">Two-run mean · Rust Balanced (enrichment + planner + refiner) vs native TinyFish Web</div>
      <div class="metric">
        <div class="metric-top"><span>DeepSearchQA item F1 <small>(20 questions)</small></span><small>TinyFish vs Rust</small></div>
        <div class="row"><div class="label">TinyFish Web</div><div class="track"><div class="fill tiny" style="width:${dsqa.tiny}%">${fmt1(dsqa.tiny)}%</div></div><div class="val">${fmt1(dsqa.tiny)}%</div></div>
        <div class="row"><div class="label">BiggerFish Rust</div><div class="track"><div class="fill rust" style="width:${dsqa.rust}%">${fmt1(dsqa.rust)}%</div></div><div class="val">${fmt1(dsqa.rust)}%</div></div>
        <div class="delta">Paired delta <b class="${dsqaDelta >= 0 ? "up" : "down"}">${signed(dsqaDelta)} pts</b> · 95% interval [${signed(dsqaCi[0])}, ${signed(dsqaCi[1])}]</div>
      </div>
      <div class="metric" style="margin-bottom:0">
        <div class="metric-top"><span>BrowseComp exact <small>(12 questions)</small></span><small>TinyFish vs Rust</small></div>
        <div class="row"><div class="label">TinyFish Web</div><div class="track"><div class="fill tiny" style="width:${bc.tiny}%">${fmt1(bc.tiny)}%</div></div><div class="val">${fmt1(bc.tiny)}%</div></div>
        <div class="row"><div class="label">BiggerFish Rust</div><div class="track"><div class="fill rust" style="width:${bc.rust}%">${fmt1(bc.rust)}%</div></div><div class="val">${fmt1(bc.rust)}%</div></div>
        <div class="delta">Paired delta <b class="${bcDelta >= 0 ? "up" : "down"}">${signed(bcDelta)} pts</b> · 95% interval [${signed(bcCi[0])}, ${signed(bcCi[1])}]</div>
      </div>
    </div>
    <div class="card aa">
      <div>
        <h3>Estimated AA Search Index*</h3>
        <div class="hint">Two-run mean anchored to TinyFish Web 71.167</div>
        <div class="big serif">${fmt1(estimate)}</div>
        <div class="label">conditional · not an official ranking</div>
      </div>
      <div class="formula mono">71.167 + (<b>${signedMinus(dsqaDelta)}</b> + <b>${signedMinus(bcDelta)}</b>) / 3 = <b>${fmt2(estimate)}</b></div>
      <div class="facts">
        <div class="fact"><strong>${repExactRust}/32</strong><span>Exact across both · Rust 2-run mean</span></div>
        <div class="fact"><strong>${repExactTiny}/32</strong><span>Exact across both · TinyFish</span></div>
        <div class="fact"><strong>${runEst.map((v) => fmt1(v)).join(" / ")}</strong><span>Individual run AA estimates</span></div>
        <div class="fact"><strong>2 runs</strong><span>Same 32 fixtures · 64 task-runs/arm</span></div>
      </div>
    </div>
  </div>
  <div class="foot">* Repeated-run conditional estimate: mean of two independent paired runs on the same 32 fixtures; individual run estimates ${runEst.map((v) => fmt2(v)).join(" and ")}. Exploratory arithmetic assuming zero private AA-Omniscience change and transfer of local public deltas; intervals include zero; not an official ranking. Full methodology: docs/SEARCH-RD.md.</div>
</div>
</body></html>`;

const costs = `<!doctype html><html><head><meta charset="utf-8"><style>
${baseCss}
.wrap { width: 1400px; height: 600px; background: linear-gradient(135deg, #07171b, #0b262a 60%, #071417); padding: 38px 48px; position: relative; overflow: hidden; }
.wrap:before { content: ""; position: absolute; inset: 0; opacity: .15; background-image: linear-gradient(rgba(151,235,210,.2) 1px, transparent 1px), linear-gradient(90deg, rgba(151,235,210,.2) 1px, transparent 1px); background-size: 52px 52px; mask-image: linear-gradient(140deg, transparent 10%, black 100%); }
.head { position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: end; margin-bottom: 22px; }
.eyebrow { font-size: 11px; letter-spacing: .23em; color: #8fd9c2; margin-bottom: 8px; }
h2 { margin: 0; font-size: 48px; font-weight: 400; letter-spacing: -.025em; line-height: 1; color: #f4efe2; }
.head p { margin: 0; color: #9cb8ae; font-size: 12px; max-width: 460px; line-height: 1.45; text-align: right; }
.cols { position: relative; z-index: 2; display: grid; grid-template-columns: 1fr 1fr; gap: 18px; }
.group { border-radius: 17px; padding: 22px 24px; background: linear-gradient(155deg, rgba(20,51,50,.9), rgba(8,26,29,.92)); border: 1px solid rgba(143,217,194,.2); }
.group h3 { margin: 0 0 4px; font-size: 17px; color: #f0ecdf; }
.group .sub { font-size: 10.5px; color: #82a69c; margin-bottom: 14px; }
.tier { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid rgba(143,217,194,.13); }
.tier:first-of-type { border-top: 0; }
.badge { width: 64px; text-align: center; font-size: 9px; letter-spacing: .12em; text-transform: uppercase; color: #a5e7d0; border: 1px solid rgba(143,217,194,.25); border-radius: 999px; padding: 4px 0; }
.badge.budget { color: #b9d7c9; } .badge.premium { color: #ffd7ac; border-color: rgba(255,198,138,.35); }
.tier .name { flex: 1; }
.tier .name strong { display: block; font-size: 13px; color: #eef1e7; }
.tier .name span { display: block; font-size: 10px; color: #83a79b; margin-top: 2px; }
.tier .price { text-align: right; }
.tier .price strong { display: block; font-size: 18px; font-weight: 400; font-family: "Instrument Serif", serif; color: #96ecd2; }
.tier .price span { display: block; font-size: 9px; color: #7fa296; margin-top: 1px; }
.total { position: relative; z-index: 2; display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 18px; }
.combo { padding: 15px 18px; border-radius: 14px; background: rgba(3,14,17,.56); border: 1px solid rgba(143,217,194,.16); }
.combo .label { font-size: 10px; letter-spacing: .13em; text-transform: uppercase; color: #8fb2a7; }
.combo strong { display: block; margin-top: 5px; font-size: 25px; font-family: "Instrument Serif", serif; font-weight: 400; color: #f2eee1; }
.combo span { display: block; margin-top: 2px; font-size: 10px; color: #84a79b; }
.combo.default { border-color: rgba(142,231,200,.4); background: rgba(17,54,48,.5); }
.combo.default strong { color: #8ee7c8; }
.foot { position: relative; z-index: 2; margin-top: 15px; font-size: 9.5px; line-height: 1.45; color: #779b91; }
</style></head><body>
<div class="wrap">
  <div class="head">
    <div><div class="eyebrow mono">MODELS &amp; COSTS</div><h2 class="serif">Pick your spend.</h2></div>
    <p>Illustrative estimate per enriched Balanced search from observed token volume (1,950 in / 245 out for refiner + planner; 6,801 in for decisions). OpenRouter catalog, Dec 20 2026. Default path is benchmarked; swaps are not separately ranked.</p>
  </div>
  <div class="cols">
    <div class="group">
      <h3>AI refiner + planner</h3><div class="sub">Any OpenAI- or Anthropic-compatible chat model via BIGGERFISH_AI_* — unset disables AI</div>
      <div class="tier"><div class="badge budget">Budget</div><div class="name"><strong>${tiers.budget.llm.name}</strong><span class="mono">${tiers.budget.llm.id} · input / output ${tiers.budget.llm.rates} per M</span></div><div class="price"><strong>${usd(tiers.budget.llm.cost)}</strong><span>/ Balanced search</span></div></div>
      <div class="tier"><div class="badge">Default</div><div class="name"><strong>${tiers.default.llm.name}</strong><span class="mono">${tiers.default.llm.id} · input / output ${tiers.default.llm.rates} per M</span></div><div class="price"><strong>${usd(tiers.default.llm.cost)}</strong><span>/ Balanced search</span></div></div>
      <div class="tier"><div class="badge premium">Premium</div><div class="name"><strong>${tiers.premium.llm.name}</strong><span class="mono">${tiers.premium.llm.id} · input / output ${tiers.premium.llm.rates} per M</span></div><div class="price"><strong>${usd(tiers.premium.llm.cost)}</strong><span>/ Balanced search</span></div></div>
    </div>
    <div class="group">
      <h3>Liquid D1.3 decision model</h3><div class="sub">Structured score distributions via BIGGERFISH_DECISION_MODEL — validated in code</div>
      <div class="tier"><div class="badge budget">Budget</div><div class="name"><strong>${tiers.budget.decision.name}</strong><span class="mono">${tiers.budget.decision.id} · ${tiers.budget.decision.rates}</span></div><div class="price"><strong>${usd(tiers.budget.decision.cost)}</strong><span>/ Balanced search</span></div></div>
      <div class="tier"><div class="badge">Default</div><div class="name"><strong>${tiers.default.decision.name}</strong><span class="mono">${tiers.default.decision.id} · ${tiers.default.decision.rates}</span></div><div class="price"><strong>${usd(tiers.default.decision.cost)}</strong><span>/ Balanced search</span></div></div>
      <div class="tier"><div class="badge premium">Premium</div><div class="name"><strong>${tiers.premium.decision.name}</strong><span class="mono">${tiers.premium.decision.id} · ${tiers.premium.decision.rates}</span></div><div class="price"><strong>${usd(tiers.premium.decision.cost)}</strong><span>/ Balanced search</span></div></div>
    </div>
  </div>
  <div class="total">
    <div class="combo"><div class="label">Budget combo</div><strong>${usd(tiers.budget.total)}</strong><span>Qwen4 + Decider Flash per search</span></div>
    <div class="combo default"><div class="label">Default combo</div><strong>${usd(tiers.default.total)}</strong><span>Ember 1.1 + D1.3 per search</span></div>
    <div class="combo"><div class="label">Premium combo</div><strong>${usd(tiers.premium.total)}</strong><span>Sonnet 5.5 + Clef 2 per search</span></div>
  </div>
  <div class="foot">Excludes TinyFish search/fetch billing and reader tokens. Final clean-run observed paired holdout search+reader cost: TinyFish ${usd(tiny.reported_cost?.search_and_reader_observed_usd ?? 0)} vs BiggerFish ${usd(rust.reported_cost?.search_and_reader_observed_usd ?? 0)} across 32 tasks. Estimated LLM pricing; actual varies with query complexity, cache hits and provider tokenization.</div>
</div>
</body></html>`;

function render(name, html, width, height) {
  const htmlPath = join(tmpDir, name + ".html");
  const pngPath = join(outDir, name + ".png");
  writeFileSync(htmlPath, html);
  const result = spawnSync("chromium", [
    "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars",
    "--force-device-scale-factor=2", `--window-size=${width},${height}`,
    `--screenshot=${pngPath}`, "file://" + htmlPath,
  ], { encoding: "utf8" });
  if (result.status !== 0 || !existsSync(pngPath)) {
    throw new Error(`chromium failed for ${name}: ${result.stderr || result.stdout}`);
  }
  console.log(`wrote docs/assets/${name}.png`);
}

render("hero", hero, 1400, 470);
render("architecture", architecture, 1400, 590);
render("benchmark", benchmark, 1400, 650);
render("costs", costs, 1400, 600);
