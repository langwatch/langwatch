import { isUnknownRecord } from "./otlp-content-strip.rules.ts";

/** Numbers the series that a dropped attribute alone told apart, from the second one on. */
export const PRIVACY_POINT_ATTR = "langwatch.privacy.point";

type Point = Record<string, unknown>;

/** The original attributes seen for each series that is left, with the number each one got. */
export type SeriesNumbers = Map<string, Map<string, number>>;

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

/** What each point says before anything is removed; `keepSeriesApart` compares against it. */
export function pointIdentities(points: readonly Point[]): string[] {
  return points.map(attributesTextOf);
}

/**
 * Points with the same attributes are one series, so two series told apart only by dropped text
 * would become one and their counters would mix. The later ones get a number instead, the same
 * for every point of that series in the scope.
 */
export function keepSeriesApart({
  metricName,
  points,
  identities,
  numbers,
}: {
  metricName: string;
  points: readonly Point[];
  identities: readonly string[];
  numbers: SeriesNumbers;
}): void {
  for (const [index, point] of points.entries()) {
    const series = JSON.stringify([metricName, attributesTextOf(point)]);
    const originals = numbers.get(series) ?? new Map<string, number>();
    numbers.set(series, originals);
    const identity = identities[index] ?? "";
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
