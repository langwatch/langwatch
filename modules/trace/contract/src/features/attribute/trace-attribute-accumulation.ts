import { ATTR_KEYS } from "@langwatch/span-normalisation";

import { AGENT_JUDGE_SCOPE_NAME } from "../../trace.constants.ts";
import type { NormalizedSpan } from "../../trace.spans.ts";
import type { TraceSummaryData } from "../ingest/trace-projection.ts";
import { SPAN_MODEL_ATTRIBUTES } from "../span/span-cost-metrics.ts";
import {
  extractedAttributeSources,
  extractTraceSpanAttributes,
  renamedTraceAttributes,
  RESERVED_CAUSALITY_DEPTH,
} from "./trace-attribute-extraction.ts";
import {
  hoistTraceOrigin,
  hoistTraceOriginSource,
  stripLegacyTraceOriginMarkers,
} from "./trace-origin-hoisting.ts";
import { parseJsonStringArray } from "./trace-summary-attribute-values.ts";

/** Reserved attribute carrying the compact JSON media refs of the trace's winning input. */
export const TRACE_INPUT_MEDIA_REFERENCE_ATTRIBUTE = "langwatch.reserved.media_refs.input";
/** Reserved attribute carrying the compact JSON media refs of the trace's winning output. */
export const TRACE_OUTPUT_MEDIA_REFERENCE_ATTRIBUTE = "langwatch.reserved.media_refs.output";

/**
 * Start time of the span whose input is the trace input; 0 when a root set it.
 * Lets the top-most span present win when no span has a null parent.
 */
export const RESERVED_INPUT_SPAN_START_MS = "langwatch.reserved.input_span_start_ms";

/**
 * Trace-level model metadata stamped by the fold from the models its spans (or
 * log turns) actually used. Semantic:
 */
const STAMPED_MODEL_ATTRIBUTE = "metadata.model";
const STAMPED_MODELS_ATTRIBUTE = "metadata.models";
const MODEL_METADATA_STAMPED_MARKER = "langwatch.reserved.model_metadata_stamped";

const PROMPT_ID_ATTRIBUTE = "langwatch.prompt.id";
const PROMPT_IDS_ATTRIBUTE = "langwatch.prompt_ids";

/** The trace attributes the fold itself writes, and the span attributes each is made from. */
const FOLDED_ATTRIBUTE_SOURCES = new Map<string, readonly string[]>([
  [PROMPT_IDS_ATTRIBUTE, [PROMPT_ID_ATTRIBUTE]],
  [STAMPED_MODEL_ATTRIBUTE, SPAN_MODEL_ATTRIBUTES],
  [STAMPED_MODELS_ATTRIBUTE, SPAN_MODEL_ATTRIBUTES],
]);

/**
 * The attributes canonicalisation copies into a trace attribute and leaves on the span or log,
 * by the harness that sends them. Read for redaction only: extraction never fills from these.
 */
const CANONICALISED_ATTRIBUTE_SOURCES = new Map<string, readonly string[]>([
  [
    ATTR_KEYS.GEN_AI_CONVERSATION_ID,
    [
      ATTR_KEYS.LANGWATCH_SESSION_ID,
      ATTR_KEYS.OPENINFERENCE_SESSION_ID, // Claude Code
      "pi.session.id",
      "gcp.vertex.agent.session_id",
      "thread.id", // Codex spans
      "conversation.id", // Codex logs
    ],
  ],
]);

/** The attributes of the trace summary that are filled from an attribute of another name. */
export function copiedTraceAttributes(): string[] {
  return [
    ...renamedTraceAttributes(),
    ...FOLDED_ATTRIBUTE_SOURCES.keys(),
    ...CANONICALISED_ATTRIBUTE_SOURCES.keys(),
  ];
}

/** Every stored attribute one attribute of the trace summary may have been filled from. */
export function traceAttributeSources({ attribute }: { attribute: string }): string[] {
  return [
    ...extractedAttributeSources({ attribute }),
    ...(FOLDED_ATTRIBUTE_SOURCES.get(attribute) ?? []),
    ...(CANONICALISED_ATTRIBUTE_SOURCES.get(attribute) ?? []),
  ];
}

/**
 * Extracts per-span attributes and merges them into trace-level attributes,
 * handling labels union, prompt ID collection, metadata deep-merge,
 * origin hoisting, and PII redaction tracking.
 */
export function accumulateTraceAttributes({
  state,
  span,
  outputSource,
  inputIsFallback,
  outputIsFallback,
  inputSpanStartTimeMs,
  inputMediaRefs,
  outputMediaRefs,
}: {
  state: TraceSummaryData;
  span: NormalizedSpan;
  outputSource: string;
  inputIsFallback: boolean;
  outputIsFallback: boolean;
  inputSpanStartTimeMs: number | null;
  /** Compact JSON media refs following the winning IO, or null to clear. */
  inputMediaRefs: string | null;
  outputMediaRefs: string | null;
}): Record<string, string> {
  const spanAttrs = extractTraceSpanAttributes(span);
  // An agent judge looks at the trace from outside: its spans do not make the trace a run of one.
  if (span.instrumentationScope.name === AGENT_JUDGE_SCOPE_NAME) {
    delete spanAttrs[RESERVED_CAUSALITY_DEPTH];
  }
  // State wins on a plain key: the first span to set one keeps it. The steps
  // below are the exceptions, each for its own reason.
  const merged = { ...spanAttrs, ...state.attributes };

  unionLabels({ merged, spanAttrs, state });
  unionPromptIds({ merged, spanAttrs, state });
  maxCausalityDepth({ merged, spanAttrs, state });
  mergeMetadataObjects({ merged, spanAttrs, state });
  preferUserModelMetadata({ merged, spanAttrs });

  stripLegacyTraceOriginMarkers(merged);
  hoistTraceOrigin({ state, span, mergedAttributes: merged });
  hoistTraceOriginSource({ state, span, mergedAttributes: merged });

  applyReservedFlags({
    merged,
    outputSource,
    inputIsFallback,
    outputIsFallback,
    inputSpanStartTimeMs,
  });
  recordMediaAndRedaction({ merged, span, inputMediaRefs, outputMediaRefs });

  return merged;
}

/** Labels are a set across the whole trace, not the last span's list. */
function unionLabels({
  merged,
  spanAttrs,
  state,
}: {
  merged: Record<string, string>;
  spanAttrs: Record<string, string>;
  state: TraceSummaryData;
}): void {
  // Labels: union across spans
  const existingLabels = state.attributes["langwatch.labels"];
  const newLabels = spanAttrs["langwatch.labels"];
  if (existingLabels || newLabels) {
    const union = [
      ...new Set([...parseJsonStringArray(existingLabels), ...parseJsonStringArray(newLabels)]),
    ];
    if (union.length > 0) {
      merged["langwatch.labels"] = JSON.stringify(union);
    }
  }
}

/**
 * Prompt ids likewise, gathered under a plural key. The per-span key is
 * dropped so it cannot leak out as a trace-level attribute.
 */
function unionPromptIds({
  merged,
  spanAttrs,
  state,
}: {
  merged: Record<string, string>;
  spanAttrs: Record<string, string>;
  state: TraceSummaryData;
}): void {
  // Prompt IDs: union across spans
  const existingPromptIds = state.attributes[PROMPT_IDS_ATTRIBUTE];
  const newPromptId = spanAttrs[PROMPT_ID_ATTRIBUTE];
  if (existingPromptIds || newPromptId) {
    const union = [
      ...new Set([
        ...parseJsonStringArray(existingPromptIds),
        ...(newPromptId ? [newPromptId] : []),
      ]),
    ];
    if (union.length > 0) {
      merged[PROMPT_IDS_ATTRIBUTE] = JSON.stringify(union);
    }
  }

  // Remove the per-span key so it doesn't leak into trace-level attributes
  delete merged[PROMPT_ID_ATTRIBUTE];
}

/**
 * Causality depth: highest across spans, not first-wins. A trace can mix
 * application spans (depth 0) with evaluator-emitted ones (depth >= 1);
 * depth means "has this trace been through the evaluator", so it only climbs.
 */
function maxCausalityDepth({
  merged,
  spanAttrs,
  state,
}: {
  merged: Record<string, string>;
  spanAttrs: Record<string, string>;
  state: TraceSummaryData;
}): void {
  const depths = [state.attributes[RESERVED_CAUSALITY_DEPTH], spanAttrs[RESERVED_CAUSALITY_DEPTH]]
    .map((v) => Number(v))
    .filter((d) => Number.isFinite(d));
  if (depths.length > 0) {
    merged[RESERVED_CAUSALITY_DEPTH] = String(Math.max(...depths));
  }
}

/**
 * Two spans may each carry part of one `metadata.*` object. Deep-merge those,
 * with the earlier span winning per key; anything that is not JSON keeps the
 * plain first-wins result.
 */
function mergeMetadataObjects({
  merged,
  spanAttrs,
  state,
}: {
  merged: Record<string, string>;
  spanAttrs: Record<string, string>;
  state: TraceSummaryData;
}): void {
  // Metadata: deep-merge JSON objects, first-wins for primitives
  for (const key of Object.keys(merged)) {
    if (!key.startsWith("metadata.")) {
      continue;
    }

    const prev = state.attributes[key];
    const next = spanAttrs[key];
    if (!prev || !next) {
      continue;
    }

    try {
      const prevObj: unknown = JSON.parse(prev);
      const nextObj: unknown = JSON.parse(next);
      const bothArePlainObjects =
        typeof prevObj === "object" &&
        prevObj &&
        !Array.isArray(prevObj) &&
        typeof nextObj === "object" &&
        nextObj &&
        !Array.isArray(nextObj);
      if (bothArePlainObjects) {
        merged[key] = JSON.stringify({ ...nextObj, ...prevObj });
      }
    } catch {
      /* not JSON - keep first-wins */
      continue;
    }
  }
}

/**
 * A user's own `metadata.model` beats a stamp an earlier fold applied.
 */
function preferUserModelMetadata({
  merged,
  spanAttrs,
}: {
  merged: Record<string, string>;
  spanAttrs: Record<string, string>;
}): void {
  // User metadata wins over earlier stamp; apply incoming user keys and clear marker so
  // stamping stops. (Stamp never appears in spanAttrs: it lives on state.)
  if (merged[MODEL_METADATA_STAMPED_MARKER] === "true") {
    const incomingModel = spanAttrs[STAMPED_MODEL_ATTRIBUTE];
    const incomingModels = spanAttrs[STAMPED_MODELS_ATTRIBUTE];
    if (incomingModel !== undefined || incomingModels !== undefined) {
      delete merged[MODEL_METADATA_STAMPED_MARKER];
      if (incomingModel !== undefined) {
        merged[STAMPED_MODEL_ATTRIBUTE] = incomingModel;
      } else {
        delete merged[STAMPED_MODEL_ATTRIBUTE];
      }

      if (incomingModels !== undefined) {
        merged[STAMPED_MODELS_ATTRIBUTE] = incomingModels;
      } else {
        delete merged[STAMPED_MODELS_ATTRIBUTE];
      }
    }
  }
}

/** Reserved flags are set or removed, never left stale from an earlier span. */
function applyReservedFlags({
  merged,
  outputSource,
  inputIsFallback,
  outputIsFallback,
  inputSpanStartTimeMs,
}: {
  merged: Record<string, string>;
  outputSource: string;
  inputIsFallback: boolean;
  outputIsFallback: boolean;
  inputSpanStartTimeMs: number | null;
}): void {
  merged["langwatch.reserved.output_source"] = outputSource;
  if (inputIsFallback) {
    merged["langwatch.reserved.input_is_fallback"] = "true";
  } else {
    delete merged["langwatch.reserved.input_is_fallback"];
  }

  if (outputIsFallback) {
    merged["langwatch.reserved.output_is_fallback"] = "true";
  } else {
    delete merged["langwatch.reserved.output_is_fallback"];
  }

  if (inputSpanStartTimeMs === null) {
    delete merged[RESERVED_INPUT_SPAN_START_MS];
  } else {
    merged[RESERVED_INPUT_SPAN_START_MS] = String(inputSpanStartTimeMs);
  }
}

/**
 * Media refs ride the summary so the trace list and drawer can render
 * thumbnails without reloading span payloads, following the same winner as
 * the computed text. Redaction status accumulates span ids by severity.
 */
function recordMediaAndRedaction({
  merged,
  span,
  inputMediaRefs,
  outputMediaRefs,
}: {
  merged: Record<string, string>;
  span: NormalizedSpan;
  inputMediaRefs: string | null;
  outputMediaRefs: string | null;
}): void {
  // Media refs ride the summary so the trace list and drawer summary can
  // render thumbnails/players without reloading span payloads. They follow
  // the same winner as ComputedInput/Output (see TraceIOAccumulationService).
  if (inputMediaRefs) {
    merged[TRACE_INPUT_MEDIA_REFERENCE_ATTRIBUTE] = inputMediaRefs;
  } else {
    delete merged[TRACE_INPUT_MEDIA_REFERENCE_ATTRIBUTE];
  }

  if (outputMediaRefs) {
    merged[TRACE_OUTPUT_MEDIA_REFERENCE_ATTRIBUTE] = outputMediaRefs;
  } else {
    delete merged[TRACE_OUTPUT_MEDIA_REFERENCE_ATTRIBUTE];
  }

  // PII redaction status tracking - accumulate span IDs by severity
  const piiStatus = span.spanAttributes[ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_STATUS];
  if (piiStatus === "partial" || piiStatus === "none") {
    const key =
      piiStatus === "partial"
        ? ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_PARTIAL_SPAN_IDS
        : ATTR_KEYS.LANGWATCH_RESERVED_PII_REDACTION_SKIPPED_SPAN_IDS;
    const ids = parseJsonStringArray(merged[key]);
    ids.push(span.spanId);
    merged[key] = JSON.stringify(ids);
  }
}

/**
 * Stamp the trace-level model metadata (`metadata.model` primary +
 * `metadata.models` set) from the models accumulated so far. See {@link
 * STAMPED_MODEL_ATTRIBUTE} for the exact semantic. Mutates the map.
 */
export function stampTraceModelMetadata({
  attributes,
  models,
}: {
  attributes: Record<string, string>;
  models: string[];
}): void {
  if (models.length === 0) {
    return;
  }

  const stampedByUs = attributes[MODEL_METADATA_STAMPED_MARKER] === "true";
  const userProvided =
    !stampedByUs &&
    (attributes[STAMPED_MODEL_ATTRIBUTE] !== undefined ||
      attributes[STAMPED_MODELS_ATTRIBUTE] !== undefined);
  if (userProvided) {
    return;
  }

  attributes[STAMPED_MODEL_ATTRIBUTE] = models[0]!;
  attributes[STAMPED_MODELS_ATTRIBUTE] = JSON.stringify(models);
  attributes[MODEL_METADATA_STAMPED_MARKER] = "true";
}
