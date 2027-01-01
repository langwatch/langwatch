/**
 * @vitest-environment node
 * While a table of the shared servers has the most unfinished retention updates allowed, a raise or
 * an apply waits on the queue and nothing is rewritten.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import { createTenantId, EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { describe, expect, it, vi } from "vitest";

import {
  createDataRetentionTestApp,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { MemoryRetentionRewriteLeaseRepository } from "../../repositories/memory/memory.retention-rewrite-lease.repository.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { MAX_UNFINISHED_REWRITES_PER_TABLE } from "../../services/stored-retention-pace.service.ts";
import { RETENTION_EXTENSION_AGGREGATE_TYPE } from "../retention-extension.events.ts";

const { projectId } = retentionTestGraph;
const organizationId = retentionTestGraph.organizationId ?? "";
const caller = { userId: "user-1" };

/** The app over memory stores, with `unfinished` other projects' updates on the shared servers. */
async function harness({ unfinished }: { unfinished: number }) {
  const retroactive = MemoryRetroactiveRetentionRepository.create();
  for (let at = 0; at < unfinished; at += 1) {
    await retroactive.raiseRetention({
      projectId: `other-${at}`,
      category: "traces",
      newRetentionDays: 91,
    });
  }
  retroactive.raises.length = 0;
  const rewriteLease = MemoryRetentionRewriteLeaseRepository.create();
  const app = createDataRetentionTestApp({
    repositories: {
      ...MemoryDataRetentionRepositories.create(),
      retroactive,
      rewriteLease,
      directory: MemoryRetentionDirectory.create(),
      projectScopes: createDataRetentionTestProjectScopes(),
    },
  });
  const eventStore = EventStoreMemory.createForTesting();
  const eventing = new EventSourcing({
    eventStore,
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const extension = eventing.register(app.retentionExtensionPipeline());
  app.connectRetentionExtensionCommands(extension.commands);
  const sendTraces = (mode: "raise" | "apply"): Promise<unknown> =>
    extension.commands.applyRetentionExtension
      .send({
        tenantId: projectId,
        organizationId,
        projectId,
        extensionId: `extension-${mode}`,
        category: "traces",
        mode,
        occurredAt: 1_790_000_000_000,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
  const recorded = () =>
    eventStore.getEvents({
      aggregateId: projectId,
      context: { tenantId: createTenantId(projectId) },
      aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
    });
  return {
    app,
    commands: extension.commands,
    eventing,
    recorded,
    retroactive,
    rewriteLease,
    sendTraces,
  };
}

const paced = { name: "StoredRetentionRewritePacedError", retryable: true, waiting: true };

describe("given a table of the shared servers has the most unfinished updates allowed", () => {
  const unfinished = MAX_UNFINISHED_REWRITES_PER_TABLE;

  describe("when the command to raise or apply a project's traces runs", () => {
    /** @scenario "A change waits while a table has the most unfinished updates allowed" */
    it.each(["raise", "apply"] as const)("makes the %s wait and rewrites nothing", async (mode) => {
      const { eventing, recorded, retroactive, sendTraces } = await harness({ unfinished });
      try {
        const refusal = await sendTraces(mode);

        expect(refusal).toMatchObject(paced);
        expect(Reflect.get(Object(refusal), "retryAfterMs")).toBeGreaterThanOrEqual(30_000);
        expect(Reflect.get(Object(refusal), "retryAfterMs")).toBeLessThanOrEqual(60_000);
        expect(retroactive.raises).toHaveLength(0);
        expect(retroactive.applies).toHaveLength(0);
        expect(await recorded()).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });

  describe("when the project is on its organization's own server", () => {
    /** @scenario "A project on its organization's own ClickHouse server is not slowed by others" */
    it.each(["raise", "apply"] as const)("runs the %s at once", async (mode) => {
      const { eventing, retroactive, sendTraces } = await harness({ unfinished });
      retroactive.privateProjects.set(projectId, organizationId);
      try {
        expect(await sendTraces(mode)).toBeUndefined();
        expect(retroactive.raises).toHaveLength(mode === "raise" ? 1 : 0);
        expect(retroactive.applies).toHaveLength(mode === "apply" ? 1 : 0);
      } finally {
        await eventing.close();
      }
    });
  });

  describe("when a member applies one project's period to its existing data", () => {
    /** @scenario "Applying one project's period directly is recorded when there is no room" */
    it("records the ask for that project and category, and rewrites nothing", async () => {
      const { app, commands, eventing, retroactive } = await harness({ unfinished });
      const requested = vi.spyOn(commands.requestStoredRetentionApply, "send");
      try {
        const answer = await app.applyRetentionToExistingData({
          projectId,
          category: "traces",
          ...caller,
        });

        expect(answer).toEqual({ tables: [], appliedRetentionDays: 49 });
        expect(requested).toHaveBeenCalledWith(
          expect.objectContaining({
            organizationId,
            scope: { scopeType: "PROJECT", scopeId: projectId },
            categories: ["traces"],
          }),
        );
        expect(retroactive.applies).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });
});

describe("given the unfinished updates cannot be counted", () => {
  describe("when the command to raise a project's traces runs", () => {
    /** @scenario "A change waits when the unfinished updates cannot be counted" */
    it("waits and rewrites nothing", async () => {
      const { eventing, retroactive, sendTraces } = await harness({ unfinished: 0 });
      retroactive.countFailure = new Error("the server is away");
      try {
        expect(await sendTraces("raise")).toMatchObject(paced);
        expect(retroactive.raises).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });
});

describe("given another project's change is being started", () => {
  describe("when the command to raise a project's traces runs", () => {
    /** @scenario "A change asks again within seconds while another is only being started" */
    it("waits three to six seconds and rewrites nothing", async () => {
      const { eventing, retroactive, rewriteLease, sendTraces } = await harness({ unfinished: 0 });
      await rewriteLease.acquire({ holder: "another", ttlMs: 60_000 });
      try {
        const refusal = await sendTraces("raise");

        expect(refusal).toMatchObject(paced);
        expect(Reflect.get(Object(refusal), "retryAfterMs")).toBeGreaterThanOrEqual(3_000);
        expect(Reflect.get(Object(refusal), "retryAfterMs")).toBeLessThanOrEqual(6_000);
        expect(retroactive.raises).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });
});

describe("given room for one more update", () => {
  describe("when the command to raise a project's traces runs", () => {
    it("raises them at once", async () => {
      const { eventing, retroactive, sendTraces } = await harness({
        unfinished: MAX_UNFINISHED_REWRITES_PER_TABLE - 1,
      });
      try {
        expect(await sendTraces("raise")).toBeUndefined();
        expect(retroactive.raises).toHaveLength(1);
      } finally {
        await eventing.close();
      }
    });
  });
});
