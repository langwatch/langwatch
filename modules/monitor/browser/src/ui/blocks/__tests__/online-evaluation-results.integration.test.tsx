/**
 * @vitest-environment jsdom
 *
 * The Results tab's body naming why results failed with an error or were skipped.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */
import type { OnlineEvaluationResults } from "@langwatch/evaluation-contract";
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithMonitorHost } from "../../../testing.tsx";
import { OnlineEvaluationResultsBody } from "../online-evaluation-results.tsx";

const DAY_ONE = Date.UTC(2026, 11, 7, 23, 0);
const REFUSED = "The judge model refused the request.";
const NO_OUTPUT = "The trace had no output to judge.";

type Totals = OnlineEvaluationResults["totals"];

function totals(overrides: Partial<Totals>): Totals {
  return {
    runs: 10,
    errors: 0,
    skipped: 0,
    passed: 8,
    passCount: 10,
    matched: 0,
    passRate: 0.8,
    scoreCount: 0,
    meanScore: null,
    labels: [],
    costUsd: 0.1,
    ...overrides,
  };
}

function resultsOf({
  overrides,
  failureReasons,
}: {
  overrides: Partial<Totals>;
  failureReasons?: OnlineEvaluationResults["failureReasons"];
}): OnlineEvaluationResults {
  const windowTotals = totals(overrides);
  return {
    monitorId: "mon_1",
    window: { start: DAY_ONE, end: DAY_ONE + 86_400_000, timeZone: "UTC", granularity: "hour" },
    metric: windowTotals.runs > 0 ? "pass_rate" : null,
    totals: windowTotals,
    series: [{ ...windowTotals, start: DAY_ONE }],
    versions: [],
    scoreHistogram: null,
    ...(failureReasons === undefined ? {} : { failureReasons }),
  };
}

function renderBody({
  results,
  level,
}: {
  results: OnlineEvaluationResults;
  level?: string | undefined;
}) {
  return renderWithMonitorHost(
    <OnlineEvaluationResultsBody results={results} canViewCost timeZone="UTC" level={level} />,
  );
}

afterEach(cleanup);

describe("OnlineEvaluationResultsBody failure reasons", () => {
  /** @scenario "The Results tab lists why traces failed or were skipped" */
  it("lists each error and skip text with its count under its kind", () => {
    renderBody({
      results: resultsOf({
        overrides: { errors: 3, skipped: 1 },
        failureReasons: [
          { status: "error", message: REFUSED, count: 3 },
          { status: "skipped", message: NO_OUTPUT, count: 1 },
        ],
      }),
    });

    const reasons = screen.getByTestId("results-failure-reasons");
    const errors = within(reasons).getByTestId("results-failure-reasons-error");
    expect(errors).toHaveTextContent("Failed with an error");
    expect(within(errors).getByTestId("results-failure-reason")).toHaveTextContent(
      `${REFUSED}3 traces`,
    );
    const skipped = within(reasons).getByTestId("results-failure-reasons-skipped");
    expect(skipped).toHaveTextContent("Skipped");
    expect(within(skipped).getByTestId("results-failure-reason")).toHaveTextContent(
      `${NO_OUTPUT}1 trace`,
    );
  });

  /** @scenario "A conversation-level evaluation names conversations in its failure reasons" */
  it("counts the reasons in conversations", () => {
    renderBody({
      results: resultsOf({
        overrides: { errors: 2 },
        failureReasons: [{ status: "error", message: REFUSED, count: 2 }],
      }),
      level: "thread",
    });

    expect(screen.getByTestId("results-failure-reason")).toHaveTextContent("2 conversations");
    expect(screen.getByTestId("results-failure-reasons")).not.toHaveTextContent(/runs?\b/);
  });

  /** @scenario "The Results tab shows why when every trace in the window was skipped" */
  it("shows the skip reason beside the empty window", () => {
    renderBody({
      results: resultsOf({
        overrides: { runs: 0, passed: 0, passCount: 0, passRate: null, skipped: 4 },
        failureReasons: [{ status: "skipped", message: NO_OUTPUT, count: 4 }],
      }),
    });

    expect(screen.getByTestId("results-empty")).toHaveTextContent("Nothing judged in this window");
    expect(screen.getByTestId("results-failure-reason")).toHaveTextContent(`${NO_OUTPUT}4 traces`);
  });

  /** @scenario "Results without failure reasons show no reasons list" */
  it("shows no reasons list when the read names none", () => {
    renderBody({ results: resultsOf({ overrides: { errors: 2 } }) });

    expect(screen.getByTestId("results-runs")).toHaveTextContent("2 traces failed with an error");
    expect(screen.queryByTestId("results-failure-reasons")).toBeNull();
  });
});
