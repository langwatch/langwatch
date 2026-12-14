import type { GatewayLangWatchModelsUsage } from "@langwatch/gateway-contract";
import { LANGWATCH_HOSTED_MODELS } from "@langwatch/model-provider-contract";

import { hostedModelLabel } from "./hosted-model-look.ts";
import { usdText } from "./usage-figures.ts";

/** One model's spend on one day, as the read carries it. */
export type DayRow = GatewayLangWatchModelsUsage["byDay"][number];

/** One bar of the chart: a day, and what each model cost that day. A day with no usage has none. */
export type UsageChartRow = { day: string } & Record<string, number | string>;

/** The models that have spend in the period, in catalogue order, so colours never swap places. */
export function chartModelsOf({ byDay }: { byDay: readonly DayRow[] }): readonly string[] {
  const seen = new Set(byDay.map((row) => row.model));
  const known = LANGWATCH_HOSTED_MODELS.map((model) => model.id).filter((id) => seen.has(id));
  const unknown = [...seen].filter((id) => !known.includes(id)).toSorted();
  return [...known, ...unknown];
}

/** Every day of the period as a row; days without usage carry no figures, so they draw as gaps. */
export function chartRowsOf({
  days,
  byDay,
}: {
  days: readonly string[];
  byDay: readonly DayRow[];
}): readonly UsageChartRow[] {
  return days.map((day) => {
    const row: UsageChartRow = { day };
    for (const entry of byDay) if (entry.day === day) row[entry.model] = Number(entry.usd);
    return row;
  });
}

/** What a screen reader is told in place of the picture. */
export function chartSummaryOf({
  days,
  byDay,
}: {
  days: readonly string[];
  byDay: readonly DayRow[];
}): string {
  const perModel = chartModelsOf({ byDay }).map((model) => {
    const total = byDay
      .filter((row) => row.model === model)
      .reduce((sum, row) => sum + Number(row.usd), 0);
    return `${hostedModelLabel({ id: model })} ${usdText({ usd: total })}`;
  });
  const active = new Set(byDay.map((row) => row.day)).size;
  return `Daily spend by model over ${days.length} days, with usage on ${active}. ${perModel.join(". ")}.`;
}
