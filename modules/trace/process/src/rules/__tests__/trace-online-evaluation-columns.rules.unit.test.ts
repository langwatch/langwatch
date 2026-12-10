import { describe, expect, it } from "vitest";

import { createTestSpan } from "../../eventing/__tests__/trace-summary-test.fixtures.ts";
import {
  evaluationsMapOf,
  deriveOnlineEvaluationSlug,
  spanColumnsAfter,
  TOOL_NAME_MAX_LENGTH,
  TOOL_NAMES_MAX,
  withEvaluationResult,
} from "../trace-online-evaluation-columns.rules.ts";

function toolSpan(name: string, declared?: string) {
  return createTestSpan({
    name,
    spanAttributes: {
      "langwatch.span.type": "tool",
      ...(declared ? { "gen_ai.tool.name": declared } : {}),
    },
  });
}

function foldSpans(spans: ReturnType<typeof createTestSpan>[]) {
  return spans.reduce<ReturnType<typeof spanColumnsAfter>>(
    (state, span) => spanColumnsAfter({ state, span }),
    {},
  );
}

function outcome(
  overrides: Partial<Parameters<typeof withEvaluationResult>[0]["outcome"]> & {
    sourceEventId?: string;
  },
) {
  return {
    status: "processed" as const,
    passed: null,
    label: null,
    onlineEvaluationSlug: "task-resolved",
    evaluationOccurredAt: 1_000,
    sourceEventId: "evt-1",
    ...overrides,
  };
}

describe("the tool names a trace keeps", () => {
  /** @scenario "A tool span adds its tool name to the trace" */
  it("adds a tool span's declared tool name", () => {
    expect(foldSpans([toolSpan("tool-call", "issue_refund")]).toolNames).toEqual(["issue_refund"]);
  });

  /** @scenario "A tool span without a declared tool name adds its span name" */
  it("adds the span name of an execute_tool span with no declared tool name", () => {
    const span = createTestSpan({
      name: "get_order",
      spanAttributes: { "gen_ai.operation.name": "execute_tool" },
    });
    expect(foldSpans([span]).toolNames).toEqual(["get_order"]);
  });

  /** @scenario "Each tool is kept once, sorted" */
  it("keeps each tool once, sorted", () => {
    expect(
      foldSpans([toolSpan("search"), toolSpan("get_order"), toolSpan("search")]).toolNames,
    ).toEqual(["get_order", "search"]);
  });

  /** @scenario "A span that is not a tool call adds no tool name" */
  it("adds nothing for an llm span", () => {
    const span = createTestSpan({ name: "chat", spanAttributes: { "langwatch.span.type": "llm" } });
    expect(foldSpans([span]).toolNames).toBeUndefined();
  });

  /** @scenario "A trace keeps a bounded list of tool names" */
  it("keeps the first tools it saw and cuts a long name", () => {
    const long = "x".repeat(TOOL_NAME_MAX_LENGTH + 50);
    const spans = [
      toolSpan(long),
      ...Array.from({ length: TOOL_NAMES_MAX + 5 }, (_, index) =>
        toolSpan(`tool-${String(index).padStart(3, "0")}`),
      ),
    ];
    const toolNames = foldSpans(spans).toolNames ?? [];
    expect(toolNames).toHaveLength(TOOL_NAMES_MAX);
    expect(toolNames).toContain("x".repeat(TOOL_NAME_MAX_LENGTH));
    expect(toolNames).not.toContain(`tool-${String(TOOL_NAMES_MAX + 4).padStart(3, "0")}`);
  });
});

describe("whether a trace's conversation ended", () => {
  /** @scenario "A span setting the reserved field ends the conversation" */
  it.each([true, "true", "TRUE"])("ends on langwatch.conversation.ended %s", (value) => {
    const span = createTestSpan({ spanAttributes: { "langwatch.conversation.ended": value } });
    expect(foldSpans([span]).conversationEnded).toBe(true);
  });

  /** @scenario "A false or unreadable end leaves the conversation open" */
  it.each([false, "false", "no", 1])("stays open on %s", (value) => {
    const span = createTestSpan({ spanAttributes: { "langwatch.conversation.ended": value } });
    expect(foldSpans([span]).conversationEnded).toBeUndefined();
  });

  /** @scenario "A later span cannot reopen an ended conversation" */
  it("stays ended when a later span says false", () => {
    const ended = createTestSpan({ spanAttributes: { "langwatch.conversation.ended": true } });
    const later = createTestSpan({ spanAttributes: { "langwatch.conversation.ended": false } });
    expect(foldSpans([ended, later]).conversationEnded).toBe(true);
  });
});

describe("the Evaluations map", () => {
  /** @scenario "A judged online evaluation puts its label under its slug" */
  it("holds the label under the slug", () => {
    const map = evaluationsMapOf({ a: outcome({ label: "unresolved", passed: false }) });
    expect(map).toEqual({ "task-resolved": "unresolved" });
  });

  /** @scenario "A judged result without a label puts its verdict" */
  it("holds pass or fail when there is no label", () => {
    const map = evaluationsMapOf({
      a: outcome({ onlineEvaluationSlug: "is-polite", passed: true }),
      b: outcome({ onlineEvaluationSlug: "no-pii", passed: false, sourceEventId: "evt-2" }),
    });
    expect(map).toEqual({ "is-polite": "pass", "no-pii": "fail" });
  });

  /** @scenario "The latest judged result of an online evaluation wins" */
  it("keeps the result judged last, whatever order the results arrive in", () => {
    const later = outcome({ label: "resolved", evaluationOccurredAt: 2_000, sourceEventId: "e2" });
    const earlier = outcome({ label: "unresolved", evaluationOccurredAt: 1_000 });
    const afterLater = withEvaluationResult({ evaluations: {}, outcome: later });
    const afterBoth = withEvaluationResult({ evaluations: afterLater, outcome: earlier });
    expect(afterBoth).toEqual({ "task-resolved": { value: "resolved", occurredAt: 2_000 } });
    expect(evaluationsMapOf({ a: later, b: earlier })).toEqual({ "task-resolved": "resolved" });
  });

  /** @scenario "A judged online evaluation puts its label under its slug" */
  it.each(["constructor", "toString", "__proto__"])("holds a result under the slug %s", (slug) => {
    const map = evaluationsMapOf({ a: outcome({ onlineEvaluationSlug: slug, passed: true }) });
    expect(Object.entries(map)).toEqual([[slug, "pass"]]);
  });

  /** @scenario "Two results judged at the same moment resolve the same way in any order" */
  it("keeps the same result for a tie whatever order the results arrive in", () => {
    const no = outcome({ label: "no", evaluationOccurredAt: 1_000, sourceEventId: "e1" });
    const yes = outcome({ label: "yes", evaluationOccurredAt: 1_000, sourceEventId: "e2" });
    const noFirst = withEvaluationResult({
      evaluations: withEvaluationResult({ evaluations: {}, outcome: no }),
      outcome: yes,
    });
    const yesFirst = withEvaluationResult({
      evaluations: withEvaluationResult({ evaluations: {}, outcome: yes }),
      outcome: no,
    });
    expect(noFirst).toEqual({ "task-resolved": { value: "yes", occurredAt: 1_000 } });
    expect(yesFirst).toEqual(noFirst);
    expect(evaluationsMapOf({ a: yes, b: no })).toEqual({ "task-resolved": "yes" });
    expect(evaluationsMapOf({ a: no, b: yes })).toEqual({ "task-resolved": "yes" });
  });

  /** @scenario "A run that judged nothing leaves the map as it was" */
  it.each([
    outcome({ status: "error", evaluationOccurredAt: 5_000 }),
    outcome({ status: "skipped", evaluationOccurredAt: 5_000 }),
    outcome({ passed: null, label: null, evaluationOccurredAt: 5_000 }),
  ])("leaves the map unchanged for a run that judged nothing (%o)", (run) => {
    const held = { "task-resolved": { value: "resolved", occurredAt: 1_000 } };
    expect(withEvaluationResult({ evaluations: held, outcome: run })).toBe(held);
  });

  /** @scenario "An audit run, or a run recorded without an origin, stays out of the map" */
  it("names no slug for an audit run or a run with no origin", () => {
    expect(
      deriveOnlineEvaluationSlug({ evaluatorSlug: "task-resolved", origin: "audit" }),
    ).toBeUndefined();
    expect(
      deriveOnlineEvaluationSlug({ evaluatorSlug: "task-resolved", origin: null }),
    ).toBeUndefined();
    expect(deriveOnlineEvaluationSlug({ evaluatorSlug: "task-resolved", origin: "online" })).toBe(
      "task-resolved",
    );
    expect(deriveOnlineEvaluationSlug({ evaluatorSlug: "task-resolved", origin: "backfill" })).toBe(
      "task-resolved",
    );
  });

  /** @scenario "An evaluation an SDK reported stays out of the map" */
  it("keeps a result with no slug out of the map", () => {
    expect(
      deriveOnlineEvaluationSlug({ evaluatorSlug: undefined, origin: "online" }),
    ).toBeUndefined();
    expect(evaluationsMapOf({ a: outcome({ onlineEvaluationSlug: null, passed: true }) })).toEqual(
      {},
    );
  });

  /** @scenario "A slug too long for an outcome stays out rather than being cut" */
  it("names no slug longer than the outcome text bound", () => {
    expect(
      deriveOnlineEvaluationSlug({ evaluatorSlug: "s".repeat(257), origin: "online" }),
    ).toBeUndefined();
  });
});
