// One Genie turn: chat history in -> streamed reply (text + tool calls) out.
//
// Used by POST /api/chat, the tests (with a fake model) and, in Phase 5, the eval script.
//   1. keep the last MAX_HISTORY messages
//   2. read the CURRENT cart + profile and build the system prompt (prompt.ts)
//   3. streamText with the shared tools (max MAX_STEPS model steps), retries on 429/503
//   4. log one [genie] line per turn: steps, tool calls, tokens, time (Phase 5 reuses these)
import { APICallError, RetryError, convertToModelMessages, isStepCount, streamText, type LanguageModel, type UIMessage } from "ai";
import { createLogger } from "@/lib/debug";
import type { User } from "@/lib/services/auth";
import { viewCart } from "@/lib/services/cart";
import { getUsuals } from "@/lib/services/preferences";
import { genieModel } from "./model";
import { buildGeniePrompt } from "./prompt";
import { genieTools, type GenieToolCall, type GenieToolOptions } from "./tools";
import { yesGate } from "./yes-gate";

const log = createLogger("genie");

export const MAX_STEPS = 8; // model steps per turn (each step = one LLM call, maybe with tool calls)
export const MAX_HISTORY = 40; // messages kept per request
export const MAX_USER_CHARS = 2000; // longest user message accepted
export const MAX_SEARCHES_PER_TURN = 3; // more searches = slow replies + free-tier quota; Step 8 saw 5-6
export const TURN_TIMEOUT_MS = 55_000; // whole turn; /api/chat has maxDuration 60 s. A dead network must not hang forever.

export type GenieTurnInfo = {
  model: string;
  toolCalls: GenieToolCall[];
  steps: number;
  inputTokens?: number;
  outputTokens?: number;
  ms: number;
  finishReason?: string;
};

export type GenieTurnOptions = {
  user: User;
  messages: UIMessage[];
  /** Override the model (tests use a fake one). Default: from env (model.ts). */
  model?: LanguageModel;
  modelId?: string;
  /** Checks before a tool runs. Default: the yes gate on place_order (yes-gate.ts). Tests may replace it. */
  guard?: GenieToolOptions["guard"];
  /** Called once when the turn ends (tests + Phase 5 evals). */
  onTurnEnd?: (info: GenieTurnInfo) => void;
  now?: Date;
  abortSignal?: AbortSignal;
};

/** Text of the last user message (for length checks and, in Step 5, the yes gate). */
export function lastUserText(messages: UIMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user");
  if (!last) return "";
  return last.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

/**
 * Resolve `p`, or reject as soon as `signal` aborts (TimeoutError for a deadline). Used for the work
 * BEFORE the model call: a stuck database read there must count against the turn's time limit too
 * (Phase 5 eval #3: a slow cart read + a full 55 s model budget = a 105 s turn).
 */
export function withDeadline<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => (signal.removeEventListener("abort", onAbort), resolve(v)),
      (e) => (signal.removeEventListener("abort", onAbort), reject(e)),
    );
  });
}

export async function runGenieTurn(opts: GenieTurnOptions) {
  const started = Date.now();
  // ONE deadline for the whole turn, started now: database reads before the model call count too.
  const deadline = AbortSignal.any([AbortSignal.timeout(TURN_TIMEOUT_MS), ...(opts.abortSignal ? [opts.abortSignal] : [])]);
  const { model, id: modelId } = opts.model ? { model: opts.model, id: opts.modelId ?? "custom" } : genieModel();
  const user = opts.user;
  const history = opts.messages.slice(-MAX_HISTORY);

  const toolCalls: GenieToolCall[] = [];
  const guard = withSearchCap(opts.guard ?? yesGate(user, history));
  const tools = genieTools(user, { guard, onCall: (c) => toolCalls.push(c) });
  // The usual is a nice-to-have: if reading it fails, the turn goes on without it.
  const usualsOrNone = getUsuals(user).catch((e) => {
    log.warn("could not read past orders", { user_id: user.id, error: e instanceof Error ? e.message : String(e) });
    return [];
  });
  const [cart, usuals] = await Promise.all([withDeadline(viewCart(user), deadline), withDeadline(usualsOrNone, deadline)]);
  const system = buildGeniePrompt(user, cart, opts.now, usuals);
  const messages = await convertToModelMessages(history, { tools, ignoreIncompleteToolCalls: true });

  log.info("turn start", {
    user_id: user.id,
    model: modelId,
    history: history.length,
    cart_items: cart.item_count,
    said: lastUserText(history).slice(0, 120),
  });

  return streamText({
    model,
    system,
    messages,
    tools,
    stopWhen: isStepCount(MAX_STEPS),
    maxRetries: 2, // 429 / 503 from the free tier: retried with backoff by the SDK
    abortSignal: deadline,
    onFinish: (event) => {
      const info: GenieTurnInfo = {
        model: modelId,
        toolCalls,
        steps: event.steps.length,
        inputTokens: event.totalUsage.inputTokens,
        outputTokens: event.totalUsage.outputTokens,
        ms: Date.now() - started,
        finishReason: event.finishReason,
      };
      log.info("turn done", {
        user_id: user.id,
        steps: info.steps,
        tools: toolCalls.map((c) => (c.ok ? c.name : `${c.name}!${c.code}`)).join(", ") || "-",
        tokens: `${info.inputTokens ?? "?"} in / ${info.outputTokens ?? "?"} out`,
        ms: info.ms,
        finish: info.finishReason,
      });
      opts.onTurnEnd?.(info);
    },
    onError: ({ error }) => {
      log.error("turn failed", { user_id: user.id, ms: Date.now() - started, error: describeLlmError(error).log });
    },
  });
}

/**
 * Wraps a guard: after MAX_SEARCHES_PER_TURN search_restaurants calls in one turn, further searches are
 * refused (SEARCH_LIMIT) so the model answers with what it has. One counter per turn.
 */
export function withSearchCap(inner: NonNullable<GenieToolOptions["guard"]>): NonNullable<GenieToolOptions["guard"]> {
  let searches = 0;
  return async (name, args) => {
    if (name === "search_restaurants" && ++searches > MAX_SEARCHES_PER_TURN) {
      log.warn("search limit reached", { searches });
      return {
        ok: false,
        code: "SEARCH_LIMIT",
        message: `You already searched ${MAX_SEARCHES_PER_TURN} times in this reply. Answer with what you found, or ask the user one question.`,
      };
    }
    return inner(name, args);
  };
}

/**
 * LLM errors -> a message for the user (shown in the chat) + a line for the log.
 * Never shows keys, stack traces or raw provider bodies to the user.
 */
export function describeLlmError(error: unknown): { user: string; log: string } {
  const inner = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(inner)) {
    const status = inner.statusCode;
    if (status === 429)
      return { user: "Genie is getting too many requests right now (free tier limit). Please try again in a minute.", log: `429 ${inner.message}` };
    if (status === 503 || status === 500 || status === 502 || status === 504)
      return { user: "The AI service is overloaded right now. Please try again in a moment.", log: `${status} ${inner.message}` };
    if (status === 401 || status === 403 || status === 400)
      return { user: "Genie can't reach its AI service (configuration problem). Please try again later.", log: `${status} ${inner.message}` };
    // Any other status (e.g. 404 unknown model): the message can be empty, so log the body too.
    return {
      user: "Something went wrong while Genie was thinking. Please try again.",
      log: `${status ?? "?"} ${inner.message || (inner.responseBody ?? "").replace(/\s+/g, " ").slice(0, 200)}`,
    };
  }
  const msg = inner instanceof Error ? inner.message : String(inner);
  const name = inner instanceof Error ? inner.name : "";
  if (name === "TimeoutError" || /timed? ?out|aborted due to timeout/i.test(msg))
    return { user: "Genie took too long to answer (the AI service or network is slow). Please try again.", log: `timeout: ${msg}` };
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|Cannot connect/i.test(msg))
    return { user: "Genie can't reach its AI service right now (network problem). Please try again in a moment.", log: `network: ${msg}` };
  if (/abort/i.test(msg)) return { user: "Stopped.", log: `aborted: ${msg}` };
  return { user: "Something went wrong while Genie was thinking. Please try again.", log: msg };
}
