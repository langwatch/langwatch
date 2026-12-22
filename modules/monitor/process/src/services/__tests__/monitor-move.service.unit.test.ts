/**
 * @vitest-environment node
 * The move of online evaluations onto queries, over the monitor's memory rows, the real evaluator
 * module over memory and the real LangWatchQL statement describer.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import {
  MONITOR_MATCH_PLAN_VERSION,
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_MOVED_QUERY,
  monitorMoveReportSchema,
  monitorSchema,
  type Monitor,
  type MonitorMoveItem,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
} from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import type { MonitorRepository } from "../../repositories/monitor.repository.ts";

const ORGANIZATION = "organization-1";
const PROJECT = "project-1";
const CALLER = { type: "user", id: "user_ada" } as const;
const SAVED_AT = new Date("2026-12-01T00:00:00.000Z");

const JUDGE = {
  evaluatorType: "langevals/llm_boolean",
  settings: { model: "openai/gpt-5-mini", prompt: "Is the answer polite?" },
};
const RAGAS = { evaluatorType: "ragas/faithfulness", settings: {} };

function monitorRow(overrides: Partial<Monitor> & { id: string }): Monitor {
  return monitorSchema.parse({
    projectId: PROJECT,
    experimentId: null,
    evaluatorId: null,
    checkType: "langevals/llm_boolean",
    name: `Monitor ${overrides.id}`,
    slug: `monitor-${overrides.id}`,
    executionMode: "ON_MESSAGE",
    enabled: true,
    preconditions: [],
    parameters: { threshold: 1 },
    mappings: { mapping: { input: { source: "input" } }, expansions: [] },
    sample: 0.5,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    query: null,
    ...overrides,
  });
}

async function harness(
  input: {
    seed?: readonly Monitor[];
    evaluators?: Readonly<Record<string, Record<string, unknown>>>;
    isSaas?: boolean;
    editor?: boolean;
    evaluatorApi?: (real: EvaluatorApi) => EvaluatorApi;
    repository?: (memory: MemoryMonitorRepository) => MonitorRepository;
  } = {},
) {
  const real = evaluatorOverMemory();
  for (const [id, config] of Object.entries(input.evaluators ?? {})) {
    await real.create({
      id,
      projectId: PROJECT,
      name: id,
      type: "evaluator",
      config,
      caller: CALLER,
    });
  }
  const evaluatorApi = input.evaluatorApi ? input.evaluatorApi(real) : real;
  const memory = MemoryMonitorRepository.create({
    seed: (input.seed ?? []).map((monitor) => ({ ...monitor, evaluator: null })),
  });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = input.editor ?? true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(
      (input.repository ? input.repository(memory) : memory) as MemoryMonitorRepository,
    ),
    evaluatorApi,
    recoverySwitch,
    isSaas: input.isSaas ?? false,
    analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => ORGANIZATION,
      listIdsByOrganization: async () => [PROJECT],
    }),
  });
  const stored = async (id: string) => memory.findById({ id, projectId: PROJECT });
  const move = (dryRun = false) => app.moveToQueries({ organizationId: ORGANIZATION, dryRun });
  return { app, real, memory, stored, move, recoverySwitch };
}

const itemOf = (items: readonly MonitorMoveItem[], monitorId: string) =>
  items.find((item) => item.monitorId === monitorId);

describe("MonitorMoveService", () => {
  describe("when a trace-level online evaluation has empty preconditions", () => {
    /** @scenario "A trace-level evaluation with empty preconditions gets the every-trace query" */
    it("writes the editor's every-trace statement and a streaming plan, and nothing else", async () => {
      const before = monitorRow({ id: "monitor-empty", evaluatorId: "judge" });
      const { stored, move } = await harness({ seed: [before], evaluators: { judge: JUDGE } });

      const report = await move();

      const after = await stored("monitor-empty");
      expect(after?.query).toBe(MONITOR_MOVED_QUERY);
      expect(after?.query).toBe("SELECT TraceId\nFROM traces");
      expect(after?.matchPlan).toMatchObject({
        version: 2,
        mode: "streaming",
        conditions: [],
        variables: [],
        dependsOn: [],
        end: null,
      });
      expect(MONITOR_MATCH_PLAN_VERSION).toBe(2);
      expect(after).toMatchObject({
        enabled: before.enabled,
        preconditions: before.preconditions,
        mappings: before.mappings,
        sample: before.sample,
        parameters: before.parameters,
        updatedAt: before.updatedAt,
        checkType: "langevals/llm_boolean",
      });
      expect(itemOf(report.items, "monitor-empty")?.query).toEqual({
        outcome: "mapped",
        reason: null,
        statement: MONITOR_MOVED_QUERY,
        notes: [],
      });
    });
  });

  describe("when the real describer reads the moved statement", () => {
    /** @scenario "The every-trace statement passes the real statement describer" */
    it("is valid and has no conditions and no aliased selections", async () => {
      const description = await realStatementDescriber().describeLangWatchQLStatement({
        projectId: PROJECT,
        sql: MONITOR_MOVED_QUERY,
      });

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions).toEqual([]);
      expect(description.selections.filter((selection) => selection.alias !== null)).toEqual([]);
    });
  });

  describe("when a trace-level evaluation has preconditions", () => {
    /** @scenario "A trace-level evaluation keeps its preconditions under the every-trace query" */
    it("writes the every-trace query and keeps each list of preconditions", async () => {
      const cases = {
        "monitor-case": [{ field: "metadata.user_id", rule: "is", value: "Alice" }],
        "monitor-regex": [{ field: "input", rule: "matches_regex", value: "^refund" }],
        "monitor-field": [{ field: "input", rule: "contains", value: "refund" }],
      };
      const seed = Object.entries(cases).map(([id, preconditions]) =>
        monitorRow({ id, preconditions }),
      );
      const { stored, move } = await harness({ seed });

      const report = await move();

      for (const { id, preconditions } of seed) {
        expect(await stored(id)).toMatchObject({ query: MONITOR_MOVED_QUERY, preconditions });
        expect(itemOf(report.items, id)?.query).toEqual({
          outcome: "mapped",
          reason: null,
          statement: MONITOR_MOVED_QUERY,
          notes: [],
        });
      }
    });
  });

  describe("when the preconditions cannot be read", () => {
    /** @scenario "Preconditions the runtime cannot read stay with a reason" */
    it("leaves the legacy {} and an unparsed rule on their preconditions", async () => {
      const seed = [
        monitorRow({ id: "monitor-legacy", preconditions: {} }),
        monitorRow({
          id: "monitor-unparsed",
          preconditions: [{ field: "input", rule: "starts_with", value: "a" }],
        }),
      ];
      const { stored, move } = await harness({ seed });

      const report = await move();

      for (const { id } of seed) {
        expect((await stored(id))?.query ?? null).toBeNull();
        expect(itemOf(report.items, id)?.query).toEqual({
          outcome: "left",
          reason: "preconditions_unreadable",
          statement: null,
          notes: [],
        });
      }
    });
  });

  describe("when a conversation-level evaluation has an idle timeout", () => {
    /** @scenario "A conversation-level evaluation gets the conversation statement and a quiet end" */
    it("writes the conversation statement, a quiet end and its plan, and nothing else", async () => {
      const preconditions = [{ field: "traces.origin", rule: "is", value: "application" }];
      const before = monitorRow({
        id: "monitor-thread",
        level: "thread",
        threadIdleTimeout: 300,
        preconditions,
        sample: 0.1,
      });
      const { stored, move } = await harness({ seed: [before] });

      const report = await move();

      const after = await stored("monitor-thread");
      expect(after).toMatchObject({
        query: MONITOR_MOVED_CONVERSATION_QUERY,
        endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 },
        matchPlan: {
          version: 2,
          mode: "conversation_end",
          conditions: [],
          variables: [],
          dependsOn: [],
          end: { onEndedAttribute: false, quietMinutes: 5, conditions: [] },
        },
        preconditions,
        threadIdleTimeout: 300,
        sample: 0.1,
        enabled: before.enabled,
        mappings: before.mappings,
        updatedAt: before.updatedAt,
      });
      expect(itemOf(report.items, "monitor-thread")?.query).toEqual({
        outcome: "mapped",
        reason: null,
        statement: MONITOR_MOVED_CONVERSATION_QUERY,
        notes: ["conversation_sample_subset", "conversation_late_end", "conversation_end_by_time"],
      });
    });

    /** @scenario "A conversation-level evaluation gets the conversation statement and a quiet end" */
    it("passes the real statement describer as a conversation statement", async () => {
      const description = await realStatementDescriber().describeLangWatchQLStatement({
        projectId: PROJECT,
        sql: MONITOR_MOVED_CONVERSATION_QUERY,
      });

      expect(description.valid).toBe(true);
      if (!description.valid) return;
      expect(description.conditions).toEqual([]);
      expect(description.selections.filter((selection) => selection.alias !== null)).toEqual([]);
    });
  });

  describe("when a conversation-level evaluation has no exact quiet end", () => {
    /** @scenario "A conversation-level evaluation without an exact quiet end stays" */
    it("leaves it on the thread path with the reason", async () => {
      const cases = {
        "monitor-none": [null, "conversation_idle_timeout_missing"],
        "monitor-seconds": [90, "conversation_idle_timeout_unsupported"],
        "monitor-long": [8 * 24 * 3600, "conversation_idle_timeout_unsupported"],
      } as const;
      const seed = Object.entries(cases).map(([id, [threadIdleTimeout]]) =>
        monitorRow({ id, level: "thread", threadIdleTimeout }),
      );
      const { stored, move } = await harness({ seed });

      const report = await move();

      for (const [id, [, reason]] of Object.entries(cases)) {
        expect((await stored(id))?.query ?? null).toBeNull();
        expect(itemOf(report.items, id)?.query).toMatchObject({ outcome: "left", reason });
      }
    });
  });

  describe("when an evaluation is not an online trace-level one", () => {
    /** @scenario "Guardrails and manual evaluations are reported but get no query" */
    it("reports guardrails and manual evaluations as not online", async () => {
      const { stored, move } = await harness({
        seed: [
          monitorRow({ id: "monitor-guardrail", executionMode: "AS_GUARDRAIL" }),
          monitorRow({ id: "monitor-manual", executionMode: "MANUALLY" }),
        ],
      });

      const report = await move();

      for (const id of ["monitor-guardrail", "monitor-manual"]) {
        expect((await stored(id))?.query ?? null).toBeNull();
        expect(itemOf(report.items, id)?.query).toMatchObject({
          outcome: "left",
          reason: "not_online",
        });
      }
    });

    /** @scenario "An evaluation with its own query settings or a query engine stays" */
    it("leaves one with a daily cap and one that runs the query engine", async () => {
      const { stored, move } = await harness({
        seed: [
          monitorRow({ id: "monitor-capped", dailyCapUsd: 5 }),
          monitorRow({ id: "monitor-query-engine", checkType: "langwatch/query" }),
        ],
      });

      const report = await move();

      expect((await stored("monitor-capped"))?.query ?? null).toBeNull();
      expect((await stored("monitor-query-engine"))?.query ?? null).toBeNull();
      expect(itemOf(report.items, "monitor-capped")?.query.reason).toBe("query_settings_present");
      expect(itemOf(report.items, "monitor-query-engine")?.query.reason).toBe("runs_query_engine");
    });
  });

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
        evaluatorApi: (real) => withLinguaMove(real),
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
        engine: { outcome: "left", reason: "ragas_port_pending" },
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
    it("keeps the organization open while the evaluator's move waits, so a later pass follows it", async () => {
      const { stored, app } = await harness({
        seed: [
          monitorRow({
            id: "monitor-lingua",
            evaluatorId: "lingua",
            checkType: "lingua/language_detection",
          }),
        ],
        evaluators: { lingua: { evaluatorType: "lingua/language_detection", settings: {} } },
      });

      const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

      expect((await stored("monitor-lingua"))?.checkType).toBe("lingua/language_detection");
      expect(outcome).toMatchObject({ status: "migrated", heldReason: "person" });
      const item = itemOf(monitorMoveReportSchema.parse(outcome.report).items, "monitor-lingua");
      expect(["instant_unavailable", "previous_release_cannot_read"]).toContain(
        item?.engine?.reason,
      );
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

/** The real evaluator module, with lingua's move written as the evaluator step writes it. */
function withLinguaMove(real: EvaluatorApi): EvaluatorApi {
  return new Proxy(real, {
    get(target, property) {
      if (property !== "moveToEngines") return bound(target, property);
      return async (input: Parameters<EvaluatorApi["moveToEngines"]>[0]) => {
        const report = await target.moveToEngines({ ...input, evaluatorIds: ["ragas"] });
        const lingua = await target.getById({ id: "lingua", projectId: input.projectId });
        await target.update({
          id: "lingua",
          projectId: input.projectId,
          data: {
            config: {
              evaluatorType: "langevals/llm_boolean",
              settings: {
                model: "langwatch/instant-preview",
                prompt: "Is the output written in the same language as the input?",
              },
            },
          },
          caller: CALLER,
        });
        return {
          items: [
            ...report.items,
            {
              projectId: input.projectId,
              evaluatorId: "lingua",
              outcome: "moved" as const,
              reason: null,
              before: {
                evaluatorType: "lingua/language_detection",
                engineKind: null,
                version: lingua.version ?? null,
              },
              after: {
                evaluatorType: "langevals/llm_boolean",
                engineKind: "decision" as const,
                version: (lingua.version ?? 1) + 1,
              },
              labelsMoved: [],
              labelsLeft: [],
            },
          ],
        };
      };
    },
  });
}

/** The memory rows, read as they stood a second before a member saved them. */
function readsStale(memory: MemoryMonitorRepository): MonitorRepository {
  return new Proxy(memory, {
    get(target, property) {
      if (property !== "findAll") return bound(target, property);
      return async (input: { projectId: string }) =>
        (await target.findAll(input)).map((monitor) => ({
          ...monitor,
          updatedAt: new Date(monitor.updatedAt.getTime() - 1_000),
        }));
    },
  });
}

function bound(target: object, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property);
  return typeof value === "function" ? value.bind(target) : value;
}
