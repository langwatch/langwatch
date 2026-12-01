/** One span as trace functions answer it: allowlisted fields, each in its own shape or empty. */
import type {
  StaffAccessFunctionOutput,
  STAFF_ACCESS_TRACE_FUNCTIONS,
} from "@langwatch/staff-access-contract";

import type { TempoSeries, TempoSpan, TempoTag } from "../../../channels/tempo.channel.ts";
import { isoOfMs } from "../../../rules/staff-access-function.rules.ts";
import { BROWSER_SERVICE, asKnownErrorType, parseTraceField } from "./trace-field.rules.ts";
import { asKnownSpanName } from "./trace-span-name.rules.ts";
import type { TraceTenant } from "./trace-tenancy.rules.ts";

type TraceFunctionName = keyof typeof STAFF_ACCESS_TRACE_FUNCTIONS;
type SpanAnswer = StaffAccessFunctionOutput<TraceFunctionName>["items"][number];
type PlatformAnswer = StaffAccessFunctionOutput<"platform.traces">;
type SeriesAnswer = NonNullable<PlatformAnswer["series"]>["items"][number];

const NANOS_PER_MS = 1_000_000;
const ERROR_KEYS = ["langwatch.error.code", "error.type"] as const;
const HTTP_STATUS_KEYS = ["http.response.status_code", "http.status_code"] as const;
const PROJECT_KEYS = [
  "langwatch.project.id",
  "project.id",
  "tenant.id",
  "langwatch.tenant_id",
] as const;
/** The labels a metric function writes itself, each a number. */
const NUMERIC_LABELS = new Set(["p", "__bucket"]);

export function spanAnswerOf({
  span,
  tenant,
}: {
  span: TempoSpan;
  /** The approved organization; left out for a platform read. */
  tenant?: TraceTenant | undefined;
}): SpanAnswer {
  const isBrowser = span.service === BROWSER_SERVICE;
  const stored = (key: string): string | null =>
    asAnswered({ field: `span.${key}`, value: span.attributes.get(key)?.[0] }) ?? null;
  const status = asAnswered({ field: "status", value: span.status ?? undefined });
  const httpStatus = HTTP_STATUS_KEYS.flatMap((key) => stored(key) ?? [])[0];
  return {
    traceId: asAnswered({ field: "trace:id", value: span.traceId }) ?? "",
    spanId: asAnswered({ field: "span:id", value: span.spanId }) ?? "",
    parentId: asAnswered({ field: "span:parentID", value: span.parentId ?? undefined }) ?? null,
    service:
      asAnswered({ field: "resource.service.name", value: span.service ?? undefined }) ?? null,
    source: isBrowser ? "browser" : "server",
    route: stored("http.route"),
    spanName: asKnownSpanName(span.name ?? "") ?? null,
    startedAt: isoOfMs(Number(span.startNanos / BigInt(NANOS_PER_MS))),
    durationMs: Math.max(0, Number(span.durationNanos) / NANOS_PER_MS),
    status: status === "ok" || status === "error" || status === "unset" ? status : null,
    errorType: pickErrorType(span) ?? null,
    httpStatus: httpStatus === undefined ? null : Number(httpStatus),
    navigationType: stored("langwatch.navigation.type"),
    bootOutcome: stored("langwatch.boot.outcome"),
    // A browser writes its own attributes, so its ids are never taken from them.
    projectId: isBrowser ? null : (projectIdOf({ span, tenant }) ?? null),
    organizationId: tenant?.organizationId ?? (isBrowser ? null : stored("organization.id")),
  };
}

function pickErrorType(span: TempoSpan): string | undefined {
  const candidates = [
    ...ERROR_KEYS.flatMap((key) => span.attributes.get(key) ?? []),
    ...span.exceptionTypes,
  ];
  return candidates.flatMap((candidate) => asKnownErrorType(candidate) ?? [])[0];
}

function projectIdOf({
  span,
  tenant,
}: {
  span: TempoSpan;
  tenant?: TraceTenant | undefined;
}): string | undefined {
  const ids = PROJECT_KEYS.flatMap((key) => span.attributes.get(key) ?? []);
  const id = tenant ? ids.find((candidate) => tenant.projectIds.includes(candidate)) : ids[0];
  return asAnswered({ field: "span.langwatch.project.id", value: id });
}

function asAnswered({
  field,
  value,
}: {
  field: string;
  value: string | undefined;
}): string | undefined {
  return value === undefined ? undefined : parseTraceField(field)?.answer(value);
}

/** A metric series: labels this module knows, each value in its field's shape or withheld. */
export function seriesAnswerOf({
  series,
  maxPoints,
}: {
  series: TempoSeries;
  maxPoints: number;
}): SeriesAnswer {
  const labels = [...series.labels].flatMap(([key, value]): [string, string | null][] => {
    if (NUMERIC_LABELS.has(key)) return [[key, Number.isFinite(Number(value)) ? value : null]];
    const field = parseTraceField(key) ?? parseTraceField(`.${key}`);
    return field ? [[field.name, field.answer(value) ?? null]] : [];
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
