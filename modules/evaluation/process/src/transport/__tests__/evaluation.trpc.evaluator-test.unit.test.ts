/**
 * @vitest-environment node
 * An evaluator tested on rows, called through a mounted router.
 * @see modules/evaluation/specs/evaluator-test-on-rows.feature
 */
import { createTrpcRuntime } from "@langwatch/api/trpc";
import type { EvaluationApi, EvaluatorTestResult } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { evaluationTrpcTransport } from "../evaluation.trpc.ts";

type TestContext = { actor: { id: string } };

const ANSWERED: EvaluatorTestResult = {
  rows: [
    {
      rowId: "row-1",
      variables: { output: "It ships today." },
      status: "processed",
      passed: true,
      score: null,
      label: null,
      details: "It says when it ships.",
      costUsd: 0.0004,
      expected: "pass",
      agrees: true,
    },
  ],
  agreement: { matched: 1, compared: 1 },
  totalCostUsd: 0.0004,
  hasLateCosts: false,
};

const INPUT = {
  projectId: "project-1",
  draft: {
    evaluatorType: "langevals/llm_boolean",
    settings: { prompt: "Does {{output}} say when?" },
  },
  rows: [
    {
      id: "row-1",
      variables: { output: "It ships today." },
      expected: "pass",
      traceId: "trace-1",
    },
  ],
};

function harness(held: readonly string[]) {
  const testEvaluator = vi.fn<EvaluationApi["testEvaluator"]>(async () => ANSWERED);
  const app = createApiFixture<EvaluationApi>({ testEvaluator });
  const trpc = initTRPC.context<TestContext>().create();
  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits: (permission) => held.includes(permission) }),
  }).mount(evaluationTrpcTransport, () => app);
  return { caller: router.createCaller({ actor: { id: "member-1" } }), testEvaluator };
}

describe("given a member who tests an evaluator on rows", () => {
  /** @scenario "Testing an evaluator on rows needs managing evaluations and viewing traces" */
  it("runs the rows as that member and answers each one", async () => {
    const { caller, testEvaluator } = harness(["evaluations:manage", "traces:view"]);

    await expect(caller.testEvaluator(INPUT)).resolves.toEqual(ANSWERED);
    expect(testEvaluator).toHaveBeenCalledExactlyOnceWith({
      input: expect.objectContaining({ projectId: "project-1", rows: INPUT.rows }),
      by: { id: "member-1" },
    });
  });

  /** @scenario "Testing an evaluator on rows needs managing evaluations and viewing traces" */
  it.each([["evaluations:manage"], ["traces:view"]])(
    "refuses a member who holds %s alone, and runs nothing",
    async (permission) => {
      const { caller, testEvaluator } = harness([permission]);

      await expect(caller.testEvaluator(INPUT)).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(testEvaluator).not.toHaveBeenCalled();
    },
  );
});
