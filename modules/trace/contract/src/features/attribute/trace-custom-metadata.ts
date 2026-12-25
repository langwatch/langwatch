const RESERVED_METADATA_FIELDS: ReadonlySet<string> = new Set([
  "thread_id",
  "user_id",
  "customer_id",
  "labels",
  "topic_id",
  "subtopic_id",
  "prompt_ids",
]);
const RESERVED_METADATA_PREFIXES: readonly string[] = ["sdk_", "telemetry_"];

/** Bare OTel and system keys trace triggers have always skipped. */
const SYSTEM_ATTRIBUTE_PREFIXES: readonly string[] = [
  "langwatch.",
  "gen_ai.",
  "service.",
  "telemetry.",
  "http.",
  "rpc.",
  "db.",
  "net.",
  "host.",
  "os.",
  "process.",
  "container.",
  "k8s.",
  "cloud.",
  "faas.",
  "url.",
  "server.",
  "client.",
  "otel.",
];

/** Keys the fold, an SDK or OTel writes as bare attributes: never metadata someone sent. */
const INTERNAL_ATTRIBUTE_PREFIXES: readonly string[] = [
  ...SYSTEM_ATTRIBUTE_PREFIXES,
  "sdk.",
  "langgraph.",
  "scenario.",
  "evaluation.",
];

function isSentMetadataKey(key: string): boolean {
  if (key === "" || RESERVED_METADATA_FIELDS.has(key)) return false;
  return !RESERVED_METADATA_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isBareMetadataKey(key: string): boolean {
  if (!isSentMetadataKey(key)) return false;
  return !INTERNAL_ATTRIBUTE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** Which keys a reader accepts from each place a custom key can come from. */
type CustomKeyRules = Readonly<{
  sent: (key: string) => boolean;
  legacyRest: (key: string) => boolean;
  bare: (key: string) => boolean;
}>;

const EVALUATION_RULES: CustomKeyRules = {
  sent: isSentMetadataKey,
  legacyRest: isSentMetadataKey,
  bare: isBareMetadataKey,
};

const TRIGGER_RULES: CustomKeyRules = {
  sent: isSentMetadataKey,
  legacyRest: (key) => key !== "",
  bare: (key) => key !== "" && !SYSTEM_ATTRIBUTE_PREFIXES.some((p) => key.startsWith(p)),
};

const NOT_CUSTOM = -1;

/** A folded attribute's custom key and its strength; strength NOT_CUSTOM when it is not custom. */
function customKeyOf({
  attribute,
  rules,
}: {
  attribute: string;
  rules: CustomKeyRules;
}): Readonly<{ key: string; strength: number }> {
  if (attribute.startsWith("metadata.")) {
    const key = attribute.slice("metadata.".length);
    return { key, strength: rules.sent(key) ? 2 : NOT_CUSTOM };
  }
  if (attribute.startsWith("langwatch.metadata.")) {
    const key = attribute.slice("langwatch.metadata.".length);
    return { key, strength: rules.legacyRest(key) ? 1 : NOT_CUSTOM };
  }
  return { key: attribute, strength: rules.bare(attribute) ? 0 : NOT_CUSTOM };
}

function collectCustomMetadata({
  attributes,
  rules,
}: {
  attributes: Readonly<Record<string, string>>;
  rules: CustomKeyRules;
}): Record<string, string> {
  const custom: Record<string, string> = Object.create(null);
  const strengths = new Map<string, number>();
  for (const [attribute, value] of Object.entries(attributes)) {
    const found = customKeyOf({ attribute, rules });
    if (found.strength === NOT_CUSTOM) continue;
    if ((strengths.get(found.key) ?? NOT_CUSTOM) >= found.strength) continue;
    strengths.set(found.key, found.strength);
    custom[found.key] = value;
  }
  return custom;
}

/**
 * The custom metadata the online evaluation run matches on a trace's folded attributes.
 * `metadata.<key>` beats `langwatch.metadata.<key>`, which beats a bare `<key>`.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
export function customTraceMetadataOf(
  attributes: Readonly<Record<string, string>>,
): Record<string, string> {
  return collectCustomMetadata({ attributes, rules: EVALUATION_RULES });
}

/** The custom metadata trace triggers match: the same order, keeping every bare key they did. */
export function triggerCustomMetadataOf(
  attributes: Readonly<Record<string, string>>,
): Record<string, string> {
  return collectCustomMetadata({ attributes, rules: TRIGGER_RULES });
}

function metadataText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Whether a stored metadata value is the old `custom` wrapper rather than a key named custom. */
function isCustomWrapper(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoredCustomEntry({
  key,
  value,
  logRecordCount,
}: {
  key: string;
  value: unknown;
  logRecordCount: unknown;
}): boolean {
  if (value === null || value === undefined || !isSentMetadataKey(key)) return false;
  if (key.startsWith("langwatch.reserved.")) return false;
  if (key === "custom" && isCustomWrapper(value)) return false;
  return !(key === "otel_log_record_count" && value === logRecordCount);
}

/**
 * The custom metadata a stored trace's flat metadata (or old `custom` wrapper) shows, for the
 * preview. A stored trace keeps a sent `metadata.sdk.x` as `sdk.x`, so internal-looking keys
 * stay: the preview matches at least every trace the run matches.
 * @see specs/monitors/online-evaluation-preconditions.feature
 */
export function customMetadataOfTraceMetadata(
  metadata: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const custom: Record<string, string> = Object.create(null);
  const logRecordCount = metadata["langwatch.reserved.log_record_count"];
  for (const [key, value] of Object.entries(metadata)) {
    if (isStoredCustomEntry({ key, value, logRecordCount })) custom[key] = metadataText(value);
  }
  const wrapper = metadata.custom;
  if (!isCustomWrapper(wrapper)) return custom;
  for (const [key, value] of Object.entries(wrapper)) {
    if (value !== null && value !== undefined && isSentMetadataKey(key)) {
      custom[key] = metadataText(value);
    }
  }
  return custom;
}
