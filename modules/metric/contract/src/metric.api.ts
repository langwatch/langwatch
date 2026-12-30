import type { StoredContentCount, StoredContentQuery } from "@langwatch/data-privacy-contract";
import { moduleApi } from "@langwatch/module";
import type { OtlpDoorRefusal, OtlpDoorRequest } from "@langwatch/otlp";
import type { OtlpIngestCredential } from "@langwatch/otlp/door";

import type {
  CanonicalMetricDataPoint,
  MetricTraceCorrelation,
} from "./schemas/metric-processing/metric-data-point.ts";

export type MetricPiiRedactionLevel = "STRICT" | "ESSENTIAL" | "DISABLED";

export type PreparedMetricDataPoint = {
  dataPoint: CanonicalMetricDataPoint;
  correlations: MetricTraceCorrelation[];
};

export type MetricDataPointPreparation = {
  accepted: PreparedMetricDataPoint[];
  rejectedDataPoints: number;
  errors: string[];
};

/** Callable metric preparation capability shared by ingestion transports. */
/**
 * An OTLP metric request's outcome. `unavailable` means nothing was durably accepted, so the
 * sender retries the whole request; `rejectedDataPoints` are refused for good.
 */
export type MetricRequestCollectionResult =
  | {
      outcome: "collected";
      acceptedDataPoints: number;
      rejectedDataPoints: number;
      errorMessage?: string;
    }
  | { outcome: "unavailable"; errorMessage: string };

/** What `POST /api/otel/v1/metrics` answers from: the collection, or the door's own refusal. */
export type MetricOtlpDoorResult = MetricRequestCollectionResult | OtlpDoorRefusal;

/** One OTLP metric export to collect for a tenant, as main's `handleOtlpMetricRequest` took it. */
export type MetricCollectionInput = {
  tenantId: string;
  organizationId: string;
  metricRequest: unknown;
  piiRedactionLevel: MetricPiiRedactionLevel;
};

/** Which cumulative series to read, and the period (both ends included) to measure them over. */
export type CumulativeMetricIncreasesInput = {
  tenantId: string;
  /** A series is read when one of its attributes carries one of these values. */
  attributeValues: readonly string[];
  /** How far back a series' last value before the period is looked for. */
  sinceMs: number;
  fromMs: number;
  toMs: number;
};

/** What one cumulative series added inside a period, with the attributes that identify it. */
export type CumulativeMetricIncrease = {
  seriesId: string;
  metricName: string;
  resourceAttributesJson: string;
  pointAttributesJson: string;
  increase: number;
};

export interface MetricApi {
  prepareMetricDataPoints(input: {
    tenantId: string;
    organizationId: string;
    request: unknown;
    piiRedactionLevel: MetricPiiRedactionLevel;
    acceptedAt?: number;
  }): Promise<MetricDataPointPreparation>;
  /** One exporter request the metrics door verified: allowance, parse, then collection. */
  receiveOtlpMetrics(input: {
    request: OtlpDoorRequest;
    credential: OtlpIngestCredential;
  }): Promise<MetricOtlpDoorResult>;
  /** Prepares and records one OTLP metric export, for a receiver that authenticated it itself. */
  collectOtlpMetrics(input: MetricCollectionInput): Promise<MetricRequestCollectionResult>;
  /** Sends prepared points onto the `metric_processing` pipeline for durable storage. */
  recordCanonicalMetricDataPoints(points: readonly CanonicalMetricDataPoint[]): Promise<void>;
  /** A cumulative point repeats its running total, so a period's usage is how much it grew. */
  findCumulativeIncreases(
    input: CumulativeMetricIncreasesInput,
  ): Promise<CumulativeMetricIncrease[]>;
  /**
   * One project's stored metric points that hold a field of a dropped category, for staff
   * (ADR-202). Reads field names, never a value.
   */
  countStoredMetricContent(input: StoredContentQuery): Promise<StoredContentCount>;
}

export const MetricApi = moduleApi<MetricApi>()("metric");
