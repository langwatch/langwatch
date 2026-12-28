/** @see modules/staff-access/specs/staff-access-functions-online-evaluations-move.feature */
import type { MonitorApi, MonitorMoveItem, MonitorMoveReport } from "@langwatch/monitor-contract";
import { STAFF_ACCESS_FUNCTIONS } from "@langwatch/staff-access-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { StaffAccessOnlineEvaluationMoveReadsService } from "../staff-access-online-evaluation-move-reads.service.ts";

const AT = Temporal.Instant.from("2026-12-22T10:00:00Z");
const NAME = "org.online_evaluations_move";

function itemOf(overrides: Partial<MonitorMoveItem> & { monitorId: string }): MonitorMoveItem {
  return {
    projectId: "project_a",
    level: "trace",
    executionMode: "ON_MESSAGE",
    enabled: true,
    evaluatorId: `evaluator_${overrides.monitorId}`,
    checkTypeBefore: "langevals/llm_boolean",
    checkTypeAfter: "langevals/llm_boolean",
    engine: null,
    engineReason: null,
    runsVersion: null,
    query: { outcome: "mapped", reason: null, statement: "SELECT TraceId FROM traces", notes: [] },
    ...overrides,
  };
}

function readsOver(report: MonitorMoveReport) {
  const asked: { organizationId: string; dryRun: boolean }[] = [];
  const reads = StaffAccessOnlineEvaluationMoveReadsService.create({
    monitors: createApiFixture<Pick<MonitorApi, "moveToQueries">>({
      moveToQueries: async (input) => {
        asked.push(input);
        return report;
      },
    }),
  });
  const call = async (input: Record<string, unknown> = {}) => {
    const answer = await reads.reads[NAME]({
      input: input as never,
      organizationId: "org_acme",
      at: AT,
    });
    return STAFF_ACCESS_FUNCTIONS[NAME].output.parse(answer);
  };
  return { asked, call };
}

describe("org.online_evaluations_move", () => {
  /** @scenario "org.online_evaluations_move answers each online evaluation's engine and query outcome" */
  it("answers engine and query outcomes per evaluation, from a dry run", async () => {
    const { asked, call } = readsOver({
      dryRun: true,
      held: [],
      items: [
        itemOf({
          monitorId: "m1",
          runsVersion: 2,
          engine: {
            projectId: "project_a",
            evaluatorId: "evaluator_m1",
            outcome: "moved",
            reason: null,
            before: { evaluatorType: "langevals/llm_boolean", engineKind: null, version: 3 },
            after: {
              evaluatorType: "langevals/llm_boolean",
              engineKind: "llm_judge",
              version: null,
            },
            labelsMoved: [],
            labelsLeft: [],
          },
        }),
        itemOf({
          monitorId: "m2",
          checkTypeBefore: "ragas/faithfulness",
          checkTypeAfter: "ragas/faithfulness",
          enabled: false,
          executionMode: "AS_GUARDRAIL",
          engine: {
            projectId: "project_a",
            evaluatorId: "evaluator_m2",
            outcome: "left",
            reason: "ragas_port_pending",
            before: { evaluatorType: "ragas/faithfulness", engineKind: null, version: 1 },
            after: null,
            labelsMoved: [],
            labelsLeft: [],
          },
          query: { outcome: "left", reason: "not_online", statement: null, notes: [] },
        }),
        itemOf({ monitorId: "m3", evaluatorId: null, engineReason: "no_evaluator_row" }),
        itemOf({
          monitorId: "m4",
          level: "thread",
          query: {
            outcome: "mapped",
            reason: null,
            statement: "SELECT TraceId,\n  ConversationId\nFROM conversations",
            notes: ["conversation_late_end", "conversation_end_by_time"],
          },
        }),
      ],
    });

    const answer = await call();

    expect(asked).toEqual([{ organizationId: "org_acme", dryRun: true }]);
    expect(answer.items).toEqual([
      expect.objectContaining({
        kind: "evaluation",
        monitorId: "m1",
        engineOutcome: "moved",
        engineReason: null,
        engineBefore: { evaluatorType: "langevals/llm_boolean", engineKind: null, version: 3 },
        engineAfter: {
          evaluatorType: "langevals/llm_boolean",
          engineKind: "llm_judge",
          version: null,
        },
        runsVersion: 2,
        queryOutcome: "mapped",
        queryNotes: [],
        level: "trace",
        executionMode: "ON_MESSAGE",
        enabled: true,
      }),
      expect.objectContaining({
        monitorId: "m2",
        engineOutcome: "left",
        engineReason: "ragas_port_pending",
        engineAfter: null,
        queryOutcome: "left",
        queryReason: "not_online",
        executionMode: "AS_GUARDRAIL",
        enabled: false,
      }),
      expect.objectContaining({
        monitorId: "m3",
        evaluatorId: null,
        engineOutcome: null,
        engineReason: "no_evaluator_row",
      }),
      expect.objectContaining({
        monitorId: "m4",
        level: "thread",
        queryOutcome: "mapped",
        queryReason: null,
        queryNotes: ["conversation_late_end", "conversation_end_by_time"],
      }),
    ]);
  });

  /** @scenario "org.online_evaluations_move lists the projects held for the editor flag" */
  it("answers a held project before its project's evaluations", async () => {
    const { call } = readsOver({
      dryRun: true,
      held: [{ projectId: "project_b", reason: "editor_flag_off" }],
      items: [itemOf({ monitorId: "m1", projectId: "project_b" })],
    });

    const answer = await call();

    expect(answer.items.map((row) => row.kind)).toEqual(["held_project", "evaluation"]);
    expect(answer.items[0]).toEqual({
      kind: "held_project",
      projectId: "project_b",
      reason: "editor_flag_off",
    });
  });

  /** @scenario "org.online_evaluations_move never answers a free text type, a label name or a query" */
  it("answers free text types as other, labels as counts and no query text", async () => {
    const { call } = readsOver({
      dryRun: true,
      held: [],
      items: [
        itemOf({
          monitorId: "m1",
          checkTypeBefore: "acme free text type",
          checkTypeAfter: "acme free text type",
          engine: {
            projectId: "project_a",
            evaluatorId: "evaluator_m1",
            outcome: "already_moved",
            reason: null,
            before: { evaluatorType: "acme free text type", engineKind: "llm_judge", version: 4 },
            after: { evaluatorType: "acme free text type", engineKind: "llm_judge", version: 4 },
            labelsMoved: ["production", "staging"],
            labelsLeft: [{ label: "canary-for-acme", version: 2 }],
          },
          query: {
            outcome: "already_has_query",
            reason: null,
            statement: "SELECT TraceId FROM traces WHERE Metadata['user'] = 'jane@acme.test'",
            notes: [],
          },
        }),
      ],
    });

    const answer = await call();
    const text = JSON.stringify(answer);

    expect(answer.items[0]).toEqual(
      expect.objectContaining({
        checkTypeBefore: "other",
        checkTypeAfter: "other",
        engineBefore: { evaluatorType: "other", engineKind: "llm_judge", version: 4 },
        labelsMoved: 2,
        labelsLeftVersions: [2],
        queryOutcome: "already_has_query",
      }),
    );
    expect(text).not.toContain("jane@acme.test");
    expect(text).not.toContain("canary-for-acme");
    expect(text).not.toContain("production");
  });

  /** @scenario "org.online_evaluations_move pages its rows" */
  it("pages the rows and reads on with a cursor", async () => {
    const { call } = readsOver({
      dryRun: true,
      held: [],
      items: ["m1", "m2", "m3"].map((monitorId) => itemOf({ monitorId })),
    });

    const first = await call({ limit: 2 });
    const second = await call({ limit: 2, cursor: first.nextCursor });

    expect(first.items).toHaveLength(2);
    expect(first.total).toBe(3);
    expect(first.truncated).toBe(true);
    expect(second.items.map((row) => (row.kind === "evaluation" ? row.monitorId : ""))).toEqual([
      "m3",
    ]);
  });
});
