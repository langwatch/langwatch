/**
 * @vitest-environment node
 * The move of online evaluations onto queries: its evaluator moves, the rollout and the report.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  monitorMoveReportSchema,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  ORGANIZATION,
  PROJECT,
  CALLER,
  JUDGE,
  RAGAS,
  PII,
  monitorRow,
  harness,
  itemOf,
  withTypeChangingMove,
  readsStale,
} from "./monitor-move.fixture.ts";

describe("MonitorMoveService", () => {
  describe("when the evaluator the monitor runs moves", () => {
    /** @scenario "The check type follows a moved evaluator" */
    it("follows the moved version's type and keeps it where the evaluator was left", async () => {
      const lingua = { evaluatorType: "lingua/language_detection", settings: {} };
      const { stored, move } = await harness({
        seed: [
          monitorRow({
            id: "monitor-lingua",
            evaluatorId: "lingua",
            checkType: "lingua/language_detection",
          }),
          monitorRow({
            id: "monitor-ragas",
            evaluatorId: "ragas",
            checkType: "ragas/faithfulness",
          }),
        ],
        evaluators: { lingua, ragas: RAGAS },
        evaluatorApi: (real) => withTypeChangingMove(real),
      });

      const report = await move();

      expect((await stored("monitor-lingua"))?.checkType).toBe("langevals/llm_boolean");
      expect((await stored("monitor-ragas"))?.checkType).toBe("ragas/faithfulness");
      expect(itemOf(report.items, "monitor-lingua")).toMatchObject({
        checkTypeBefore: "lingua/language_detection",
        checkTypeAfter: "langevals/llm_boolean",
        engine: { outcome: "moved" },
      });
      expect(itemOf(report.items, "monitor-ragas")).toMatchObject({
        checkTypeAfter: "ragas/faithfulness",
        engine: null,
      });
    });

    /** @scenario "The check type follows a moved evaluator" */
    it("names the version each monitor runs, a label left on an older version included", async () => {
      const { move, real } = await harness({
        seed: [
          monitorRow({ id: "monitor-pinned", evaluatorId: "judge", evaluatorLabel: "production" }),
          monitorRow({ id: "monitor-latest", evaluatorId: "judge" }),
        ],
        evaluators: { judge: JUDGE },
      });
      await real.assignLabel({
        projectId: PROJECT,
        evaluatorId: "judge",
        label: "production",
        version: 1,
        caller: CALLER,
      });
      await real.update({
        id: "judge",
        projectId: PROJECT,
        data: { config: { ...JUDGE, settings: { ...JUDGE.settings, prompt: "Is it kind?" } } },
        caller: CALLER,
      });

      const report = await move();

      const moved = itemOf(report.items, "monitor-latest");
      expect(moved?.engine).toMatchObject({ outcome: "moved", after: { version: 3 } });
      expect(moved?.runsVersion).toBe(3);
      expect(itemOf(report.items, "monitor-pinned")).toMatchObject({
        runsVersion: 1,
        engine: { labelsLeft: [{ label: "production", version: 1 }] },
      });
    });

    /** @scenario "The check type follows a moved evaluator" */
    it("moves the query and settles the organization unheld while the evaluator's move waits", async () => {
      const { stored, app } = await harness({
        seed: [monitorRow({ id: "monitor-pii", evaluatorId: "pii", checkType: PII.evaluatorType })],
        evaluators: { pii: PII },
        piiAccess: { kind: "not_configured" },
      });

      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect(await stored("monitor-pii")).toMatchObject({
        checkType: PII.evaluatorType,
        query: MONITOR_MOVED_QUERY,
      });
      expect(outcome.status).toBe("migrated");
      expect(outcome).not.toHaveProperty("heldReason");
      const item = itemOf(monitorMoveReportSchema.parse(outcome.report).items, "monitor-pii");
      expect(item?.engine?.reason).toBe("pii_model_unavailable");
    });

    /** @scenario "An unreadable PII model access keeps the organization pending" */
    it.each([
      ["answers unknown", { kind: "unknown" } as const],
      ["fails", new Error("data privacy unreachable")],
    ])("holds the organization pending when the PII access read %s", async (_case, piiAccess) => {
      const { app } = await harness({
        seed: [monitorRow({ id: "monitor-pii", evaluatorId: "pii", checkType: PII.evaluatorType })],
        evaluators: { pii: PII },
        piiAccess,
      });

      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect(outcome).toMatchObject({ status: "migrated", heldReason: "pending" });
      const item = itemOf(monitorMoveReportSchema.parse(outcome.report).items, "monitor-pii");
      expect(item?.engine?.reason).toBe("pii_access_unreadable");
    });
  });

  describe("when moved evaluations were on and off", () => {
    /** @scenario "Moved evaluations keep their enabled state" */
    it("keeps each as it was", async () => {
      const { stored, move } = await harness({
        seed: [
          monitorRow({ id: "monitor-on", enabled: true }),
          monitorRow({ id: "monitor-off", enabled: false }),
        ],
      });

      await move();

      expect(await stored("monitor-on")).toMatchObject({
        enabled: true,
        query: MONITOR_MOVED_QUERY,
      });
      expect(await stored("monitor-off")).toMatchObject({
        enabled: false,
        query: MONITOR_MOVED_QUERY,
      });
    });
  });

  describe("given Cloud with the editor flag off", () => {
    /** @scenario "On Cloud a project waits for the editor flag" */
    it("writes nothing, evaluators included, and holds the organization for a person", async () => {
      const { stored, move, app, real } = await harness({
        seed: [monitorRow({ id: "monitor-empty", evaluatorId: "judge" })],
        evaluators: { judge: JUDGE },
        isSaas: true,
        editor: false,
      });

      const report = await move();
      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect((await stored("monitor-empty"))?.query ?? null).toBeNull();
      expect((await real.getById({ id: "judge", projectId: PROJECT })).engine ?? null).toBeNull();
      expect(report.held).toEqual([{ projectId: PROJECT, reason: "editor_flag_off" }]);
      expect(itemOf(report.items, "monitor-empty")?.query).toEqual({
        outcome: "held",
        reason: "editor_flag_off",
        statement: MONITOR_MOVED_QUERY,
        notes: [],
      });
      expect(outcome).toMatchObject({ status: "migrated", heldReason: "person" });
    });
  });

  describe("given an organization with no project yet", () => {
    /** @scenario "An organization without a project says so in its report" */
    it.each(["moveTenantToQueries", "moveTenantRetiredEvaluators"] as const)(
      "%s finishes counting none, then holds its first project",
      async (step) => {
        const projectIds: string[] = [];
        const projects = createApiFixture<ProjectApi>({
          findOrganizationId: async () => ORGANIZATION,
          listIdsByOrganization: async () => projectIds,
          findLiveNonGovernanceIdsByOrganization: async () => projectIds,
        });
        const { app } = await harness({ isSaas: true, editor: false, projects });

        const before = await app[step]({ tenantId: ORGANIZATION });
        projectIds.push(PROJECT);
        const after = await app[step]({ tenantId: ORGANIZATION });

        expect(before).toMatchObject({ status: "finalized", report: { projects: 0 } });
        expect(after).toMatchObject({
          status: "migrated",
          heldReason: "person",
          report: { projects: 1, held: [{ projectId: PROJECT, reason: "editor_flag_off" }] },
        });
      },
    );
  });

  describe("given Cloud with an editor flag that cannot be read", () => {
    /** @scenario "On Cloud an unreadable editor flag keeps the organization pending" */
    it("writes nothing and holds the organization pending, to retry", async () => {
      const { stored, app, recoverySwitch } = await harness({
        seed: [monitorRow({ id: "monitor-empty" })],
        isSaas: true,
      });
      recoverySwitch.unreadable = true;

      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect((await stored("monitor-empty"))?.query ?? null).toBeNull();
      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "pending",
        report: { held: [{ projectId: PROJECT, reason: "editor_flag_unreadable" }] },
      });
    });
  });

  describe("given a self-hosted install with the editor flag off", () => {
    /** @scenario "Self-hosted moves whatever the editor flag says" */
    it("moves the evaluation and finalizes the organization", async () => {
      const { stored, app } = await harness({
        seed: [monitorRow({ id: "monitor-empty" })],
        isSaas: false,
        editor: false,
      });

      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect((await stored("monitor-empty"))?.query).toBe(MONITOR_MOVED_QUERY);
      expect(outcome.status).toBe("finalized");
    });
  });

  describe("when the move runs twice", () => {
    /** @scenario "Running the move twice is running it once" */
    it("writes nothing the second time and reports the query as already there", async () => {
      const { stored, move } = await harness({
        seed: [monitorRow({ id: "monitor-empty", evaluatorId: "judge" })],
        evaluators: { judge: JUDGE },
      });
      await move();
      const first = await stored("monitor-empty");

      const second = await move();

      expect(await stored("monitor-empty")).toEqual(first);
      expect(itemOf(second.items, "monitor-empty")).toMatchObject({
        query: { outcome: "already_has_query", reason: null },
        engine: { outcome: "already_moved" },
      });
    });
  });

  describe("when the move runs as a dry run", () => {
    /** @scenario "A dry run writes nothing and reports what it would do" */
    it("changes no monitor and no evaluator and reports the statement", async () => {
      const seed = [monitorRow({ id: "monitor-empty", evaluatorId: "judge" })];
      const { stored, move, real } = await harness({ seed, evaluators: { judge: JUDGE } });
      const evaluatorBefore = await real.getById({ id: "judge", projectId: PROJECT });

      const report = await move(true);

      expect((await stored("monitor-empty"))?.query ?? null).toBeNull();
      expect(await real.getById({ id: "judge", projectId: PROJECT })).toEqual(evaluatorBefore);
      expect(report.dryRun).toBe(true);
      expect(itemOf(report.items, "monitor-empty")).toMatchObject({
        query: { outcome: "mapped", statement: MONITOR_MOVED_QUERY },
        engine: { outcome: "moved", after: { version: null } },
      });
    });
  });

  describe("when a monitor is saved after the move read it", () => {
    /** @scenario "A monitor saved while the move runs is left for the next pass" */
    it("refuses the stale write and keeps the organization pending", async () => {
      const { stored, app } = await harness({
        seed: [monitorRow({ id: "monitor-empty" })],
        repository: (memory) => readsStale(memory),
      });

      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect((await stored("monitor-empty"))?.query ?? null).toBeNull();
      expect(outcome).toMatchObject({ status: "migrated", heldReason: "pending" });
      const report = monitorMoveReportSchema.parse(outcome.report);
      expect(itemOf(report.items, "monitor-empty")?.query).toMatchObject({
        outcome: "held",
        reason: "changed_during_move",
      });
    });
  });

  describe("when evaluations are edited while the move waits for older releases", () => {
    const ONLY_APPLICATION = [{ field: "traces.origin", rule: "is", value: "application" }];

    /** @scenario "An edit made while the move waits is carried over" */
    it("moves each as it was last saved", async () => {
      const { app, stored, move } = await harness({
        seed: [
          monitorRow({ id: "by-trace" }),
          monitorRow({ id: "by-conversation", level: "thread", threadIdleTimeout: 300 }),
        ],
      });
      const mappings = { mapping: { input: { source: "output" } }, expansions: [] };
      await app.patch({
        id: "by-trace",
        projectId: PROJECT,
        changes: { name: "Renamed", sample: 0.25, preconditions: ONLY_APPLICATION, mappings },
      });
      await app.patch({
        id: "by-conversation",
        projectId: PROJECT,
        changes: { threadIdleTimeout: 600 },
      });
      expect(await stored("by-trace")).toMatchObject({ query: null, name: "Renamed" });

      await move();

      expect(await stored("by-trace")).toMatchObject({
        name: "Renamed",
        sample: 0.25,
        mappings,
        preconditions: ONLY_APPLICATION,
        preconditionsAfterQuery: true,
        query: MONITOR_MOVED_QUERY,
      });
      expect(await stored("by-conversation")).toMatchObject({
        threadIdleTimeout: 600,
        query: MONITOR_MOVED_CONVERSATION_QUERY,
        endRule: { quietMinutes: 10 },
      });
    });
  });

  describe("when the report is read", () => {
    /** @scenario "The report names ids, types and reasons only" */
    it("parses as the strict report and carries no monitor or evaluator name", async () => {
      const { move } = await harness({
        seed: [monitorRow({ id: "monitor-empty", evaluatorId: "judge", name: "Secret name" })],
        evaluators: { judge: JUDGE },
      });

      const report = await move();

      expect(monitorMoveReportSchema.parse(report)).toEqual(report);
      expect(JSON.stringify(report)).not.toContain("Secret name");
      expect(Object.keys(itemOf(report.items, "monitor-empty") ?? {}).toSorted()).toEqual(
        [
          "checkTypeAfter",
          "checkTypeBefore",
          "enabled",
          "engine",
          "engineReason",
          "evaluatorId",
          "executionMode",
          "level",
          "monitorId",
          "projectId",
          "query",
          "runsVersion",
        ].toSorted(),
      );
    });
  });
});
