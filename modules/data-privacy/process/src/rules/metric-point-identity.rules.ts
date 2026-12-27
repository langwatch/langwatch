import { isUnknownRecord } from "./otlp-content-strip.rules.ts";

/** Numbers the points that a dropped attribute alone told apart, from the second one on. */
export const PRIVACY_POINT_ATTR = "langwatch.privacy.point";

type Point = Record<string, unknown>;

function attributesTextOf(point: Point): string {
  const attributes = Array.isArray(point.attributes) ? point.attributes : [];

  return JSON.stringify(
    attributes
      .filter(isUnknownRecord)
      .toSorted((a, b) => String(a.key).localeCompare(String(b.key))),
  );
}

/** What each point says before anything is removed; `keepPointsApart` compares against it. */
export function pointIdentities(points: readonly Point[]): string[] {
  return points.map(attributesTextOf);
}

/**
 * A point is stored under its attributes and time, so two that differed only by dropped text
 * would become one and a measurement would be lost. The later ones get a number instead; the
 * same point sent twice still counts once.
 */
export function keepPointsApart({
  points,
  identities,
}: {
  points: readonly Point[];
  identities: readonly string[];
}): void {
  const seen = new Map<string, string[]>();
  for (const [index, point] of points.entries()) {
    const stored = JSON.stringify([attributesTextOf(point), point.timeUnixNano ?? null]);
    const originals = seen.get(stored) ?? [];
    seen.set(stored, originals);
    const identity = identities[index] ?? "";
    if (!originals.includes(identity)) originals.push(identity);
    const position = originals.indexOf(identity);
    if (position === 0) continue;
    const attributes = Array.isArray(point.attributes) ? point.attributes : [];
    point.attributes = [
      ...attributes,
      { key: PRIVACY_POINT_ATTR, value: { stringValue: String(position + 1) } },
    ];
  }
}
