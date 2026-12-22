import type { PreconditionTraceData } from "@langwatch/analytics-contract";
import {
  triggerCustomMetadataOf,
  type DerivedTraceEvent,
  type TraceSummaryData,
} from "@langwatch/trace-contract";

/**
 * The fold state a match was settled on, read as the trace a filter
 * matches, so a background match sees what the interactive filter saw.
 * The events list is NOT included; omitting it fails closed, not open.
 */
export class PreconditionTraceDataService {
  static create(): PreconditionTraceDataService {
    return new PreconditionTraceDataService();
  }

  private constructor() {}

  fromFoldState(input: {
    foldState: TraceSummaryData;
    events?: DerivedTraceEvent[] | null;
  }): PreconditionTraceData {
    const attrs = input.foldState.attributes ?? {};
    const models = input.foldState.models;
    const spanModels = models.length > 0 ? models : null;
    const customMetadata = triggerCustomMetadataOf(attrs);

    return {
      input: input.foldState.computedInput ?? null,
      output: input.foldState.computedOutput ?? null,
      origin: attrs["langwatch.origin"] ?? null,
      hasError: input.foldState.containsErrorStatus,
      userId: attrs["langwatch.user_id"] ?? null,
      threadId: attrs["gen_ai.conversation.id"] ?? null,
      customerId: attrs["langwatch.customer_id"] ?? null,
      labels: parseJsonArray(attrs["langwatch.labels"]),
      promptIds: parseJsonArray(attrs["langwatch.prompt_ids"]),
      topicId: input.foldState.topicId ?? null,
      subTopicId: input.foldState.subTopicId ?? null,
      spanModels,
      customMetadata: Object.keys(customMetadata).length > 0 ? customMetadata : null,
      attributes: attrs,
      annotationIds: input.foldState.annotationIds,
      events: buildPreconditionEvents(input.events),
    };
  }
}

function buildPreconditionEvents(
  events: DerivedTraceEvent[] | null | undefined,
): PreconditionTraceData["events"] {
  if (!events || events.length === 0) {
    return null;
  }

  return events.map(buildPreconditionEvent);
}

function buildPreconditionEvent(
  e: DerivedTraceEvent,
): NonNullable<PreconditionTraceData["events"]>[number] {
  const metrics: { key: string; value: number }[] = [];
  const eventDetails: { key: string; value: string }[] = [];

  for (const [key, value] of Object.entries(e.attributes)) {
    if (key.startsWith("event.metrics.")) {
      const metricKey = key.slice("event.metrics.".length);
      const num = Number(value);
      if (metricKey && Number.isFinite(num)) {
        metrics.push({ key: metricKey, value: num });
      }
    } else if (key.startsWith("event.details.")) {
      const detailKey = key.slice("event.details.".length);
      if (detailKey) {
        eventDetails.push({ key: detailKey, value });
      }
    }
  }

  return {
    event_type: e.name,
    metrics,
    event_details: eventDetails,
  };
}

function parseJsonArray(raw: string | undefined): string[] | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((l): l is string => typeof l === "string");
    }
  } catch {
    // Not valid JSON
  }

  return null;
}
