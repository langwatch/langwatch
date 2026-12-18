import type {
  LangWatchQLCondition,
  LangWatchQLExpression,
  LangWatchQLLiteral,
  LangWatchQLSelection,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  matchesTriggerEvaluationRow,
  type TriggerEvaluationRow,
} from "../trigger-evaluation-match.ts";
import { TRIGGER_EVALUATION_ORIGIN_GUARD, type TriggerMatchPlan } from "../trigger-match-plan.ts";
import {
  deriveTriggerMatchPlan,
  triggerKindForShape,
  triggerPlanEvaluatorIds,
  triggerPlanHasCondition,
} from "../trigger-query.ts";

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: LangWatchQLLiteral): LangWatchQLExpression => ({ kind: "literal", value });
const call = (name: string, ...args: LangWatchQLExpression[]): LangWatchQLExpression => ({
  kind: "call",
  name,
  arguments: args,
});
const condition = (text: string, expression: LangWatchQLExpression): LangWatchQLCondition => ({
  text,
  expression,
});
const select = (text: string, alias: string | null = null): LangWatchQLSelection => ({
  text,
  alias,
  appFunction: null,
});
const traceIdIn = (view: string, conditions: LangWatchQLCondition[]): LangWatchQLExpression =>
  call("in", column("TraceId"), { kind: "subquery", view, columns: ["TraceId"], conditions });

function planOf(input: {
  view: string;
  conditions: LangWatchQLCondition[];
  selections?: LangWatchQLSelection[];
  hasLimit?: boolean;
  groupBy?: string[];
  afterWhere?: string[];
}): TriggerMatchPlan {
  const result = deriveTriggerMatchPlan({
    view: input.view,
    conditions: input.conditions,
    selections: input.selections ?? [select("TraceId")],
    hasLimit: input.hasLimit ?? false,
    groupBy: input.groupBy,
    afterWhere: input.afterWhere,
  });
  if (!result.ok) throw new Error(`refused: ${result.refusal.reason}`);
  return result.plan;
}

const inPeriod = condition(
  "EvaluatedAt >= {dashboard_context_period_start:DateTime64(3)}",
  call("greaterOrEquals", column("EvaluatedAt"), {
    kind: "parameter",
    name: "dashboard_context_period_start",
    type: "DateTime64(3)",
  }),
);
const costOver = condition("TotalCost > 0.5", call("greater", column("TotalCost"), literal(0.5)));
const usesModel = condition(
  "has(Models, 'gpt-5')",
  call("has", column("Models"), literal("gpt-5")),
);
const isMonitor = condition(
  "EvaluatorId = 'monitor_1'",
  call("equals", column("EvaluatorId"), literal("monitor_1")),
);
const failed = condition("Passed = 0", call("equals", column("Passed"), literal(0)));

const ROW: TriggerEvaluationRow = {
  evaluatorId: "monitor_1",
  evaluatorName: "Grounded",
  evaluatorType: "langevals/llm_boolean",
  evaluatorVersion: 2,
  status: "processed",
  passed: false,
  score: 0.2,
  label: null,
  reason: "made_up",
  origin: "online",
  isGuardrail: false,
  costUsd: 0.001,
  conversationId: null,
};

describe("deriveTriggerMatchPlan", () => {
  /** @scenario "A statement over traces selecting TraceId fires once per row on the settled trace" */
  it("checks trace columns on the settled trace as one filter", () => {
    const plan = planOf({ view: "traces", conditions: [costOver, usesModel] });

    expect(plan).toMatchObject({ subject: "traces", shape: "rows", needsClickHouse: false });
    expect(plan.conditions.map((c) => c.runsOn)).toEqual(["settled_trace", "settled_trace"]);
    expect(plan.traceFilter).toBe('cost:>0.5 AND model:"gpt-5"');
    expect(plan.evaluationRow).toEqual([]);
    expect(triggerPlanHasCondition(plan)).toBe(true);
  });

  /** @scenario "A statement over evaluations checks result columns on the evaluation event" */
  it("checks result columns on the evaluation event and adds the origin guard", () => {
    const plan = planOf({ view: "evaluations", conditions: [isMonitor, failed] });

    expect(plan).toMatchObject({ subject: "evaluations", shape: "rows", traceFilter: null });
    expect(plan.evaluationRow).toEqual([
      { column: "EvaluatorId", operator: "equals", value: "monitor_1" },
      { column: "Passed", operator: "equals", value: 0 },
    ]);
    expect(plan.conditions.at(-1)).toMatchObject({
      text: TRIGGER_EVALUATION_ORIGIN_GUARD,
      added: true,
      runsOn: "evaluation_event",
    });
    expect(triggerPlanEvaluatorIds(plan)).toEqual(["monitor_1"]);
  });

  /** @scenario "A trace condition on an evaluations statement is checked on the settled trace" */
  it("turns a trace subquery into the plan's trace filter", () => {
    const plan = planOf({
      view: "evaluations",
      conditions: [failed, condition("TraceId IN (SELECT ...)", traceIdIn("traces", [costOver]))],
    });

    expect(plan.traceFilter).toBe("(cost:>0.5)");
    expect(plan.needsClickHouse).toBe(false);
  });

  /** @scenario "A condition the trace filter language cannot say needs ClickHouse" */
  it("sends a text search to the micro-batch", () => {
    const search = condition(
      "positionCaseInsensitive(CapturedOutput, 'refund') > 0",
      call(
        "greater",
        call("positionCaseInsensitive", column("CapturedOutput"), literal("refund")),
        literal(0),
      ),
    );
    const plan = planOf({ view: "traces", conditions: [costOver, search] });

    expect(plan.conditions[1]?.runsOn).toBe("microbatch");
    expect(plan.needsClickHouse).toBe(true);
    expect(plan.traceFilter).toBe("cost:>0.5");
  });

  /** @scenario "A statement selecting a value aliased value is a value statement and derives the ALERT kind" */
  it("reads a selection aliased value as a value statement", () => {
    const plan = planOf({
      view: "evaluations",
      conditions: [isMonitor, inPeriod],
      selections: [
        select("countIf(Passed = 0) / count() AS value", "value"),
        select("count() AS n", "n"),
      ],
    });

    expect(plan.shape).toBe("value");
    expect(plan.value).toEqual({ groupBy: [], counts: true });
    expect(plan.usesPeriod).toBe(true);
    expect(triggerKindForShape(plan.shape)).toBe("ALERT");
    expect(triggerKindForShape("rows")).toBe("AUTOMATION");
  });

  /** @scenario "A statement on another view, with no id or value, or with its own LIMIT is refused" */
  it.each([
    { view: "spans", selections: [select("TraceId")], hasLimit: false, reason: "view" },
    { view: "traces", selections: [select("TraceName")], hasLimit: false, reason: "shape" },
    { view: "traces", selections: [select("TraceId")], hasLimit: true, reason: "limit" },
  ])("refuses $reason", ({ view, selections, hasLimit, reason }) => {
    const result = deriveTriggerMatchPlan({ view, conditions: [costOver], selections, hasLimit });

    expect(result).toMatchObject({ ok: false, refusal: { reason } });
  });

  /** @scenario "A value statement that ignores the period, or groups by an expression it does not select, is refused" */
  it("refuses a value statement with no period as window and an unselected group as group", () => {
    const value = select("avg(Score) AS value", "value");
    const noPeriod = deriveTriggerMatchPlan({
      view: "evaluations",
      conditions: [isMonitor],
      selections: [value],
      hasLimit: false,
    });
    const unselectedGroup = deriveTriggerMatchPlan({
      view: "evaluations",
      conditions: [isMonitor, inPeriod],
      selections: [value],
      hasLimit: false,
      groupBy: ["Model"],
    });
    const grouped = planOf({
      view: "evaluations",
      conditions: [isMonitor, inPeriod],
      selections: [select("Model"), value],
      groupBy: ["Model"],
    });

    expect(noPeriod).toMatchObject({ ok: false, refusal: { reason: "window" } });
    expect(unselectedGroup).toMatchObject({ ok: false, refusal: { reason: "group" } });
    expect(grouped.value).toEqual({ groupBy: ["Model"], counts: false });
  });

  /** @scenario "A trace subquery with its own LIMIT or HAVING is checked in ClickHouse" */
  it("sends a trace subquery that cuts its own rows to the micro-batch", () => {
    const limited: LangWatchQLExpression = call("in", column("TraceId"), {
      kind: "subquery",
      view: "traces",
      columns: ["TraceId"],
      conditions: [costOver],
      narrowed: true,
    });
    const plan = planOf({
      view: "evaluations",
      conditions: [failed, condition("TraceId IN (SELECT ... LIMIT 1)", limited)],
    });

    expect(plan.conditions[1]).toMatchObject({ kind: "custom", runsOn: "microbatch" });
    expect(plan.traceFilter).toBeNull();
    expect(plan.needsClickHouse).toBe(true);
  });

  /** @scenario "A rows statement that filters after the WHERE is refused" */
  it("refuses a HAVING on a rows statement", () => {
    const result = deriveTriggerMatchPlan({
      view: "traces",
      conditions: [costOver],
      selections: [select("TraceId")],
      hasLimit: false,
      groupBy: ["TraceId"],
      afterWhere: ["count() > 5"],
    });

    expect(result).toMatchObject({ ok: false, refusal: { reason: "having" } });
  });

  /** @scenario "A rows statement bound by the dashboard period is refused" */
  it("refuses a rows statement that compares with a period parameter", () => {
    const result = deriveTriggerMatchPlan({
      view: "evaluations",
      conditions: [failed, inPeriod],
      selections: [select("TraceId")],
      hasLimit: false,
    });

    expect(result).toMatchObject({ ok: false, refusal: { reason: "period" } });
  });

  /** @scenario "A rows statement bound by the dashboard period is refused" */
  it("refuses a period parameter inside a trace subquery, and keeps one without", () => {
    const inSubquery = condition(
      "TraceId IN (SELECT ...)",
      traceIdIn("traces", [costOver, inPeriod]),
    );
    const result = deriveTriggerMatchPlan({
      view: "evaluations",
      conditions: [failed, inSubquery],
      selections: [select("TraceId")],
      hasLimit: false,
    });
    const plain = condition("TraceId IN (SELECT ...)", traceIdIn("traces", [costOver]));

    expect(result).toMatchObject({ ok: false, refusal: { reason: "period" } });
    expect(planOf({ view: "evaluations", conditions: [failed, plain] }).traceFilter).toBe(
      "(cost:>0.5)",
    );
  });

  /** @scenario "A GROUP BY ALL value statement selecting another aggregate is refused" */
  it("refuses GROUP BY ALL with an aggregate besides value and n, and keeps plain columns", () => {
    const value = select("avg(Score) AS value", "value");
    const total = deriveTriggerMatchPlan({
      view: "evaluations",
      conditions: [isMonitor, inPeriod],
      selections: [select("EvaluatorName"), select("sum(CostUsd) AS total", "total"), value],
      hasLimit: false,
      groupBy: ["ALL"],
    });
    const plain = planOf({
      view: "evaluations",
      conditions: [isMonitor, inPeriod],
      selections: [select("EvaluatorName"), value, select("count() AS n", "n")],
      groupBy: ["ALL"],
    });

    expect(total).toMatchObject({ ok: false, refusal: { reason: "group" } });
    expect(plain.value).toEqual({ groupBy: ["EvaluatorName"], counts: true });
  });

  it("counts a statement with only the guard as having no written condition", () => {
    expect(triggerPlanHasCondition(planOf({ view: "evaluations", conditions: [] }))).toBe(false);
  });
});

describe("matchesTriggerEvaluationRow", () => {
  const plan = planOf({ view: "evaluations", conditions: [isMonitor, failed] });

  /** @scenario "An evaluation result that passes the evaluation-event conditions records a match" */
  it("holds for a failing online result of the evaluation", () => {
    expect(matchesTriggerEvaluationRow({ plan, row: ROW })).toBe(true);
  });

  /** @scenario "A result that does not pass the evaluation-event conditions records nothing" */
  it.each([
    { name: "a passing result", row: { ...ROW, passed: true } },
    { name: "another evaluation's result", row: { ...ROW, evaluatorId: "monitor_2" } },
    { name: "a result with no verdict", row: { ...ROW, passed: null } },
  ])("does not hold for $name", ({ row }) => {
    expect(matchesTriggerEvaluationRow({ plan, row })).toBe(false);
  });

  /** @scenario "Backfill and audit results never fire and guardrail results do" */
  it.each([
    { origin: "backfill", isGuardrail: false, holds: false },
    { origin: "audit", isGuardrail: false, holds: false },
    { origin: null, isGuardrail: true, holds: true },
    { origin: null, isGuardrail: false, holds: false },
  ])(
    "holds $holds for origin $origin, guardrail $isGuardrail",
    ({ origin, isGuardrail, holds }) => {
      expect(matchesTriggerEvaluationRow({ plan, row: { ...ROW, origin, isGuardrail } })).toBe(
        holds,
      );
    },
  );

  it("compares lists and numbers as SQL does", () => {
    const listed = planOf({
      view: "evaluations",
      conditions: [
        condition("Label IN ('a', 'b')", call("in", column("Label"), literal(["a", "b"]))),
        condition("Score < 0.5", call("less", column("Score"), literal(0.5))),
      ],
    });

    expect(matchesTriggerEvaluationRow({ plan: listed, row: { ...ROW, label: "b" } })).toBe(true);
    expect(matchesTriggerEvaluationRow({ plan: listed, row: { ...ROW, label: "c" } })).toBe(false);
    expect(
      matchesTriggerEvaluationRow({ plan: listed, row: { ...ROW, label: "a", score: 0.9 } }),
    ).toBe(false);
  });
});
