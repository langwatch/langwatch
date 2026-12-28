import type { Trigger } from "@langwatch/automation-contract";
/**
 * @vitest-environment node
 * The authoring behaviour the tRPC transport used to carry: daily-cap
 * status and what resuming a paused automation writes. Both are the
 * application's now, so REST reaches the same answers.
 * @see specs/automations/runaway-automation-containment.feature
 */
import type { Monitor, MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { SilentLogger } from "../../__tests__/fixtures/graph-activity.fixture.ts";
import { sealWith } from "../../__tests__/fixtures/trigger-secrets.fixture.ts";
import {
  createTestSlackConnections,
  createTestSlackDestinations,
  followUpMonitor,
  monitorGateOver,
  NOTHING_HELD,
} from "../../__tests__/testing.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryCustomGraphRepository } from "../../repositories/memory/memory.custom-graph.repository.ts";
import { AutomationAuthoringService } from "../automation-authoring.service.ts";
import type { AutomationHolds } from "../automation-owner-hold.service.ts";
import { AutomationProviderRegistryService } from "../automation-provider-registry.service.ts";
import { AutomationRulesService } from "../automation-rules.service.ts";
import type { AutomationService } from "../automation.service.ts";
import type { TriggerQueryPlanner } from "../trigger-query.service.ts";

/** The authoring service over exactly the reads and writes a case names. */
function authoring(
  automation: Partial<AutomationService>,
  providers?: AutomationProviderRegistryService,
  monitors: Monitor[] = [],
  holds: Pick<AutomationHolds, "findHeld"> = NOTHING_HELD,
) {
  const service = createApiFixture<AutomationService>(automation);
  const rules = AutomationRulesService.create({
    automation: service,
    projects: createApiFixture<ProjectApi>({
      findSummaryById: async () => ({ name: "Test", slug: "test" }),
    }),
  });

  return AutomationAuthoringService.create({
    holds,
    monitorGate: monitorGateOver(monitors),
    automation: service,
    rules,
    monitors: createApiFixture<MonitorApi>({ getAllByIds: async () => [] }),
    providers: providers ?? {
      actionParamsSchemaFor: () => ({ safeParse: (data: unknown) => ({ success: true, data }) }),
      persistActionParamsFor: async (_action, args) => args.incoming,
      redactActionParamsFor: (_action, params) => params,
      decryptWebhookHeaders: () => ({}),
      decryptWebhookSigningSecrets: () => [],
    },
    slackChannels: { list: async () => ({ channels: [], error: null, gaps: [] }) },
    slackDestinations: createTestSlackDestinations(),
    slackConnections: createTestSlackConnections(),
    traceFilters: { assertCompiles: () => undefined },
    limits: { count: async () => ({ allowed: true, resetAt: 0 }) },
    filterValidation: { assertWritable: async () => undefined },
    logger: new SilentLogger(),
    queries: createApiFixture<TriggerQueryPlanner>({}),
  });
}

describe("given the daily persist ceiling", () => {
  describe("when a project has more automations than one request used to carry", () => {
    /** @scenario "Every automation on the list reports what it skipped" */
    it("still reports the later automation's skipped count", async () => {
      const ids = Array.from({ length: 60 }, (_, index) => `trigger-${index}`);
      const service = authoring({
        resolvePersistDailyCap: async () => 100,
        getAllForProject: async () => ids.map((id) => ({ id })) as never,
        readPersistCapCounts: async ({ triggerIds }) =>
          Object.fromEntries(
            triggerIds.map((id) => [id, { count: 0, skipped: id === "trigger-59" ? 12 : 0 }]),
          ),
      });

      const result = await service.readDailyCapStatus({ projectId: "project-1" });

      expect(Object.keys(result.counts)).toHaveLength(60);
      expect(result.counts["trigger-59"]).toMatchObject({ skipped: 12 });
    });
  });

  describe("when a trigger skipped matches today", () => {
    /** @scenario "The automations list shows what was skipped today" */
    it("shows how many matches the trigger skipped today", async () => {
      const service = authoring({
        resolvePersistDailyCap: async () => 100,
        getAllForProject: async () => [{ id: "trigger-1" }] as never,
        readPersistCapCounts: async () => ({ "trigger-1": { count: 4, skipped: 4 } }),
      });

      const result = await service.readDailyCapStatus({ projectId: "project-1" });

      expect(result.counts["trigger-1"]).toMatchObject({ skipped: 4 });
    });
  });
});

describe("given an alert on a graph whose board its author set to Only me", () => {
  describe("when the automations list is read", () => {
    /** @scenario "AC187 Scope: an alert or a scheduled report reads nothing from an Only me board" */
    it("lists the alert without the graph's name, and names a graph the project shares", async () => {
      const store = MemoryAutomationStore.create();
      const graph = (id: string, name: string, dashboardId: string) =>
        store.customGraphs.push({
          id,
          projectId: "project-1",
          name,
          graph: {},
          filters: {},
          dashboardId,
        });
      graph("graph-only-me", "Secret revenue", "board-only-me");
      graph("graph-project", "Traces per hour", "board-project");
      store.privateDashboardIds.add("board-only-me");
      const graphs = MemoryCustomGraphRepository.create(store);
      const alertOn = (customGraphId: string): Trigger => ({
        ...resumedTrigger(),
        id: `alert-on-${customGraphId}`,
        triggerKind: "ALERT",
        customGraphId,
      });
      const service = authoring({
        getAllForProject: async () => [alertOn("graph-only-me"), alertOn("graph-project")],
        getCustomGraphNamesByIds: (input) => graphs.findAllNamesByIds(input),
      });

      const rows = await service.listRows({ projectId: "project-1" });

      expect(rows.map((row) => row.customGraph)).toEqual([
        null,
        { id: "graph-project", name: "Traces per hour" },
      ]);
    });
  });
});

describe("given a trigger paused for runaway volume", () => {
  describe("when the customer re-enables it", () => {
    /** @scenario "Resuming a paused automation clears the pause reason" */
    it("clears the pause reason and pause time in the same write", async () => {
      const update = vi.fn().mockResolvedValue(resumedTrigger());
      const service = authoring({
        findById: async () => resumedTrigger(),
        update,
      });

      const checked = { query: "SELECT TraceId FROM traces WHERE TotalCost > 1" };
      await service.setActive(
        { projectId: "project-1", triggerId: "trigger-1", active: true },
        checked,
      );

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({ active: true, pausedReason: null, pausedAt: null }),
        checked,
      );
    });
  });
});

/** The row a resumed automation reads back as. */
function resumedTrigger(): Trigger {
  return {
    id: "trigger-1",
    projectId: "project-1",
    name: "Nightly digest",
    action: "SEND_EMAIL",
    triggerKind: "AUTOMATION",
    actionParams: {},
    filters: {},
    filterQuery: null,
    active: true,
    deleted: false,
    pausedReason: null,
    pausedAt: null,
    message: null,
    alertType: null,
    customGraphId: null,
    notificationCadence: "immediate",
    traceDebounceMs: 0,
    templates: {
      slackTemplateType: null,
      slackTemplate: null,
      emailSubjectTemplate: null,
      emailBodyTemplate: null,
    },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastRunAt: null,
  };
}

/** Reversible and obviously not real, so a plaintext leak is loud. */
const cipher = {
  encrypt: (plain: string) => `enc(${plain})`,
  decrypt: (c: string) => c.replace(/^enc\(/, "").replace(/\)$/, ""),
};

describe("given a stored annotation queue automation", () => {
  describe("when a REST edit replaces its delivery settings", () => {
    /** @scenario "A REST edit cannot re-attribute an automation to another user" */
    it("keeps the stored creator and ignores a submitted one", async () => {
      const update = vi
        .fn()
        .mockImplementation(async (command) => ({ ...queueTrigger(), ...command }));
      const service = authoring(
        { findById: async () => queueTrigger(), update },
        AutomationProviderRegistryService.create(sealWith(cipher)),
      );

      await service.update({
        id: "trigger-1",
        projectId: "project-1",
        actionParams: {
          annotators: [{ id: "user_new", name: "New" }],
          createdByUserId: "user_victim",
        },
      });

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          actionParams: {
            annotators: [{ id: "user_new", name: "New" }],
            createdByUserId: "user_owner",
          },
        }),
      );
    });
  });

  describe("when a REST edit replaces a webhook's delivery settings", () => {
    /** @scenario "A REST edit replaces an automation's delivery settings" */
    it("stores the header values encrypted, never in plaintext", async () => {
      const update = vi
        .fn()
        .mockImplementation(async (command) => ({ ...webhookTrigger(), ...command }));
      const service = authoring(
        { findById: async () => webhookTrigger(), update },
        AutomationProviderRegistryService.create(sealWith(cipher)),
      );

      await service.update({
        id: "trigger-1",
        projectId: "project-1",
        actionParams: { url: "https://acme.test/hook", headers: { Authorization: "Bearer real" } },
      });

      const written = JSON.stringify(update.mock.calls[0]?.[0].actionParams);
      expect(written).toContain("headersEncrypted");
      expect(written).not.toContain('Bearer real"');
    });
  });
});

function queueTrigger(): Trigger {
  return {
    ...resumedTrigger(),
    action: "ADD_TO_ANNOTATION_QUEUE",
    actionParams: {
      annotators: [{ id: "user_owner", name: "Owner" }],
      createdByUserId: "user_owner",
    },
  };
}

function webhookTrigger(): Trigger {
  return {
    ...resumedTrigger(),
    action: "SEND_WEBHOOK",
    actionParams: { url: "https://acme.test/hook" },
  };
}

describe("given follow-up actions on online evaluations", () => {
  describe("when the automations list is read", () => {
    /** @scenario "The Automations list says a follow-up action is paused with its evaluation" */
    it("marks only the automation whose evaluation is paused", async () => {
      const followingUp = (id: string, monitorId: string | null): Trigger => ({
        ...resumedTrigger(),
        id,
        monitorId,
      });
      const service = authoring(
        {
          getAllForProject: async () => [
            followingUp("on-paused", "monitor-paused"),
            followingUp("on-running", "monitor-running"),
            followingUp("on-none", null),
          ],
        },
        undefined,
        [
          followUpMonitor({ id: "monitor-paused", enabled: false }),
          followUpMonitor({ id: "monitor-running" }),
        ],
      );

      const rows = await service.listRows({ projectId: "project-1" });

      expect(rows.map(({ id, pausedWithEvaluation }) => [id, pausedWithEvaluation])).toEqual([
        ["on-paused", true],
        ["on-running", false],
        ["on-none", false],
      ]);
    });
  });
});

describe("given an active and a paused automation the owner has to save first", () => {
  /** @scenario "OH06 The owner reads that an automation is held" */
  it("says on the list that the active one is held", async () => {
    const service = authoring(
      {
        getAllForProject: async () => [
          { ...resumedTrigger(), id: "running", monitorId: null, active: true },
          { ...resumedTrigger(), id: "paused", monitorId: null, active: false },
        ],
      },
      undefined,
      [],
      { findHeld: async ({ triggers }) => new Set(triggers.map(({ id }) => id)) },
    );

    const rows = await service.listRows({ projectId: "project-1" });

    expect(rows.map(({ id, heldForOwner }) => [id, heldForOwner])).toEqual([
      ["running", true],
      ["paused", false],
    ]);
  });
});
