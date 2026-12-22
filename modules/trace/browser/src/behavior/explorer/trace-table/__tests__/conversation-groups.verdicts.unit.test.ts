/** @see modules/trace/specs/conversation-evaluation-verdicts.feature */
import { describe, expect, it } from "vitest";

import { NO_TRACE_EVENTS, type TraceEvalResult, type TraceListItem } from "../../types/trace.ts";
import { groupTracesByConversation } from "../conversation-groups.ts";

const evaluation = (overrides: Partial<TraceEvalResult>): TraceEvalResult => ({
  evaluatorId: "evaluator",
  evaluatorName: "Evaluator",
  status: "processed",
  score: null,
  passed: null,
  label: null,
  ...overrides,
});

const turn = (traceId: string, evaluations: TraceEvalResult[]): TraceListItem => ({
  traceId,
  conversationId: "conversation-1",
  timestamp: 0,
  name: "turn",
  serviceName: "svc",
  durationMs: 1,
  totalCost: 0,
  nonBilledCost: 0,
  totalTokens: 0,
  models: [],
  labels: [],
  status: "ok",
  spanCount: 1,
  sizeBytes: 0,
  input: null,
  output: null,
  origin: "application",
  evaluations,
  events: NO_TRACE_EVENTS,
});

describe("groupTracesByConversation", () => {
  describe("when a conversation mixes a verdict with skipped, errored and score-only evaluations", () => {
    /** @scenario "Skipped and errored evaluations are left out of a conversation's verdict total" */
    it("counts only the judged evaluation", () => {
      const [group] = groupTracesByConversation([
        turn("t1", [evaluation({ passed: true }), evaluation({ status: "skipped" })]),
        turn("t2", [evaluation({ status: "error" }), evaluation({ score: 0.4 })]),
      ]);

      expect(group).toMatchObject({ totalEvals: 1, evalsPassedCount: 1, evalsFailedCount: 0 });
    });
  });

  describe("when a conversation holds only skipped evaluations", () => {
    /** @scenario "A conversation with no verdicts shows no verdict total" */
    it("counts no judged evaluations", () => {
      const [group] = groupTracesByConversation([
        turn("t1", [evaluation({ status: "skipped" })]),
        turn("t2", [evaluation({ status: "skipped" })]),
      ]);

      expect(group).toMatchObject({ totalEvals: 0, evalsPassedCount: 0, evalsFailedCount: 0 });
    });
  });
});
