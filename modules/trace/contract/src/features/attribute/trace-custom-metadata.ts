/**
 * A trace's custom metadata: the keys its own metadata shows, without the reserved fields. The
 * preview reads a stored trace's metadata, the run the folded attributes: both decide alike.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */

/** Metadata fields the trace names itself, never a custom key. */
const RESERVED_METADATA_FIELDS: ReadonlySet<string> = new Set([
  "thread_id",
  "user_id",
  "customer_id",
  "labels",
  "topic_id",
  "subtopic_id",
  "prompt_ids",
  "prompt_version_ids",
  "models",
  "otel_log_record_count",
]);

/** Fold-internal and SDK keys: never a key someone sent as metadata. */
const RESERVED_METADATA_PREFIXES: readonly string[] = [
  "langwatch.",
  "gen_ai.",
  "sdk.",
  "sdk_",
  "telemetry.",
  "telemetry_",
  "langgraph.",
];

/** Whether a metadata key, its `metadata.` prefix already dropped, is a custom key. */
function isCustomTraceMetadataKey(key: string): boolean {
  if (key === "" || RESERVED_METADATA_FIELDS.has(key)) return false;
  return !RESERVED_METADATA_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** The custom metadata a trace's folded attributes hold; the first spelling of a key wins. */
export function customTraceMetadataOf(
  attributes: Readonly<Record<string, string>>,
): Record<string, string> {
  const custom: Record<string, string> = {};
  for (const [attribute, value] of Object.entries(attributes)) {
    const key = attribute.startsWith("metadata.") ? attribute.slice("metadata.".length) : attribute;
    if (isCustomTraceMetadataKey(key) && custom[key] === undefined) custom[key] = value;
  }
  return custom;
}

/** The custom metadata a stored trace's flat metadata shows. */
export function customMetadataOfTraceMetadata(
  metadata: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const custom: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (!isCustomTraceMetadataKey(key) || value === null || value === undefined) continue;
    custom[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return custom;
}
