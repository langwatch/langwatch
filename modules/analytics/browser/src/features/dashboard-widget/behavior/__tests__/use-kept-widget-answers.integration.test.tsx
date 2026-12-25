// @vitest-environment jsdom
/**
 * What the page keeps of a reader's widget answers: how many, how large, how long, and that a
 * new session finds none. The real query cache; only the clock is the test's.
 * @see modules/analytics/specs/dashboard-widget-frame-states.feature
 */
import type { ChartQueryResult } from "@langwatch/analytics-contract/chart-frame-protocol";
import { createUiQueryClient, resetUiQueries } from "@langwatch/browser/query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  KEPT_ANSWER_MAX_ROWS,
  KEPT_ANSWER_MS,
  KEPT_ANSWERS_MAX,
  useKeptWidgetAnswers,
} from "../use-kept-widget-answers.ts";

const resultOf = (rowCount: number): ChartQueryResult => ({
  columns: [{ name: "n", type: "UInt64" }],
  rows: Array.from({ length: rowCount }, (_, n) => ({ n })),
  statistics: {},
  diagnostics: [],
  followsTimeWindow: true,
  followsGranularity: true,
});

function keptAnswers() {
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(
    () =>
      useKeptWidgetAnswers({
        projectId: "proj-1",
        keepFor: { readerId: "user-1", periodKey: "30d:auto" },
      }),
    { wrapper },
  );
  return { queryClient, answers: result.current };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("given a page that keeps its widgets' answers", () => {
  describe("when more answers land than it keeps", () => {
    /** @scenario "Kept answers are few, small and short-lived" */
    it("lets the oldest go, and counts one answered again as new", () => {
      const { answers } = keptAnswers();
      const keep = (n: number) =>
        answers.keep({ asked: { sql: `SELECT ${n}` }, result: resultOf(1) });
      for (let n = 0; n < KEPT_ANSWERS_MAX; n += 1) keep(n);

      keep(0);
      keep(KEPT_ANSWERS_MAX);

      expect(answers.read({ sql: "SELECT 0" })).toBeDefined();
      expect(answers.read({ sql: "SELECT 1" })).toBeUndefined();
      expect(answers.read({ sql: "SELECT 2" })).toBeDefined();
    });
  });

  describe("when an answer has more rows than it keeps", () => {
    /** @scenario "Kept answers are few, small and short-lived" */
    it("keeps neither it nor the answer before it", () => {
      const { answers } = keptAnswers();
      const asked = { sql: "SELECT n" };
      answers.keep({ asked, result: resultOf(KEPT_ANSWER_MAX_ROWS) });
      expect(answers.read(asked)).toBeDefined();

      answers.keep({ asked, result: resultOf(KEPT_ANSWER_MAX_ROWS + 1) });

      expect(answers.read(asked)).toBeUndefined();
    });
  });

  describe("when half an hour passes", () => {
    /** @scenario "Kept answers are few, small and short-lived" */
    it("holds the answer until then, timed from when it last landed, and no longer", () => {
      const { answers, queryClient } = keptAnswers();
      const asked = { sql: "SELECT 1" };
      answers.keep({ asked, result: resultOf(1) });
      vi.advanceTimersByTime(KEPT_ANSWER_MS - 1_000);
      answers.keep({ asked, result: resultOf(2) });

      vi.advanceTimersByTime(KEPT_ANSWER_MS - 1_000);
      expect(answers.read(asked)?.result.rows).toHaveLength(2);

      vi.advanceTimersByTime(2_000);
      expect(answers.read(asked)).toBeUndefined();
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    });
  });

  describe("when another session signs in", () => {
    /** @scenario "Kept answers are few, small and short-lived" */
    it("holds none of the answers", () => {
      const { answers, queryClient } = keptAnswers();
      const asked = { sql: "SELECT 1" };
      answers.keep({ asked, result: resultOf(1) });

      resetUiQueries({ queryClient, sessionQueryKey: ["session"] });

      expect(answers.read(asked)).toBeUndefined();
    });
  });
});
