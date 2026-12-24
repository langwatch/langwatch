/**
 * `POST /api/analytics/timeseries` — the question `analytics.getTimeseries`
 * asks, through the same application. The wire differs: the period bounds take
 * an ISO string as well as epoch milliseconds, and the project is the key's.
 */
import {
  analyticsTimeseriesResponseSchema,
  analyticsTimeseriesRestBodySchema,
  langWatchQLKeyReachSchema,
  type AnalyticsTimeseriesInput,
  type AnalyticsTimeseriesReadOptions,
  type AnalyticsTimeseriesResult,
  type LangWatchQLKeyReach,
} from "@langwatch/analytics-contract";
import {
  baseResponses,
  coerceToEpoch,
  defineMiddlewareContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import { z } from "zod";

/** The API key a timeseries read arrives with, when it is one. */
export const analyticsTimeseriesCaller = defineMiddlewareContext(
  "analyticsTimeseriesCaller",
  z.object({ keyReach: langWatchQLKeyReachSchema.optional() }),
);

/** One timeseries read with the key it came with, if any. */
export type AnalyticsTimeseriesForKeyInput = Readonly<{
  keyReach?: LangWatchQLKeyReach;
  signal?: AbortSignal;
  timeseries: AnalyticsTimeseriesInput;
  options: AnalyticsTimeseriesReadOptions;
}>;

/** The read this route asks, with the key it came with, so a Langy key's reads are recorded. */
export interface AnalyticsTimeseriesRestApi {
  getTimeseriesForKey(input: AnalyticsTimeseriesForKeyInput): Promise<AnalyticsTimeseriesResult>;
}

export const AnalyticsTimeseriesRestApi = moduleApi<AnalyticsTimeseriesRestApi>()("analytics");

/**
 * `/api/analytics/*`, at the dated addresses it has always answered.
 */
export const analyticsRest = defineRestRouter(AnalyticsTimeseriesRestApi)
  .withNamespace("analytics")
  .withVersion(MANAGEMENT_API_VERSION)

  .post("/timeseries", "postApiAnalyticsTimeseries")
  .keepsRecords()
  .withoutAudit("read sent as a POST")
  .withInput(analyticsTimeseriesRestBodySchema)
  .withPermission("analytics:view")
  .withMiddlewareContext(analyticsTimeseriesCaller)
  .withOutput(analyticsTimeseriesResponseSchema)
  .withDocs({
    tags: ["Analytics"],
    description: "Query analytics timeseries data with metrics, aggregations, and filters",
    responses: baseResponses,
  })
  .handle(async ({ app, input, scope, authorization, signal }, { keyReach }) =>
    app.getTimeseriesForKey({
      ...(keyReach ? { keyReach } : {}),
      ...(signal ? { signal } : {}),
      timeseries: {
        ...input,
        projectId: scope.id,
        startDate: coerceToEpoch(input.startDate),
        endDate: coerceToEpoch(input.endDate),
      },
      options: { authorization },
    }),
  )
  .build();
