/** Tempo's answers read once into the channel's own shapes; every other field is left behind. */
import { z } from "zod";

import type {
  TempoSeries,
  TempoSpan,
  TempoSpans,
  TempoTag,
} from "../../../channels/tempo.channel.ts";

const anyValue = z.object({
  stringValue: z.string().optional(),
  intValue: z.union([z.string(), z.number()]).optional(),
  doubleValue: z.number().optional(),
  boolValue: z.boolean().optional(),
});
const keyValues = z
  .array(z.object({ key: z.string(), value: anyValue.optional() }))
  .nullish()
  .transform((pairs) => pairs ?? []);
type KeyValues = z.infer<typeof keyValues>;

const nanos = z
  .union([z.string().regex(/^\d{1,20}$/), z.number().int().nonnegative()])
  .transform((value) => BigInt(value));

const spanSet = z.object({
  spans: z
    .array(
      z.object({
        spanID: z.string(),
        name: z.string().optional(),
        startTimeUnixNano: nanos,
        durationNanos: nanos.optional(),
        attributes: keyValues,
      }),
    )
    .nullish(),
  matched: z.number().optional(),
});
const searchAnswer = z.object({
  traces: z
    .array(
      z.object({
        traceID: z.string(),
        spanSet: spanSet.nullish(),
        spanSets: z.array(spanSet).nullish(),
      }),
    )
    .nullish(),
});

const resourceSpans = z.array(
  z.object({
    resource: z.object({ attributes: keyValues }).nullish(),
    scopeSpans: z
      .array(
        z.object({
          spans: z
            .array(
              z.object({
                traceId: z.string(),
                spanId: z.string(),
                parentSpanId: z.string().nullish(),
                name: z.string().optional(),
                startTimeUnixNano: nanos,
                endTimeUnixNano: nanos,
                attributes: keyValues,
                status: z.object({ code: z.union([z.string(), z.number()]).optional() }).nullish(),
                events: z.array(z.object({ attributes: keyValues })).nullish(),
              }),
            )
            .nullish(),
        }),
      )
      .nullish(),
  }),
);
const traceAnswer = z.object({
  trace: z.object({ resourceSpans: resourceSpans.nullish() }).nullish(),
  status: z.union([z.string(), z.number()]).nullish(),
});

const metricsAnswer = z.object({
  series: z
    .array(
      z.object({
        labels: keyValues,
        samples: z
          .array(
            z.object({
              timestampMs: z.coerce.number(),
              value: z.number().nullish(),
            }),
          )
          .nullish(),
      }),
    )
    .nullish(),
});

const tagsAnswer = z.object({
  scopes: z.array(z.object({ name: z.string(), tags: z.array(z.string()).nullish() })).nullish(),
});

const STATUS_BY_CODE: Readonly<Record<string, string>> = {
  "0": "unset",
  "1": "ok",
  "2": "error",
  STATUS_CODE_UNSET: "unset",
  STATUS_CODE_OK: "ok",
  STATUS_CODE_ERROR: "error",
};

/** A partial trace: Tempo cut it at its own size limit. */
const PARTIAL = new Set<string | number>(["PARTIAL", 1]);

export function spansOfSearch({ answer, limit }: { answer: unknown; limit: number }): TempoSpans {
  const traces = searchAnswer.parse(answer).traces ?? [];
  const spans = new Map<string, TempoSpan>();
  let isCapped = traces.length >= limit;
  for (const trace of traces) {
    const traceId = trace.traceID.toLowerCase().padStart(32, "0");
    const single = trace.spanSet ? [trace.spanSet] : [];
    const sets = trace.spanSets?.length ? trace.spanSets : single;
    for (const set of sets) {
      isCapped ||= (set.matched ?? 0) > (set.spans?.length ?? 0);
      for (const span of set.spans ?? []) {
        const attributes = attributesOf(span.attributes.filter(isPresent));
        const spanId = span.spanID.toLowerCase().padStart(16, "0");
        spans.set(`${traceId}/${spanId}`, {
          traceId,
          spanId,
          parentId: parentOf(attributes),
          name: span.name ?? null,
          service: pickOnly(attributes.get("service.name")) ?? null,
          status: pickOnly(attributes.get("status")) ?? null,
          startNanos: span.startTimeUnixNano,
          durationNanos: span.durationNanos ?? 0n,
          attributes,
          exceptionTypes: [],
        });
      }
    }
  }
  return { spans: [...spans.values()], isCapped };
}

export function spansOfTrace(answer: unknown): TempoSpans {
  const { trace, status } = traceAnswer.parse(answer);
  const spans = (trace?.resourceSpans ?? []).flatMap((resource) => {
    const resourceAttributes = attributesOf(resource.resource?.attributes ?? []);
    const service = pickOnly(resourceAttributes.get("service.name")) ?? null;
    return (resource.scopeSpans ?? []).flatMap((scope) =>
      (scope.spans ?? []).map((span): TempoSpan => ({
        traceId: hexIdOf(span.traceId),
        spanId: hexIdOf(span.spanId),
        parentId: span.parentSpanId ? hexIdOf(span.parentSpanId) : null,
        name: span.name ?? null,
        service,
        status: STATUS_BY_CODE[String(span.status?.code ?? "0")] ?? null,
        startNanos: span.startTimeUnixNano,
        durationNanos: span.endTimeUnixNano - span.startTimeUnixNano,
        attributes: attributesOf(span.attributes),
        exceptionTypes: (span.events ?? []).flatMap(
          (event) => attributesOf(event.attributes).get("exception.type") ?? [],
        ),
      })),
    );
  });
  return { spans, isCapped: status !== null && status !== undefined && PARTIAL.has(status) };
}

export function seriesOfMetrics(answer: unknown): TempoSeries[] {
  return (metricsAnswer.parse(answer).series ?? []).map((series) => ({
    labels: new Map(
      series.labels.flatMap(({ key, value }) => {
        const text = asText(value);
        return text === undefined ? [] : [[key, text] as const];
      }),
    ),
    points: (series.samples ?? []).flatMap(({ timestampMs, value }) =>
      Number.isFinite(value ?? 0) ? [{ atMs: timestampMs, value: value ?? 0 }] : [],
    ),
  }));
}

export function tagsOfAnswer(answer: unknown): TempoTag[] {
  return (tagsAnswer.parse(answer).scopes ?? []).flatMap((scope) =>
    (scope.tags ?? []).map((tag) => ({ scope: scope.name, tag })),
  );
}

function attributesOf(pairs: KeyValues): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, string[]>();
  for (const { key, value } of pairs) {
    const text = asText(value);
    if (text !== undefined) found.set(key, [...(found.get(key) ?? []), text]);
  }
  return found;
}

/** A search writes a selected attribute the span does not hold as the text "nil". */
function isPresent({ value }: KeyValues[number]): boolean {
  return value?.stringValue !== "nil";
}

/** Tempo writes a root span's parent as zeros. */
function parentOf(attributes: ReadonlyMap<string, readonly string[]>): string | null {
  const id = pickOnly(attributes.get("span:parentID")) ?? "";
  return /[1-9a-f]/i.test(id) ? id.toLowerCase().padStart(16, "0") : null;
}

function asText(value: z.infer<typeof anyValue> | undefined): string | undefined {
  const found = value?.stringValue ?? value?.intValue ?? value?.doubleValue ?? value?.boolValue;
  return found === undefined ? undefined : String(found);
}

/** The one value under a name; none when two disagree. */
function pickOnly(values: readonly string[] | undefined): string | undefined {
  const distinct = new Set(values);
  return distinct.size === 1 ? [...distinct][0] : undefined;
}

/** Tempo's JSON writes ids as base64; hex ids are read too, told apart by their length. */
function hexIdOf(id: string): string {
  const isHex = /^([0-9a-f]{16}|[0-9a-f]{32})$/i.test(id);
  return isHex ? id.toLowerCase() : Buffer.from(id, "base64").toString("hex");
}
