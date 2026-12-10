import {
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
  logFactsContributedEventSchema,
  normalizeEventName,
  spanFactsContributedEventSchema,
  type CodingAgentProcessingEvent,
} from "@langwatch/coding-agent-contract";
import type { EventSubscriberDefinition } from "@langwatch/eventing";
import type { TraceApi } from "@langwatch/trace-contract";

import type { CodingAgentCostMetrics } from "../services/coding-agent-cost-metrics.service.ts";
import type { CodingAgentCostEstimator } from "../services/model-catalog-cost-estimator.service.ts";
import { CodingAgentSessionLogProjection } from "./coding-agent-session-log.projection.ts";
import {
  CodingAgentSessionSpanProjection,
  isFoldedModelCall,
} from "./coding-agent-session-span.projection.ts";
import { CodingAgentSessionStateProjection } from "./coding-agent-session-state.projection.ts";

/** Claude Code's context-window marker on a request id (`claude-opus-4-8[1m]`); logs omit it. */
const CONTEXT_WINDOW_SUFFIX = /\[\d+m\]$/i;

/**
 * One model, one label on both counters: a span names the request id, which can carry the
 * context-window marker, while the matching api_request log names the served model.
 */
function labels(agent: string, facts: Record<string, unknown>): { agent: string; model: string } {
  const model = facts.model ?? facts["gen_ai.request.model"] ?? facts["gen_ai.response.model"];
  const named = typeof model === "string" ? model.replace(CONTEXT_WINDOW_SUFFIX, "") : "";

  return { agent, model: named.length > 0 ? named : "unknown" };
}

/** The key the session fold dedupes on (tenant:trace:span, tenant:record), shared by re-appends. */
function factKey(event: { id: string; idempotencyKey?: string }): string {
  return event.idempotencyKey ?? event.id;
}

/** Only a record that can carry a cost queues a job, so the day-long dedup keys stay that few. */
export function isCostBearingRecord(event: CodingAgentProcessingEvent): boolean {
  if (event.type === SPAN_FACTS_CONTRIBUTED_EVENT_TYPE) {
    return isFoldedModelCall({ name: event.data.name, agent: event.data.agent });
  }
  if (event.type === LOG_FACTS_CONTRIBUTED_EVENT_TYPE) {
    const name = event.data.facts["event.name"];
    return (
      normalizeEventName(typeof name === "string" ? name : null) === "api_request" &&
      Number(event.data.facts.cost_usd) > 0
    );
  }
  return false;
}

/** Outlives the longest queue retry chain; see specs/trace-processing/coding-agent-cost.feature. */
const FACT_DEDUP_TTL_MS = 24 * 60 * 60 * 1000;

export function createCodingAgentCostDriftSubscriber(input: {
  metrics: CodingAgentCostMetrics;
  modelProviders: CodingAgentCostEstimator;
  traceCanonicalisation: Pick<TraceApi, "classifyClaudeCall">;
}): EventSubscriberDefinition<CodingAgentProcessingEvent> {
  const stateProjection = CodingAgentSessionStateProjection.create();
  const spanProjection = CodingAgentSessionSpanProjection.create({
    stateProjection,
    traceCanonicalisation: input.traceCanonicalisation,
    modelProviders: input.modelProviders,
  });
  const logProjection = CodingAgentSessionLogProjection.create({ stateProjection });

  return {
    name: "codingAgentCostDrift",
    eventTypes: [SPAN_FACTS_CONTRIBUTED_EVENT_TYPE, LOG_FACTS_CONTRIBUTED_EVENT_TYPE],
    options: {
      // Shared Redis staging dedup: a re-send from any process, after dispatch, stages no job.
      deduplication: {
        makeId: (event) => `coding-agent-cost-drift:${factKey(event)}`,
        ttlMs: FACT_DEDUP_TTL_MS,
        extend: false,
        replace: false,
        shouldSurviveDispatch: true,
      },
      enqueue: { filter: isCostBearingRecord },
    },
    handle: async (event) => {
      if (event.type === SPAN_FACTS_CONTRIBUTED_EVENT_TYPE) {
        const parsed = spanFactsContributedEventSchema.parse(event);
        const data = parsed.data;
        const next = spanProjection.applySpanToCodingAgentSession({
          state: stateProjection.createInitCodingAgentSession(),
          span: {
            name: data.name,
            startTimeUnixMs: data.startTimeUnixMs,
            endTimeUnixMs: data.endTimeUnixMs,
            statusCode: data.statusCode,
            attrs: data.facts,
          },
          agent: data.agent,
        });

        input.metrics.recordComputed({
          factKey: factKey(parsed),
          ...labels(data.agent, data.facts),
          valueUsd: next.costUsd,
        });
        // A span-fed agent that costs itself (pi) reports on the same span; zero records nothing.
        input.metrics.recordReported({
          factKey: factKey(parsed),
          ...labels(data.agent, data.facts),
          valueUsd: next.agentReportedCostUsd,
        });
        return;
      }

      const parsed = logFactsContributedEventSchema.parse(event);
      const data = parsed.data;
      const next = logProjection.applyLogToCodingAgentSession({
        state: stateProjection.createInitCodingAgentSession(),
        attributes: data.facts,
        agent: data.agent,
        occurredAtMs: data.timeUnixMs,
      });

      input.metrics.recordReported({
        factKey: factKey(parsed),
        ...labels(data.agent, data.facts),
        valueUsd: next.agentReportedCostUsd,
      });
    },
  };
}
