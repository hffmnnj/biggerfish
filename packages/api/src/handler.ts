import { createAnswerCheck } from "./answer-check.ts";
import type { ServerConfig } from "./config.ts";
import { AUTHORITY_WEIGHT, MODEL_ID, MUSE_MODEL_ID, RELEVANCE_WEIGHT, RERANK_RUBRIC } from "./config.ts";
import { errorBody, HttpError, RequestAbortedError } from "./errors.ts";
import { createFollowupSearch, followupReceipt, supportsFollowup, type FollowupReceipt } from "./followup.ts";
import type { LoadedKeys } from "./keys.ts";
import { applyMuse, createMuseReranker, museReceipt, snippetAnswer, snippetEvidence, type EvidenceQuote, type MuseReceipt, type SearchAnswer } from "./muse.ts";
import { SEARCH_PRESETS } from "./presets.ts";
import { disabledReceipt, prepareResults, rerankResults, type DecisionEvidence, type RankingReceipt } from "./rerank.ts";
import { fetchTinyfish, searchTinyfish } from "./tinyfish.ts";
import { fetchInputFromJson, parseSearchInput, queryParamsToObject } from "./validate.ts";

export const SERVICE_VERSION = "0.3.0";

export interface HandlerOptions {
  config: ServerConfig;
  keys: LoadedKeys;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logEvent?: (event: Record<string, unknown>) => void;
}

const MAX_BODY_BYTES = 128 * 1024;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

async function readJsonBody(request: Request): Promise<unknown> {
  const declared = request.headers.get("content-length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) {
    throw new HttpError(413, "payload_too_large", "Request body is too large");
  }
  let text: string;
  try {
    text = await request.text();
  } catch (error) {
    if (request.signal.aborted) throw new RequestAbortedError();
    throw new HttpError(400, "invalid_request", "Could not read request body");
  }
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    throw new HttpError(413, "payload_too_large", "Request body is too large");
  }
  if (!text.trim()) throw new HttpError(400, "invalid_json", "Request body must be JSON");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON");
  }
}

function withRetryAfter(headers: Record<string, string>, error: HttpError): Record<string, string> {
  return error.retryAfter ? { ...headers, "retry-after": error.retryAfter } : headers;
}

export function createHandler(options: HandlerOptions): (request: Request) => Promise<Response> {
  const config = options.config;
  const keys = options.keys;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const logEvent = options.logEvent ?? ((event: Record<string, unknown>) => console.error(JSON.stringify(event)));
  const suggestWithMuse = createMuseReranker(fetchImpl);
  const searchFollowup = createFollowupSearch(config, fetchImpl, now);
  const checkAnswer = createAnswerCheck(config, fetchImpl);

  async function handleSearch(request: Request, rawInput: unknown): Promise<Response> {
    const input = parseSearchInput(rawInput);
    if (input.verify_answer && !input.answer) {
      throw new HttpError(400, "invalid_request", "verify_answer requires answer=true");
    }
    const profile = input.profile ?? config.searchProfile;
    const preset = SEARCH_PRESETS[profile];
    const wantsFollowup = input.followup ?? config.followupMode === "on";
    const allowFollowup = wantsFollowup && config.followupMode !== "off" && !!preset &&
      config.museEnabled && config.rerankEnabled && supportsFollowup(input);
    if ((input.reasoning !== undefined || input.context_chars !== undefined) && (!preset || !input.rerank)) {
      throw new HttpError(400, "invalid_request", "reasoning and context_chars require a Muse search profile and rerank=true");
    }
    if (!keys.tinyfish) {
      throw new HttpError(503, "tinyfish_key_missing", "TinyFish API key is not configured for biggerfish");
    }
    const upstream = await searchTinyfish(input, keys.tinyfish, config.tinyfishSearchEndpoint, {
      fetchImpl,
      signal: request.signal,
      timeoutMs: config.searchTimeoutMs,
    });
    const prepared = prepareResults(upstream.results);
    const singleSource = prepared.length === 1 && (input.answer === true || input.evidence === true);
    let results = prepared;
    let receipt: RankingReceipt;
    let muse: MuseReceipt;
    let evidence: EvidenceQuote[] = [];
    let answer: SearchAnswer = { status: prepared.length ? "unavailable" : "insufficient_evidence" };
    let followup: FollowupReceipt | undefined = wantsFollowup
      ? followupReceipt(config.followupMode === "off" ? "off" : allowFollowup ? "unavailable" : "unsupported_request")
      : undefined;
    if (!input.rerank) {
      receipt = disabledReceipt("disabled_by_request");
      muse = museReceipt("disabled_by_request");
    } else if (!config.rerankEnabled) {
      receipt = disabledReceipt("disabled_by_server");
      muse = museReceipt("disabled_by_server");
    } else {
      const controller = new AbortController();
      const liquid = rerankResults({
        results: prepared,
        query: input.query,
        purpose: input.purpose,
        openRouterKey: keys.openrouter,
        config,
        fetchImpl,
        now,
        signal: request.signal,
        log: (ranking, evidence?: DecisionEvidence[]) => {
          logEvent({
            event: "biggerfish.ranking",
            ...ranking,
            ...(evidence ? { evidence } : {}),
          });
        },
      });
      const suggestion = preset && config.museEnabled ? suggestWithMuse({
        results: prepared,
        query: input.query,
        purpose: input.purpose,
        openRouterKey: keys.openrouter,
        settings: {
          ...preset,
          reasoning: input.reasoning ?? preset.reasoning,
          contextChars: input.context_chars ?? preset.contextChars,
          timeoutMs: Math.min(config.museTimeoutMs ?? preset.timeoutMs, preset.timeoutMs),
        },
        signal: AbortSignal.any([request.signal, controller.signal]),
        allowFollowup: allowFollowup && !singleSource,
        allowEvidence: input.evidence,
        allowAnswer: input.answer,
      }) : undefined;
      const outcome = await liquid.catch(async (error: unknown) => {
        controller.abort();
        await suggestion;
        throw error;
      });
      if (!outcome.receipt.applied && !singleSource) controller.abort();
      receipt = outcome.receipt;
      results = outcome.results;
      if (suggestion) {
        const plan = await suggestion;
        const refined = applyMuse(outcome, plan);
        results = refined.results;
        muse = singleSource ? plan.receipt : refined.muse;
        logEvent({ event: "biggerfish.muse", ...muse });
        if (allowFollowup) {
          const expanded = await searchFollowup({
            input, first: results, ranking: receipt, rewrite: plan.followup,
            tinyfishKey: keys.tinyfish, openRouterKey: keys.openrouter, signal: request.signal,
          });
          results = expanded.results;
          followup = expanded.receipt;
          const { query: _query, ...safe } = followup;
          logEvent({ event: "biggerfish.followup", ...safe });
        }
        if (input.evidence) evidence = snippetEvidence(results, plan.quotes ?? []);
        if (input.answer && (outcome.receipt.applied || singleSource)) answer = snippetAnswer(results, plan);
      } else {
        muse = museReceipt(!config.museEnabled ? "disabled_by_server" : "disabled_by_request");
      }
    }
    let answerCheck: Awaited<ReturnType<typeof checkAnswer>>["receipt"] | undefined;
    if (input.verify_answer && answer.status === "ready") {
      const target = input.purpose ? `Query: ${input.query}\nPurpose: ${input.purpose}` : input.query;
      const checked = await checkAnswer(answer, target, keys.openrouter, request.signal);
      answer = checked.answer;
      answerCheck = checked.receipt;
      logEvent({ event: "biggerfish.answer_check", ...answerCheck });
    }
    if (request.signal.aborted) throw new RequestAbortedError();
    return jsonResponse({
      query: upstream.query,
      results,
      total_results: upstream.total_results,
      page: upstream.page,
      ranking: { ...receipt, profile, muse, ...(followup ? { followup } : {}) },
      ...(input.evidence ? { evidence } : {}),
      ...(input.answer ? { answer } : {}),
      ...(answerCheck ? { answer_check: answerCheck } : {}),
    });
  }

  async function handleFetch(request: Request): Promise<Response> {
    const raw = await readJsonBody(request);
    const input = fetchInputFromJson(raw);
    if (!keys.tinyfish) {
      throw new HttpError(503, "tinyfish_key_missing", "TinyFish API key is not configured for biggerfish");
    }
    const upstream = await fetchTinyfish(input, keys.tinyfish, config.tinyfishFetchEndpoint, {
      fetchImpl,
      signal: request.signal,
      timeoutMs: config.fetchTimeoutMs,
    });
    return jsonResponse(upstream);
  }

  async function route(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/health") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse(errorBody("method_not_allowed", "Use GET /health"), 405, { allow: "GET, HEAD" });
      }
      const ok = Boolean(keys.tinyfish);
      const body = {
        ok,
        service: "biggerfish",
        version: SERVICE_VERSION,
        model: MODEL_ID,
        rubric: RERANK_RUBRIC,
        weights: { relevance: RELEVANCE_WEIGHT, authority: AUTHORITY_WEIGHT },
        rerank_enabled: config.rerankEnabled,
        rerank_available: Boolean(config.rerankEnabled && keys.openrouter),
        followup_mode: config.followupMode,
        muse: {
          model: MUSE_MODEL_ID,
          harness: "libfx",
          default_profile: config.searchProfile,
          configured: Boolean(config.rerankEnabled && config.museEnabled && keys.openrouter),
          timeout_cap_ms: config.museTimeoutMs ?? null,
        },
        tinyfish_key: keys.tinyfish ? "loaded" : "missing",
        tinyfish_key_source: keys.tinyfishSource,
        openrouter_key: keys.openrouter ? "loaded" : "missing",
        openrouter_key_source: keys.openrouterSource,
      };
      return jsonResponse(body, ok ? 200 : 503);
    }

    if (path === "/v1/search") {
      if (request.method === "GET") {
        const raw = queryParamsToObject(url.searchParams);
        return handleSearch(request, raw);
      }
      if (request.method === "POST") {
        const raw = await readJsonBody(request);
        return handleSearch(request, raw);
      }
      return jsonResponse(errorBody("method_not_allowed", "Use GET or POST /v1/search"), 405, { allow: "GET, POST" });
    }

    if (path === "/v1/fetch") {
      if (request.method !== "POST") {
        return jsonResponse(errorBody("method_not_allowed", "Use POST /v1/fetch"), 405, { allow: "POST" });
      }
      return handleFetch(request);
    }

    if (path === "/") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse(errorBody("method_not_allowed", "Use GET /"), 405, { allow: "GET, HEAD" });
      }
      return jsonResponse({
        service: "biggerfish",
        version: SERVICE_VERSION,
        endpoints: ["GET /health", "GET|POST /v1/search", "POST /v1/fetch"],
      });
    }

    throw new HttpError(404, "not_found", "No such endpoint");
  }

  return async (request: Request): Promise<Response> => {
    try {
      return await route(request);
    } catch (error) {
      if (error instanceof HttpError) {
        return jsonResponse(errorBody(error.code, error.message, error.details), error.status, withRetryAfter({}, error));
      }
      if (error instanceof RequestAbortedError || request.signal.aborted) {
        return jsonResponse(errorBody("request_aborted", "Request was aborted"), 499);
      }
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      logEvent({ event: "biggerfish.error", error: message.slice(0, 300), name });
      return jsonResponse(errorBody("internal_error", "Internal server error"), 500);
    }
  };
}
