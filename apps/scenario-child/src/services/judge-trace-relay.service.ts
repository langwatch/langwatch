/**
 * The judge's trace reads, relayed to the worker instead of the trace API (ADR-229). The SDK's
 * trace fetcher uses the global `fetch`, so the relay stands in for it: requests to the
 * placeholder origin go over IPC, every other request goes to the real `fetch` unchanged.
 */

import type { Logger } from "@langwatch/observability";
import { getActiveTraceId } from "@langwatch/observability/tracing";
import type * as ScenarioRunner from "@langwatch/scenario";

import type { JudgeTraceHandoffChannel } from "../channels/judge-trace-handoff.channels.ts";
import { routeJudgeTraceRequest } from "../rules/judge-trace-fetch.rules.ts";

type FetchRequest = string | URL | Request;
type Fetch = (request: FetchRequest, init?: RequestInit) => Promise<Response>;

export class JudgeTraceRelayService {
  static create(input: {
    channel: Pick<JudgeTraceHandoffChannel, "pin" | "read">;
    /** Where the run config's non-trace LangWatch calls, such as evaluators, really go. */
    langwatchEndpoint: string;
    logger: Logger;
    realFetch?: Fetch;
    /** The trace the current agent call runs in; the SDK's run root names it. */
    activeTraceId?: () => string | undefined;
  }): JudgeTraceRelayService {
    return new JudgeTraceRelayService({
      ...input,
      realFetch: input.realFetch ?? globalThis.fetch.bind(globalThis),
      activeTraceId: input.activeTraceId ?? getActiveTraceId,
    });
  }

  private constructor(
    private readonly input: {
      channel: Pick<JudgeTraceHandoffChannel, "pin" | "read">;
      langwatchEndpoint: string;
      logger: Logger;
      realFetch: Fetch;
      activeTraceId: () => string | undefined;
    },
  ) {}

  /** The process-wide `fetch` while the run lasts; the child runs one run and exits. */
  install(): void {
    globalThis.fetch = this.fetch;
  }

  readonly fetch: typeof globalThis.fetch = async (
    request: FetchRequest,
    init?: RequestInit,
  ): Promise<Response> => {
    const { realFetch, channel, langwatchEndpoint } = this.input;
    const url = urlOf(request);
    const method = (
      init?.method ?? (request instanceof Request ? request.method : "GET")
    ).toUpperCase();
    const route = routeJudgeTraceRequest({ url, method, langwatchEndpoint });
    if (route.kind === "untouched") return realFetch(request, init);
    if (route.kind === "langwatch") {
      return realFetch(
        request instanceof Request ? new Request(route.url, request) : route.url,
        init,
      );
    }
    if (route.kind === "not-found") return new Response(null, { status: 404 });
    const signal = init?.signal ?? (request instanceof Request ? request.signal : undefined);
    // An abort listener added to an already-aborted signal never fires, so reject up front.
    signal?.throwIfAborted();
    const outcome = await channel.read({ traceId: route.traceId, signal });
    return new Response(JSON.stringify({ spans: outcome.spans ?? [] }), {
      status: outcome.status,
      headers: { "content-type": "application/json" },
    });
  };

  /**
   * Pins the run's trace before any agent is first called, while none of its spans has ended and
   * been exported yet, so the worker sees a trace id nobody has written under.
   */
  pinBeforeFirstCall(agents: readonly ScenarioRunner.AgentAdapter[]): void {
    let pinning: Promise<void> | undefined;
    for (const agent of agents) {
      const call = agent.call.bind(agent);
      agent.call = async (input) => {
        pinning ??= this.pinActiveTrace();
        await pinning;
        return call(input);
      };
    }
  }

  /** A refused pin leaves the judge without the trace, as before; the run itself carries on. */
  private async pinActiveTrace(): Promise<void> {
    const { channel, logger, activeTraceId } = this.input;
    const traceId = activeTraceId();
    if (!traceId) {
      logger.warn("no active trace at the first agent call; the judge reads no trace");
      return;
    }
    const outcome = await channel.pin(traceId);
    if (!outcome.ok) {
      logger.warn(
        { reason: outcome.error, error: outcome.cause },
        "the worker refused the run's trace pin",
      );
    }
  }
}

function urlOf(request: FetchRequest): string {
  if (typeof request === "string") return request;
  return request instanceof URL ? request.href : request.url;
}
