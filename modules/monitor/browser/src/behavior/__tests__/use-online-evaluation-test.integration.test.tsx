/**
 * @vitest-environment jsdom
 *
 * Where the budgets stood on the latest answer of a test, whichever row it was for.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useOnlineEvaluationTest } from "../use-online-evaluation-test.ts";

const COMPANY_BUDGET = { name: "Company AI", resumesAt: null };
const answers = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock("../monitor-api.ts", () => ({
  monitorApi: { evaluations: { testOnlineEvaluation: { useMutation: () => answers } } },
}));

const input = {
  draft: {
    statement: "SELECT TraceId, CapturedInput AS input FROM traces",
    write: {
      type: "evaluator",
      config: {},
      failOn: null,
      decisionAsks: null,
      evaluatorType: "langevals/llm_judge",
      settings: {},
      engine: { kind: "llm_judge", resultType: "pass_fail" },
    },
  },
  reads: { limit: 5 },
} satisfies Parameters<ReturnType<typeof useOnlineEvaluationTest>["startOne"]>[0];

/** @scenario "Test it says when a spent budget skips the live runs" */
it("drops an earlier answer's spent budget once a later one finds room", async () => {
  const answer = { traces: [], hasMore: false, totalCostUsd: 0, hasLateCosts: false };
  answers.mutateAsync
    .mockResolvedValueOnce({ ...answer, budgetStop: COMPANY_BUDGET })
    .mockResolvedValueOnce(answer);
  const { result } = renderHook(() => useOnlineEvaluationTest({ projectId: "project_1" }));

  await act(() => result.current.startOne(input, { traceId: "trace-a" }));
  expect(result.current.budgetStopOf(input.draft)).toEqual(COMPANY_BUDGET);

  await act(() => result.current.startOne(input, { traceId: "trace-b" }));
  expect(result.current.budgetStopOf(input.draft)).toBeUndefined();
});

/** @scenario "Test it says when a spent budget skips the live runs" */
it("keeps a later request's answer when an earlier one arrives after it", async () => {
  const answer = { traces: [], hasMore: false, totalCostUsd: 0, hasLateCosts: false };
  let answerFirst = (_result: unknown): void => {};
  answers.mutateAsync
    .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
    .mockResolvedValueOnce({ ...answer, budgetStop: COMPANY_BUDGET });
  const { result } = renderHook(() => useOnlineEvaluationTest({ projectId: "project_1" }));

  let first = Promise.resolve();
  act(() => void (first = result.current.startOne(input, { traceId: "trace-a" })));
  await act(() => result.current.startOne(input, { traceId: "trace-b" }));
  await act(async () => {
    answerFirst(answer);
    await first;
  });

  expect(result.current.budgetStopOf(input.draft)).toEqual(COMPANY_BUDGET);
});
