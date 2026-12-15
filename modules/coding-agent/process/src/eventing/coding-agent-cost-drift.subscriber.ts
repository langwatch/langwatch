import {
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
  logFactsContributedEventSchema,
  spanFactsContributedEventSchema,
  type CodingAgentProcessingEvent,
} from "@langwatch/coding-agent-contract";
import type { EventSubscriberDefinition } from "@langwatch/eventing";
import type { TraceApi } from "@langwatch/trace-contract";

import type { CodingAgentCostMetrics } from "../services/coding-agent-cost-metrics.service.ts";
import type { CodingAgentCostEstimator } from "../services/model-catalog-cost-estimator.service.ts";
import { CodingAgentSessionLogProjection } from "./coding-agent-session-log.projection.ts";
import { CodingAgentSessionSpanProjection } from "./coding-agent-session-span.projection.ts";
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
      deduplication: {
        makeId: (event) => `coding-agent-cost-drift:${event.id}`,
        ttlMs: 60_000,
      },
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
          eventId: parsed.id,
          ...labels(data.agent, data.facts),
          valueUsd: next.costUsd,
        });
        // A span-fed agent that costs itself (pi) reports on the same span; zero records nothing.
        input.metrics.recordReported({
          eventId: parsed.id,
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
        eventId: parsed.id,
        ...labels(data.agent, data.facts),
        valueUsd: next.agentReportedCostUsd,
      });
    },
  };
}
