import { createHash } from "node:crypto";

import { isUnknownRecord } from "./otlp-content-strip.rules.ts";

/** Numbers the series that a dropped attribute alone told apart, from the second one on. */
export const PRIVACY_POINT_ATTR = "langwatch.privacy.point";

type UnknownRecord = Record<string, unknown>;
type Point = UnknownRecord;

/** The original attributes seen for each series that is left, with the number each one got. */
export type SeriesNumbers = Map<string, Map<string, number>>;

/** `ownerDigest` of a metric's resource and scope as sent, and as they are kept. */
export type MetricOwner = Readonly<{ original: string; kept: string }>;

/** One text per value, whichever order a sender wrote the fields of an object in. */
function canonicalTextOf(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isUnknownRecord(inner)
      ? Object.fromEntries(Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );
}

/** A short stand-in for a text of any length: a map slows down a lot on many long keys. */
function digestOf(text: string): string {
  return createHash("sha256").update(text).digest("base64");
}

/** A field left out and an empty one are stored alike. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The same for two owners whose attributes are the same, in whichever order. */
export function attributesDigest(owner: unknown): string {
  const attributes =
    isUnknownRecord(owner) && Array.isArray(owner.attributes) ? owner.attributes : [];

  return digestOf(JSON.stringify(attributes.map(canonicalTextOf).toSorted()));
}

/**
 * The resource and the scope of a series, which are part of what tells it apart. `resource` is
 * the `attributesDigest` of the resource, taken once for all of its scopes.
 */
export function ownerDigest({
  resource,
  resourceSchemaUrl,
  scopeMetric,
}: {
  resource: string;
  resourceSchemaUrl: unknown;
  scopeMetric: UnknownRecord;
}): string {
  const { scope, schemaUrl } = scopeMetric;
  const { name, version } = isUnknownRecord(scope) ? scope : {};

  return digestOf(
    JSON.stringify([
      resource,
      textOf(resourceSchemaUrl),
      textOf(schemaUrl),
      textOf(name),
      textOf(version),
      attributesDigest(scope),
    ]),
  );
}

/** OTLP JSON may send the number or the name; anything else is stored as unspecified. */
function temporalityOf(value: unknown): "delta" | "cumulative" | "unspecified" {
  if (value === 1 || String(value).endsWith("DELTA")) return "delta";

  return value === 2 || String(value).endsWith("CUMULATIVE") ? "cumulative" : "unspecified";
}

/** What makes two metrics of one name different series: unit, kind, temporality, monotonicity. */
export function descriptorText({ metric, kind }: { metric: UnknownRecord; kind: string }): string {
  const data = metric[kind];
  const { aggregationTemporality, isMonotonic } = isUnknownRecord(data) ? data : {};

  return JSON.stringify([
    textOf(metric.name),
    textOf(metric.unit),
    kind,
    temporalityOf(aggregationTemporality),
    Boolean(isMonotonic),
  ]);
}

/** What each point says before anything is removed; `keepSeriesApart` compares against it. */
export function pointIdentities(points: readonly Point[]): string[] {
  return points.map(attributesDigest);
}

/**
 * Points with the same attributes are one series, so two series told apart only by dropped text
 * would become one and their counters would mix. The later ones get a number instead, the same
 * for the whole request, and one the sender wrote itself is replaced.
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
    const attributes = (Array.isArray(point.attributes) ? point.attributes : []).filter(
      (attribute: unknown) => !isUnknownRecord(attribute) || attribute.key !== PRIVACY_POINT_ATTR,
    );
    if (point.attributes !== undefined) point.attributes = attributes;
    const series = digestOf(JSON.stringify([owner.kept, descriptor, attributesDigest(point)]));
    const originals = numbers.get(series) ?? new Map<string, number>();
    numbers.set(series, originals);
    const identity = JSON.stringify([owner.original, identities[index]]);
    const number = originals.get(identity) ?? originals.size + 1;
    originals.set(identity, number);
    if (number === 1) continue;
    point.attributes = [
      ...attributes,
      { key: PRIVACY_POINT_ATTR, value: { stringValue: String(number) } },
    ];
  }
}
