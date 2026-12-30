/**
 * Where a request the scenario SDK makes goes once its judge reads the run's trace through the
 * worker (ADR-229). The SDK's run config names a placeholder origin that never resolves, so only
 * requests to it are rerouted; every other request is left as it is.
 */

import { isJudgeTraceId } from "@langwatch/scenario-contract/judge-trace-child-messages";

/** The judge's trace API origin: `.invalid` is reserved and resolves nowhere (RFC 2606). */
export const JUDGE_TRACE_ORIGIN = "http://judge-trace.invalid";

/** What one request to the placeholder becomes. */
export type JudgeTraceRoute =
  /** A read of one trace, answered by the worker. */
  | { kind: "trace"; traceId: string }
  /** Answered 404 here: settle settings, so the SDK keeps the run's wait, and anything unlisted. */
  | { kind: "not-found" }
  /** One of the SDK's evaluator calls on the run config's endpoint: sent to the real one. */
  | { kind: "langwatch"; url: string }
  /** Not a placeholder request at all: untouched. */
  | { kind: "untouched" };

const TRACE_PATH = /^\/api\/trace\/([^/]+)$/;

/** The SDK's evaluator calls, the only placeholder requests forwarded with the run's key. */
const FORWARDED_CALLS: readonly { method: string; path: RegExp }[] = [
  { method: "GET", path: /^\/api\/evaluations\/list$/ },
  { method: "GET", path: /^\/api\/evaluators\/[^/]+$/ },
  { method: "POST", path: /^\/api\/evaluations\/[^/]+(?:\/[^/]+)*\/evaluate$/ },
];

/** Routes one request URL; `langwatchEndpoint` is where the evaluator calls really go. */
export function routeJudgeTraceRequest({
  url,
  method,
  langwatchEndpoint,
}: {
  url: string;
  method: string;
  langwatchEndpoint: string;
}): JudgeTraceRoute {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed?.origin !== JUDGE_TRACE_ORIGIN) return { kind: "untouched" };
  const traceId = TRACE_PATH.exec(parsed.pathname)?.[1];
  if (traceId !== undefined) {
    return method === "GET" && isJudgeTraceId(traceId)
      ? { kind: "trace", traceId }
      : { kind: "not-found" };
  }
  const forwarded = FORWARDED_CALLS.some(
    (call) => call.method === method && call.path.test(parsed.pathname),
  );
  if (!forwarded) return { kind: "not-found" };
  return { kind: "langwatch", url: new URL(parsed.pathname, langwatchEndpoint).href };
}
