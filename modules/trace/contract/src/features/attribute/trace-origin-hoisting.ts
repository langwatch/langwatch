import { ATTR_KEYS } from "@langwatch/span-normalisation";

import type { NormalizedSpan } from "../../trace.spans.ts";
import type { TraceSummaryData } from "../ingest/trace-projection.ts";
import { parseJsonStringArray } from "./trace-summary-attribute-values.ts";

/** The instrumentation scope the REST collector stamps on every span it converts. */
export const REST_COLLECTOR_INSTRUMENTATION_SCOPE = "langwatch.rest.collector";

/** Marks an origin the REST fallback gave: a later span's legacy marker still replaces it. */
export const ORIGIN_FALLBACK_ATTRIBUTE = "langwatch.reserved.origin_fallback";
const REST_FALLBACK = "rest_collector";

function toNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : void 0;
}

/**
 * Rules for inferring trace origin from legacy span markers.
 * Checked in order; first match wins.
 */
const LEGACY_ORIGIN_RULES: {
  check: (span: NormalizedSpan) => boolean;
  origin: string;
}[] = [
  {
    check: (s) => s.instrumentationScope?.name === "langwatch-evaluation",
    origin: "evaluation",
  },
  {
    check: (s) => s.instrumentationScope?.name === "@langwatch/scenario",
    origin: "simulation",
  },
  {
    // The REST collector writes a body's metadata on the resource as langwatch.metadata.*.
    check: (s) =>
      s.spanAttributes["metadata.platform"] === "optimization_studio" ||
      s.resourceAttributes["langwatch.metadata.platform"] === "optimization_studio",
    origin: "workflow",
  },
  {
    check: (s) => {
      // The REST collector writes a body's labels on the resource, not the span.
      const labels =
        s.spanAttributes[ATTR_KEYS.LANGWATCH_LABELS] ??
        s.resourceAttributes[ATTR_KEYS.LANGWATCH_LABELS];
      const labelsFromString = typeof labels === "string" ? parseJsonStringArray(labels) : [];
      const arr = Array.isArray(labels)
        ? labels.filter((label): label is string => typeof label === "string")
        : labelsFromString;

      return arr.includes("scenario-runner");
    },
    origin: "simulation",
  },
  {
    check: (s) => s.resourceAttributes["scenario.labels"] !== undefined,
    origin: "simulation",
  },
  {
    check: (s) => s.spanAttributes["evaluation.run_id"] !== undefined,
    origin: "evaluation",
  },
];

/**
 * Resolves and hoists `langwatch.origin` and `langwatch.origin.source`
 * into trace-level attributes, handling explicit values, legacy markers,
 * and SDK-presence heuristics.
 */
export function inferTraceOriginFromLegacyMarkers(span: NormalizedSpan): string | undefined {
  for (const rule of LEGACY_ORIGIN_RULES) {
    if (rule.check(span)) {
      return rule.origin;
    }
  }

  return undefined;
}

/**
 * Strips legacy marker attributes superseded by `langwatch.origin`.
 * Mutates `mergedAttributes` in place.
 * TODO(2027): remove once all clients are upgraded
 */
export function stripLegacyTraceOriginMarkers(mergedAttributes: Record<string, string>): void {
  if (mergedAttributes["metadata.platform"] === "optimization_studio") {
    delete mergedAttributes["metadata.platform"];
  }

  if (mergedAttributes["langwatch.labels"]) {
    const allLabels = parseJsonStringArray(mergedAttributes["langwatch.labels"]);
    const filtered = allLabels.filter((l) => l !== "scenario-runner");
    if (filtered.length > 0) {
      mergedAttributes["langwatch.labels"] = JSON.stringify(filtered);
    } else {
      delete mergedAttributes["langwatch.labels"];
    }
  }
}

/**
 * Eval-chain detection: nlpgo's BaggageAttributeProcessor stamps
 * langwatch.reserved.causality_depth during an evaluator run (#4048 loop
 * prevention). A non-root span with depth >= 1 is an eval child riding in.
 */
function isEvalChainChild(span: NormalizedSpan, isRootSpan: boolean): boolean {
  const rawDepth = span.spanAttributes["langwatch.reserved.causality_depth"];
  const numericDepth = typeof rawDepth === "number" ? rawDepth : 0;
  const causalityDepth = typeof rawDepth === "string" ? parseInt(rawDepth, 10) || 0 : numericDepth;

  return !isRootSpan && causalityDepth >= 1;
}

/**
 * Which origin survives when a span declares one. An eval child never
 * flips the customer trace's origin (2026-05-14 regression); once
 * resolved to "langy" a gateway span never displaces it. Otherwise explicit wins.
 */
function resolveExplicitOrigin({
  explicitOrigin,
  existingOrigin,
  isEvalChainChild,
}: {
  explicitOrigin: string;
  existingOrigin: string | undefined;
  isEvalChainChild: boolean;
}): string {
  if (isEvalChainChild && existingOrigin) {
    return existingOrigin;
  }

  if (existingOrigin === "langy" && explicitOrigin === "gateway") {
    return existingOrigin;
  }

  return explicitOrigin;
}

/**
 * Which origin a span with no explicit one implies. A root's legacy marker overrides an
 * earlier child's provisional origin. A root from an SDK or posted to the REST collector,
 * which takes a whole trace in one body, is an application trace without the deferred wait.
 */
function deriveInferredOrigin({
  state,
  span,
  mergedAttributes,
  isRootSpan,
}: {
  state: TraceSummaryData;
  span: NormalizedSpan;
  mergedAttributes: Record<string, string>;
  isRootSpan: boolean;
}): Readonly<{ origin: string; restFallback: boolean }> | undefined {
  const inferred = inferTraceOriginFromLegacyMarkers(span);
  const existingOrigin = state.attributes["langwatch.origin"];
  const existingIsFallback = state.attributes[ORIGIN_FALLBACK_ATTRIBUTE] === REST_FALLBACK;
  if (inferred && (isRootSpan || !existingOrigin || existingIsFallback)) {
    return { origin: inferred, restFallback: false };
  }

  if (existingOrigin) {
    return { origin: existingOrigin, restFallback: existingIsFallback };
  }

  if (isRootSpan && mergedAttributes["sdk.name"]) {
    return { origin: "application", restFallback: false };
  }

  const fromRest = span.instrumentationScope?.name === REST_COLLECTOR_INSTRUMENTATION_SCOPE;
  return isRootSpan && fromRest ? { origin: "application", restFallback: true } : undefined;
}

export function hoistTraceOrigin({
  state,
  span,
  mergedAttributes,
}: {
  state: TraceSummaryData;
  span: NormalizedSpan;
  mergedAttributes: Record<string, string>;
}): void {
  const isRootSpan = span.parentSpanId === null;
  // The ingest-key provenance stamp writes langwatch.origin onto RESOURCE
  // attributes (upstream can't forge a per-span origin). A resource-level
  // origin is explicit too, resolving deterministically rather than decaying.
  const spanOrigin = span.spanAttributes["langwatch.origin"];
  const resourceOrigin = span.resourceAttributes["langwatch.origin"];
  const explicitOrigin = toNonEmptyString(spanOrigin) ?? toNonEmptyString(resourceOrigin);

  if (explicitOrigin) {
    const evalChainChild = isEvalChainChild(span, isRootSpan);
    const existingOrigin = state.attributes["langwatch.origin"];
    mergedAttributes["langwatch.origin"] = resolveExplicitOrigin({
      explicitOrigin,
      existingOrigin,
      isEvalChainChild: evalChainChild,
    });
    // An eval child pinned to the existing origin keeps its REST fallback marker too.
    if (!(evalChainChild && existingOrigin)) delete mergedAttributes[ORIGIN_FALLBACK_ATTRIBUTE];

    return;
  }

  const inferred = deriveInferredOrigin({ state, span, mergedAttributes, isRootSpan });
  if (inferred === undefined) return;
  mergedAttributes["langwatch.origin"] = inferred.origin;
  if (inferred.restFallback) mergedAttributes[ORIGIN_FALLBACK_ATTRIBUTE] = REST_FALLBACK;
  else delete mergedAttributes[ORIGIN_FALLBACK_ATTRIBUTE];
}

export function hoistTraceOriginSource({
  state,
  span,
  mergedAttributes,
}: {
  state: TraceSummaryData;
  span: NormalizedSpan;
  mergedAttributes: Record<string, string>;
}): void {
  const isRootSpan = span.parentSpanId === null;
  const explicitSource = toNonEmptyString(span.spanAttributes["langwatch.origin.source"]);
  if (explicitSource) {
    if (isRootSpan) {
      mergedAttributes["langwatch.origin.source"] = explicitSource;
    } else if (!state.attributes["langwatch.origin.source"]) {
      mergedAttributes["langwatch.origin.source"] = explicitSource;
    } else {
      mergedAttributes["langwatch.origin.source"] = state.attributes["langwatch.origin.source"];
    }
  } else if (state.attributes["langwatch.origin.source"]) {
    mergedAttributes["langwatch.origin.source"] = state.attributes["langwatch.origin.source"];
  }
}
