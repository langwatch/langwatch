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
  /** Answered 404 here, so the SDK keeps its own and the run's wait settings. */
  | { kind: "not-found" }
  /** Any other LangWatch call on the run config's endpoint, such as an evaluator: sent there. */
  | { kind: "langwatch"; url: string }
  /** Not a placeholder request at all: untouched. */
  | { kind: "untouched" };

const TRACE_PATH = /^\/api\/trace\/([^/]+)$/;

/** Routes one request URL; `langwatchEndpoint` is where non-trace placeholder calls really go. */
export function routeJudgeTraceRequest({
  url,
  method,
  langwatchEndpoint,
}: {
  url: string;
  method: string;
  langwatchEndpoint: string;
}): JudgeTraceRoute {
  if (!url.startsWith(`${JUDGE_TRACE_ORIGIN}/`)) return { kind: "untouched" };
  const parsed = new URL(url);
  if (parsed.pathname === "/api/traces/settle-settings") return { kind: "not-found" };
  const traceId = TRACE_PATH.exec(parsed.pathname)?.[1];
  if (traceId !== undefined) {
    return method === "GET" && isJudgeTraceId(traceId)
      ? { kind: "trace", traceId }
      : { kind: "not-found" };
  }
  return {
    kind: "langwatch",
    url: new URL(`${parsed.pathname}${parsed.search}`, langwatchEndpoint).href,
  };
}
