/** One span as trace functions answer it: allowlisted fields, each in its own shape or empty. */
import type {
  StaffAccessFunctionOutput,
  STAFF_ACCESS_TRACE_FUNCTIONS,
} from "@langwatch/staff-access-contract";

import type { TempoSeries, TempoSpan, TempoTag } from "../../../channels/tempo.channel.ts";
import { isoOfMs } from "../../../rules/staff-access-function.rules.ts";
import { parseTraceField } from "./trace-field.rules.ts";
import { type BrowserMark, isBrowserSpan } from "./trace-tenancy.rules.ts";
import { asKnownErrorType, asKnownSpanName, type TraceSource } from "./trace-vocabulary.rules.ts";

type TraceFunctionName = keyof typeof STAFF_ACCESS_TRACE_FUNCTIONS;
type SpanAnswer = StaffAccessFunctionOutput<TraceFunctionName>["items"][number];
type PlatformAnswer = StaffAccessFunctionOutput<"platform.traces">;
type SeriesAnswer = NonNullable<PlatformAnswer["series"]>["items"][number];

/** The organizations and projects a read may name: those that exist, or the tenant's own. */
export type KnownTraceIds = Readonly<{
  organizationIds: ReadonlySet<string>;
  projectIds: ReadonlySet<string>;
}>;

const NANOS_PER_MS = 1_000_000;
const ERROR_KEYS = ["langwatch.error.code", "error.type"] as const;
const HTTP_STATUS_KEYS = ["http.response.status_code", "http.status_code"] as const;
const PROJECT_KEYS = [
  "langwatch.project.id",
  "project.id",
  "tenant.id",
  "langwatch.tenant_id",
] as const;
const DECIMAL = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
/** The labels a metric function writes itself, each a number. */
const NUMERIC_LABELS = new Set(["p", "__bucket"]);

/** The ids a span carries, each to be looked up before one is answered. */
export function idsOfSpan(span: TempoSpan): string[] {
  return ["organization.id", ...PROJECT_KEYS].flatMap((key) => span.attributes.get(key) ?? []);
}

export function spanAnswerOf({
  span,
  known,
  organizationId,
  mark,
}: {
  span: TempoSpan;
  known: KnownTraceIds;
  /** The approved organization; left out for a platform read. */
  organizationId?: string | undefined;
  mark?: BrowserMark | undefined;
}): SpanAnswer {
  const source: TraceSource = isBrowserSpan({ span, mark }) ? "browser" : "server";
  const isBrowser = source === "browser";
  const answered = (field: string, value: string | null | undefined): string | null =>
    (value && parseTraceField(field)?.answer({ value, source })) || null;
  const stored = (key: string) => answered(`span.${key}`, span.attributes.get(key)?.[0]);
  const status = answered("status", span.status);
  const httpStatus = HTTP_STATUS_KEYS.flatMap((key) => stored(key) ?? [])[0];
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    parentId: span.parentId,
    service: answered("resource.service.name", span.service),
    source,
    isVerified: !isBrowser,
    route: stored("http.route"),
    spanName: asKnownSpanName({ value: span.name ?? "", source }) ?? null,
    startedAt: isoOfMs(Number(span.startNanos / BigInt(NANOS_PER_MS))),
    durationMs: Math.max(0, Number(span.durationNanos) / NANOS_PER_MS),
    status: status === "ok" || status === "error" || status === "unset" ? status : null,
    errorType: pickErrorType({ span, source }) ?? null,
    httpStatus: httpStatus === undefined ? null : Number(httpStatus),
    navigationType: stored("langwatch.navigation.type"),
    bootOutcome: stored("langwatch.boot.outcome"),
    // A page writes its own attributes, so its ids are never taken from them.
    projectId: isBrowser ? null : (pickProjectId({ span, known }) ?? null),
    organizationId:
      organizationId ?? (isBrowser ? null : (pickOrganizationId({ span, known }) ?? null)),
  };
}

function pickErrorType({
  span,
  source,
}: {
  span: TempoSpan;
  source: TraceSource;
}): string | undefined {
  const candidates = [
    ...ERROR_KEYS.flatMap((key) => span.attributes.get(key) ?? []),
    ...span.exceptionTypes,
  ];
  return candidates.flatMap((value) => asKnownErrorType({ value, source }) ?? [])[0];
}

function pickProjectId({
  span,
  known,
}: {
  span: TempoSpan;
  known: KnownTraceIds;
}): string | undefined {
  const ids = PROJECT_KEYS.flatMap((key) => span.attributes.get(key) ?? []);
  return pickOnlyId({ ids, known: known.projectIds });
}

function pickOrganizationId({
  span,
  known,
}: {
  span: TempoSpan;
  known: KnownTraceIds;
}): string | undefined {
  const ids = span.attributes.get("organization.id") ?? [];
  return pickOnlyId({ ids, known: known.organizationIds });
}

/** A span that names two different ids names none: Tempo keeps no order between them. */
function pickOnlyId({
  ids,
  known,
}: {
  ids: readonly string[];
  known: ReadonlySet<string>;
}): string | undefined {
  const [id, ...others] = new Set(ids);
  return id !== undefined && others.length === 0 && known.has(id) ? id : undefined;
}

/** The ids a series' labels hold, each to be looked up before one is answered. */
export function idsOfSeries(series: TempoSeries): string[] {
  return [...series.labels].flatMap(([key, value]) => (fieldOfLabel(key)?.isId ? [value] : []));
}

const fieldOfLabel = (key: string) => parseTraceField(key) ?? parseTraceField(`.${key}`);

/** A metric series: labels this module knows, each value in its field's form or withheld. */
export function seriesAnswerOf({
  series,
  known,
  maxPoints,
}: {
  series: TempoSeries;
  known: KnownTraceIds;
  maxPoints: number;
}): SeriesAnswer {
  const labels = [...series.labels].flatMap(([key, value]): [string, string | null][] => {
    if (NUMERIC_LABELS.has(key)) return [[key, DECIMAL.test(value) ? value : null]];
    const field = fieldOfLabel(key);
    if (!field) return [];
    const isKnown = !field.isId || known.projectIds.has(value) || known.organizationIds.has(value);
    return [[field.name, isKnown ? (field.answer({ value }) ?? null) : null]];
  });
  const points = series.points.slice(0, maxPoints);
  return {
    labels: Object.fromEntries(labels.toSorted(([a], [b]) => a.localeCompare(b))),
    times: points.map((point) => isoOfMs(point.atMs)),
    values: points.map((point) => point.value),
  };
}

/** The tag names a query may use; a name this module does not know is only counted. */
export function tagsAnswerOf(tags: readonly TempoTag[]): NonNullable<PlatformAnswer["tags"]> {
  const known = tags.flatMap(({ scope, tag }) => {
    const spelled = scope === "intrinsic" ? tag : `${scope}.${tag}`;
    return parseTraceField(spelled)?.name ?? [];
  });
  return { known: [...new Set(known)].toSorted(), withheldCount: tags.length - known.length };
}
