/**
 * One saved LangWatchQL chart, rendered as a dashboard widget. Reads the
 * chart's definition live, never a snapshot, so a SQL fix propagates to
 * every dashboard showing it; a too-fine step asks to coarsen, not refuse.
 */

import type { LangWatchQLGranularityStep } from "@langwatch/analytics-contract";
import type {
  LangWatchQLChartCrashContext,
  LangWatchQLDatasetColumn,
} from "@langwatch/analytics-contract/visualization";
import { Box, HStack, Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { lazy, useMemo } from "react";

import { analyticsApi as api } from "../../../../behavior/analytics-api.ts";
import { useAnalyticsPeriod } from "../../../../behavior/use-analytics-period.ts";
import { useDashboardRefetchInterval } from "../../../../behavior/use-dashboard-auto-refresh.ts";
import { REFRESH_PAUSED_STRIP } from "../../../../model/dashboard-widget/widget-refresh-pause.ts";
import { widgetCoarsenedNotice } from "../../../../model/widget-coarsened-notice.ts";
import { lazyBoundary } from "../../../../ui/elements/lazy-boundary.tsx";
import { WidgetRefreshPausedNotice } from "../../../../ui/elements/widget-refresh-paused-notice.tsx";
import { useDashboardRefreshedAt } from "../../../../ui/sections/use-dashboard-auto-refresh.ts";
import { useLangWatchQLWidgetRun } from "../../behavior/use-langwatch-ql-widget-run.ts";
import type { LangWatchQLWidgetChartProps } from "./langwatch-ql-widget-chart.tsx";

/**
 * The default datapoint step for a widget whose chart declares the granularity
 * parameter but has no step stored yet — one minute, the middle of the offered
 * steps. Coarsened up from here when the dashboard's period is wide.
 */
export const LWQL_WIDGET_DEFAULT_GRANULARITY_SECONDS: LangWatchQLGranularityStep = 60;

export interface LangWatchQLDashboardWidgetProps {
  readonly chartId: string;
  readonly projectId: string;
  /**
   * The step this card was placed with. Absent falls back to
   * {@link LWQL_WIDGET_DEFAULT_GRANULARITY_SECONDS}; ignored entirely by a
   * statement that does not declare the granularity parameter.
   */
  readonly granularitySeconds?: LangWatchQLGranularityStep;
  /** The card's title, used to describe the chart to a screen reader. */
  readonly name: string;
  /** The board the card sits on, named when its chart crashes while drawing. */
  readonly dashboardId?: string;
}

export function LangWatchQLDashboardWidget({
  chartId,
  projectId,
  granularitySeconds,
  name,
  dashboardId,
}: LangWatchQLDashboardWidgetProps) {
  const { period } = useAnalyticsPeriod();
  const refreshedAt = useDashboardRefreshedAt();
  const refreshing = useDashboardRefetchInterval() !== false;

  const chartQuery = api.analytics.savedWorkbenchCharts.getById.useQuery(
    { id: chartId, projectId },
    { enabled: !!projectId && !!chartId },
  );

  // Epoch milliseconds rather than the `Instant` objects `useAnalyticsPeriod`
  // hands back: two `Instant`s for the same instant are never `Object.is`-equal,
  // so a dependency built on them would re-run the query on every render.
  const { result, error, refreshPaused, retryNow } = useLangWatchQLWidgetRun({
    chartId,
    projectId,
    isChartLoaded: !!chartQuery.data,
    start: period.startDate.epochMilliseconds,
    end: period.endDate.epochMilliseconds,
    granularitySeconds: granularitySeconds ?? LWQL_WIDGET_DEFAULT_GRANULARITY_SECONDS,
    ...(refreshedAt === undefined ? {} : { refreshedAt }),
    refreshing,
  });
  const pausedNotice = refreshPaused && (
    <WidgetRefreshPausedNotice message={REFRESH_PAUSED_STRIP} onRetryNow={retryNow} />
  );

  const columns = useMemo(
    () => (result?.columns ?? []) as readonly LangWatchQLDatasetColumn[],
    [result],
  );

  if (chartQuery.error) {
    return <HandledErrorAlert error={chartQuery.error} />;
  }

  // A member's own SQL failing is a knowable failure: the run surfaces it as
  // a handled error whose code the shared presentation registry turns into
  // copy — the same words the workbench shows for the same refusal. Only a
  // failure the platform genuinely cannot name falls back to the generic
  // treatment, under a headline that at least says what the card was doing.
  if (error) {
    return (
      <VStack align="stretch" gap={2}>
        <HandledErrorAlert error={error} fallbackTitle="Couldn't run this chart's query" />
        {pausedNotice}
      </VStack>
    );
  }

  if (!chartQuery.data || !result) {
    return (
      <HStack gap={2} color="fg.muted" padding={4}>
        <Spinner size="sm" />
        <Text textStyle="bodySm">Loading the chart</Text>
      </HStack>
    );
  }

  return (
    <WidgetBody
      result={result}
      columns={columns}
      vegaLiteSpec={chartQuery.data.definition.vegaLiteSpec}
      name={name}
      crashContext={{ widgetId: chartId, ...(dashboardId === undefined ? {} : { dashboardId }) }}
    />
  );
}

/** The loaded card: the coarsening notice, then the chart itself. */
function WidgetBody({
  result,
  columns,
  vegaLiteSpec,
  name,
  crashContext,
}: {
  result: NonNullable<ReturnType<typeof useLangWatchQLWidgetRun>["result"]>;
  columns: readonly LangWatchQLDatasetColumn[];
  vegaLiteSpec: Record<string, unknown> | undefined;
  name: string;
  crashContext: LangWatchQLChartCrashContext;
}) {
  const coarsenedFrom = result.coarsenedFromSeconds;

  return (
    <VStack align="stretch" gap={2} height="full" minWidth={0}>
      {coarsenedFrom !== undefined && result.granularitySeconds !== undefined && (
        <Box
          as="output"
          display="block"
          data-testid="lwql-widget-coarsened-notice"
          textStyle="caption"
          color="fg.muted"
        >
          {widgetCoarsenedNotice({
            from: coarsenedFrom,
            to: result.granularitySeconds,
          })}
        </Box>
      )}

      <Box flex={1} minHeight={0}>
        <LazyLangWatchQLWidgetChart
          columns={columns}
          rows={result.rows}
          {...(vegaLiteSpec ? { vegaLiteSpec } : {})}
          ariaLabel={name}
          crashContext={crashContext}
        />
      </Box>
    </VStack>
  );
}

export const LazyLangWatchQLWidgetChart = lazyBoundary<LangWatchQLWidgetChartProps>(
  lazy(() => import("./langwatch-ql-widget-chart.tsx")),
  () => (
    <HStack gap={2} color="fg.muted" padding={4}>
      <Spinner size="sm" />
      <Text textStyle="bodySm">Loading the chart</Text>
    </HStack>
  ),
);
