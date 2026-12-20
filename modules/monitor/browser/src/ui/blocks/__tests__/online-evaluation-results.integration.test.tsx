/**
 * @vitest-environment jsdom
 *
 * The Results tab's body naming why results failed with an error or were skipped.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */
import type { OnlineEvaluationResults } from "@langwatch/evaluation-contract";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { resultTracesHrefOf } from "../../../model/online-evaluation-drilldown.ts";
import { FakeMonitorHost, renderWithMonitorHost } from "../../../testing.tsx";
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
  drillsDown = false,
  host = new FakeMonitorHost(),
}: {
  results: OnlineEvaluationResults;
  level?: string | undefined;
  drillsDown?: boolean;
  host?: FakeMonitorHost;
}) {
  return renderWithMonitorHost(
    <OnlineEvaluationResultsBody
      results={results}
      canViewCost
      timeZone="UTC"
      level={level}
      tracesHrefOf={
        drillsDown
          ? (bucket) => resultTracesHrefOf({ projectSlug: "acme", monitorId: "mon_1", ...bucket })
          : undefined
      }
    />,
    host,
  );
}

/** The explorer query and window a link or navigation opens. */
function paramsOf(href: string): URLSearchParams {
  return new URLSearchParams(href.split("?")[1] ?? "");
}

function queryOf(link: HTMLElement): string | null {
  return paramsOf(link.getAttribute("href") ?? "").get("q");
}

const HOUR_MS = 3_600_000;
const BOX = { x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 220, width: 640, height: 220 };

beforeAll(() => {
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  // jsdom has no layout: the chart's container gets a 640 x 220 box so it can size itself.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    ...BOX,
    toJSON: () => BOX,
  }));
});

afterAll(() => vi.restoreAllMocks());

afterEach(cleanup);

describe("OnlineEvaluationResultsBody traces behind the results", () => {
  /** @scenario "The Results tab opens the traces it judged, and only the failed ones" */
  it("links the window's traces and its failed traces", () => {
    renderBody({
      results: resultsOf({ overrides: { passed: 8, passCount: 10 } }),
      drillsDown: true,
    });

    const failed = screen.getByTestId("results-failed-traces-link");
    expect(failed).toHaveTextContent("View 2 failed");
    expect(queryOf(failed)).toBe("(evaluator:mon_1 AND evaluatorVerdict:fail)");
    expect(failed.getAttribute("href")).toMatch(/^\/acme\/traces#all-traces\?/);
    const all = screen.getByTestId("results-traces-link");
    expect(queryOf(all)).toBe("evaluator:mon_1");
    expect(paramsOf(all.getAttribute("href") ?? "").get("to")).toBe(String(DAY_ONE + 86_400_000));
  });

  /** @scenario "The Results tab opens the traces it judged, and only the failed ones" */
  it("offers no failed link when nothing failed", () => {
    renderBody({
      results: resultsOf({ overrides: { passed: 10, passCount: 10, passRate: 1 } }),
      drillsDown: true,
    });

    expect(screen.queryByTestId("results-failed-traces-link")).toBeNull();
    expect(screen.getByTestId("results-traces-link")).toBeInTheDocument();
  });

  /** @scenario "A click on a chart point opens the traces of that point" */
  it("opens the explorer over the clicked bucket", async () => {
    const host = new FakeMonitorHost();
    const base = resultsOf({ overrides: {} });
    const results: OnlineEvaluationResults = {
      ...base,
      series: [0, 1, 2].map((at) => ({ ...base.totals, start: DAY_ONE + at * HOUR_MS })),
    };
    renderBody({ results, drillsDown: true, host });

    const surface = document.querySelector(".recharts-wrapper");
    if (!surface) throw new Error("The chart drew no plot");
    // The plot runs from x 56 to 632, so three points sit 288px apart.
    fireEvent.mouseMove(surface, { clientX: 56 + 288, clientY: 100 });
    await waitFor(() => expect(document.querySelector("[data-chart-tooltip]")).not.toBeNull());
    fireEvent.click(surface, { clientX: 56 + 288, clientY: 100 });

    await waitFor(() => expect(host.navigations).toHaveLength(1));
    const opened = paramsOf(host.navigations[0] ?? "");
    expect(opened.get("q")).toBe("evaluator:mon_1");
    expect(opened.get("from")).toBe(String(DAY_ONE + HOUR_MS - HOUR_MS));
    expect(opened.get("to")).toBe(String(DAY_ONE + 2 * HOUR_MS));
  });
});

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

  /** @scenario "Each group of failure reasons opens the traces behind it" */
  it("links each group to the traces with that verdict", () => {
    renderBody({
      results: resultsOf({
        overrides: { errors: 3, skipped: 1 },
        failureReasons: [
          { status: "error", message: REFUSED, count: 3 },
          { status: "skipped", message: NO_OUTPUT, count: 1 },
        ],
      }),
      drillsDown: true,
    });

    const errors = screen.getByTestId("results-failure-reasons-error");
    expect(queryOf(within(errors).getByTestId("results-failure-reasons-traces-link"))).toBe(
      "(evaluator:mon_1 AND evaluatorVerdict:error)",
    );
    const skipped = screen.getByTestId("results-failure-reasons-skipped");
    expect(queryOf(within(skipped).getByTestId("results-failure-reasons-traces-link"))).toBe(
      "(evaluator:mon_1 AND evaluatorVerdict:skipped)",
    );
  });

  /** @scenario "Results without failure reasons show no reasons list" */
  it("shows no reasons list when the read names none", () => {
    renderBody({ results: resultsOf({ overrides: { errors: 2 } }) });

    expect(screen.getByTestId("results-runs")).toHaveTextContent("2 traces failed with an error");
    expect(screen.queryByTestId("results-failure-reasons")).toBeNull();
  });
});
