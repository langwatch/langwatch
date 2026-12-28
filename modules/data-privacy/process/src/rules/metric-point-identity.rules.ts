import { isUnknownRecord } from "./otlp-content-strip.rules.ts";

/** Numbers the series that a dropped attribute alone told apart, from the second one on. */
export const PRIVACY_POINT_ATTR = "langwatch.privacy.point";

type UnknownRecord = Record<string, unknown>;
type Point = UnknownRecord;

/** The original attributes seen for each series that is left, with the number each one got. */
export type SeriesNumbers = Map<string, Map<string, number>>;

/** `ownerIdentity` of a metric's resource and scope as sent, and as they are kept. */
export type MetricOwner = Readonly<{ original: string; kept: string }>;

/** One text per value, whichever order a sender wrote the fields of an object in. */
function canonicalTextOf(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isUnknownRecord(inner)
      ? Object.fromEntries(Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );
}

function attributesTextOf(point: Point): string {
  const attributes = Array.isArray(point.attributes) ? point.attributes : [];

  return canonicalTextOf(attributes.map(canonicalTextOf).toSorted());
}

/** The resource and the scope of a series as one text, which are part of what tells it apart. */
export function ownerIdentity({
  resourceMetric,
  scopeMetric,
}: {
  resourceMetric: UnknownRecord;
  scopeMetric: UnknownRecord;
}): string {
  const { resource, schemaUrl } = resourceMetric;
  const { name, version, ...rest } = isUnknownRecord(scopeMetric.scope) ? scopeMetric.scope : {};

  return JSON.stringify([
    attributesTextOf(isUnknownRecord(resource) ? resource : {}),
    JSON.stringify([schemaUrl, scopeMetric.schemaUrl, name, version]),
    attributesTextOf(rest),
  ]);
}

/** What makes two metrics of one name different series: unit, kind, temporality, monotonicity. */
export function descriptorText({ metric, kind }: { metric: UnknownRecord; kind: string }): string {
  const data = metric[kind];
  const { aggregationTemporality, isMonotonic } = isUnknownRecord(data) ? data : {};

  return JSON.stringify([metric.name, metric.unit, kind, aggregationTemporality, isMonotonic]);
}

/** What each point says before anything is removed; `keepSeriesApart` compares against it. */
export function pointIdentities(points: readonly Point[]): string[] {
  return points.map(attributesTextOf);
}

/**
 * Points with the same attributes are one series, so two series told apart only by dropped text
 * would become one and their counters would mix. The later ones get a number instead, the same
 * for the whole request. `owner` is the resource and scope, which tell series apart as well.
 */
export function keepSeriesApart({
  owner,
  descriptor,
  points,
  identities,
  numbers,
}: {
  owner: MetricOwner;
  descriptor: string;
  points: readonly Point[];
  identities: readonly string[];
  numbers: SeriesNumbers;
}): void {
  for (const [index, point] of points.entries()) {
    const series = JSON.stringify([owner.kept, descriptor, attributesTextOf(point)]);
    const originals = numbers.get(series) ?? new Map<string, number>();
    numbers.set(series, originals);
    const identity = JSON.stringify([owner.original, identities[index]]);
    const number = originals.get(identity) ?? originals.size + 1;
    originals.set(identity, number);
    if (number === 1) continue;
    const attributes = Array.isArray(point.attributes) ? point.attributes : [];
    point.attributes = [
      ...attributes,
      { key: PRIVACY_POINT_ATTR, value: { stringValue: String(number) } },
    ];
  }
}
