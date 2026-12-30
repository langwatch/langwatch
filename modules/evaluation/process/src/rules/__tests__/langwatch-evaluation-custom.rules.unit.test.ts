/**
 * The older SDK event read through the alias gives the report the older parser gave, field for
 * field and id for id, so redelivery and older SDK versions store what they always stored.
 * @vitest-environment node
 * @see modules/evaluation/specs/otel-evaluation-result.feature
 */
import crypto from "node:crypto";

import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { type SdkEvaluation, sdkEvaluationSchema } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { customEvaluationAttributes } from "../langwatch-evaluation-custom.rules.ts";
import { otelEvaluationReports } from "../otel-evaluation-result.rules.ts";

const TENANT_ID = "project_1";
const TRACE_ID = "aaaa0000000000000000000000000001";
const OCCURRED_AT = 1_700_000_000_000;
const deriveEvaluatorId = (name: string) => `customeval_${name}`;

/** The report the older parser built from one payload, frozen as it was before the alias. */
function olderReport(evaluation: SdkEvaluation): ReportEvaluationCommandData {
  const status = evaluation.status ?? (evaluation.error ? "error" : "processed");
  const hasVerdict = status === "processed";
  const md5 = crypto
    .createHash("md5")
    .update(JSON.stringify({ traceId: TRACE_ID, evaluation }))
    .digest("hex");
  return {
    tenantId: TENANT_ID,
    evaluationId: evaluation.evaluation_id ?? `eval_md5_${md5}`,
    evaluatorId: evaluation.evaluator_id ?? deriveEvaluatorId(evaluation.name),
    evaluatorType: "custom",
    evaluatorName: evaluation.name,
    traceId: TRACE_ID,
    isGuardrail: evaluation.is_guardrail ?? undefined,
    status,
    score: hasVerdict ? (evaluation.score ?? null) : null,
    passed: hasVerdict ? (evaluation.passed ?? null) : null,
    label: hasVerdict ? (evaluation.label ?? null) : null,
    details: evaluation.details ?? null,
    error: evaluation.error?.message ?? null,
    errorDetails: evaluation.error?.stacktrace?.join("\n") ?? null,
    costId: evaluation.cost_id ?? null,
    occurredAt: OCCURRED_AT,
  };
}

function aliasReports(payload: Record<string, unknown>): ReportEvaluationCommandData[] {
  return customEvaluationAttributes({
    traceId: TRACE_ID,
    payload: JSON.stringify(payload),
  }).flatMap((attributes) =>
    otelEvaluationReports({
      tenantId: TENANT_ID,
      traceId: TRACE_ID,
      spanId: "bbbb000000000001",
      identity: "[0]",
      attributes,
      occurredAt: OCCURRED_AT,
      deriveEvaluatorId,
    }),
  );
}

/** Drops the keys whose value is undefined: the stored event never holds them. */
function defined(report: ReportEvaluationCommandData): Record<string, unknown> {
  return Object.fromEntries(Object.entries(report).filter(([, value]) => value !== undefined));
}

const PAYLOADS: [string, Record<string, unknown>][] = [
  ["a name alone", { name: "toxicity" }],
  [
    "a full processed result",
    { name: "toxicity", score: 0.1, passed: true, label: "ok", details: "fine" },
  ],
  [
    "every field the Python SDK writes, nulls included",
    {
      evaluation_id: "eval_1",
      span_id: "bbbb000000000001",
      name: "correctness",
      type: "custom",
      is_guardrail: null,
      status: "processed",
      passed: false,
      score: 0,
      label: "",
      details: "",
      error: null,
      timestamps: null,
    },
  ],
  [
    "a sender's evaluator id and guardrail flag",
    { name: "pii", evaluator_id: "evaluator_1", is_guardrail: false },
  ],
  ["an empty evaluator id", { name: "pii", evaluator_id: "" }],
  ["a blank evaluator id", { name: "pii", evaluator_id: "  " }],
  ["a guardrail that passed", { name: "pii", is_guardrail: true, passed: true }],
  [
    "an error with a stack trace and no status",
    { name: "judge", score: 1, error: { message: "boom", stacktrace: ["a", "b"] } },
  ],
  [
    "an error with an empty stack trace",
    { name: "judge", error: { message: "boom", stacktrace: [] } },
  ],
  [
    "an error beside status processed",
    { name: "judge", status: "processed", score: 1, error: { message: "late" } },
  ],
  ["status error with no error", { name: "judge", status: "error", passed: true }],
  [
    "status skipped with a stray verdict",
    { name: "judge", status: "skipped", score: 1, label: "x", passed: true },
  ],
  ["a cost id", { name: "judge", cost_id: "cost_1" }],
  [
    "keys the older schema never named",
    { name: "judge", cost: { amount: 1, currency: "USD" }, extra: [1, 2] },
  ],
  ["a long fractional and a large score", { name: "judge", score: 0.30000000000000004 }],
  ["a large score", { name: "judge", score: 1e21 }],
  ["a negative score", { name: "judge", score: -2.5 }],
];

describe("given an older langwatch.evaluation.custom payload", () => {
  describe.each(PAYLOADS)("when it carries %s", (_case, payload) => {
    /** @scenario "An older SDK event stores what it stored before the alias" */
    it("reports what the older parser reported, with the same evaluation id", () => {
      const evaluation = sdkEvaluationSchema.parse(payload);

      expect(aliasReports(payload).map(defined)).toEqual([defined(olderReport(evaluation))]);
    });
  });

  describe("when the payload names nothing", () => {
    /** @scenario "An older SDK event whose payload does not parse is no evaluation" */
    it("reports nothing", () => {
      expect(aliasReports({ score: 1 })).toEqual([]);
    });
  });
});
