import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const scorer = fileURLToPath(new URL("../bench-score.ts", import.meta.url));
const grade = { matched_expected: ["a"], missing_expected: [], incorrect_extra: ["b"], correct: false };

function score(records: unknown[], ...flags: string[]) {
  return Bun.spawnSync({
    cmd: [process.execPath, scorer, "/dev/stdin", ...flags],
    stdin: Buffer.from(records.map(record => JSON.stringify(record)).join("\n")),
  });
}

const fixture = (id: string, kind: string) => ({ type: "fixture", fixture: { id, kind } });
const arm = (id: string, kind: string, status: string, judgment?: unknown) => ({
  type: "arm", id, kind, status, arm: "candidate", judgment,
});

test("arm results count failures as zero, include graded partials, and label incomplete receipts", () => {
  const run = { type: "run", fixture_count: 2, arms: ["candidate"] };
  const rows = [
    run, fixture("a", "deepsearchqa"), fixture("b", "deepsearchqa"),
    arm("a", "deepsearchqa", "partial", grade), arm("b", "deepsearchqa", "failed"),
  ];
  const complete = score(rows);
  expect(complete.exitCode).toBe(0);
  const result = JSON.parse(complete.stdout.toString());
  expect(result.arms.candidate.components.deepsearchqa).toMatchObject({
    scheduled: 2, item_set_f1: 0.333333, graded: 1, partial: 1, failed: 1,
  });
  expect(score(rows.slice(0, -1)).exitCode).not.toBe(0);
  const incomplete = score(rows.slice(0, -1), "--allow-incomplete");
  expect(incomplete.exitCode).toBe(0);
  expect(JSON.parse(incomplete.stdout.toString())).toMatchObject({ complete: false, unaccounted_missing: 1 });
});

test("an unrelated arm row cannot stand in for a known fixture", () => {
  const run = { type: "run", fixture_count: 2, arms: ["candidate"] };
  const output = score([
    run, fixture("a", "deepsearchqa"), fixture("b", "deepsearchqa"),
    arm("a", "deepsearchqa", "failed"), arm("unrelated", "deepsearchqa", "failed"),
  ]);
  expect(output.exitCode).not.toBe(0);
});
