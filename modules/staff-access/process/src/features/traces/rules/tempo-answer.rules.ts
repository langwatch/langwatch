/**
 * Tempo's answers read once into the channel's own shapes; every other field is left behind. A
 * span or sample that cannot be read is left out alone, so one odd span costs only itself.
 */
import { z } from "zod";

import type {
  TempoMetrics,
  TempoSeries,
  TempoSpan,
  TempoSpans,
  TempoTag,
} from "../../../channels/tempo.channel.ts";

const odd = z.unknown().transform(() => undefined);
const listOf = <Item extends z.ZodType>(item: Item) =>
  z
    .array(z.union([item, odd]))
    .nullish()
    .transform((items) => (items ?? []).flatMap((found) => (found === undefined ? [] : [found])));

const keyValue = z.object({ key: z.string(), value: z.unknown() });
const keyValues = listOf(keyValue);
type KeyValues = z.infer<typeof keyValues>;
const attributeList = keyValues.catch([]);

const textValue = z.object({ stringValue: z.string() });
const scalarValue = z.union([
  z.object({ intValue: z.union([z.string(), z.number()]) }).transform((held) => held.intValue),
  z.object({ doubleValue: z.number() }).transform((held) => held.doubleValue),
  z.object({ boolValue: z.boolean() }).transform((held) => held.boolValue),
]);

const nanos = z
  .union([z.string().regex(/^\d{1,20}$/), z.number().int().nonnegative()])
  .transform((value) => BigInt(value));
const startNanos = nanos.optional().catch(undefined);
const text = z.string().optional().catch(undefined);

const searchSpan = z.object({
  spanID: text,
  name: text,
  startTimeUnixNano: startNanos,
  durationNanos: nanos.optional().catch(undefined),
  attributes: attributeList,
});
const spanSet = z.object({
  spans: listOf(searchSpan),
  matched: z.number().optional().catch(undefined),
});
const searchAnswer = z.object({
  traces: listOf(
    z.object({
      traceID: z.string(),
      spanSet: spanSet.nullish().catch(undefined),
      spanSets: listOf(spanSet).catch([]),
    }),
  ),
});

const traceSpan = z.object({
  traceId: text,
  spanId: text,
  parentSpanId: text,
  name: text,
  startTimeUnixNano: startNanos,
  endTimeUnixNano: startNanos,
  attributes: attributeList,
  status: z
    .object({ code: z.union([z.string(), z.number()]).optional() })
    .nullish()
    .catch(undefined),
  events: listOf(z.object({ attributes: attributeList })).catch([]),
});
const traceAnswer = z.object({
  trace: z
    .object({
      resourceSpans: listOf(
        z.object({
          resource: z.object({ attributes: attributeList }).nullish().catch(undefined),
          scopeSpans: listOf(z.object({ spans: listOf(traceSpan) })),
        }),
      ),
    })
    .nullish(),
  status: z.union([z.string(), z.number()]).nullish(),
});

/** The last instant a time can name. */
const LATEST_MS = 8_640_000_000_000_000;
/** An absent value is zero, as protobuf's JSON leaves zero out. */
const sample = z.object({
  timestampMs: z
    .union([
      z.number(),
      z
        .string()
        .regex(/^\d{1,16}$/)
        .transform(Number),
    ])
    .pipe(z.number().int().min(0).max(LATEST_MS)),
  value: z.number().default(0),
});
const metricsAnswer = z.object({
  series: listOf(z.object({ labels: attributeList, samples: listOf(sample).catch([]) })),
  status: z.union([z.string(), z.number()]).nullish(),
});

const tagsAnswer = z.object({
  scopes: listOf(z.object({ name: z.string(), tags: listOf(z.string()) })),
});

const STATUS_BY_CODE: Readonly<Record<string, string>> = {
  "0": "unset",
  "1": "ok",
  "2": "error",
  STATUS_CODE_UNSET: "unset",
  STATUS_CODE_OK: "ok",
  STATUS_CODE_ERROR: "error",
};

/** Tempo cut the answer at its own limit. */
const PARTIAL = new Set<unknown>(["PARTIAL", 1]);

/** @throws {ZodError} for an answer that is not a search's */
export function spansOfSearch(answer: unknown): TempoSpans {
  const spans: TempoSpan[] = [];
  const cappedTraceIds = new Set<string>();
  for (const trace of searchAnswer.parse(answer).traces) {
    const traceId = hexOf({ id: trace.traceID, length: 32 });
    const single = trace.spanSet ? [trace.spanSet] : [];
    for (const set of trace.spanSets.length > 0 ? trace.spanSets : single) {
      if ((set.matched ?? 0) > set.spans.length) cappedTraceIds.add(traceId);
      spans.push(...set.spans.map((span) => spanOfSearch({ span, traceId })));
    }
  }
  return { spans, cappedTraceIds };
}

function spanOfSearch({
  span,
  traceId,
}: {
  span: z.infer<typeof searchSpan>;
  traceId: string;
}): TempoSpan {
  const tenancy = attributesOf(span.attributes.filter(isPresent));
  const attributes = tenancy.values;
  const spanId = hexOf({ id: span.spanID ?? "", length: 16 });
  return {
    traceId,
    spanId,
    parentId: parentIdOf(attributes) || null,
    name: span.name ?? null,
    service: pickOnly(attributes.get("service.name")) ?? null,
    status: pickOnly(attributes.get("status")) ?? null,
    startNanos: span.startTimeUnixNano ?? 0n,
    durationNanos: span.durationNanos ?? 0n,
    attributes,
    tenancy,
    exceptionTypes: [],
    isReadable: traceId !== "" && spanId !== "" && span.startTimeUnixNano !== undefined,
  };
}

/** @throws {ZodError} for an answer that is not a trace's */
export function spansOfTrace(answer: unknown): TempoSpans {
  const { trace, status } = traceAnswer.parse(answer);
  const spans = (trace?.resourceSpans ?? []).flatMap((resource) => {
    const resourceAttributes = resource.resource?.attributes ?? [];
    return resource.scopeSpans.flatMap((scope) =>
      scope.spans.map((span) => spanOfTrace({ span, resourceAttributes })),
    );
  });
  const isPartial = PARTIAL.has(status);
  return { spans, cappedTraceIds: new Set(isPartial ? spans.map((span) => span.traceId) : []) };
}

function spanOfTrace({
  span,
  resourceAttributes,
}: {
  span: z.infer<typeof traceSpan>;
  resourceAttributes: KeyValues;
}): TempoSpan {
  const traceId = hexIdOf({ id: span.traceId ?? "", length: 32 });
  const spanId = hexIdOf({ id: span.spanId ?? "", length: 16 });
  const start = span.startTimeUnixNano;
  const duration = (span.endTimeUnixNano ?? 0n) - (start ?? 0n);
  return {
    traceId,
    spanId,
    parentId: hexIdOf({ id: span.parentSpanId ?? "", length: 16 }) || null,
    name: span.name ?? null,
    service: pickOnly(attributesOf(resourceAttributes).values.get("service.name")) ?? null,
    status: STATUS_BY_CODE[String(span.status?.code ?? "0")] ?? null,
    startNanos: start ?? 0n,
    durationNanos: duration > 0n ? duration : 0n,
    attributes: attributesOf(span.attributes).values,
    tenancy: attributesOf([...resourceAttributes, ...span.attributes]),
    exceptionTypes: span.events.flatMap(
      (event) => attributesOf(event.attributes).values.get("exception.type") ?? [],
    ),
    isReadable: traceId !== "" && spanId !== "" && start !== undefined,
  };
}

/** @throws {ZodError} for an answer that is not a metrics query's */
export function metricsOfAnswer(answer: unknown): TempoMetrics {
  const { series, status } = metricsAnswer.parse(answer);
  return { series: series.map(seriesOf), isPartial: PARTIAL.has(status) };
}

function seriesOf({
  labels,
  samples,
}: z.infer<typeof metricsAnswer>["series"][number]): TempoSeries {
  const values = attributesOf(labels).values;
  return {
    labels: new Map(
      [...values].flatMap(([key, [value]]) => (value ? [[key, value] as const] : [])),
    ),
    points: samples.map(({ timestampMs, value }) => ({ atMs: timestampMs, value })),
  };
}

/** @throws {ZodError} for an answer that is not a list of tags */
export function tagsOfAnswer(answer: unknown): TempoTag[] {
  return tagsAnswer
    .parse(answer)
    .scopes.flatMap((scope) => scope.tags.map((tag) => ({ scope: scope.name, tag })));
}

function attributesOf(pairs: KeyValues): TempoSpan["tenancy"] {
  const values = new Map<string, string[]>();
  const notText = new Set<string>();
  for (const { key, value } of pairs) {
    const held = textValue.safeParse(value);
    const scalar = held.success ? held.data.stringValue : scalarValue.safeParse(value).data;
    if (!held.success) notText.add(key);
    if (scalar === undefined) continue;
    const listed = values.get(key) ?? [];
    listed.push(String(scalar));
    values.set(key, listed);
  }
  return { values, notText };
}

/** A search writes a selected attribute the span does not hold as the text "nil". */
function isPresent({ value }: KeyValues[number]): boolean {
  return textValue.safeParse(value).data?.stringValue !== "nil";
}

/** Empty for a root span, whose parent Tempo writes as zeros. */
function parentIdOf(attributes: ReadonlyMap<string, readonly string[]>): string {
  const id = pickOnly(attributes.get("span:parentID")) ?? "";
  return /[1-9a-f]/i.test(id) ? hexOf({ id, length: 16 }) : "";
}

/** The one value under a name; none when two disagree. */
function pickOnly(values: readonly string[] | undefined): string | undefined {
  const distinct = new Set(values);
  return distinct.size === 1 ? [...distinct][0] : undefined;
}

/** A hex id at its full length; empty for anything else. */
function hexOf({ id, length }: { id: string; length: number }): string {
  return /^[0-9a-f]+$/i.test(id) && id.length <= length
    ? id.toLowerCase().padStart(length, "0")
    : "";
}

/** Tempo's JSON writes ids as base64; hex ids are read too, told apart by their length. */
function hexIdOf({ id, length }: { id: string; length: number }): string {
  if (id.length === length && /^[0-9a-f]+$/i.test(id)) return id.toLowerCase();
  const decoded = Buffer.from(id, "base64").toString("hex");
  return decoded.length === length ? decoded : "";
}
