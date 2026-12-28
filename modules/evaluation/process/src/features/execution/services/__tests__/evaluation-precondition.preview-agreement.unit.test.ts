/**
 * @vitest-environment node
 *
 * Every field the precondition editor offers, run on the execution path: a condition the preview
 * shows as matching must let the evaluation run, and one it shows as missing must not.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
import {
  PRECONDITION_FIELD_RULES,
  PRECONDITION_OFFERED_FIELDS,
  type PreconditionField,
  type PreconditionRule,
} from "@langwatch/analytics-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { EvaluationTraceEvent } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { EvaluationPreconditionService } from "../evaluation-precondition.service.ts";

type TraceSide = Readonly<{
  data: Partial<ExecuteEvaluationCommandData>;
  events?: EvaluationTraceEvent[];
}>;

/** A value the field resolves to on `present`, and a trace where it resolves to something else. */
type FieldCase = Readonly<{
  value: string;
  key?: string;
  present: TraceSide;
  /** Null when no trace at arrival can miss it: annotations are added after the trace. */
  absent: TraceSide | null;
}>;

const feedback = (metric: string, detail: string): EvaluationTraceEvent[] => [
  {
    eventType: "thumbs_up_down",
    metrics: [{ key: metric, value: 1 }],
    details: [{ key: detail, value: "great" }],
  },
];

const CASES: Record<string, FieldCase> = {
  input: {
    value: "refund",
    present: { data: { computedInput: "refund" } },
    absent: { data: { computedInput: "hello" } },
  },
  output: {
    value: "sorry",
    present: { data: { computedOutput: "sorry" } },
    absent: { data: { computedOutput: "done" } },
  },
  "traces.origin": {
    value: "simulation",
    present: { data: { origin: "simulation" } },
    absent: { data: { origin: "application" } },
  },
  "traces.error": {
    value: "true",
    present: { data: { hasError: true } },
    absent: { data: { hasError: false } },
  },
  "metadata.user_id": {
    value: "user_1",
    present: { data: { userId: "user_1" } },
    absent: { data: { userId: "user_2" } },
  },
  "metadata.thread_id": {
    value: "thread_1",
    present: { data: { threadId: "thread_1" } },
    absent: { data: { threadId: "thread_2" } },
  },
  "metadata.customer_id": {
    value: "customer_1",
    present: { data: { customerId: "customer_1" } },
    absent: { data: { customerId: "customer_2" } },
  },
  "metadata.labels": {
    value: "beta",
    present: { data: { labels: ["alpha", "beta"] } },
    absent: { data: { labels: ["alpha"] } },
  },
  "metadata.prompt_ids": {
    value: "prompt_1",
    present: { data: { promptIds: ["prompt_1"] } },
    absent: { data: { promptIds: ["prompt_2"] } },
  },
  "metadata.value": {
    value: "gold",
    key: "tier",
    present: { data: { customMetadata: { tier: "gold" } } },
    absent: { data: { customMetadata: { tier: "silver" } } },
  },
  "spans.type": {
    value: "rag",
    present: { data: { spanTypes: ["llm", "rag"] } },
    absent: { data: { spanTypes: ["llm"] } },
  },
  "spans.model": {
    value: "gpt-5",
    present: { data: { spanModels: ["gpt-5"] } },
    absent: { data: { spanModels: ["claude"] } },
  },
  "topics.topics": {
    value: "topic_1",
    present: { data: { topicId: "topic_1" } },
    absent: { data: { topicId: "topic_2" } },
  },
  "topics.subtopics": {
    value: "subtopic_1",
    present: { data: { subTopicId: "subtopic_1" } },
    absent: { data: { subTopicId: "subtopic_2" } },
  },
  "events.event_type": {
    value: "thumbs_up_down",
    present: { data: {}, events: feedback("vote", "comment") },
    absent: { data: {}, events: [] },
  },
  "events.metrics.key": {
    value: "vote",
    key: "thumbs_up_down",
    present: { data: {}, events: feedback("vote", "comment") },
    absent: { data: {}, events: feedback("score", "comment") },
  },
  "events.event_details.key": {
    value: "comment",
    key: "thumbs_up_down",
    present: { data: {}, events: feedback("vote", "comment") },
    absent: { data: {}, events: feedback("vote", "reason") },
  },
  "annotations.hasAnnotation": {
    value: "false",
    present: { data: {} },
    absent: null,
  },
};

const service = EvaluationPreconditionService.create();

function conditionValue(rule: PreconditionRule, value: string): string {
  return rule === "matches_regex" ? `^${value}$` : value;
}

function runs(input: {
  field: PreconditionField;
  rule: PreconditionRule;
  fieldCase: FieldCase;
  side: TraceSide;
}) {
  const { field, rule, fieldCase, side } = input;
  return service.areMet({
    data: { origin: "application", ...side.data } as ExecuteEvaluationCommandData,
    preconditions: [
      {
        field,
        rule,
        value: conditionValue(rule, fieldCase.value),
        ...(fieldCase.key ? { key: fieldCase.key } : {}),
      },
    ],
    spans: [],
    events: side.events ?? null,
  });
}

/** A field with no case above fails "has a case here for each one" and every run below. */
const MISSING_CASE: FieldCase = { value: "\u0000no case", present: { data: {} }, absent: null };

type AgreementRow = Readonly<{
  field: PreconditionField;
  rule: PreconditionRule;
  fieldCase: FieldCase;
  side: TraceSide;
  shown: "matching" | "not matching";
  expected: boolean;
}>;

/** Each offered field with each rule it allows, on its present trace and on its absent one. */
const AGREEMENT_ROWS: AgreementRow[] = PRECONDITION_OFFERED_FIELDS.flatMap((field) => {
  const fieldCase = CASES[field] ?? MISSING_CASE;
  return PRECONDITION_FIELD_RULES[field].flatMap((rule) => {
    const holdsWhenPresent = rule !== "not_contains";
    const sides: [TraceSide | null, boolean][] = [
      [fieldCase.present, holdsWhenPresent],
      [fieldCase.absent, !holdsWhenPresent],
    ];
    return sides.flatMap(([side, expected]) =>
      side
        ? [
            {
              field,
              rule,
              fieldCase,
              side,
              expected,
              shown: expected ? "matching" : "not matching",
            } as const,
          ]
        : [],
    );
  });
});

describe("given every field the precondition editor offers", () => {
  /** @scenario "Every field the editor offers decides the run the way the preview shows it" */
  it("has a case here for each one", () => {
    expect(Object.keys(CASES).toSorted()).toEqual([...PRECONDITION_OFFERED_FIELDS].toSorted());
  });

  /** @scenario "Every field the editor offers decides the run the way the preview shows it" */
  it.each(AGREEMENT_ROWS)("$field $rule on a trace the preview shows as $shown", (row) => {
    expect(runs(row)).toBe(row.expected);
  });
});
