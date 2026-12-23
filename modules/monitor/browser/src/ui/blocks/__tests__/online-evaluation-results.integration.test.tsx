/**
 * @vitest-environment jsdom
 *
 * The Results tab's body naming why results failed with an error or were skipped.
 * @see modules/monitor/specs/online-evaluation-results-screens.feature
 */
import type { OnlineEvaluationResults } from "@langwatch/evaluation-contract";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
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

describe("OnlineEvaluationResultsBody pass rate bars", () => {
  /** @scenario "The pass rate reads as one bar per window, green when it held and orange when it dropped" */
  it("draws one bar per hour as tall as its pass rate, green when it held and orange when it dropped", () => {
    const base = resultsOf({ overrides: {} });
    const results: OnlineEvaluationResults = {
      ...base,
      series: [1, 0.8, 0.95].map((passRate, at) => ({
        ...base.totals,
        passRate,
        start: DAY_ONE + at * HOUR_MS,
      })),
    };
    renderBody({ results, drillsDown: true });

    const chart = screen.getByTestId("results-chart");
    const bars = within(chart).getAllByTestId("daily-bar");
    expect(bars.map((bar) => bar.getAttribute("data-share"))).toEqual(["1", "0.8", "0.95"]);
    expect(bars[0]).toHaveAttribute("title", expect.stringMatching(/: 100%$/));
    expect(bars[1]).toHaveAttribute("title", expect.stringMatching(/: 80%$/));
    expect(bars[0]).toHaveStyle({ background: "var(--chakra-colors-green-solid)" });
    expect(bars[1]).toHaveStyle({ background: "var(--chakra-colors-orange-solid)" });
    expect(bars[2]).toHaveStyle({ background: "var(--chakra-colors-green-solid)" });
    expect(screen.getByText("per hour, click a bar to open those traces")).toBeInTheDocument();
  });

  /** @scenario "A window where everything failed still draws a bar" */
  it("keeps a bar for 0%, and none for an hour that judged nothing", () => {
    const base = resultsOf({ overrides: {} });
    const nothing = totals({ runs: 0, passed: 0, passCount: 0, passRate: null });
    const results: OnlineEvaluationResults = {
      ...base,
      series: [
        { ...totals({ passed: 0, passRate: 0 }), start: DAY_ONE },
        { ...nothing, start: DAY_ONE + HOUR_MS },
      ],
    };
    renderBody({ results, drillsDown: true });

    const bars = within(screen.getByTestId("results-chart")).getAllByTestId("daily-bar");
    expect(bars[0]).not.toHaveAttribute("data-empty");
    expect(bars[0]).toHaveAttribute("title", expect.stringMatching(/: 0%$/));
    expect(bars[0]).toHaveStyle({ background: "var(--chakra-colors-orange-solid)" });
    expect(bars[1]).toHaveAttribute("data-empty", "true");
  });
});

describe("OnlineEvaluationResultsBody bars", () => {
  /** @scenario "Scores below zero keep their order in the chart" */
  it("draws a mean of -1 taller than one of -10", () => {
    const base = resultsOf({ overrides: {} });
    const scored = { passed: 0, passCount: 0, passRate: null, scoreCount: 10 };
    const results: OnlineEvaluationResults = {
      ...base,
      metric: "score",
      totals: totals({ ...scored, meanScore: -5 }),
      series: [-1, -10, -4].map((meanScore, at) => ({
        ...totals({ ...scored, meanScore }),
        start: DAY_ONE + at * HOUR_MS,
      })),
    };
    renderBody({ results });

    const [high, low, middle] = within(screen.getByTestId("results-chart"))
      .getAllByTestId("daily-bar")
      .map((bar) => Number(bar.getAttribute("data-share")));
    expect(high).toBeGreaterThan(middle ?? 0);
    expect(middle).toBeGreaterThan(low ?? 0);
    expect(low).toBeGreaterThan(0);
    expect(screen.getByText(/bars start at -10/)).toBeInTheDocument();
  });

  /** @scenario "Traces judged without a verdict read the same on the Results tab" */
  it("heads the tab with no verdict or score when traces were judged without one", () => {
    const without = { passed: 0, passCount: 0, passRate: null, scoreCount: 0, meanScore: null };
    renderBody({
      results: { ...resultsOf({ overrides: without }), metric: null },
    });

    expect(screen.getByTestId("results-headline")).toHaveTextContent("No verdict or score");
  });

  /** @scenario "Versions that started in the same window share its mark" */
  it("names both versions on the bar where both started", () => {
    const base = resultsOf({ overrides: {} });
    const first = { ...base.totals, start: DAY_ONE };
    const second = { ...base.totals, start: DAY_ONE + HOUR_MS };
    const version = (number: number, series: OnlineEvaluationResults["series"]) => ({
      version: number,
      totals: base.totals,
      series,
    });
    const results = {
      ...base,
      series: [first, second],
      versions: [version(7, [first]), version(8, [second]), version(9, [second])],
    } as OnlineEvaluationResults;
    renderBody({ results });

    expect(screen.getByTestId("daily-bar-marker")).toHaveTextContent("v8, v9");
  });
});

describe("OnlineEvaluationResultsBody traces behind the results", () => {
  /** @scenario "The Results tab opens the traces it judged, and only the failed ones" */
  it("links the window's traces and its failed traces", () => {
    renderBody({
      results: resultsOf({ overrides: { passed: 8, passCount: 10 } }),
      drillsDown: true,
    });

    const failed = screen.getByTestId("results-failed-traces-link");
    expect(failed).toHaveTextContent("View failed traces");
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

  /** @scenario "A click on a bar opens the traces of that window" */
  it("opens the explorer over the clicked bar's hour", () => {
    const host = new FakeMonitorHost();
    const base = resultsOf({ overrides: {} });
    const results: OnlineEvaluationResults = {
      ...base,
      series: [0, 1, 2].map((at) => ({ ...base.totals, start: DAY_ONE + at * HOUR_MS })),
    };
    renderBody({ results, drillsDown: true, host });

    const chart = screen.getByTestId("results-chart");
    fireEvent.click(within(chart).getAllByTestId("daily-bar")[1]!);

    expect(host.navigations).toHaveLength(1);
    const opened = paramsOf(host.navigations[0] ?? "");
    expect(opened.get("q")).toBe("evaluator:mon_1");
    expect(opened.get("from")).toBe(String(DAY_ONE + HOUR_MS));
    expect(opened.get("to")).toBe(String(DAY_ONE + 2 * HOUR_MS));
  });
});

describe("OnlineEvaluationResultsBody late traces", () => {
  /** @scenario "The Results tab says how many traces arrived too late to be judged" */
  it.each([
    { judged: "something", overrides: {} },
    { judged: "nothing", overrides: { runs: 0, passed: 0, passCount: 0, passRate: null } },
  ])("says so when the evaluation judged $judged", ({ overrides }) => {
    renderBody({ results: { ...resultsOf({ overrides }), lateTraces: 120 } });

    expect(screen.getByTestId("results-late-traces")).toHaveTextContent(
      "120 traces in this project arrived more than 3 days after they ran, so they weren't judged on arrival",
    );
  });

  /** @scenario "The Results tab says how many traces arrived too late to be judged" */
  it("speaks of a single late trace in the singular", () => {
    renderBody({ results: { ...resultsOf({ overrides: {} }), lateTraces: 1 } });

    expect(screen.getByTestId("results-late-traces")).toHaveTextContent(
      "1 trace in this project arrived more than 3 days after it ran, so it wasn't judged",
    );
  });

  /** @scenario "The Results tab says how many traces arrived too late to be judged" */
  it.each([0, undefined])("says nothing for a count of %s", (lateTraces) => {
    renderBody({ results: { ...resultsOf({ overrides: {} }), lateTraces } });

    expect(screen.queryByTestId("results-late-traces")).toBeNull();
  });
});

describe("OnlineEvaluationResultsBody failure reasons", () => {
  /** @scenario "The Results tab lists why traces failed or were skipped" */
  it("lists one row per reason with its kind, text, count and share", () => {
    renderBody({
      results: resultsOf({
        overrides: { errors: 3, skipped: 1 },
        failureReasons: [
          { status: "skipped", message: NO_OUTPUT, count: 1 },
          { status: "error", message: REFUSED, count: 3 },
        ],
      }),
    });

    const reasons = screen.getByTestId("results-failure-reasons");
    expect(reasons).toHaveTextContent("Why some traces were not judged");
    const [first, second] = within(reasons).getAllByTestId("results-failure-reason");
    if (!first || !second) throw new Error("Expected two reason rows");
    expect(first).toHaveTextContent("Error");
    expect(first).toHaveTextContent(REFUSED);
    expect(first).toHaveTextContent("3 traces");
    expect(second).toHaveTextContent("Skipped");
    expect(second).toHaveTextContent(NO_OUTPUT);
    expect(second).toHaveTextContent("1 trace");
    // 3 of the window's 14 traces: 10 judged, 3 failed with an error, 1 skipped.
    expect(within(first).getByTestId("results-failure-reason-share")).toHaveAttribute(
      "title",
      "21% of the traces in this window",
    );
  });

  it("gives every reason's bar the same track, whatever its count label", () => {
    renderBody({
      results: resultsOf({
        overrides: { errors: 1090, skipped: 344 },
        failureReasons: [
          { status: "skipped", message: NO_OUTPUT, count: 344 },
          { status: "error", message: REFUSED, count: 1090 },
        ],
      }),
    });

    const rows = screen.getAllByTestId("results-failure-reason");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).getByTestId("results-failure-reason-count")).toHaveStyle({
        width: "136px",
        flexShrink: "0",
      });
    }
    const [first, second] = rows;
    if (!first || !second) throw new Error("Expected two reason rows");
    expect(within(first).getByTestId("results-failure-reason-count")).toHaveTextContent(
      "1,090 traces",
    );
    expect(within(second).getByTestId("results-failure-reason-count")).toHaveTextContent(
      "344 traces",
    );
    const ratioOf = (row: HTMLElement) =>
      Number(
        within(row)
          .getByTestId("results-failure-reason-bar")
          .querySelector("[data-fill-ratio]")
          ?.getAttribute("data-fill-ratio"),
      );
    expect(ratioOf(first) / ratioOf(second)).toBeCloseTo(1090 / 344, 5);
  });

  /** @scenario "A long reason is cut to one line and shows in full on hover" */
  it("keeps the whole reason text for hover", () => {
    const long = `${REFUSED} `.repeat(12).trim();
    renderBody({
      results: resultsOf({
        overrides: { errors: 2 },
        failureReasons: [{ status: "error", message: long, count: 2 }],
      }),
    });

    expect(screen.getByTestId("results-failure-reason-text")).toHaveAttribute("title", long);
  });

  /** @scenario "The results come before why some traces were not judged" */
  it("puts the chart and the versions before the reasons", () => {
    const base = resultsOf({
      overrides: { errors: 3, skipped: 1 },
      failureReasons: [
        { status: "error", message: REFUSED, count: 3 },
        { status: "skipped", message: NO_OUTPUT, count: 1 },
      ],
    });
    renderBody({
      results: {
        ...base,
        versions: [
          {
            version: 1,
            firstRunAt: DAY_ONE,
            lastRunAt: DAY_ONE + HOUR_MS,
            totals: base.totals,
            series: base.series,
          },
        ],
      },
    });

    const order = [
      screen.getByTestId("results-runs"),
      screen.getByTestId("results-chart"),
      screen.getByTestId("results-version-v1"),
      screen.getByTestId("results-failure-reasons"),
    ];
    for (const [index, element] of order.slice(1).entries()) {
      const before = order[index];
      if (!before) throw new Error("Missing element");
      expect(
        before.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  /** @scenario "The reasons show the five most frequent and keep the rest behind a button" */
  it("shows the five most frequent reasons and the rest on demand", () => {
    const failureReasons = [1, 2, 3, 4, 5, 6, 7].map((count) => ({
      status: count % 2 === 0 ? ("skipped" as const) : ("error" as const),
      message: `Reason ${count}`,
      count,
    }));
    renderBody({
      results: resultsOf({ overrides: { errors: 16, skipped: 12 }, failureReasons }),
    });

    const shown = () =>
      screen.getAllByTestId("results-failure-reason-text").map((row) => row.textContent);
    expect(shown()).toEqual(["Reason 7", "Reason 6", "Reason 5", "Reason 4", "Reason 3"]);
    const more = screen.getByTestId("results-failure-reasons-more");
    expect(more).toHaveTextContent("Show 2 more");
    fireEvent.click(more);
    expect(shown()).toHaveLength(7);
    expect(screen.queryByTestId("results-failure-reasons-more")).toBeNull();
  });

  /** @scenario "The judged count leads down to why some traces were not judged" */
  it("scrolls to the reasons from the judged count's note", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderBody({
      results: resultsOf({
        overrides: { errors: 2, skipped: 1 },
        failureReasons: [
          { status: "error", message: REFUSED, count: 2 },
          { status: "skipped", message: NO_OUTPUT, count: 1 },
        ],
      }),
    });

    const note = screen.getByTestId("results-runs-hint");
    expect(note).toHaveTextContent("2 traces failed with an error, 1 trace skipped");
    fireEvent.click(note);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByTestId("results-failure-reasons"));
    expect(document.activeElement).toBe(screen.getByTestId("results-failure-reasons"));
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

    expect(screen.getByTestId("results-empty")).toHaveTextContent("All 4 traces skipped");
    const row = screen.getByTestId("results-failure-reason");
    expect(row).toHaveTextContent(NO_OUTPUT);
    expect(row).toHaveTextContent("4 traces");
  });

  /** @scenario "An evaluation that skipped everything reads the same in the list and on its page" */
  it("reads a window that skipped everything as the list does", () => {
    renderBody({
      results: resultsOf({
        overrides: { runs: 0, passed: 0, passCount: 0, passRate: null, skipped: 12 },
      }),
      level: "thread",
    });

    expect(screen.getByTestId("results-empty")).toHaveTextContent("All 12 conversations skipped");
  });

  /** @scenario "Each reason opens the traces behind it" */
  it("links each reason to the traces with its verdict", () => {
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

    const [error, skipped] = screen.getAllByTestId("results-failure-reason");
    if (!error || !skipped) throw new Error("Expected two reason rows");
    expect(queryOf(within(error).getByTestId("results-failure-reasons-traces-link"))).toBe(
      "(evaluator:mon_1 AND evaluatorVerdict:error)",
    );
    expect(queryOf(within(skipped).getByTestId("results-failure-reasons-traces-link"))).toBe(
      "(evaluator:mon_1 AND evaluatorVerdict:skipped)",
    );
  });

  /** @scenario "Results without failure reasons show no reasons list" */
  it("shows no reasons list when the read names none", () => {
    renderBody({ results: resultsOf({ overrides: { errors: 2 } }) });

    expect(screen.getByTestId("results-runs")).toHaveTextContent("2 traces failed with an error");
    expect(screen.queryByTestId("results-failure-reasons")).toBeNull();
    expect(screen.queryByRole("button", { name: /failed with an error/ })).toBeNull();
  });

  /** @scenario "A window where nothing failed or was skipped shows no reasons" */
  it("shows nothing about reasons when every trace was judged", () => {
    renderBody({ results: resultsOf({ overrides: {}, failureReasons: [] }) });

    expect(screen.queryByTestId("results-failure-reasons")).toBeNull();
    expect(screen.queryByText(/not judged/)).toBeNull();
    expect(screen.queryByTestId("results-runs-hint")).toBeNull();
  });
});

describe("given the judge stored a skip by its code", () => {
  /** @scenario "A skip the judge stored by its code reads in plain words" */
  it("reads the skip in plain words, never the code", () => {
    renderBody({
      results: resultsOf({
        overrides: { skipped: 2 },
        failureReasons: [
          {
            status: "skipped",
            message: "Instant Evals skipped this evaluation: nothing_to_judge",
            count: 2,
          },
        ],
      }),
      level: "thread",
    });

    const [row] = screen.getAllByTestId("results-failure-reason");
    expect(row).toHaveTextContent("Skipped");
    expect(row).toHaveTextContent("Nothing to judge");
    expect(screen.getByTestId("results-failure-reasons")).not.toHaveTextContent("nothing_to_judge");
  });
});

describe("given a topic clustering version that grouped conversations into topics", () => {
  /** @scenario "A category or topic evaluation reads each version as its split" */
  it("reads the version as its topics over a split bar", () => {
    const labels = [
      { label: "Refund requests", count: 4, share: 0.4, grouped: false },
      { label: "Billing", count: 4, share: 0.4, grouped: false },
      { label: "Other", count: 2, share: 0.2, grouped: false },
    ];
    const topicTotals = totals({ passCount: 0, passed: 0, passRate: null, labels });
    renderWithMonitorHost(
      <OnlineEvaluationResultsBody
        results={{
          ...resultsOf({ overrides: { passCount: 0, passed: 0, passRate: null, labels } }),
          metric: "label",
          versions: [
            {
              version: 1,
              firstRunAt: DAY_ONE,
              lastRunAt: DAY_ONE + 3600_000,
              totals: topicTotals,
              series: [{ ...topicTotals, start: DAY_ONE }],
            },
          ],
        }}
        canViewCost
        timeZone="UTC"
        level="thread"
        topicTiles={{ headline: null, judged: 10 }}
      />,
      new FakeMonitorHost(),
    );

    const result = screen.getByText("2 topics, largest Refund requests (40%)");
    const versionRow = result.closest("tr");
    if (!versionRow) throw new Error("Expected the version row");
    expect(within(versionRow).queryByText("Refund requests 40%")).toBeNull();
    expect(
      within(versionRow).getByTestId("result-bar").querySelectorAll("[data-fill-ratio]"),
    ).toHaveLength(3);
  });
});
