import { expect, test } from "bun:test";
import { RequestAbortedError } from "../src/errors.ts";
import { createFollowupSearch } from "../src/followup.ts";
import { disabledReceipt, prepareResults, type RankingReceipt } from "../src/rerank.ts";
import { fakeFetch, rawResults, testConfig } from "./helpers.ts";

test("an aborted follow-up releases its slot without changing the other requests", async () => {
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: (_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    }),
  });
  const service = createFollowupSearch(testConfig(), fetchImpl, Date.now);
  const first = prepareResults(rawResults());
  const snapshot = JSON.stringify(first);
  const ranking: RankingReceipt = {
    ...disabledReceipt("disabled_by_server"), applied: true, reason: "reranked", fallback: null, scores: [],
  };
  const invoke = (controller: AbortController) => service({
    input: { query: "test query", rerank: true }, first, ranking, rewrite: "test query official manual",
    signal: controller.signal, tinyfishKey: "test-tinyfish", openRouterKey: "test-openrouter",
  });
  const owners = Array.from({ length: 4 }, () => new AbortController());
  const pending = owners.map(invoke);
  const drained = Promise.allSettled(pending);
  const successor = new AbortController();
  let successorDone: Promise<unknown> | undefined;
  try {
    expect(calls).toHaveLength(4);
    expect(await invoke(successor)).toEqual({
      results: first, receipt: { policy: "facet-v1", reason: "busy", attempted: false, added: 0, latency_ms: 0 },
    });
    owners[0]!.abort();
    await expect(pending[0]).rejects.toBeInstanceOf(RequestAbortedError);
    expect(calls.slice(1).every(call => call.init?.signal?.aborted === false)).toBe(true);

    successorDone = invoke(successor).catch(error => error);
    expect(calls).toHaveLength(5);
    expect(calls[4]?.init?.signal?.aborted).toBe(false);
    expect(JSON.stringify(first)).toBe(snapshot);
  } finally {
    owners.forEach(owner => owner.abort());
    successor.abort();
    await drained;
    await successorDone;
  }
});
