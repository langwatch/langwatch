/**
 * The long-context repricing refold over the session fold: the real catalogue estimator, the
 * session store, and the Redis fold cache in front of it, the way the replay step drives them.
 * @see modules/coding-agent/specs/coding-agent-long-context-cost-replay.feature
 */
import {
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
  type SpanFactsContributedEvent,
} from "@langwatch/coding-agent-contract";
import {
  createTenantId,
  durableFoldStoreOf,
  type ProjectionStoreContext,
} from "@langwatch/eventing";
import { llmModels } from "@langwatch/model-provider-contract";
import { memoryRedisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it } from "vitest";

import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import { MemoryCodingAgentRepositories } from "../../repositories/memory/memory.coding-agent.repositories.ts";
import { RedisCodingAgentSessionFoldCacheRepository } from "../../repositories/redis/redis.coding-agent-session-fold-cache.repository.ts";
import { CodingAgentProjectionPersistenceService } from "../../services/coding-agent-projection-persistence.service.ts";
import { EventingCodingAgentSessionStoreService } from "../../services/coding-agent-session-store.service.ts";
import { ModelCatalogCostEstimatorService } from "../../services/model-catalog-cost-estimator.service.ts";
import {
  CodingAgentSessionFoldProjection,
  type CodingAgentSessionState,
} from "../coding-agent-session.projection.ts";

const SESSION_ID = "5d1e7c2a-0b3f-4a8e-9c61-long-context";
const TENANT = "tenant-1";
const context: ProjectionStoreContext = {
  aggregateId: SESSION_ID,
  tenantId: createTenantId(TENANT),
};
const replayContext: ProjectionStoreContext = { ...context, isReplay: true };

const HAIKU = llmModels.models["anthropic/claude-haiku-5-5"]!.pricing;
const LONG = HAIKU.tiers![0]!;
/** 2,000 in, 1,000 out, 140,000 cache reads and 8,000 hour-long writes at long-context rates. */
const LONG_CONTEXT_COST_USD =
  2_000 * LONG.inputCostPerToken! +
  1_000 * LONG.outputCostPerToken! +
  140_000 * LONG.inputCacheReadPerToken! +
  8_000 * LONG.inputCacheWrite1hPerToken!;
/** What the flat base rates stored for the same call before tiers existed. */
const FLAT_RATE_COST_USD = 0.0037;
/** 1,000 in and 100 out: a short call stays at the base rates. */
const SHORT_CALL_COST_USD = 1_000 * HAIKU.inputCostPerToken + 100 * HAIKU.outputCostPerToken;

function haikuCall({
  spanId,
  startMs,
  facts,
}: {
  spanId: string;
  startMs: number;
  facts: Record<string, string | number>;
}): SpanFactsContributedEvent {
  return {
    id: `evt-${spanId}`,
    aggregateId: SESSION_ID,
    aggregateType: "coding_agent_session",
    createdAt: startMs,
    occurredAt: startMs,
    version: "2025-01-01",
    tenantId: createTenantId(TENANT),
    type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
    data: {
      tenantId: TENANT,
      sessionId: SESSION_ID,
      sessionKeySource: "provider",
      agent: "claude_code",
      occurredAt: startMs,
      traceId: "c1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6",
      spanId,
      name: "claude_code.llm_request",
      startTimeUnixMs: startMs,
      endTimeUnixMs: startMs + 1_000,
      statusCode: 0,
      facts: { model: "claude-haiku-5-5", ...facts },
      scopeName: "com.anthropic.claude_code.tracing",
    },
  };
}

const longPromptCall = haikuCall({
  spanId: "llm-long",
  startMs: 1_000,
  facts: {
    input_tokens: 2_000,
    output_tokens: 1_000,
    cache_read_tokens: 140_000,
    cache_creation_tokens: 8_000,
    "llm_request.context": "interaction",
  },
});

const shortCall = haikuCall({
  spanId: "llm-short",
  startMs: 5_000,
  facts: { input_tokens: 1_000, output_tokens: 100 },
});

/** The session fold over the committed catalogue, writing through the Redis fold cache. */
function sessionLane() {
  const redis = memoryRedisDouble();
  const persistence = CodingAgentProjectionPersistenceService.create(
    MemoryCodingAgentRepositories.create(),
  );
  const store = RedisCodingAgentSessionFoldCacheRepository.create({
    redis,
    ttlSeconds: 300,
  }).cached<CodingAgentSessionState>(
    EventingCodingAgentSessionStoreService.create({
      persistence,
      defaultRetentionDays: () => 30,
    }),
  );
  const projection = CodingAgentSessionFoldProjection.create({
    store,
    traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
  return { projection, store, persistence };
}

/** A replay's fold: every event of the session from init, never a loaded row. */
function refold({
  projection,
  events,
}: {
  projection: CodingAgentSessionFoldProjection;
  events: SpanFactsContributedEvent[];
}): CodingAgentSessionState {
  return events.reduce((state, event) => projection.apply(state, event), projection.init());
}

async function storedCost(
  persistence: CodingAgentProjectionPersistenceService,
): Promise<number | undefined> {
  const found = await persistence.loadSessionWithApplied({
    tenantId: TENANT,
    sessionId: SESSION_ID,
  });
  return found.kind === "hit" ? found.row.costUsd : undefined;
}

describe("the long-context repricing refold of a coding agent session", () => {
  describe("given a Claude Haiku 5.5 call that read 150,000 prompt tokens", () => {
    /** @scenario "The refold corrects a stored session's cost" */
    it("stores the long-context cost over the flat-rate one", async () => {
      const { projection, store, persistence } = sessionLane();
      const flat = {
        ...refold({ projection, events: [longPromptCall] }),
        costUsd: FLAT_RATE_COST_USD,
      };
      await store.store(flat, context);

      await durableFoldStoreOf(store).store(
        refold({ projection, events: [longPromptCall] }),
        replayContext,
      );

      expect(await storedCost(persistence)).toBeCloseTo(LONG_CONTEXT_COST_USD, 8);
    });

    /** @scenario "Running the refold twice leaves the same cost" */
    it("stores the same cost when the refold runs again", async () => {
      const { projection, store, persistence } = sessionLane();
      const replayTier = durableFoldStoreOf(store);

      await replayTier.store(refold({ projection, events: [longPromptCall] }), replayContext);
      const first = await storedCost(persistence);
      await replayTier.store(refold({ projection, events: [longPromptCall] }), replayContext);

      expect(first).toBeCloseTo(LONG_CONTEXT_COST_USD, 8);
      expect(await storedCost(persistence)).toBe(first);
    });
  });

  describe("given the flat-rate session is held in the fold cache", () => {
    /** @scenario "A live event after a replay folds onto the corrected cost, not a stale cached one" */
    it("folds the next live event onto the corrected cost", async () => {
      const { projection, store, persistence } = sessionLane();
      const flat = {
        ...refold({ projection, events: [longPromptCall] }),
        costUsd: FLAT_RATE_COST_USD,
      };
      await store.store(flat, context);

      await durableFoldStoreOf(store).store(
        refold({ projection, events: [longPromptCall] }),
        replayContext,
      );
      const read = await store.get(SESSION_ID, context);
      const live = projection.apply(
        read.kind === "folded" ? read.state : projection.init(),
        shortCall,
      );
      await store.store(live, context);

      expect(live.costUsd).toBeCloseTo(LONG_CONTEXT_COST_USD + SHORT_CALL_COST_USD, 8);
      expect(await storedCost(persistence)).toBeCloseTo(
        LONG_CONTEXT_COST_USD + SHORT_CALL_COST_USD,
        8,
      );
    });
  });

  describe("given a replay refolded the session from its calls", () => {
    /** @scenario "A call redelivered after the refold is not counted twice" */
    it("stores the replayed calls as applied, so the redelivered call is dropped", async () => {
      const { projection, store, persistence } = sessionLane();

      await durableFoldStoreOf(store).store(refold({ projection, events: [longPromptCall] }), {
        ...replayContext,
        appliedEventIds: [longPromptCall.id],
      });

      const found = await persistence.loadSessionWithApplied({
        tenantId: TENANT,
        sessionId: SESSION_ID,
      });
      expect(found.kind === "hit" ? found.appliedEventIds : []).toEqual([longPromptCall.id]);
      const read = await store.getWithApplied?.(SESSION_ID, { ...context, deliveryAttempt: 2 });
      expect(read?.appliedEventIds).toEqual([longPromptCall.id]);
    });
  });
});
