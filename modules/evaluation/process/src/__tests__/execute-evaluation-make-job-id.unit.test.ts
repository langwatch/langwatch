import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { ExecuteEvaluationCommand } from "../eventing/evaluation-execution.intent.ts";

function makePayload(
  overrides: Partial<ExecuteEvaluationCommandData> = {},
): ExecuteEvaluationCommandData {
  return {
    tenantId: "project-1",
    traceId: "trace-1",
    evaluationId: "eval-1",
    evaluatorId: "mon-1",
    evaluatorType: "custom/basic",
    occurredAt: Date.now(),
    ...overrides,
  };
}

describe("ExecuteEvaluationCommand.makeJobId", () => {
  describe("when no thread debouncing is configured", () => {
    it("returns trace-scoped job ID", () => {
      const jobId = ExecuteEvaluationCommand.makeJobId(makePayload());

      expect(jobId).toBe("exec:project-1:trace-1:mon-1");
    });
  });

  describe("when threadIdleTimeout is set with threadId", () => {
    it("returns thread-scoped job ID for dedup", () => {
      const jobId = ExecuteEvaluationCommand.makeJobId(
        makePayload({
          threadIdleTimeout: 30,
          threadId: "thread-abc",
        }),
      );

      expect(jobId).toBe("exec:project-1:thread:thread-abc:mon-1");
    });
  });

  describe("when threadIdleTimeout is set but threadId is missing", () => {
    it("falls back to trace-scoped job ID", () => {
      const jobId = ExecuteEvaluationCommand.makeJobId(
        makePayload({
          threadIdleTimeout: 30,
        }),
      );

      expect(jobId).toBe("exec:project-1:trace-1:mon-1");
    });
  });

  describe("when it is a conversation's quiet end for one trace", () => {
    /** @scenario "The trigger sends a quiet end for each trace of the conversation" */
    it("keys the job on its trace, so a later trace never folds into the first", () => {
      const end = (traceId: string) =>
        ExecuteEvaluationCommand.makeJobId(
          makePayload({
            traceId,
            threadIdleTimeout: 30,
            threadId: "thread-abc",
            conversation: { stage: "ended" },
          }),
        );

      expect(end("trace-1")).toBe("exec:project-1:end:trace-1:mon-1");
      expect(end("trace-2")).toBe("exec:project-1:end:trace-2:mon-1");
    });
  });

  describe("when threadIdleTimeout is 0", () => {
    it("falls back to trace-scoped job ID", () => {
      const jobId = ExecuteEvaluationCommand.makeJobId(
        makePayload({
          threadIdleTimeout: 0,
          threadId: "thread-abc",
        }),
      );

      expect(jobId).toBe("exec:project-1:trace-1:mon-1");
    });
  });
});

describe("ExecuteEvaluationCommand.getAggregateId", () => {
  const threaded = { threadIdleTimeout: 30, threadId: "thread-abc" };

  describe("when two traces of one thread queue a thread-level evaluation", () => {
    /** @scenario "A thread-level evaluation's commands share one queue group per thread and evaluator" */
    it("groups both commands by the thread and the evaluator", () => {
      const first = makePayload({ ...threaded, traceId: "trace-1", evaluationId: "eval-1" });
      const second = makePayload({ ...threaded, traceId: "trace-2", evaluationId: "eval-2" });

      expect(ExecuteEvaluationCommand.getAggregateId(first)).toBe("thread:thread-abc:mon-1");
      expect(ExecuteEvaluationCommand.getAggregateId(second)).toBe("thread:thread-abc:mon-1");
    });

    it("keeps a retry, a conversation check, a micro-batch match and a trace-level run in their evaluation's group", () => {
      const own = [
        makePayload({ ...threaded, attempt: 2 }),
        makePayload({ ...threaded, conversation: { stage: "ended" } }),
        makePayload({ ...threaded, conversation: { stage: "arrival" } }),
        makePayload({ ...threaded, microbatch: { variables: null } }),
        makePayload({ threadId: "thread-abc" }),
      ];

      expect(own.map((payload) => ExecuteEvaluationCommand.getAggregateId(payload))).toEqual([
        "eval-1",
        "eval-1",
        "eval-1",
        "eval-1",
        "eval-1",
      ]);
    });
  });
});
