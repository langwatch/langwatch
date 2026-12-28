/**
 * @vitest-environment node
 * Suspension (ADR-209) turns off every active trigger of the named projects through the pause
 * path: the row, the report's calendar entry, the cache. A second run changes nothing.
 */
import type { Trigger, UpdateTriggerCommand } from "@langwatch/automation-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { SilentLogger } from "../../__tests__/fixtures/graph-activity.fixture.ts";
import {
  createTestSlackConnections,
  createTestSlackDestinations,
  monitorGateOver,
  NOTHING_HELD,
} from "../../__tests__/testing.ts";
import { AutomationAuthoringService } from "../automation-authoring.service.ts";
import { AutomationRulesService } from "../automation-rules.service.ts";
import type { AutomationService } from "../automation.service.ts";
import type { TriggerQueryPlanner } from "../trigger-query.service.ts";

function trigger(overrides: Partial<Trigger> & Pick<Trigger, "id" | "projectId">): Trigger {
  return {
    name: overrides.id,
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
    ...overrides,
  } as Trigger;
}

/** The authoring service over a project's triggers held in a map, as the store would. */
function harness(rows: Trigger[]) {
  const triggers = new Map(rows.map((row) => [row.id, row]));
  const updates: UpdateTriggerCommand[] = [];
  const schedulesRemoved: string[] = [];
  const automation = createApiFixture<AutomationService>({
    getAllForProject: async ({ projectId }) =>
      [...triggers.values()].filter((row) => row.projectId === projectId && !row.deleted),
    findById: async ({ triggerId, projectId }) => {
      const row = triggers.get(triggerId);
      return row?.projectId === projectId ? row : null;
    },
    update: async (command) => {
      updates.push(command);
      const row = { ...triggers.get(command.id)!, active: command.active ?? true };
      triggers.set(command.id, row);
      return row;
    },
    removeReportSchedule: async ({ triggerId }) => {
      schedulesRemoved.push(triggerId);
    },
  });
  const rules = AutomationRulesService.create({
    automation,
    projects: createApiFixture<ProjectApi>(),
  });
  const service = AutomationAuthoringService.create({
    holds: NOTHING_HELD,
    monitorGate: monitorGateOver([]),
    automation,
    rules,
    monitors: createApiFixture<MonitorApi>(),
    providers: {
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

  return { service, triggers, updates, schedulesRemoved };
}

describe("AutomationAuthoringService.deactivateProjects", () => {
  describe("given active, paused and report triggers in the suspended projects and another", () => {
    const seeded = () =>
      harness([
        trigger({ id: "alert", projectId: "project-a" }),
        trigger({ id: "paused", projectId: "project-a", active: false }),
        trigger({
          id: "report",
          projectId: "project-b",
          triggerKind: "REPORT",
          action: "SEND_REPORT_EMAIL" as Trigger["action"],
        }),
        trigger({ id: "elsewhere", projectId: "project-other" }),
      ]);

    describe("when their projects' triggers are turned off", () => {
      /** @scenario "A suspension turns off each active trigger of the named projects" */
      it("turns off each active one through the pause path and counts only those", async () => {
        const { service, triggers, updates, schedulesRemoved } = seeded();

        const answer = await service.deactivateProjects({
          projectIds: ["project-a", "project-b"],
        });

        expect(answer).toEqual({ deactivated: 2 });
        expect(triggers.get("alert")?.active).toBe(false);
        expect(triggers.get("report")?.active).toBe(false);
        expect(
          updates.map((command) => command.id).toSorted((left, right) => left.localeCompare(right)),
        ).toEqual(["alert", "report"]);
        // A report's calendar entry is retired with it, as a pause does.
        expect(schedulesRemoved).toEqual(["report"]);
      });

      /** @scenario "A suspension turns off each active trigger of the named projects" */
      it("leaves another project's trigger on", async () => {
        const { service, triggers } = seeded();

        await service.deactivateProjects({ projectIds: ["project-a", "project-b"] });

        expect(triggers.get("elsewhere")?.active).toBe(true);
      });
    });

    describe("when they are turned off a second time", () => {
      /** @scenario "Turning off the triggers twice changes nothing more" */
      it("answers 0 and writes nothing", async () => {
        const { service, updates } = seeded();
        await service.deactivateProjects({ projectIds: ["project-a", "project-b"] });

        const again = await service.deactivateProjects({
          projectIds: ["project-a", "project-b"],
        });

        expect(again).toEqual({ deactivated: 0 });
        expect(updates).toHaveLength(2);
      });
    });

    describe("when retiring the report's calendar entry failed the first time", () => {
      /** @scenario "A report turned off without retiring its calendar entry is finished by the next run" */
      it("retires the entry on the next run without counting the report again", async () => {
        const { service, triggers, schedulesRemoved } = seeded();
        triggers.set("report", { ...triggers.get("report")!, active: false });

        const again = await service.deactivateProjects({ projectIds: ["project-b"] });

        expect(again).toEqual({ deactivated: 0 });
        expect(schedulesRemoved).toEqual(["report"]);
      });
    });
  });
});
