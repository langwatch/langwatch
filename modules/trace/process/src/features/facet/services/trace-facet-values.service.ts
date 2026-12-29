/**
 * Cached facet-value drills for the list sidebar: a stale-while-revalidate cache in front of the
 * store, the static registry's facets, and the dynamic `attribute.` / `span.attribute.` /
 * `event.attribute.` prefixes, whose keys are whitelisted before they reach a query.
 */

import { RequestValidationError } from "@langwatch/api/rest";
import type { Authorization } from "@langwatch/authorization";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";
import type {
  CategoricalFacetDescriptor,
  CategoricalFacetResult,
  DynamicKeysFacetDescriptor,
  FacetValuesResult,
  Protections,
  SpanAnalyticsFloor,
  TraceListRead,
} from "@langwatch/trace-contract";

import type { FacetCatalog, FacetTable } from "#features/facet/rules/trace-facet-registry.rules";

import { hiddenCategoryAudience } from "../../../rules/trace-attribute-redaction.rules.ts";
import {
  restrictedAttributeMatcher,
  withheldValues,
  restrictedFieldMatcher,
} from "../../../rules/trace-field-attributes.rules.ts";
import {
  facetValuesCacheKey,
  type FacetValuesParams,
} from "../../../rules/trace-list-cache-key.rules.ts";
import { TraceTtlCacheService } from "../../../services/trace-ttl-cache.service.ts";
import {
  isShownOnTimeline,
  mayReadAttributeKey,
} from "../../read/rules/trace-read-redaction.rules.ts";
import type { TraceTopicNamingService } from "../../topic/services/trace-topic-naming.service.ts";
import { isExpressionCategorical } from "../rules/trace-facet-classification.rules.ts";
import { batchedFacetSource } from "../rules/trace-facet-light-twin.rules.ts";

const facetValuesLogger = createLogger("langwatch:app-layer:traces:trace-list-facet-values");

const ATTRIBUTE_KEY_REGEX = /^[a-zA-Z0-9_.-]+$/;

/** The two spellings a REST caller may write for a trace-level attribute. */
const TRACE_ATTRIBUTE_PREFIX = "trace.attribute.";
const TRACE_ATTRIBUTE_PREFIX_LEGACY = "attribute.";

const EVENT_ATTRIBUTE_PREFIX = "event.attribute.";
/** Prefixes the facet store reads an attribute key out of, as it spells them. */
const STORE_ATTRIBUTE_PREFIXES: readonly string[] = [
  EVENT_ATTRIBUTE_PREFIX,
  "span.attribute.",
  TRACE_ATTRIBUTE_PREFIX_LEGACY,
];

function canReadCapturedContent(protections: Protections): boolean {
  return protections.canSeeCapturedInput === true && protections.canSeeCapturedOutput === true;
}

/** Registry facets whose values are captured text a hidden tools category can be quoting. */
const TOOL_TEXT_FACET_KEYS: ReadonlySet<string> = new Set(["errorMessage"]);

/** Registry facets whose values are attribute names; the registry's own kind says the same. */
export const NAME_FACET_KEYS: ReadonlySet<string> = new Set([
  "metadataKeys",
  "metadata",
  "spanAttributeKeys",
  "eventAttributeKeys",
]);

/** Whether a viewer may list one attribute's values: by the same key test as the span reads. */
function mayReadAttributeValues({
  key,
  prefix,
  protections,
}: {
  key: string;
  prefix: string;
  protections: Protections;
}): boolean {
  return (
    canReadCapturedContent(protections) &&
    mayReadAttributeKey({ key, isEventAttribute: prefix === EVENT_ATTRIBUTE_PREFIX, protections })
  );
}

type FacetTopValues = CategoricalFacetDescriptor["topValues"];
type FacetTopKeys = DynamicKeysFacetDescriptor["topKeys"];

/** A facet of attribute names without the ones a rule hides, and a total that leaves those out. */
function withoutRestrictedNames<F extends { topKeys?: FacetTopKeys; totalDistinct?: number }>({
  facet,
  protections,
}: {
  facet: F;
  protections: Protections;
}): F {
  const names = facet.topKeys ?? [];
  const isRestricted = restrictedAttributeMatcher(protections);
  const topKeys = names.filter(({ value }) => !isRestricted(value));
  const hidden = names.length - topKeys.length;
  if (hidden === 0) return facet;
  return { ...facet, topKeys, totalDistinct: (facet.totalDistinct ?? names.length) - hidden };
}

/**
 * A facet's top values with the event metrics the trace timeline hides from this viewer left out:
 * an event can record a tool's result as a metric.
 */
function withoutHiddenEventMetrics({
  topValues,
  protections,
}: {
  topValues: FacetTopValues;
  protections: Protections;
}): FacetTopValues {
  return topValues.map(({ eventMetrics, ...entry }) => {
    const shown = (eventMetrics ?? []).flatMap(({ key, values }) => {
      const kept = values.filter(({ value }) =>
        isShownOnTimeline({ eventName: entry.value, key, value, protections }),
      );
      return kept.length > 0 ? [{ key, values: kept }] : [];
    });
    return shown.length > 0 ? { ...entry, eventMetrics: shown } : entry;
  });
}

function unknownFacetError(
  field: string,
  message: string,
  drillableKeys: string[],
): RequestValidationError {
  return new RequestValidationError({
    target: "query",
    violations: [
      { field: "field", type: "unknown_facet", message, expected: drillableKeys, received: field },
    ],
  });
}

/**
 * Stale-while-revalidate cache for facet value results: a hit returns the cached value and starts
 * a background recomputation once it is older than REFRESH_AFTER_MS. The TTL is long because
 * discover queries scan the whole tenant window. Keys carry the proof's scope.
 */
const FACET_VALUES_TTL_MS = 30 * 60 * 1000; // cache lives up to 30 minutes
const FACET_VALUES_REFRESH_AFTER_MS = 2 * 60 * 1000; // background refresh after 2 min

interface CachedFacetValues {
  value: FacetValuesResult;
  timestamp: number;
}

const FACET_VALUES_CACHE = TraceTtlCacheService.create<CachedFacetValues>(FACET_VALUES_TTL_MS);

interface TraceFacetValuesDeps {
  repository: TraceListRead;
  topicNaming: TraceTopicNamingService;
  facets: FacetCatalog;
  /** Where span_analytics starts; a span facet's values read it inside that window. */
  lightFloor?: (() => Promise<SpanAnalyticsFloor>) | undefined;
}

export class TraceFacetValuesService {
  private readonly repository: TraceListRead;
  private readonly topicNaming: TraceTopicNamingService;
  private readonly facets: FacetCatalog;
  private readonly lightFloor: (() => Promise<SpanAnalyticsFloor>) | undefined;

  private constructor(deps: TraceFacetValuesDeps) {
    this.repository = deps.repository;
    this.topicNaming = deps.topicNaming;
    this.facets = deps.facets;
    this.lightFloor = deps.lightFloor;
  }

  static create(deps: TraceFacetValuesDeps): TraceFacetValuesService {
    return new TraceFacetValuesService(deps);
  }

  /** The light twin's floor, or null when unknown: a failed read keeps the facet table. */
  private async lightFloorFor(table: FacetTable): Promise<SpanAnalyticsFloor | null> {
    if (!this.lightFloor || !this.facets.lightTwins?.[table]) return null;
    return this.lightFloor().catch(() => null);
  }

  /**
   * The key to hand the facet store: canonical `trace.attribute.<key>` and
   * legacy `attribute.<key>` are one case. Throws
   * `TraceAttributeValuesWithheldError` (403) or `RequestValidationError` (422).
   */
  resolveFacetKey({ field, protections }: { field: string; protections: Protections }): string {
    const trimmed = field.trim();
    const normalized = trimmed.startsWith(TRACE_ATTRIBUTE_PREFIX)
      ? `${TRACE_ATTRIBUTE_PREFIX_LEGACY}${trimmed.slice(TRACE_ATTRIBUTE_PREFIX.length)}`
      : trimmed;
    const drillableKeys = this.drillableKeys();

    for (const prefix of STORE_ATTRIBUTE_PREFIXES) {
      if (!normalized.startsWith(prefix)) continue;
      if (normalized.length > prefix.length) {
        const key = normalized.slice(prefix.length);
        if (!mayReadAttributeValues({ key, prefix, protections })) {
          throw withheldValues({ field: trimmed, protections });
        }
        return normalized;
      }
      throw unknownFacetError(
        trimmed,
        `\`${prefix}\` needs an attribute key after it, for example \`${prefix}gen_ai.request.model\`.`,
        drillableKeys,
      );
    }

    if (drillableKeys.includes(normalized)) {
      if (TraceFacetValuesService.withholdsFacetValues({ facetKey: normalized, protections })) {
        throw withheldValues({ field: trimmed, protections });
      }
      return normalized;
    }

    throw unknownFacetError(
      trimmed,
      `No facet named \`${trimmed}\` has values to list. Call this endpoint with no ` +
        `field to see which facets this project has, or GET /api/v1/query/reference ` +
        `for every filter field.`,
      drillableKeys,
    );
  }

  private drillableKeys(): string[] {
    return this.facets.registry.filter((d) => d.kind !== "range").map((d) => d.key);
  }

  /**
   * Whether this viewer may not list a facet's values: an attribute the redactor hides, a field
   * read from one, or a registry facet of captured text (the trace error, copied from a span that
   * may be a tool call).
   */
  static withholdsFacetValues({
    facetKey,
    protections,
  }: {
    facetKey: string;
    protections: Protections;
  }): boolean {
    const prefix = STORE_ATTRIBUTE_PREFIXES.find((candidate) => facetKey.startsWith(candidate));
    if (prefix !== undefined) {
      return !mayReadAttributeValues({ key: facetKey.slice(prefix.length), prefix, protections });
    }
    if (restrictedFieldMatcher(protections)(facetKey)) return true;
    const toolsHidden = hiddenCategoryAudience({ protections, category: "tools" }).hidden;

    return toolsHidden && TOOL_TEXT_FACET_KEYS.has(facetKey);
  }

  /** One facet's page of values; a facet of attribute names is listed without those a rule hides. */
  static visibleFacetValues({
    facetKey,
    result,
    protections,
  }: {
    facetKey: string;
    result: FacetValuesResult;
    protections: Protections;
  }): FacetValuesResult {
    if (!NAME_FACET_KEYS.has(facetKey)) return result;
    const isRestricted = restrictedAttributeMatcher(protections);
    const values = result.values.filter(({ value }) => !isRestricted(value));
    const hidden = result.values.length - values.length;
    if (hidden === 0) return result;
    return { ...result, values, totalDistinct: result.totalDistinct - hidden };
  }

  /** A sidebar payload without the top values, names and event metrics this viewer may not list. */
  static withholdFacetTopValues<
    R extends {
      facets: readonly { key: string; topValues?: FacetTopValues; topKeys?: FacetTopKeys }[];
    },
  >({ result, protections }: { result: R; protections: Protections }): R {
    const withheld = result.facets.filter((facet) =>
      TraceFacetValuesService.withholdsFacetValues({ facetKey: facet.key, protections }),
    );
    const toolsHidden = hiddenCategoryAudience({ protections, category: "tools" }).hidden;
    const hasRules = Boolean(protections.hiddenAttributes?.length);
    if (withheld.length === 0 && !toolsHidden && !hasRules) return result;

    return {
      ...result,
      facets: result.facets.flatMap((facet) => {
        if (facet.topKeys) return [withoutRestrictedNames({ facet, protections })];
        // A range has no empty form: its bounds are values, so a withheld one is left out.
        if (!facet.topValues) return withheld.includes(facet) ? [] : [facet];
        if (withheld.includes(facet)) return [{ ...facet, topValues: [], totalDistinct: 0 }];
        if (!toolsHidden && !hasRules) return [facet];
        const topValues = withoutHiddenEventMetrics({ topValues: facet.topValues, protections });
        return [{ ...facet, topValues }];
      }),
    };
  }

  /** Whether a resolved facet key names an arbitrary attribute rather than a registry dimension. */
  static isAttributeFacetKey(facetKey: string): boolean {
    return STORE_ATTRIBUTE_PREFIXES.some((prefix) => facetKey.startsWith(prefix));
  }

  /** The window an attribute facet may read: floor raised to the caller's retention cutoff. */
  static visibleWindow({
    timeRange,
    facetKey,
    protections,
  }: {
    timeRange: { from: number; to: number };
    facetKey: string;
    protections: Protections;
  }): { from: number; to: number } {
    const cutoff = protections.visibilityCutoffMs;
    if (cutoff === null || cutoff === undefined) return timeRange;
    if (!TraceFacetValuesService.isAttributeFacetKey(facetKey)) return timeRange;
    return { from: Math.max(timeRange.from, cutoff), to: timeRange.to };
  }

  /** Per-pod dedup of in-flight background refreshes. */
  private readonly facetValuesRefreshing = new Set<string>();

  async getFacetValues(params: FacetValuesParams): Promise<FacetValuesResult> {
    const cacheKey = facetValuesCacheKey(params);
    const lookup = await FACET_VALUES_CACHE.get(cacheKey);

    if (lookup.kind === "hit") {
      const cached = lookup.value;
      // Always serve the cached value immediately. If it's older than the
      // refresh threshold, fire-and-forget a recomputation so the next read
      // sees fresher data.
      if (nowInstant().epochMilliseconds - cached.timestamp > FACET_VALUES_REFRESH_AFTER_MS) {
        this.refreshFacetValuesInBackground(params, cacheKey);
      }

      return cached.value;
    }

    // Cold miss — must compute synchronously so the user gets a result.
    const result = await this.computeFacetValues(params);
    await FACET_VALUES_CACHE.set(cacheKey, {
      value: result,
      timestamp: nowInstant().epochMilliseconds,
    });

    return result;
  }

  private refreshFacetValuesInBackground(params: FacetValuesParams, cacheKey: string): void {
    if (this.facetValuesRefreshing.has(cacheKey)) {
      return;
    }

    this.facetValuesRefreshing.add(cacheKey);

    void this.computeFacetValues(params)
      .then((fresh) =>
        FACET_VALUES_CACHE.set(cacheKey, {
          value: fresh,
          timestamp: nowInstant().epochMilliseconds,
        }),
      )
      .catch((err) => {
        facetValuesLogger.warn(
          {
            cacheKey,
            error: err,
          },
          "Background facet-values refresh failed; cached value still served",
        );
      })
      .finally(() => {
        this.facetValuesRefreshing.delete(cacheKey);
      });
  }

  private async computeFacetValues(params: FacetValuesParams): Promise<FacetValuesResult> {
    // Dynamic per-attribute drills — not in the static registry. Each prefix
    // routes to the store its filter actually queries: `event.attribute.` /
    // `span.attribute.` read stored_spans (Events.Attributes / SpanAttributes),
    // the bare `attribute.` prefix keeps its legacy trace_summaries alias.
    // Order matters: the specific prefixes must match before the generic one.
    if (params.facetKey.startsWith("event.attribute.")) {
      return this.attributeFacetValues(params, "event.attribute.", (p) =>
        this.repository.findEventAttributeValues(p),
      );
    }

    if (params.facetKey.startsWith("span.attribute.")) {
      return this.attributeFacetValues(params, "span.attribute.", (p) =>
        this.repository.findSpanAttributeValues(p),
      );
    }

    if (params.facetKey.startsWith("attribute.")) {
      return this.attributeFacetValues(params, "attribute.", (p) =>
        this.repository.findAttributeValues(p),
      );
    }

    const def = this.facets.registry.find((d) => d.key === params.facetKey);
    if (!def) {
      throw unknownFacetError(
        params.facetKey,
        `No facet named \`${params.facetKey}\`.`,
        this.drillableKeys(),
      );
    }

    if (def.kind === "range") {
      throw unknownFacetError(
        params.facetKey,
        `\`${params.facetKey}\` is a range facet and has no values to list.`,
        this.drillableKeys(),
      );
    }

    let result: CategoricalFacetResult;
    if (isExpressionCategorical(def)) {
      const source = batchedFacetSource({
        catalog: this.facets,
        table: def.table,
        categoricals: [def],
        ranges: [],
        floor: await this.lightFloorFor(def.table),
        fromMs: params.timeRange.from,
      });
      result = await this.repository.findCategoricalFacet({
        authorization: params.authorization,
        timeRange: params.timeRange,
        table: source.table,
        timeColumn: source.timeColumn,
        facetExpression: source.expressionOf(def),
        limit: params.limit,
        offset: params.offset,
        prefix: params.prefix,
      });
    } else {
      const query = def.queryBuilder({
        timeRange: params.timeRange,
        limit: params.limit,
        offset: params.offset,
        prefix: params.prefix,
      });
      result = await this.repository.findCategoricalFacetRaw({
        authorization: params.authorization,
        query,
      });
    }

    if (def.key === "topic" || def.key === "subtopic") {
      result = await this.topicNaming.enrichTopicNames(params.authorization, result);
    }

    return result;
  }

  private async attributeFacetValues(
    params: FacetValuesParams,
    facetPrefix: string,
    find: (p: {
      authorization: Authorization;
      timeRange: { from: number; to: number };
      attributeKey: string;
      prefix?: string;
      limit: number;
      offset: number;
    }) => Promise<CategoricalFacetResult>,
  ): Promise<FacetValuesResult> {
    const attributeKey = params.facetKey.slice(facetPrefix.length);
    if (!attributeKey || !ATTRIBUTE_KEY_REGEX.test(attributeKey)) {
      throw unknownFacetError(
        params.facetKey,
        `Invalid attribute key: \`${attributeKey}\`.`,
        this.drillableKeys(),
      );
    }

    return find({
      authorization: params.authorization,
      timeRange: params.timeRange,
      attributeKey,
      limit: params.limit,
      offset: params.offset,
      ...(params.prefix ? { prefix: params.prefix } : {}),
    });
  }
}
