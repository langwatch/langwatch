import { flexibleDateSchema } from "@langwatch/api/dates";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { filterFieldsEnum } from "./analytics.filter-field.ts";
import type {
  AnalyticsFeedbacksResult,
  AnalyticsTimeseriesResult,
  AnalyticsTopDocumentsResult,
} from "./analytics.timeseries.ts";
import { langWatchQLQueryResultSchema, langWatchQLSchema } from "./features/lwql/analytics.lwql.ts";

/** `T[]` unwrapped to `T`; anything else unchanged. */
type Unpacked<T> = T extends (infer U)[] ? U : T;

/** Every optional member of `T`, recursively, made required. */
type DeepRequired<T> = Required<{
  [K in keyof T]: T[K] extends object | undefined ? DeepRequired<Required<T[K]>> : T[K];
}>;

export const aggregationTypesEnum = z.enum([
  "terms",
  "cardinality",
  "avg",
  "sum",
  "min",
  "max",
  "median",
  "p99",
  "p95",
  "p90",
]);

export const allAggregationTypes = aggregationTypesEnum.options;

export const numericAggregationTypes: AggregationTypes[] = ["avg", "sum", "min", "max"];

export const percentileAggregationTypes = ["median", "p99", "p95", "p90"] as (
  | "median"
  | "p99"
  | "p95"
  | "p90"
)[] satisfies AggregationTypes[];

export type PercentileAggregationTypes = Unpacked<typeof percentileAggregationTypes>;

export type AggregationTypes = z.infer<typeof aggregationTypesEnum>;

export const pipelineFieldsEnum = z.enum(["trace_id", "user_id", "thread_id", "customer_id"]);

export type PipelineFields = z.infer<typeof pipelineFieldsEnum>;

export const pipelineAggregationTypesEnum = z.enum(["sum", "avg", "min", "max"]);

export type PipelineAggregationTypes = z.infer<typeof pipelineAggregationTypesEnum>;

const sharedFiltersInputSchemaDefinition = z.object({
  projectId: z.string(),
  startDate: z.number().positive(),
  endDate: z.number().positive(),
  query: z.string().optional(),
  filters: z
    .partialRecord(
      filterFieldsEnum,
      z.union([
        z.array(z.string()),
        z.record(z.string(), z.array(z.string())),
        z.record(z.string(), z.record(z.string(), z.array(z.string()))),
      ]),
    )
    .default({}),
  traceIds: z.array(z.string()).optional(),
  negateFilters: z.boolean().optional(),
  /**
   * Trace origins left out of the count. Applied after the user's filters and
   * never inverted by `negateFilters`: it is the caller's own exclusion, not
   * part of the selection the toolbar toggle negates.
   */
  excludeOrigins: z.array(z.string()).optional(),
});
export interface SharedFiltersInputSchema extends Named<
  typeof sharedFiltersInputSchemaDefinition
> {}
export const sharedFiltersInputSchema: SharedFiltersInputSchema =
  sharedFiltersInputSchemaDefinition;

export type SharedFiltersInput = z.infer<typeof sharedFiltersInputSchema>;

/**
 * One series a chart asks for: which metric, aggregated how, narrowed by what.
 */
const seriesInputSchemaDefinition = z.object({
  metric: z.string().min(1),
  key: z.optional(z.string()),
  subkey: z.optional(z.string()),
  aggregation: aggregationTypesEnum,
  pipeline: z.optional(
    z.object({
      field: pipelineFieldsEnum,
      aggregation: pipelineAggregationTypesEnum,
    }),
  ),
  filters: z.optional(
    z.partialRecord(
      filterFieldsEnum,
      z.union([
        z.array(z.string()),
        z.record(z.string(), z.array(z.string())),
        z.record(z.string(), z.record(z.string(), z.array(z.string()))),
      ]),
    ),
  ),
  asPercent: z.optional(z.boolean()),
});
export interface SeriesInputSchema extends Named<typeof seriesInputSchemaDefinition> {}
export const seriesInputSchema: SeriesInputSchema = seriesInputSchemaDefinition;

export type SeriesInput = z.infer<typeof seriesInputSchema>;

/**
 * The full timeseries request: the shared filters plus the series to compute.
 */
const timeseriesInputSchemaDefinition = z.object({
  ...sharedFiltersInputSchema.shape,
  series: z.array(seriesInputSchema),
  groupBy: z.optional(z.string().min(1)),
  groupByKey: z.optional(z.string()),
  /**
   * Count only the processed results an online evaluation ran itself (online and backfill), as
   * its results list does: SDK, guardrail and evaluate calls filed under the same id are left out.
   */
  onlineResultsOnly: z.optional(z.boolean()),
  /**
   * With onlineResultsOnly, count one result per conversation, its latest, as a conversation-level
   * evaluation's results list does. Results without a conversation all count.
   */
  latestPerConversation: z.optional(z.boolean()),
  timeScale: z.optional(z.union([z.literal("full"), z.number().int()])),
  timeZone: z.string(),
  /** Leave the previous period out of the scan; `previousPeriod` then comes back empty. */
  shouldSkipPreviousPeriod: z.optional(z.boolean()),
});
export interface TimeseriesInputSchema extends Named<typeof timeseriesInputSchemaDefinition> {}
export const timeseriesInputSchema: TimeseriesInputSchema = timeseriesInputSchemaDefinition;

export type TimeseriesInput = z.infer<typeof timeseriesInputSchema>;

export type TracesPivotFilters = DeepRequired<z.infer<typeof sharedFiltersInputSchema>["filters"]>;

export type TracesPivotFilterQuery = {
  name: string;
  field: string;
};

// ========== Analytics Result Types ==========
// Shared result types used by both ES and ClickHouse analytics services

/**
 * Timeseries result structure
 */
export type TimeseriesResult = AnalyticsTimeseriesResult;

/**
 * Filter data result for dropdown options
 */
export interface FilterDataResult {
  options: {
    field: string;
    label: string;
    count: number;
  }[];
}

/**
 * Top documents result for RAG analytics
 */
export type TopDocumentsResult = AnalyticsTopDocumentsResult;

/**
 * Feedbacks result
 */
export type FeedbacksResult = AnalyticsFeedbacksResult;

const analyticsTimeseriesRestBodySchemaDefinition = z.object({
  ...timeseriesInputSchema.omit({ projectId: true }).shape,
  startDate: flexibleDateSchema,
  endDate: flexibleDateSchema,
});
export interface AnalyticsTimeseriesRestBodySchema extends Named<
  typeof analyticsTimeseriesRestBodySchemaDefinition
> {}
export const analyticsTimeseriesRestBodySchema: AnalyticsTimeseriesRestBodySchema =
  analyticsTimeseriesRestBodySchemaDefinition;

const analyticsTimeseriesResponseSchemaDefinition = z.object({
  currentPeriod: z.array(z.record(z.string(), z.any())),
  previousPeriod: z.array(z.record(z.string(), z.any())),
});
export interface AnalyticsTimeseriesResponseSchema extends Named<
  typeof analyticsTimeseriesResponseSchemaDefinition
> {}
export const analyticsTimeseriesResponseSchema: AnalyticsTimeseriesResponseSchema =
  analyticsTimeseriesResponseSchemaDefinition;

const legacySentenceErrorSchemaDefinition = z.object({
  message: z.string().optional().describe("Set when the request was rejected before validation"),
  error: z.string().optional().describe("Set when the body parsed and then failed validation"),
});
export interface LegacySentenceErrorSchema extends Named<
  typeof legacySentenceErrorSchemaDefinition
> {}
export const legacySentenceErrorSchema: LegacySentenceErrorSchema =
  legacySentenceErrorSchemaDefinition;

export const lwqlResultSchema = langWatchQLQueryResultSchema;

export const lwqlSchemaSchema = langWatchQLSchema;

export interface BuiltAnalyticsQuery {
  readonly sql: string;
  readonly params: Record<string, unknown>;
}
