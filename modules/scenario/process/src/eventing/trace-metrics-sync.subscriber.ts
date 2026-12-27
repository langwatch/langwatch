import type { SubscriberSpec } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import {
  type ComputeRunMetricsCommandData,
  type SimulationProcessingEvent,
  SIMULATION_RUN_EVENT_TYPES,
  isSimulationRunFinishedEvent,
} from "@langwatch/scenario-contract";
import {
  BLANK_TRACE_ID_SKIPPED,
  spanReceivedEventDataSchema,
  traceAddressingOf,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { z } from "zod";

const logger = createLogger("langwatch:simulation-processing:trace-metrics-sync");

export interface TraceMetricsSyncSubscriberDeps {
  computeRunMetrics: (data: ComputeRunMetricsCommandData) => Promise<void>;
}

/**
 * On RunFinished, dispatches computeRunMetrics (pull mode) for every traceId.
 * Handles pre-arrived traces. Throws dispatch failures so GroupQueue retries (last chance).
 */
export function createTraceMetricsSyncSubscriber(
  deps: TraceMetricsSyncSubscriberDeps,
): SubscriberSpec<SimulationProcessingEvent> & {
  fold?: never;
  map?: never;
} {
  return {
    events: [SIMULATION_RUN_EVENT_TYPES.FINISHED],

    async handler(event: SimulationProcessingEvent): Promise<void> {
      if (!isSimulationRunFinishedEvent(event)) return;

      const tenantId = String(event.tenantId);
      const scenarioRunId = event.aggregateId;
      const traceIds = event.data.traceIds ?? [];

      for (const traceId of traceIds) {
        try {
          logger.debug(
            { traceId, tenantId, scenarioRunId },
            "Dispatching computeRunMetrics (pull mode) for trace",
          );

          await deps.computeRunMetrics({
            tenantId,
            scenarioRunId,
            traceId,
            retryCount: 0,
            // The run's own time, never the dispatch time: this becomes the
            // emitted event's `occurredAt`, both the version and partition
            // key of `simulation_run_metrics`. A clock reading here would
            // land a redelivery in a different month, keeping two rows forever.
            occurredAt: event.occurredAt,
          });
        } catch (error) {
          logger.warn(
            { traceId, tenantId, scenarioRunId, error },
            "Failed to dispatch computeRunMetrics for trace, will retry",
          );
          throw error;
        }
      }
    },
  };
}

/** Main's 60s settle window on trace's span events, keyed per trace. */
export const TRACE_SPAN_METRICS_SETTLE_MS = 60_000;

/** The later pass, for a remote agent's spans that carry no run id and miss the first settle. */
export const TRACE_SPAN_METRICS_LATE_MS = 600_000;

/** The attribute that names a simulation run, on a span or on its resource. */
const SCENARIO_RUN_ATTRIBUTE = "scenario.run_id";

const { span, resource } = spanReceivedEventDataSchema.shape;

/**
 * The attributes of span_received the marker is looked for in. What does not parse reads as
 * undefined, so a job queued with another shape of data is still handled.
 */
export const scenarioTraceSpanSchema = z.object({
  span: span.pick({ attributes: true }).optional().catch(undefined),
  resource: resource.unwrap().pick({ attributes: true }).nullish().catch(undefined),
});

type SpanAttributes = NonNullable<z.output<typeof scenarioTraceSpanSchema>["span"]>["attributes"];

/** Whether the attributes set `name`, written flat or as nested key values. */
function setsAttribute({
  attributes,
  name,
}: {
  attributes: SpanAttributes;
  name: string;
}): boolean {
  return attributes.some(({ key, value }) => {
    if (key === name) return Object.values(value).some((set) => (set ?? "") !== "");
    if (!value.kvlistValue || !name.startsWith(`${key}.`)) return false;
    return setsAttribute({
      attributes: value.kvlistValue.values,
      name: name.slice(key.length + 1),
    });
  });
}

/** Admits a span that names a simulation run, or one whose attributes cannot be read. */
export function carriesScenarioRunMarker(data: z.output<typeof scenarioTraceSpanSchema>): boolean {
  if (!data.span || data.resource === undefined) return true;
  return [data.span.attributes, data.resource?.attributes ?? []].some((attributes) =>
    setsAttribute({ attributes, name: SCENARIO_RUN_ATTRIBUTE }),
  );
}

export interface TraceSpanMetricsSyncDeps {
  findSummary: (input: {
    projectId: string;
    traceId: string;
    occurredAtMs?: number;
  }) => Promise<TraceSummaryData | null>;
  computeRunMetrics: (data: ComputeRunMetricsCommandData) => Promise<void>;
}

/** Only simulation traces with something to aggregate; role metrics are derived on compute. */
export function hasSimulationMetrics(summary: TraceSummaryData): boolean {
  if (!summary.attributes[SCENARIO_RUN_ATTRIBUTE]) return false;
  return !(summary.spanCount === 0 && summary.totalCost === null);
}

/** Peer reaction to a settled trace (§9): reads trace's fold, then records its own metrics. */
export function createTraceSpanMetricsSyncHandler(
  deps: TraceSpanMetricsSyncDeps,
): (input: { tenantId: string; traceId: string; occurredAt: number }) => Promise<void> {
  return async ({ tenantId, traceId, occurredAt }) => {
    const addressing = traceAddressingOf({
      traceId,
      tenantId,
      consumer: "simulation_processing.traceSpanMetricsSync",
    });
    if (!addressing.addresses) {
      logger.warn(addressing.skip, BLANK_TRACE_ID_SKIPPED);
      return;
    }
    const summary = await deps.findSummary({
      projectId: tenantId,
      traceId,
      occurredAtMs: occurredAt,
    });
    if (!summary || !hasSimulationMetrics(summary)) return;
    const scenarioRunId = summary.attributes[SCENARIO_RUN_ATTRIBUTE];
    if (!scenarioRunId) return;
    logger.debug({ traceId, tenantId, scenarioRunId }, "Trace settled; computing run metrics");
    await deps.computeRunMetrics({ tenantId, scenarioRunId, traceId, retryCount: 0, occurredAt });
  };
}
