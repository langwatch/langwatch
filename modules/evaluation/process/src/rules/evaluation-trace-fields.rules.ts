/**
 * The trace-derived fields every online run's command carries, read from the folded trace
 * summary. Pure; shared by the settle trigger and the dependent-evaluation dispatch.
 */
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import type { TraceSummaryData } from "@langwatch/trace-contract";

type TraceEvaluationFields = Pick<
  ExecuteEvaluationCommandData,
  | "threadId"
  | "userId"
  | "customerId"
  | "labels"
  | "origin"
  | "hasError"
  | "promptIds"
  | "topicId"
  | "subTopicId"
  | "spanModels"
  | "customMetadata"
  | "computedInput"
  | "computedOutput"
  | "spanEndedAt"
>;

/** The trace-derived fields every monitor's command payload shares. */
export function buildTraceEvaluationFields(foldState: TraceSummaryData): TraceEvaluationFields {
  const attrs = foldState.attributes ?? {};
  return {
    threadId: attrs["gen_ai.conversation.id"],
    userId: attrs["langwatch.user_id"],
    customerId: attrs["langwatch.customer_id"],
    labels: parseLabels(attrs["langwatch.labels"]),
    origin: attrs["langwatch.origin"],
    hasError: foldState.containsErrorStatus,
    promptIds: parseLabels(attrs["langwatch.prompt_ids"]),
    topicId: foldState.topicId ?? undefined,
    subTopicId: foldState.subTopicId ?? undefined,
    spanModels: foldState.models.length > 0 ? foldState.models : undefined,
    customMetadata: extractCustomMetadata(attrs),
    computedInput: foldState.computedInput ?? undefined,
    computedOutput: foldState.computedOutput ?? undefined,
    // Last span end: span-seeded start plus wall-clock duration; none before a span is folded
    spanEndedAt:
      foldState.occurredAt > 0
        ? foldState.occurredAt + Math.max(0, foldState.totalDurationMs)
        : undefined,
  };
}

function parseLabels(labelsJson: string | undefined): string[] | undefined {
  if (!labelsJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(labelsJson);
    if (Array.isArray(parsed)) return parsed.filter((l): l is string => typeof l === "string");
  } catch {
    return undefined;
  }
  return undefined;
}

const RESERVED_METADATA_PREFIXES = [
  "langwatch.",
  "gen_ai.",
  "metadata.sdk_",
  "metadata.telemetry_",
];
const RESERVED_METADATA_KEYS = new Set([
  "metadata.thread_id",
  "metadata.user_id",
  "metadata.customer_id",
  "metadata.labels",
  "metadata.prompt_ids",
  "metadata.topic_id",
  "metadata.subtopic_id",
]);

/** `metadata.*` attributes (reserved keys excluded), keyed without the prefix. */
function extractCustomMetadata(attrs: Record<string, string>): Record<string, string> | undefined {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (!key.startsWith("metadata.")) continue;
    if (RESERVED_METADATA_KEYS.has(key)) continue;
    if (RESERVED_METADATA_PREFIXES.some((p) => key.startsWith(p))) continue;
    const customKey = key.slice("metadata.".length);
    if (customKey) result[customKey] = value;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}
