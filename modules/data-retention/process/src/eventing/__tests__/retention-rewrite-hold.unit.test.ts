/**
 * @vitest-environment node
 * While an operator holds the rewrites of stored data, a raise or an apply waits: nothing is
 * rewritten, nothing is recorded as applied, and the settings page keeps saying so.
 * @see modules/data-retention/specs/retention-rewrite-hold.feature
 */
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { FeatureFlagState } from "@langwatch/feature-flag-contract";
import { describe, expect, it, vi } from "vitest";

import {
  createDataRetentionTestApp,
  createDataRetentionTestFlags,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";

const { projectId } = retentionTestGraph;
const organizationId = retentionTestGraph.organizationId ?? "";
const organization = { scopeType: "ORGANIZATION" as const, scopeId: organizationId };
const caller = { userId: "user-1" };

function harness(state: FeatureFlagState) {
  const retroactive = MemoryRetroactiveRetentionRepository.create();
  const app = createDataRetentionTestApp({
    repositories: {
      ...MemoryDataRetentionRepositories.create(),
      retroactive,
      directory: MemoryRetentionDirectory.create(),
      projectScopes: createDataRetentionTestProjectScopes(),
    },
    dependencies: { featureFlags: createDataRetentionTestFlags({ state }) },
  });
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
  });
  const extension = eventing.register(
    app.retentionExtensionPipeline({ applyRetryDelayMs: () => 10 }),
  );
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
  return { app, commands: extension.commands, eventing, retroactive, sendTraces };
}

describe("given stored retention rewrites are held", () => {
  describe("when the command to raise or apply a project's traces runs", () => {
    /** @scenario "A raise or an apply waits while rewrites are held" */
    it.each(["raise", "apply"] as const)(
      "makes the %s wait five to ten minutes and rewrites nothing",
      async (mode) => {
        const { eventing, retroactive, sendTraces } = harness("on");
        try {
          const refusal = await sendTraces(mode);

          expect(refusal).toMatchObject({
            name: "StoredRetentionRewriteHeldError",
            retryable: true,
            waiting: true,
          });
          expect(Reflect.get(Object(refusal), "retryAfterMs")).toBeGreaterThanOrEqual(300_000);
          expect(Reflect.get(Object(refusal), "retryAfterMs")).toBeLessThanOrEqual(600_000);
          expect(retroactive.raises).toHaveLength(0);
          expect(retroactive.applies).toHaveLength(0);
        } finally {
          await eventing.close();
        }
      },
    );
  });

  describe("when an admin applies the organization's period to stored data", () => {
    /** @scenario "A held change shows as not applied to stored data" */
    it("accepts the ask and keeps the scope as not applied", async () => {
      const { app, commands, eventing, retroactive } = harness("on");
      const sent = vi.spyOn(commands.applyRetentionExtension, "send");
      try {
        await app.changeScopeRetention({
          organizationId,
          scope: organization,
          category: "traces",
          retentionDays: 91,
          ...caller,
        });
        await app.applyScopeRetentionToStoredData({
          organizationId,
          scope: organization,
          ...caller,
        });

        await vi.waitFor(() => expect(sent.mock.calls.length).toBeGreaterThan(0), {
          timeout: 10_000,
        });
        const { storedApply } = await app.getPolicySnapshot({ projectId, ...caller });
        expect(storedApply).toEqual([
          expect.objectContaining({ ...organization, status: "pending" }),
        ]);
        expect(retroactive.raises).toHaveLength(0);
        expect(retroactive.applies).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });

  describe("when a member applies one project's period to its existing data", () => {
    /** @scenario "Applying one project's period directly is recorded while rewrites are held" */
    it("records the ask for that project and category, and rewrites nothing", async () => {
      const { app, commands, eventing, retroactive } = harness("on");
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

describe("given stored retention rewrites are held and the project is on its own server", () => {
  describe("when the command to raise or apply the project's traces runs", () => {
    /** @scenario "A project on its organization's own ClickHouse server is not held" */
    it.each(["raise", "apply"] as const)("runs the %s at once", async (mode) => {
      const { eventing, retroactive, sendTraces } = harness("on");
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
});

describe("given stored retention rewrites are held and the project's server is unknown", () => {
  describe("when the command to raise the project's traces runs", () => {
    /** @scenario "A project whose ClickHouse server cannot be resolved is retried" */
    it("fails for the queue to retry and rewrites nothing", async () => {
      const { eventing, retroactive, sendTraces } = harness("on");
      retroactive.refuseTargetFor.add(projectId);
      try {
        const failure = await sendTraces("raise");

        expect(failure).toBeInstanceOf(Error);
        expect(failure).not.toMatchObject({ retryable: false });
        expect(retroactive.raises).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });
});

describe("given the hold switch cannot be read", () => {
  describe("when the command to raise a project's traces runs", () => {
    /** @scenario "A switch that cannot be read holds the rewrites" */
    it("waits and rewrites nothing", async () => {
      const { eventing, retroactive, sendTraces } = harness("unreadable");
      try {
        expect(await sendTraces("raise")).toMatchObject({ waiting: true });
        expect(retroactive.raises).toHaveLength(0);
      } finally {
        await eventing.close();
      }
    });
  });
});
