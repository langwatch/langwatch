import { describe, expect, it } from "vitest";

import {
  monitorPeriodLabel,
  seriesOfRowKey,
  summarizeMonitor,
  summarizeMonitorSeries,
} from "../monitor-summary.ts";

const KEY = "0/evaluation_score/avg";
const PASS = "0/evaluation_pass_rate/avg";
const rows = (key: string, values: number[]) => values.map((value) => ({ [key]: value }));

describe("summarizeMonitor", () => {
  it("heads the card with the full-period value, not the daily average", () => {
    const summary = summarizeMonitor({
      seriesKey: KEY,
      data: rows(KEY, [0.2, 0.4]),
      filledData: rows(KEY, [0.2, 0.4]),
      summary: {
        data: { currentPeriod: [{ date: "full", [KEY]: 0.9 }], previousPeriod: [] },
        isError: false,
      },
      disabled: false,
    });
    expect(summary).toEqual({
      isPassRate: false,
      summaryValue: 0.9,
      hasData: true,
      hasLoaded: true,
      colorSet: "greenTones",
      scoreLabel: "Average Score",
      maxValue: 0.4,
    });
  });

  it("falls back to the daily average only when the full-period read failed", () => {
    const failed = summarizeMonitor({
      seriesKey: PASS,
      data: rows(PASS, [0.2, 0.4]),
      filledData: rows(PASS, [0.2, 1, 0.4]),
      summary: { data: undefined, isError: true },
      disabled: false,
    });
    expect(failed).toMatchObject({ summaryValue: 0.30000000000000004, colorSet: "redTones" });
    expect(failed).toMatchObject({ isPassRate: true, scoreLabel: "Pass Rate", maxValue: 1 });
  });

  it("is orange between the thresholds, and grey when the monitor is disabled", () => {
    const at = (disabled: boolean) =>
      summarizeMonitor({
        seriesKey: KEY,
        data: [],
        filledData: [],
        summary: {
          data: { currentPeriod: [{ date: "full", [KEY]: 0.6 }], previousPeriod: [] },
          isError: false,
        },
        disabled,
      }).colorSet;
    expect(at(false)).toBe("orangeTones");
    expect(at(true)).toBe("grayTones");
  });

  it("has not loaded while the sparkline or the summary is missing", () => {
    const summary = summarizeMonitor({
      seriesKey: KEY,
      data: undefined,
      filledData: undefined,
      summary: { data: undefined, isError: false },
      disabled: false,
    });
    expect(summary).toMatchObject({ hasLoaded: false, hasData: false, colorSet: "greenTones" });
  });
});

describe("monitorPeriodLabel", () => {
  const now = Date.UTC(2026, 8, 25, 12);
  const day = 86_400_000;

  it("says the last N days when the period ends about now, else the date range", () => {
    expect(monitorPeriodLabel({ startDate: now - 7 * day, endDate: now, now })).toBe("Last 7 days");
    expect(monitorPeriodLabel({ startDate: now - 40 * day, endDate: now - 10 * day, now })).toMatch(
      /^Aug 16 - Sep 15, 2026$/,
    );
  });
});

describe("given a monitor chart with two series", () => {
  describe("when its headline is summarised", () => {
    /** @scenario "A monitor headline summarises every series it charts" */
    it("gives each series its own value, and the card the least healthy colour and largest scale", () => {
      const summary = summarizeMonitorSeries({
        seriesKeys: [PASS, KEY],
        configuredKeys: [PASS, KEY],
        data: [...rows(PASS, [0.2]), ...rows(KEY, [4])],
        filledData: [...rows(PASS, [0.2]), ...rows(KEY, [4])],
        summary: {
          data: { currentPeriod: [{ date: "full", [PASS]: 0.3, [KEY]: 0.9 }], previousPeriod: [] },
          isError: false,
        },
        disabled: false,
      });

      expect(summary.series.map((one) => [one.seriesKey, one.summaryValue])).toEqual([
        [PASS, 0.3],
        [KEY, 0.9],
      ]);
      expect(summary.series.map((one) => one.colorSet)).toEqual(["redTones", "greenTones"]);
      expect(summary.colorSet).toBe("redTones");
      expect(summary.maxValue).toBe(4);
    });

    /** @scenario "A monitor headline summarises every series it charts" */
    it("reads a grouped series from its group in the full-period bucket", () => {
      const summary = summarizeMonitorSeries({
        seriesKeys: [`passed>${KEY}`, `failed>${KEY}`],
        configuredKeys: [KEY],
        data: [],
        filledData: [],
        groupBy: "evaluations.evaluation_passed",
        summary: {
          data: {
            currentPeriod: [
              {
                date: "full",
                "evaluations.evaluation_passed": { passed: { [KEY]: 7 }, failed: { [KEY]: 2 } },
              },
            ],
            previousPeriod: [],
          },
          isError: false,
        },
        disabled: false,
      });

      expect(summary.series.map((one) => one.summaryValue)).toEqual([7, 2]);
    });

    /** @scenario "A monitor headline summarises every series it charts" */
    it("keeps a group label that holds the group delimiter whole", () => {
      const group = "score > 0.5";
      const summary = summarizeMonitorSeries({
        seriesKeys: [`${group}>${KEY}`],
        configuredKeys: [KEY],
        data: [],
        filledData: [],
        groupBy: "evaluations.evaluation_label",
        summary: {
          data: {
            currentPeriod: [
              { date: "full", "evaluations.evaluation_label": { [group]: { [KEY]: 0.7 } } },
            ],
            previousPeriod: [],
          },
          isError: false,
        },
        disabled: false,
      });

      expect(summary.series.map((one) => [one.seriesKey, one.summaryValue])).toEqual([
        [`${group}>${KEY}`, 0.7],
      ]);
    });

    /** @scenario "A monitor headline summarises every series it charts" */
    it("reads a score grouped under a label named pass_rate as a score, not a pass rate", () => {
      const rowKey = `pass_rate>${KEY}`;
      const summary = summarizeMonitorSeries({
        seriesKeys: [rowKey],
        configuredKeys: [KEY],
        data: rows(rowKey, [3]),
        filledData: rows(rowKey, [3]),
        groupBy: "evaluations.evaluation_label",
        summary: {
          data: {
            currentPeriod: [
              { date: "full", "evaluations.evaluation_label": { pass_rate: { [KEY]: 0.5 } } },
            ],
            previousPeriod: [],
          },
          isError: false,
        },
        disabled: false,
      });

      expect(summary.series[0]).toMatchObject({
        summaryValue: 0.5,
        isPassRate: false,
        scoreLabel: "Average Score",
        maxValue: 3,
      });
    });
  });
});

describe("given a chart grouped by a value that holds the key delimiter", () => {
  const seriesByKey = { [KEY]: { name: "Score" }, [PASS]: { name: "Pass rate" } };

  describe("when a row key is matched to its series", () => {
    /** @scenario "A chart series keeps a group name that holds the key delimiter" */
    it("finds the series by its configured key and keeps the whole group name", () => {
      expect(seriesOfRowKey({ seriesByKey, rowKey: `score > 0.5>${PASS}` })).toEqual({
        series: { name: "Pass rate" },
        groupKey: "score > 0.5",
      });
    });

    /** @scenario "A chart series keeps a group name that holds the key delimiter" */
    it("reads an ungrouped key as its series with no group", () => {
      expect(seriesOfRowKey({ seriesByKey, rowKey: KEY })).toEqual({
        series: { name: "Score" },
        groupKey: undefined,
      });
    });
  });
});
