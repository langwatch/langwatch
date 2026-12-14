/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-usage.feature
 */
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import { hostedModelColourToken } from "../hosted-model-look.ts";
import { chartModelsOf, chartRowsOf, chartSummaryOf } from "../usage-chart-data.ts";

const DAYS = ["2026-12-08", "2026-12-09", "2026-12-10"];
const BY_DAY = [
  { day: "2026-12-08", model: "langwatch/pii-redaction-1", usd: "0.5", calls: 2 },
  { day: "2026-12-08", model: "langwatch/instant-preview", usd: "0.25", calls: 1 },
  { day: "2026-12-10", model: "langwatch/instant-preview", usd: "0.125", calls: 1 },
];

describe("given usage on two of three days", () => {
  /** @scenario "A day with no usage is a gap, not a zero" */
  it("has a row for every day and no figure on the day without usage", () => {
    const rows = chartRowsOf({ days: DAYS, byDay: BY_DAY });

    expect(rows.map((row) => row.day)).toEqual(DAYS);
    expect(rows[1]).toEqual({ day: "2026-12-09" });
    expect(rows[0]).toEqual({
      day: "2026-12-08",
      "langwatch/pii-redaction-1": 0.5,
      "langwatch/instant-preview": 0.25,
    });
  });

  it("orders the series by the catalogue, whatever order the days came in", () => {
    expect(chartModelsOf({ byDay: BY_DAY })).toEqual([
      "langwatch/instant-preview",
      "langwatch/pii-redaction-1",
    ]);
  });

  /** @scenario "The chart has a text summary for assistive technology" */
  it("summarises spend by model in words", () => {
    const summary = chartSummaryOf({ days: DAYS, byDay: BY_DAY });

    expect(summary).toContain("over 3 days, with usage on 2");
    expect(summary).toContain("LangWatch Instant (preview) 0.375 USD");
    expect(summary).toContain("PII Redaction 1 0.50 USD");
  });

  /** @scenario "A model keeps one colour on the cards, the chart and the legend" */
  it("gives each hosted model its own chart colour by catalogue place", () => {
    expect(
      LANGWATCH_HOSTED_MODELS.map((model) => hostedModelColourToken({ id: model.id })),
    ).toEqual(["chart.1", "chart.6", "chart.5", "chart.2"]);
  });
});
