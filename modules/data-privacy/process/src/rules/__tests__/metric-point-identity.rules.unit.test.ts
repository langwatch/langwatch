/**
 * How the series of one metric request are told apart after a drop.
 * Spec: modules/data-privacy/specs/record-content-drop.feature
 */
import { describe, expect, it } from "vitest";

import {
  attributesDigest,
  keepSeriesApart,
  ownerDigest,
  pointIdentities,
  type SeriesNumbers,
} from "../metric-point-identity.rules.ts";

const text = (key: string, value: string) => ({ key, value: { stringValue: value } });

/** Every key the numbering keeps, for points sent by one resource and carrying one attribute. */
function keysFor({ command, note }: { command: string; note: string }) {
  const numbers: SeriesNumbers = new Map();
  const resource = attributesDigest({ attributes: [text("process.command_line", command)] });
  const digest = ownerDigest({ resource, resourceSchemaUrl: "", scopeMetric: {} });
  const points = Array.from({ length: 3000 }, (_, index) => ({
    attributes: [text("note", `${note}${index}`)],
  }));
  keepSeriesApart({
    owner: { original: digest, kept: digest },
    descriptor: "failures",
    points,
    identities: pointIdentities(points),
    numbers,
  });

  return {
    keys: [...numbers].flatMap(([series, originals]) => [series, ...originals.keys()]),
    points,
  };
}

describe("given a request whose attributes hold long texts", () => {
  /** @scenario "Long attributes do not make the numbering of series slow" */
  it("compares its points by keys no longer than those of short texts", () => {
    const long = keysFor({ command: "x".repeat(20_000), note: "y".repeat(2_000) });
    const short = keysFor({ command: "x", note: "y" });

    const lengthOf = (keys: string[]) => Math.max(...keys.map((key) => key.length));
    expect(long.keys).toHaveLength(6000);
    expect(lengthOf(long.keys)).toBe(lengthOf(short.keys));
    expect(long.points.every(({ attributes }) => attributes.length === 1)).toBe(true);
  });

  /** @scenario "Points that only dropped text told apart stay separate" */
  it("still tells two resources apart by a text at the end of a long one", () => {
    const of = (command: string) => attributesDigest({ attributes: [text("c", command)] });

    expect(of(`${"x".repeat(20_000)}a`)).not.toBe(of(`${"x".repeat(20_000)}b`));
  });
});
