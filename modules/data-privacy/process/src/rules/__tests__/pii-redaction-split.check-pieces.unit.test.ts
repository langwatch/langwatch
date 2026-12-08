/**
 * How an evaluator check's text is cut for the PII model (ADR-213 decision 4).
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { filler, isPythonSpace } from "../../services/__tests__/pii-redaction-split.fixture.ts";
import {
  PII_EVALUATION_PIECE_CHARACTERS,
  piecePlacementOf,
  planEvaluationText,
} from "../pii-redaction-split.rules.ts";

const OVERLAP = 200;
/** A cut inside a run of non-whitespace repeats half a piece (ADR-207 v13). */
const HARD_CUT_OVERLAP = PII_EVALUATION_PIECE_CHARACTERS / 2;

function piecesOf(text: string, { splitting = true }: { splitting?: boolean } = {}) {
  const plan = planEvaluationText({ text, splitting });
  if (plan.kind !== "split") throw new Error(`expected a split plan, got ${plan.kind}`);
  expect(plan.calls.every((call) => call.pieces.length === 1)).toBe(true);
  return plan.calls.flatMap((call) => call.pieces);
}

const slicesOf = (text: string) =>
  piecesOf(text).map((piece) => text.slice(piece.start, piece.end));

/** Every piece within its size, on whole characters, its ends nothing the model would trim. */
function expectSendable(text: string): void {
  for (const slice of slicesOf(text)) {
    expect(slice.length).toBeLessThanOrEqual(PII_EVALUATION_PIECE_CHARACTERS);
    expect([isPythonSpace(slice[0]), isPythonSpace(slice.at(-1))]).toEqual([false, false]);
    // Half an emoji does not survive UTF-8.
    expect(Buffer.from(slice).toString()).toBe(slice);
  }
}

/** The characters each piece repeats from the one before it. */
const overlapsOf = (text: string) => {
  const pieces = piecesOf(text);
  return pieces.slice(1).map((piece, i) => (pieces[i]?.end ?? 0) - piece.start);
};

/** A repeatable source of numbers below `limit`. */
function numbers(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * limit);
  };
}

/** Words of every length, emoji and runs of up to `longestRun` spaces, in an order of `seed`. */
function mixedText({ seed, longestRun }: { seed: number; longestRun: number }): string {
  const below = numbers(seed);
  let text = "a";
  while (text.length < 6_000) {
    const kind = below(10);
    if (kind === 0) text += "\u{1F600}".repeat(1 + below(300));
    else if (kind === 1) text += "x".repeat(1 + below(1_500));
    else if (kind === 2) text += " ".repeat(1 + below(longestRun));
    else text += `${"w".repeat(1 + below(12))} `;
  }
  return `${text}z`;
}

const SEEDS = Array.from({ length: 200 }, (_, seed) => seed + 1);

describe("planEvaluationText", () => {
  describe("when the model's channel can split", () => {
    /** @scenario "A check of 1,000 characters is one call and one of 1,001 is cut" */
    it("plans one call up to 1,000 characters and pieces from 1,001", () => {
      const kindOf = (length: number) =>
        planEvaluationText({ text: filler(length), splitting: true }).kind;

      expect([1, 1_000, 1_001, 8_000, 8_001].map(kindOf)).toEqual([
        "single",
        "single",
        "split",
        "split",
        "split",
      ]);
    });

    /** @scenario "A check of 8,001 characters is cut as one of 8,000 is" */
    it("cuts 8,001 characters into the pieces of 8,000", () => {
      const pieces = piecesOf(filler(8_000));

      expect(piecesOf(filler(8_001)).slice(0, -1)).toEqual(pieces.slice(0, -1));
      expect(piecesOf(filler(8_001))).toHaveLength(pieces.length);
      expect(pieces).toHaveLength(10);
    });

    /** @scenario "A value across a cut is whole in one piece of a check" */
    it("sends a name and an address whole wherever they stand around a cut", () => {
      const name = "Maria van der Berg";
      const address = "742 Evergreen Terrace, Springfield, OR 97475, United States";

      for (const value of [name, address]) {
        for (let before = 700; before <= 1_010; before++) {
          const text = `${filler(before - 1)} ${value} ${filler(2_000, 5_000)}`;
          expect(slicesOf(text).some((slice) => slice.includes(value))).toBe(true);
        }
      }
    });

    /** @scenario "A value across a cut is whole in one piece of a check" */
    it("keeps a value whole that a wide column gap stands in", () => {
      const value = `Maria${" ".repeat(120)}Berg`;

      for (let before = 600; before <= 1_000; before += 5) {
        const text = `${filler(before - 1)} ${value} ${filler(2_000, 5_000)}`;
        expect(slicesOf(text).some((slice) => slice.includes(value))).toBe(true);
      }
    });

    /** @scenario "A value across a cut is whole in one piece of a check" */
    it("starts no piece on a whole JSON value with backslashes, where the 200 overlap was placeable", () => {
      const text = `${filler(359)} ${JSON.stringify({ k: `C:\\a${"b".repeat(700)}` })}`;

      for (const slice of slicesOf(text)) expect(piecePlacementOf(slice)).toBe("placeable");
      expectSendable(text);
    });

    /** @scenario "A value across a cut is whole in one piece of a check" */
    it("repeats half a piece at each cut of a text with no spaces, so a token across it is whole", () => {
      const text = "x".repeat(5_000);

      expect(overlapsOf(text)).toEqual(overlapsOf(text).map(() => HARD_CUT_OVERLAP));
      expect(piecesOf(text)[0]).toMatchObject({ start: 0, end: 1_000 });
      expect(piecesOf(text).at(-1)?.end).toBe(5_000);
      expectSendable(text);
    });

    it("cuts no emoji in half, at any place of the cut", () => {
      for (let before = 0; before < 4; before++) {
        const text = `${"x".repeat(before)}${"\u{1F600}".repeat(2_000)}`;

        expectSendable(text);
        expect(Math.min(...overlapsOf(text))).toBeGreaterThanOrEqual(OVERLAP - 1);
      }
    });

    it("moves past a run of spaces longer than a piece", () => {
      expect(slicesOf(`a${" ".repeat(3_000)}b`)).toEqual(["a", "b"]);
    });

    it("repeats less only after spaces that fill the 300 characters before the overlap", () => {
      // The first piece ends at 950, so the overlap is at 750; the spaces end at 900.
      const secondStart = (run: number) =>
        piecesOf(
          `${"x".repeat(900 - run)}${" ".repeat(run)}${"y".repeat(50)} ${"z".repeat(2_000)}`,
        )[1]?.start;

      expect(secondStart(450)).toBe(900);
      expect(secondStart(449)).toBe(450);
    });

    it.each(SEEDS)("cuts mixed text %i so every value is sent whole, in few calls", (seed) => {
      const text = mixedText({ seed, longestRun: 250 });
      const pieces = piecesOf(text);

      expectSendable(text);
      expect(pieces.length).toBeLessThanOrEqual(Math.ceil(text.length / 250));
      const inNoPiece: { from: number; to: number }[] = [];
      for (const [i, piece] of pieces.slice(0, -1).entries()) {
        expect(pieces[i + 1]?.start).toBeGreaterThan(piece.start);
        // Any 150 characters across the cut, but for spaces at their ends, are in one piece.
        for (let start = Math.max(piece.end - 149, 0); start < piece.end; start++) {
          const value = text.slice(start, start + 150);
          const from = start + value.length - value.trimStart().length;
          const to = start + value.trimEnd().length;
          const isWhole = pieces.some((other) => other.start <= from && other.end >= to);
          if (!isWhole) inNoPiece.push({ from, to });
        }
      }
      expect(inNoPiece).toEqual([]);
    });

    it.each(SEEDS)("leaves no word of mixed text %i out, whatever its runs of spaces", (seed) => {
      const text = mixedText({ seed, longestRun: 2_500 });
      const pieces = piecesOf(text);

      expectSendable(text);
      let sentTo = 0;
      for (const piece of pieces) {
        expect(text.slice(sentTo, piece.start).trim()).toBe("");
        sentTo = Math.max(sentTo, piece.end);
      }
      expect(sentTo).toBe(text.length);
    });
  });

  describe("when the model's channel cannot split", () => {
    /** @scenario "A model endpoint that takes one request at a time gets long pieces" */
    it("plans one call up to 8,000 characters, then pieces of 4,000", () => {
      const kindOf = (length: number) =>
        planEvaluationText({ text: filler(length), splitting: false }).kind;

      expect([1_001, 8_000, 8_001].map(kindOf)).toEqual(["single", "single", "split"]);
      const pieces = piecesOf(filler(12_000), { splitting: false });
      expect(pieces).toHaveLength(4);
      expect(pieces[0]?.end).toBeGreaterThan(3_900);
    });
  });
});
