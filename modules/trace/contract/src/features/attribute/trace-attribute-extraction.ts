/**
 * Reads one span's attributes into the shape a trace summary uses. Separate from accumulation
 * because it is a different job with a different dependency: this reads a span and needs nothing
 * else, while folding across a trace needs the origin service.
 */

import { ATTR_KEYS } from "@langwatch/span-normalisation";

import type { NormalizedSpan } from "../../trace.spans.ts";
import { findStringAttribute, parseJsonStringArray } from "./trace-summary-attribute-values.ts";

const VERCEL_METADATA_PREFIXES = ["ai.telemetry.metadata.", "ai.settings.context."] as const;
const LANGWATCH_METADATA_PREFIX = "langwatch.metadata.";
/** The labels key of the legacy OTLP path, unioned into `langwatch.labels`. */
const TAG_TAGS_ATTRIBUTE = "tag.tags";
/** The Vercel telemetry metadata names that hold labels. */
const VERCEL_LABEL_NAMES: readonly string[] = ["labels", "tags"];

/**
 * Depth of the evaluator causality chain a span was emitted under, stamped by
 * nlpgo's BaggageAttributeProcessor. Folded by accumulation and read by the
 * evaluation-trigger loop guard, so both sides must name the same key.
 */
export const RESERVED_CAUSALITY_DEPTH = "langwatch.reserved.causality_depth";

/** Marks the span, and so the trace, of a voice session that closed with no usage reported. */
export const USAGE_NOT_REPORTED_ATTRIBUTE = "langwatch.usage_not_reported";
/** Marks the span of usage reported after its session had closed without any. */
export const USAGE_REPORTED_LATE_ATTRIBUTE = "langwatch.usage_reported_late";

/** Arrives as an int on the OTLP path and a string on others; anything else,
 *  including blank or fractional strings, is not a depth. */
function parseCausalityDepth(raw: unknown): number | undefined {
  if (typeof raw === "number") return Number.isInteger(raw) ? raw : undefined;
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) ? parsed : undefined;
}

/**
 * Metadata names that identify a trace rather than describe it, and the
 * trace-summary key each one fills. Both spellings are accepted because the
 * REST collector accepts both and callers copy whichever they already use.
 */
const VERCEL_RESERVED_METADATA: Readonly<Record<string, string>> = {
  thread_id: "gen_ai.conversation.id",
  threadId: "gen_ai.conversation.id",
  user_id: "langwatch.user_id",
  userId: "langwatch.user_id",
  customer_id: "langwatch.customer_id",
  customerId: "langwatch.customer_id",
};

const RESOURCE_ATTR_MAPPINGS = [
  ["telemetry.sdk.name", "sdk.name"],
  ["telemetry.sdk.version", "sdk.version"],
  ["telemetry.sdk.language", "sdk.language"],
  ["service.name", "service.name"],
  // The application version the Release check reads (release-check-reads-releases.feature).
  ["service.version", "service.version"],
] as const;

const SPAN_ATTR_MAPPINGS = [
  // An SDK that sets service.version as a span attribute rather than on the resource.
  ["service.version", "service.version"],
  [ATTR_KEYS.GEN_AI_CONVERSATION_ID, "gen_ai.conversation.id"],
  [ATTR_KEYS.LANGWATCH_USER_ID, "langwatch.user_id"],
  [ATTR_KEYS.LANGWATCH_CUSTOMER_ID, "langwatch.customer_id"],
  [ATTR_KEYS.GEN_AI_AGENT_NAME, "gen_ai.agent.name"],
  [ATTR_KEYS.GEN_AI_AGENT_ID, "gen_ai.agent.id"],
  [ATTR_KEYS.GEN_AI_PROVIDER_NAME, "gen_ai.provider.name"],
  // The model's reasoning effort SETTING (low/medium/high/...), distinct
  // from the reasoning TOKEN count. Hoisted to the trace attribute map so
  // the drawer header can show it next to the model — the same lift that
  // surfaces the conversation id. First non-empty span value wins.
  [ATTR_KEYS.GEN_AI_REQUEST_REASONING_EFFORT, "gen_ai.request.reasoning_effort"],
  [ATTR_KEYS.LANGWATCH_LANGGRAPH_THREAD_ID, "langgraph.thread_id"],
  // AI Gateway markers — stamped on every gateway-emitted customer span by
  // services/aigateway/adapters/customertracebridge/emitter.go, joining a
  // trace back to the key and request that produced it (gateway usage
  // views, per-key spend). Budget debits don't come from here — they ride
  // the gateway's own spend commands, carrying attribution the trace never sees.
  ["langwatch.virtual_key_id", "langwatch.virtual_key_id"],
  ["langwatch.gateway_request_id", "langwatch.gateway_request_id"],
  [USAGE_NOT_REPORTED_ATTRIBUTE, USAGE_NOT_REPORTED_ATTRIBUTE],
  [USAGE_REPORTED_LATE_ATTRIBUTE, USAGE_REPORTED_LATE_ATTRIBUTE],
  // The provider the request was actually dispatched to (a ModelProvider
  // row id), so usage views can break spend down by the vendor that served
  // the call.
  ["langwatch.model_provider_id", "langwatch.model_provider_id"],
  // The model name the client sent, present only when a routing policy
  // rewrote it. gen_ai.request.model holds the model that was dispatched,
  // so this is what answers which tier or which legacy name a caller uses.
  ["langwatch.requested_model", "langwatch.requested_model"],
  // Governance ingest markers, stamped on every span by the
  // /api/ingest/otel/:sourceId receiver. Hoisted into trace_summaries so
  // the ActivityMonitorService dashboard can roll up spend/users/events by
  // ingestion source without scanning stored_spans. The receiver is the
  // only emitter of these keys; non-governance traces never carry them.
  ["langwatch.origin.kind", "langwatch.origin.kind"],
  ["langwatch.ingestion_source.id", "langwatch.ingestion_source.id"],
  ["langwatch.ingestion_source.organization_id", "langwatch.ingestion_source.organization_id"],
  ["langwatch.ingestion_source.source_type", "langwatch.ingestion_source.source_type"],
] as const;

/**
 * Resource attributes carrying trace identity need promotion to canonical trace-summary forms: the
 * REST collector writes `metadata.thread_id` as a resource attribute, but canonicalisation only
 * runs on per-span attributes, so without this hoist such a trace never gains a conversationId.
 */
const RESOURCE_ATTR_CANONICAL_MAPPINGS = [
  {
    sources: [
      ATTR_KEYS.LANGWATCH_THREAD_ID, // langwatch.thread.id (new dotted form)
      ATTR_KEYS.LANGWATCH_THREAD_ID_LEGACY, // langwatch.thread_id
      ATTR_KEYS.LANGWATCH_LANGGRAPH_THREAD_ID,
      "metadata.thread_id",
    ],
    dest: "gen_ai.conversation.id",
  },
  {
    sources: [
      ATTR_KEYS.LANGWATCH_USER_ID, // langwatch.user.id (new dotted form)
      ATTR_KEYS.LANGWATCH_USER_ID_LEGACY, // langwatch.user_id
      "metadata.user_id",
    ],
    dest: "langwatch.user_id",
  },
  {
    sources: [
      ATTR_KEYS.LANGWATCH_CUSTOMER_ID, // langwatch.customer.id
      ATTR_KEYS.LANGWATCH_CUSTOMER_ID_LEGACY, // langwatch.customer_id
      "metadata.customer_id",
    ],
    dest: "langwatch.customer_id",
  },
] as const;

/**
 * Resource attributes carrying a cost-classification signal, not trace identity. They are consumed
 * per span at fold time and must not be hoisted onto the trace's attribute map, since a trace's
 * cost split is two real amounts rather than one boolean. The column stays authoritative.
 */
const NON_HOISTED_RESOURCE_KEYS: ReadonlySet<string> = new Set(["langwatch.cost.non_billable"]);

const STANDARD_RESOURCE_PREFIXES = [
  "host.",
  "process.",
  "telemetry.",
  "service.",
  "os.",
  "container.",
  "k8s.",
  "cloud.",
  "deployment.",
  "device.",
  "faas.",
  "webengine.",
] as const;

/** The trace attributes the tables fill from an attribute of another name. */
export function renamedTraceAttributes(): string[] {
  return [
    ...[...RESOURCE_ATTR_MAPPINGS, ...SPAN_ATTR_MAPPINGS]
      .filter(([source, dest]) => source !== dest)
      .map(([, dest]) => dest),
    ...RESOURCE_ATTR_CANONICAL_MAPPINGS.map(({ dest }) => dest),
    ATTR_KEYS.LANGWATCH_LABELS,
  ];
}

/**
 * Every stored attribute `extractTraceSpanAttributes` may fill one trace attribute from, read off
 * the tables it extracts by, so a rule on a stored name also covers the trace attribute it feeds.
 */
export function extractedAttributeSources({ attribute }: { attribute: string }): string[] {
  const renamed = [...RESOURCE_ATTR_MAPPINGS, ...SPAN_ATTR_MAPPINGS]
    .filter(([, dest]) => dest === attribute)
    .map(([source]) => source);
  const identity = RESOURCE_ATTR_CANONICAL_MAPPINGS.filter(
    ({ dest }) => dest === attribute,
  ).flatMap(({ sources }) => [...sources]);
  const vercelNames = Object.entries(VERCEL_RESERVED_METADATA)
    .filter(([, dest]) => dest === attribute)
    .map(([name]) => name);
  const isLabels = attribute === ATTR_KEYS.LANGWATCH_LABELS;
  const custom = attribute.startsWith("metadata.") ? [attribute.slice("metadata.".length)] : [];

  return [
    ...renamed,
    ...identity,
    ...(isLabels ? [TAG_TAGS_ATTRIBUTE] : []),
    ...custom.map((name) => `${LANGWATCH_METADATA_PREFIX}${name}`),
    ...[...vercelNames, ...(isLabels ? VERCEL_LABEL_NAMES : []), ...custom].flatMap((name) =>
      VERCEL_METADATA_PREFIXES.map((prefix) => `${prefix}${name}`),
    ),
  ];
}

export function extractTraceSpanAttributes(span: NormalizedSpan): Record<string, string> {
  const result: Record<string, string> = {};
  const spanAttrs = span.spanAttributes;
  const resourceAttrs = span.resourceAttributes;

  // Order is the contract: a later step may overwrite what an earlier one
  // wrote, and the identity step deliberately only fills what is still empty.
  applyResourceAttributes({ resourceAttrs, result });
  applyResourceIdentity({ resourceAttrs, result });
  applySpanAttributes({ spanAttrs, result });
  applyLabels({ spanAttrs, resourceAttrs, result });
  applyVercelTelemetryMetadata({ spanAttrs, result });
  applyCustomMetadata({ spanAttrs, result });

  return result;
}

function applyResourceAttributes({
  resourceAttrs,
  result,
}: {
  resourceAttrs: NormalizedSpan["resourceAttributes"];
  result: Record<string, string>;
}): void {
  for (const [source, dest] of RESOURCE_ATTR_MAPPINGS) {
    const v = resourceAttrs[source];
    if (typeof v === "string") {
      result[dest] = v;
    }
  }

  for (const [key, value] of Object.entries(resourceAttrs)) {
    const isStandardResourceKey = STANDARD_RESOURCE_PREFIXES.some((p) => key.startsWith(p));
    if (isStandardResourceKey) {
      continue;
    }

    if (NON_HOISTED_RESOURCE_KEYS.has(key)) {
      continue;
    }

    // Normalize langwatch.metadata.* resource attributes to metadata.* canonical form
    const normalizedKey = key.startsWith(LANGWATCH_METADATA_PREFIX)
      ? key.replace(LANGWATCH_METADATA_PREFIX, "metadata.")
      : key;
    if (typeof value === "string") {
      result[normalizedKey] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      result[normalizedKey] = String(value);
    }
  }
}

function applyResourceIdentity({
  resourceAttrs,
  result,
}: {
  resourceAttrs: NormalizedSpan["resourceAttributes"];
  result: Record<string, string>;
}): void {
  // Promote resource-level identity attrs (thread/user/customer) to
  // their canonical trace-summary keys. Runs BEFORE SPAN_ATTR_MAPPINGS
  // so a span-level value still wins when both are present.
  for (const { sources, dest } of RESOURCE_ATTR_CANONICAL_MAPPINGS) {
    if (result[dest]) {
      continue;
    }

    for (const source of sources) {
      const v = resourceAttrs[source] ?? result[source];
      if (typeof v === "string" && v.length > 0) {
        result[dest] = v;
        break;
      }
    }
  }
}

function applySpanAttributes({
  spanAttrs,
  result,
}: {
  spanAttrs: NormalizedSpan["spanAttributes"];
  result: Record<string, string>;
}): void {
  for (const [source, dest] of SPAN_ATTR_MAPPINGS) {
    const v = spanAttrs[source];
    if (typeof v === "string") {
      result[dest] = v;
    }
  }

  const origin = findStringAttribute(spanAttrs, "langwatch.origin");
  if (origin) {
    result["langwatch.origin"] = origin;
  }

  const scenarioRunId = findStringAttribute(spanAttrs, "scenario.run_id");
  if (scenarioRunId) {
    result["scenario.run_id"] = scenarioRunId;
  }

  const evaluationRunId = findStringAttribute(spanAttrs, "evaluation.run_id");
  if (evaluationRunId) {
    result["evaluation.run_id"] = evaluationRunId;
  }

  // Depth of the evaluator causality chain, stamped by nlpgo's baggage span
  // processor. Blank/fractional values are dropped rather than coerced,
  // since Number("") is a finite 0 and a depth counts evaluator hops.
  const depth = parseCausalityDepth(spanAttrs[RESERVED_CAUSALITY_DEPTH]);
  if (depth !== undefined) {
    result[RESERVED_CAUSALITY_DEPTH] = String(depth);
  }
}

function applyLabels({
  spanAttrs,
  resourceAttrs,
  result,
}: {
  spanAttrs: NormalizedSpan["spanAttributes"];
  resourceAttrs: NormalizedSpan["resourceAttributes"];
  result: Record<string, string>;
}): void {
  // Labels may arrive on span attrs (OTLP-direct, JSON-parsed to an array)
  // or resource attrs (POST /api/collector, PATCH .../metadata, where
  // buildResource writes JSON.stringify(labels) and parseJsonStringValues
  // converts it back). Honor both so labels sent via documented REST
  // endpoints reach the attribute map and labels facet SQL (mirrors tag.tags below).
  const labels = spanAttrs[ATTR_KEYS.LANGWATCH_LABELS] ?? resourceAttrs[ATTR_KEYS.LANGWATCH_LABELS];
  if (typeof labels === "string") {
    result["langwatch.labels"] = labels;
  } else if (Array.isArray(labels)) {
    result["langwatch.labels"] = JSON.stringify(labels);
  }

  // tag.tags is the reserved labels key of the legacy OTLP path (mapped to
  // reservedTraceMetadata.labels) and what the Langy worker emits via
  // OPENCODE_RESOURCE_ATTRIBUTES. Folds span- or resource-level tag.tags
  // (comma-separated string or array) into langwatch.labels so the trace
  // carries the tag; langwatch.labels wins on conflict, tag.tags is unioned in.
  const tagTags = spanAttrs[TAG_TAGS_ATTRIBUTE] ?? resourceAttrs[TAG_TAGS_ATTRIBUTE];
  const tagsFromString =
    typeof tagTags === "string"
      ? tagTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
  const tagList = Array.isArray(tagTags)
    ? tagTags.filter((t): t is string => typeof t === "string")
    : tagsFromString;
  if (tagList.length > 0) {
    const existing = parseJsonStringArray(result["langwatch.labels"]);
    result["langwatch.labels"] = JSON.stringify([...new Set([...existing, ...tagList])]);
  }
}

function applyCustomMetadata({
  spanAttrs,
  result,
}: {
  spanAttrs: NormalizedSpan["spanAttributes"];
  result: Record<string, string>;
}): void {
  const promptId = findStringAttribute(spanAttrs, "langwatch.prompt.id");
  if (promptId?.includes(":")) {
    result["langwatch.prompt.id"] = promptId;
  }

  for (const [key, value] of Object.entries(spanAttrs)) {
    if (!key.startsWith("metadata.")) {
      continue;
    }

    if (typeof value === "string") {
      result[key] = value;
    } else if (value !== null && value !== undefined) {
      result[key] = typeof value === "string" ? value : JSON.stringify(value);
    }
  }
}

function applyVercelTelemetryMetadata({
  spanAttrs,
  result,
}: {
  spanAttrs: NormalizedSpan["spanAttributes"];
  result: Record<string, string>;
}): void {
  for (const [key, value] of Object.entries(spanAttrs)) {
    const name = toVercelMetadataName(key);
    if (!name || value === null || value === undefined) {
      continue;
    }

    if (VERCEL_LABEL_NAMES.includes(name)) {
      unionLabelsInto(result, labelList(value));
      continue;
    }

    const reserved = VERCEL_RESERVED_METADATA[name];
    if (reserved) {
      fillIfEmpty(result, reserved, value);
      continue;
    }

    result[`metadata.${name}`] = attributeText(value);
  }
}

/** The name behind an AI SDK 6 metadata or AI SDK 7 runtime context key, or null. */
function toVercelMetadataName(key: string): string | null {
  const prefix = VERCEL_METADATA_PREFIXES.find((candidate) => key.startsWith(candidate));
  return prefix ? key.slice(prefix.length) || null : null;
}

/** Labels as an array, whether they arrive as one or as a JSON string. */
function labelList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((label): label is string => typeof label === "string")
    : parseJsonStringArray(typeof value === "string" ? value : void 0);
}

function unionLabelsInto(result: Record<string, string>, labels: string[]): void {
  if (labels.length === 0) {
    return;
  }

  const existing = parseJsonStringArray(result[ATTR_KEYS.LANGWATCH_LABELS]);
  result[ATTR_KEYS.LANGWATCH_LABELS] = JSON.stringify([...new Set([...existing, ...labels])]);
}

/** Writes the value only when the key has no value yet, so an explicit one wins. */
function fillIfEmpty(result: Record<string, string>, key: string, value: unknown): void {
  if (result[key]) {
    return;
  }

  if (typeof value === "string" && value.length > 0) {
    result[key] = value;
  }
}

function attributeText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }

  return JSON.stringify(value) ?? "";
}
