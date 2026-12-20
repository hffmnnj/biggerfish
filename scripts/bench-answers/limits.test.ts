import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("a sensitivity run executes only its search budget and disables tools on the last turn", () => {
  const preload = fileURLToPath(new URL("./reader-fixture.ts", import.meta.url));
  const entry = fileURLToPath(new URL("../bench-answers.ts", import.meta.url));
  const run = Bun.spawnSync({
    cmd: [process.execPath, "--preload", preload, entry, "--fixtures", "/dev/stdin",
      "--arms", "exa", "--limit", "1", "--search-budget", "5", "--turn-budget", "9"],
    env: { ...process.env, EXA_API_KEY: "fixture-exa", OPENROUTER_API_KEY: "fixture-router" },
    stdin: Buffer.from(JSON.stringify([{ id: "one", question: "What is the example answer?", expected: ["Alpha"], kind: "local" }])),
  });
  expect(run.exitCode).toBe(0);
  const rows = run.stdout.toString().trim().split("\n").map(line => JSON.parse(line));
  expect(rows[0].budgets).toMatchObject({ searches: 5, turns: 9 });
  expect(rows.filter(r => r.stage === "search")).toHaveLength(5);
  expect(rows.filter(r => r.stage === "budget")).toHaveLength(4);
  expect(rows.filter(r => r.stage === "reader").at(-1)).toMatchObject({
    turn: 9, message: { content: "Alpha" }, finish_reason: "stop",
  });
  expect(rows.find(r => r.type === "arm")).toMatchObject({ status: "complete", judgment: { correct: true } });
});
