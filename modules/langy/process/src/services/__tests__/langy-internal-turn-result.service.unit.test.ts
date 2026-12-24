/**
 * A turn result is counted by who sent the turn, read from the key the turn was admitted under.
 * @see specs/langy/langy-internal-control-plane.feature
 */
import { generate } from "@langwatch/ksuid";
import { LANGY_HEALTH_CHECK_KEY_RESOURCE } from "@langwatch/langy-contract";
import {
  createRecordingMeterProvider,
  type RecordingMeterProvider,
} from "@langwatch/observability/metrics/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { langyTurnDeps } from "../../__tests__/support/langy-turn-deps.ts";
import { LangyTurnService } from "../../features/turn/services/langy-turn.service.ts";
import type { LangyTurnAdmissionRepository } from "../../repositories/langy-turn-admission.repository.ts";
import { LangyMemoryStore } from "../../repositories/memory/langy-memory.store.ts";
import { MemoryLangyTurnAdmissionRepository } from "../../repositories/memory/memory.langy-turn-admission.repository.ts";
import { LangyInternalService } from "../langy-internal.service.ts";
import { LangyRestMetricsOtelService } from "../langy-rest-metrics-otel.service.ts";
import type { LangyService } from "../langy.service.ts";

const projectId = "project_1";
const userId = "user_1";

let meter: RecordingMeterProvider;

beforeEach(() => {
  meter = createRecordingMeterProvider();
  meter.install();
});

afterEach(() => {
  meter.uninstall();
});

async function admittedTurn(input: {
  admission: MemoryLangyTurnAdmissionRepository;
  idempotencyKey: string;
  conversationId: string;
  turnId: string;
}) {
  const turn = { projectId, userId, ...input };
  const claim = await input.admission.claim(turn);
  if (claim.kind !== "claimed") throw new Error(`expected a claim, got ${claim.kind}`);
  await input.admission.commit({ ...turn, claimToken: claim.claimToken });
  return { projectId, conversationId: input.conversationId, turnId: input.turnId };
}

/** The real turn service reads the source; `ingested` records each result it was handed. */
function internalOver(admission: LangyTurnAdmissionRepository) {
  const turns = LangyTurnService.create({ ...langyTurnDeps(), admission });
  const ingested: string[] = [];
  const internal = LangyInternalService.create(
    createApiFixture<LangyService>({
      turnExists: async () => true,
      ingestAgentTurnResult: async (input) => {
        ingested.push(input.turnId);
      },
      getTurnSource: (input) => turns.getTurnSource(input),
    }),
    LangyRestMetricsOtelService.create(),
  );
  return { internal, ingested };
}

describe("LangyInternalService.ingestTurnResult", () => {
  describe("given the health canary sent the turn under its own key", () => {
    /** @scenario "A health check's turn result counts under the health source" */
    it("counts the result with source health", async () => {
      const admission = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
      const turn = await admittedTurn({
        admission,
        idempotencyKey: generate(LANGY_HEALTH_CHECK_KEY_RESOURCE).toString(),
        conversationId: "conversation_health",
        turnId: "turn_health",
      });

      const { internal, ingested } = internalOver(admission);
      await internal.ingestTurnResult({ ...turn, status: "completed" });

      expect(ingested).toEqual([turn.turnId]);
      expect(
        meter.valueOf("langwatch_langy_turn_results_total", {
          outcome: "completed",
          source: "health",
        }),
      ).toBe(1);
      expect(meter.valueOf("langwatch_langy_turn_results_total", { source: "person" })).toBe(0);
    });
  });

  describe("given a person sent the turn", () => {
    /** @scenario "A person's turn result counts under the person source" */
    it("counts the result with source person", async () => {
      const admission = MemoryLangyTurnAdmissionRepository.create(LangyMemoryStore.create());
      const turn = await admittedTurn({
        admission,
        idempotencyKey: "request_person",
        conversationId: "conversation_person",
        turnId: "turn_person",
      });

      const { internal, ingested } = internalOver(admission);
      await internal.ingestTurnResult({ ...turn, status: "failed" });

      expect(ingested).toEqual([turn.turnId]);
      expect(
        meter.valueOf("langwatch_langy_turn_results_total", {
          outcome: "failed",
          source: "person",
        }),
      ).toBe(1);
      expect(meter.valueOf("langwatch_langy_turn_results_total", { source: "health" })).toBe(0);
    });
  });

  describe("given the turn's source cannot be read", () => {
    /** @scenario "A turn result whose source cannot be read is not ingested, so the agent retries" */
    it("fails the call without ingesting or counting the result", async () => {
      const admission = createApiFixture<LangyTurnAdmissionRepository>({
        findRequestKeys: async () => {
          throw new Error("database unavailable");
        },
      });
      const { internal, ingested } = internalOver(admission);

      await expect(
        internal.ingestTurnResult({
          projectId,
          conversationId: "conversation_unread",
          turnId: "turn_unread",
          status: "completed",
        }),
      ).rejects.toThrow("database unavailable");

      expect(ingested).toEqual([]);
      expect(meter.valueOf("langwatch_langy_turn_results_total")).toBe(0);
    });
  });
});
