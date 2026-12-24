/** @see specs/ai-gateway/governance/ingestion-sources.feature */
import { INGESTION_PULL_EVENT_TYPES } from "@langwatch/enterprise-governance-contract";
import {
  buildIntentHandlers,
  buildProcessDefinition,
  InMemoryProcessStore,
  OutboxDispatcherService,
  ProcessManagerService,
  type ProcessEventEnvelope,
} from "@langwatch/eventing";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { IngestionPullService } from "../../features/ingestion-pull/services/ingestion-pull.service.ts";
import { INGESTION_PULL_PROCESS_NAME } from "../ingestion-pull.process.ts";
import { CADENCE_MS, ingestionPullManager, NoMetrics } from "./ingestion-pull.fixtures.ts";

const CONFIGURED_AT = 1_000;
const FIRST_SLOT = CONFIGURED_AT + CADENCE_MS;

/** One armed source on the mounted process, its outcomes delivered back as their events. */
async function armedSource({ stands }: { stands: () => boolean }) {
  let now = CONFIGURED_AT;
  const pulls: string[] = [];
  const outcomes: { eventType: string; payload: Record<string, unknown> }[] = [];
  const record =
    (eventType: string) =>
    async ({
      tenantId: _tenantId,
      occurredAt: _occurredAt,
      ...payload
    }: {
      tenantId: string;
      occurredAt: number;
    }) => {
      outcomes.push({ eventType, payload });
    };
  const { config } = ingestionPullManager({
    execution: IngestionPullService.create({
      projects: createApiFixture<ProjectApi>({ mayRunScheduledWork: async () => stands() }),
      runPort: {
        run: async ({ cursor }) => {
          pulls.push(String(cursor));
          return { nextCursor: "cursor-2", eventCount: 1 };
        },
      },
      outcomePort: {
        completed: record(INGESTION_PULL_EVENT_TYPES.RUN_COMPLETED),
        failed: record(INGESTION_PULL_EVENT_TYPES.RUN_FAILED),
        skipped: record(INGESTION_PULL_EVENT_TYPES.RUN_SKIPPED),
      },
      metrics: new NoMetrics(),
      options: { clock: () => now, logger: createTestLogger().logger },
    }),
  });
  const store = InMemoryProcessStore.createForTesting();
  const manager = new ProcessManagerService({ definition: buildProcessDefinition(config), store });
  const dispatcher = new OutboxDispatcherService({
    store,
    handlers: buildIntentHandlers(config),
    processNames: [INGESTION_PULL_PROCESS_NAME],
  });
  const deliver = async ({ eventType, payload }: { eventType: string; payload: object }) =>
    manager.handleEvent({
      envelope: {
        eventId: `${eventType}:${now}`,
        eventType,
        occurredAt: now,
        tenantId: "project-1",
        projectId: "project-1",
        processKey: "source-1",
        payload: payload as ProcessEventEnvelope["payload"],
      },
      now,
    });

  await deliver({
    eventType: INGESTION_PULL_EVENT_TYPES.CONFIGURED,
    payload: { sourceId: "source-1", cron: "*/15 * * * *", configVersion: "1", cursor: "cursor-1" },
  });

  /** Fires the source's next wake, runs what it sent and delivers what the run recorded. */
  const passASlot = async () => {
    const [wake] = await store.findDueWakes({ now: Number.MAX_SAFE_INTEGER, limit: 10 });
    now = wake!.wakeAt;
    await manager.handleWake({ wake: wake!, now });
    await dispatcher.runOnce({ now });
    const recorded = outcomes.splice(0);
    for (const outcome of recorded) await deliver(outcome);
    return { at: now, recorded: recorded.map((outcome) => outcome.eventType) };
  };
  return { passASlot, pulls };
}

describe("given an armed source whose run was skipped while its organization was suspended", () => {
  describe("when the suspension is lifted before the next slot", () => {
    /** @scenario "A suspended organization's connection pulls again at its first slot after a lift" */
    it("pulls at the next slot, with no failed run for the skipped one", async () => {
      let stands = false;
      const { passASlot, pulls } = await armedSource({ stands: () => stands });

      await expect(passASlot()).resolves.toEqual({
        at: FIRST_SLOT,
        recorded: [INGESTION_PULL_EVENT_TYPES.RUN_SKIPPED],
      });
      expect(pulls).toEqual([]);

      stands = true;
      await expect(passASlot()).resolves.toEqual({
        at: FIRST_SLOT + CADENCE_MS,
        recorded: [INGESTION_PULL_EVENT_TYPES.RUN_COMPLETED],
      });
      expect(pulls).toEqual(["cursor-1"]);
    });
  });

  describe("when the suspension outlasts the time a run is allowed", () => {
    /** @scenario "A suspended organization's connections pull nothing" */
    it("skips every slot and never records one as abandoned", async () => {
      const { passASlot, pulls } = await armedSource({ stands: () => false });

      for (let slot = 0; slot < 4; slot += 1) {
        const { recorded } = await passASlot();
        expect(recorded).toEqual([INGESTION_PULL_EVENT_TYPES.RUN_SKIPPED]);
      }
      expect(pulls).toEqual([]);
    });
  });
});
