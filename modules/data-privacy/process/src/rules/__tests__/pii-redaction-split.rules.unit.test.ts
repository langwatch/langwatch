import { formatPiiMarker } from "@langwatch/redaction";
import { describe, expect, it } from "vitest";

import { planSpanCalls } from "../../services/__tests__/pii-redaction-model.split-setup.fixture.ts";
import {
  clearSplitSpan,
  filler,
  isPythonSpace,
} from "../../services/__tests__/pii-redaction-split.fixture.ts";
import { clearPlannedBatch } from "../pii-line-answers.rules.ts";
import { layoutOf } from "../pii-line-layout.rules.ts";
import { findHeldLines, planBatch } from "../pii-line-plan.rules.ts";
import {
  clearWholeText,
  PII_REDACTION_MODEL_PIECE_CHARACTERS,
  type PieceAnswer,
  piecePlacementOf,
  pieceTextOf,
  planEvaluationText,
  type SplitCall,
  singleEvaluationOf,
  splitEvaluationOf,
} from "../pii-redaction-split.rules.ts";

function callCharacters({ call }: { call: SplitCall }): number {
  return call.pieces.reduce((total, piece) => total + (piece.end - piece.start), 0);
}

const splitCalls = planSpanCalls;

/** The cleared texts alone, or why the span cannot be placed. */
function clearedTextsOf(input: Parameters<typeof clearSplitSpan>[0]) {
  const cleared = clearSplitSpan(input);
  return "unplaceable" in cleared ? cleared : cleared.texts;
}

describe("a span's split calls", () => {
  /** @scenario "With splitting on, a long batch is split across model calls and masked where the model found it" */
  it("cuts a text over 8,000 at whitespace, the next piece starting on the word 200 back", () => {
    const cut = splitCalls([filler(4_000), filler(8_001)]).flatMap((call) =>
      call.pieces.filter((piece) => piece.text === 1),
    );
    // The cut falls at 3,999, before a space; the character 200 before it (3,799) is a space, so
    // the second piece starts on the word ending there, at 3,796.
    expect([filler(8_001)[3_999], filler(8_001)[3_799]]).toEqual([" ", " "]);
    expect(cut.slice(0, 2).map(({ start, end, whole }) => ({ start, end, whole }))).toEqual([
      { start: 0, end: 3_999, whole: false },
      { start: 3_796, end: expect.any(Number), whole: false },
    ]);
  });

  /** @scenario "A long text in a split span is sent whole, so it is cleared once and reused" */
  it("sends a text of 4,001 to 8,000 whole in a call of its own, and cuts only a longer one", () => {
    const texts = [filler(1_000), filler(4_001), filler(8_000), filler(8_001), filler(2_000)];
    const calls = splitCalls(texts);
    const callsWithText = (index: number) =>
      calls.filter((call) => call.pieces.some((piece) => piece.text === index));

    for (const index of [1, 2]) {
      expect(callsWithText(index)).toEqual([
        { pieces: [{ text: index, start: 0, end: texts[index]?.length, whole: true }] },
      ]);
    }
    expect(callsWithText(3).every((call) => call.pieces.every((piece) => !piece.whole))).toBe(true);
    expect(callsWithText(3).length).toBeGreaterThan(1);
    expect(callsWithText(0)).toEqual(callsWithText(4));
  });

  /** @scenario "With splitting on, a long batch is split across model calls and masked where the model found it" */
  it("cuts a long text at whitespace into pieces of at most 4,000 that overlap by 200", () => {
    const text = filler(20_000);
    const calls = splitCalls([text]);
    const pieces = calls.flatMap((call) => call.pieces);

    for (const call of calls) {
      expect(callCharacters({ call })).toBeLessThanOrEqual(PII_REDACTION_MODEL_PIECE_CHARACTERS);
    }
    expect(pieces[0]?.start).toBe(0);
    expect(pieces.at(-1)?.end).toBe(text.trimEnd().length);
    // The rule, written out: a piece ends before the last whitespace run within 4,000 of its
    // start; the next starts at the word holding the character 200 before that end.
    const space = isPythonSpace;
    let start = 0;
    for (const piece of pieces) {
      expect(piece.start).toBe(start);
      if (piece.end === text.trimEnd().length) break;
      let end = start + 4_000;
      while (!space(text[end])) end--;
      while (space(text[end - 1])) end--;
      expect(piece.end).toBe(end);
      start = end - 200;
      while (!space(text[start - 1])) start--;
      expect(piece.end - start).toBeLessThan(230);
      expect(piece.whole).toBe(false);
    }
  });

  /** @scenario "With splitting on, a long batch is split across model calls and masked where the model found it" */
  it("packs texts of 4,000 or less whole, sharing calls, never past 4,000 characters a call", () => {
    const texts = [filler(9_000), filler(1_500), filler(2_000), filler(4_000)];
    const calls = splitCalls(texts);
    const wholes = calls.flatMap((call) => call.pieces).filter((piece) => piece.whole);

    expect(wholes.map((piece) => piece.text).toSorted((a, b) => a - b)).toEqual([1, 2, 3]);
    expect(calls.some((call) => call.pieces.filter((piece) => piece.whole).length === 2)).toBe(
      true,
    );
    expect(calls.filter((call) => call.pieces.some((piece) => piece.text === 3))).toEqual([
      { pieces: [{ text: 3, start: 0, end: 4_000, whole: true }] },
    ]);
    for (const piece of wholes) {
      expect(piece).toMatchObject({ start: 0, end: texts[piece.text]!.length });
    }
    for (const call of calls) {
      expect(callCharacters({ call })).toBeLessThanOrEqual(PII_REDACTION_MODEL_PIECE_CHARACTERS);
    }
  });

  /** @scenario "A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked" */
  it("overlaps a cut inside a word of 4,000 or more by 200, so a value across it is whole", () => {
    const value = "MariavanderBerg_NL91ABNA04";
    const text = `${"x".repeat(3_990)}${value}${"y".repeat(6_000)}`;
    const pieces = splitCalls([text]).flatMap((call) => call.pieces);
    const slices = pieces.map((piece) => text.slice(piece.start, piece.end));

    expect(slices.some((slice) => slice.includes(value))).toBe(true);
    for (const [i, piece] of pieces.slice(1).entries()) {
      expect(pieces[i]!.end - piece.start).toBeGreaterThanOrEqual(200);
    }
  });

  /** @scenario "With splitting on, a long batch is split across model calls and masked where the model found it" */
  it("cuts at whitespace that leaves 2,000 characters, and inside a word when it leaves 1,999", () => {
    const firstPiece = (head: number) =>
      splitCalls([`${"a".repeat(head)} ${"b".repeat(7_000)}`]).flatMap((call) => call.pieces)[0];

    expect(firstPiece(2_000)).toMatchObject({ start: 0, end: 2_000 });
    expect(firstPiece(1_999)).toMatchObject({
      start: 0,
      end: PII_REDACTION_MODEL_PIECE_CHARACTERS,
    });
  });

  /** @scenario "With splitting on, a long batch is split across model calls and masked where the model found it" */
  it("repeats less only after a whitespace run covering the 800 characters before the overlap", () => {
    // A cut at 3,950 puts the overlap at 3,750; the run ends at 3,900, before 50 y's.
    const secondStart = (run: number) =>
      splitCalls([
        `${"x".repeat(3_900 - run)}${" ".repeat(run)}${"y".repeat(50)} ${"z".repeat(5_000)}`,
      ]).flatMap((call) => call.pieces)[1]?.start;

    expect(secondStart(950)).toBe(3_900);
    expect(secondStart(949)).toBe(2_950);
  });

  /** @scenario "A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked" */
  it("keeps 200 characters of overlap when the cut falls after a long whitespace run", () => {
    const text = `${"x".repeat(3_700)}${" ".repeat(250)}${"b".repeat(50)} ${"y".repeat(5_000)}`;
    const pieces = splitCalls([text]).flatMap((call) => call.pieces);

    for (const [i, piece] of pieces.slice(1).entries()) {
      expect(pieces[i]!.end - piece.start).toBeGreaterThanOrEqual(200);
    }
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("starts the next piece on a whole emoji, not the space after it", () => {
    const text = `${"x".repeat(3_698)}😀${" ".repeat(250)}${"b".repeat(50)} ${"y".repeat(5_000)}`;
    const pieces = splitCalls([text]).flatMap((call) => call.pieces);

    for (const piece of pieces) {
      expect(piecePlacementOf(text.slice(piece.start, piece.end))).toBe("placeable");
    }
    // The next piece starts on the emoji's high surrogate, never on its low one or the space.
    expect(pieces[1]?.start).toBe(3_698);
    expect(text.codePointAt(3_698)).toBe(0x1f600);
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("moves past a whitespace run longer than a piece instead of cutting it again", () => {
    const text = `a${" ".repeat(8_000)}b`;

    expect(splitCalls([text]).flatMap((call) => call.pieces)).toEqual([
      { text: 0, start: 0, end: 1, whole: false },
      { text: 0, start: 8_001, end: 8_002, whole: false },
    ]);
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("starts no piece on a space after a piece that is mostly one long word", () => {
    const text = `${"w".repeat(3_900)} ${"ab ".repeat(3_000)}`;
    const pieces = splitCalls([text]).flatMap((call) => call.pieces);

    for (const piece of pieces) {
      expect(piecePlacementOf(text.slice(piece.start, piece.end))).toBe("placeable");
    }
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("never cuts a piece to start or end on a character the model trims, U+0085 included", () => {
    const text = `${filler(3_990)}\u0085 ${"x".repeat(20)} ${filler(6_000)}`;
    const pieces = splitCalls([text]).flatMap((call) => call.pieces);

    expect(pieces[0]?.end).toBe(filler(3_990).trimEnd().length);
    for (const piece of pieces) {
      const slice = text.slice(piece.start, piece.end);
      expect([isPythonSpace(slice[0]), isPythonSpace(slice.at(-1))]).toEqual([false, false]);
    }
  });
});

const PIECE = PII_REDACTION_MODEL_PIECE_CHARACTERS;
/** Where `inRun` starts its run: under half a piece in, so the first cut is a hard one. */
const RUN_START = 1_500;
/** A run that fits a piece and holds the first cut. */
const RUN = 3_900;
/** Characters a span repeats at every hard cut, inside a run (ADR-207 v15). */
const LONG_RUN_REPEAT = 500;

/** `run` after prose, from `RUN_START`, then `tail`: no whitespace near the first cut. */
function inRun(run: string, tail = ` ${filler(6_000, 50_000)}`): string {
  return `${filler(RUN_START - 1)} ${run}${tail}`;
}
const LOCATION = formatPiiMarker("LOCATION");

const cutPiecesOf = (text: string) => splitCalls([text]).flatMap((call) => call.pieces);

/** A whitespace-free address of exactly `length` characters that no padding repeats. */
function longToken(length: number): string {
  let token = "addr:";
  for (let k = 0; token.length < length; k++) token += `Kade${k}straat/`;
  return token.slice(0, length);
}

/** Every piece within a call's size and placeable, and the plan's pieces moving forwards. */
function expectSendable(text: string): void {
  const pieces = cutPiecesOf(text);
  for (const piece of pieces) {
    const slice = text.slice(piece.start, piece.end);
    expect(slice.length).toBeLessThanOrEqual(PIECE);
    expect(piecePlacementOf(slice)).toBe("placeable");
    expect(Buffer.from(slice).toString()).toBe(slice);
  }
  for (const [i, piece] of pieces.slice(1).entries()) {
    expect(piece.start).toBeGreaterThan(pieces[i]!.start);
    expect(piece.end).toBeGreaterThan(pieces[i]!.end);
  }
  expect(pieces.at(-1)?.end).toBe(text.trimEnd().length);
}

/** The answer of a model that finds `value` only in a piece that holds it whole. */
function answerOf({
  text,
  value,
  piece,
}: {
  text: string;
  value: string;
  piece: PieceAnswer["piece"];
}) {
  const slice = text.slice(piece.start, piece.end);
  const at = slice.indexOf(value);
  if (at < 0) return { piece, findings: [], anonymized: slice };
  const start = Array.from(slice.slice(0, at)).length;
  const end = start + Array.from(value).length;
  return {
    piece,
    findings: [{ entity_type: "LOCATION", start, end, score: 0.9 }],
    anonymized: slice.replace(value, "<LOCATION>"),
  };
}

/** The text as cleared when the model finds `value` only in a piece that holds it whole. */
function clearedWith({ text, value }: { text: string; value: string }) {
  const answers: PieceAnswer[] = cutPiecesOf(text).map((piece) => answerOf({ text, value, piece }));
  return clearedTextsOf({ texts: [text], answers });
}

/** Whether one of `pieces` holds [from, to) whole. */
function isHeldWhole({
  pieces,
  from,
  to,
}: {
  pieces: readonly PieceAnswer["piece"][];
  from: number;
  to: number;
}): boolean {
  return pieces.some((piece) => piece.start <= from && piece.end >= to);
}

/** The distinct placements of a split batch's cut pieces: the service checks no whole piece. */
function placementsOf(texts: readonly string[]): string[] {
  const pieces = splitCalls(texts)
    .flatMap((call) => call.pieces)
    .filter((piece) => !piece.whole);
  return [...new Set(pieces.map((piece) => piecePlacementOf(pieceTextOf({ texts, piece }))))];
}

/** About 200,000 characters of whitespace-free records of `run` characters, one per line. */
const recordsOf = (run: number) =>
  Array.from({ length: Math.ceil(200_000 / (run + 1)) }, () => "x".repeat(run)).join("\n");

/** How many pieces the cut without the longer repeat gives: a serial check's, as before v15. */
const piecesBefore = (text: string) => {
  const plan = planEvaluationText({ text, splitting: false });
  return plan.kind === "split" ? plan.calls.length : 1;
};

describe("a span's split calls, a cut inside a run of non-whitespace characters (ADR-207 v15)", () => {
  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it.each([262, 500])(
    "masks a %i-character value in a run of a few thousand, at every offset across the cut",
    (length) => {
      const value = longToken(length);
      const first = Math.max(RUN_START, PIECE - length - 2);
      for (let at = first; at <= Math.min(PIECE + 2, RUN_START + RUN - length); at++) {
        const before = at - RUN_START;
        const text = inRun(`${"x".repeat(before)}${value}${"y".repeat(RUN - before - length)}`);
        expect(clearedWith({ text, value })).toEqual([text.replace(value, LOCATION)]);
      }
    },
    30_000,
  );

  /** @scenario "A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked" */
  it.each([150, 201])(
    "keeps masking a %i-character value across a hard cut as before v15, in a run of any length",
    (length) => {
      const value = longToken(length);
      for (let at = PIECE - length - 2; at <= PIECE + 2; at++) {
        const before = at - RUN_START;
        const short = inRun(`${"x".repeat(before)}${value}${"y".repeat(RUN - before - length)}`);
        const long = `${"x".repeat(at)}${value}${"y".repeat(10_000 - at)}`;
        for (const text of [short, long]) {
          expect(clearedWith({ text, value })).toEqual([text.replace(value, LOCATION)]);
        }
      }
    },
    30_000,
  );

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("masks a value of emoji across a cut of emoji at every offset, cutting no emoji in half", () => {
    const value = `Jos\u00e9:${"\u{1F600}Okonkwo".repeat(40)}`.slice(0, 262);
    for (let at = PIECE - value.length - 4; at <= PIECE + 4; at++) {
      const before = at - RUN_START;
      const pad = "\u{1F642}".repeat(Math.floor(before / 2)) + "z".repeat(before % 2);
      const text = inRun(`${pad}${value}${"\u{1F642}".repeat(400)}`);
      expect(clearedWith({ text, value })).toEqual([text.replace(value, LOCATION)]);
      expectSendable(text);
    }
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("masks a value in escaped JSON with no spaces at every offset across the cut", () => {
    const value = `\\"where\\":\\"${longToken(262 - 14)}\\"`;
    const record = (k: number) => `\\"field_${k}\\":\\"value_${k}\\",`;
    const padding = Array.from({ length: 300 }, (_, k) => record(k)).join("");
    for (let at = PIECE - value.length - 2; at <= PIECE + 2; at++) {
      const head = padding.slice(0, at - RUN_START - 9);
      const text = inRun(`{"note":"${head}${value}${padding.slice(0, 1_000)}"}`);
      expect(clearedWith({ text, value })).toEqual([text.replace(value, LOCATION)]);
    }
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("repeats 500 characters inside a run longer than a piece", () => {
    for (const run of [4_001, 9_000, 20_000]) {
      const text = inRun("q".repeat(run));
      const pieces = cutPiecesOf(text);
      const insideRun = pieces
        .slice(1)
        .filter((piece, i) => pieces[i]!.end < RUN_START + run && piece.start > RUN_START);
      for (const piece of insideRun) {
        const before = pieces[pieces.indexOf(piece) - 1]!;
        expect(before.end - piece.start).toBe(LONG_RUN_REPEAT);
      }
      expect(insideRun.length).toBeGreaterThan(0);
      expectSendable(text);
    }
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("starts no piece on a whole JSON value with backslashes, where the 200 overlap was placeable", () => {
    const json = JSON.stringify({
      path: `C:\\Users\\${"x".repeat(800)}`,
      email: "john.doe@example.com",
      note: "a".repeat(2_500),
    });
    // Over 8,000 characters, so the text is cut on its own, whatever its batch.
    const texts = [`${filler(5_079)} ${json}`, "y ".repeat(2_500)];
    const pieces = splitCalls(texts).flatMap((call) => call.pieces);

    for (const piece of pieces.filter((cut) => !cut.whole)) {
      expect(piecePlacementOf(pieceTextOf({ texts, piece }))).toBe("placeable");
    }
    const at = texts[0]!.indexOf("john.doe@example.com");
    expect(isHeldWhole({ pieces, from: at, to: at + 20 })).toBe(true);
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it.each([262, 2_100, 3_500])(
    "keeps every piece placeable for a %i-character JSON value with backslashes at every offset of a cut",
    (length) => {
      const json = JSON.stringify({ path: `C:\\${"b".repeat(length - 13)}` });
      const before = filler(PIECE + 4_501);
      // The value ends its text, or more text follows; over 8,000 characters either way.
      const tails = ["", ` ${filler(6_000, 50_000)}`];
      const others = "y ".repeat(2_500);
      for (let at = PIECE - length - 50; at <= PIECE + 2; at += 3) {
        for (const tail of tails) {
          const texts = [`${before.slice(0, at + 4_499)} ${json}${tail}`, others];
          expect({ at, placements: placementsOf(texts) }).toEqual({
            at,
            placements: ["placeable"],
          });
        }
      }
    },
    30_000,
  );

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("starts a few characters on where 500 back would make the piece a JSON string", () => {
    // Pieces of a run start 3,500 apart; the third cut is at 11,000. From 10,500 to the text's
    // end is one JSON string literal (pre_json), and the token starts before 10,800, where the
    // 200-character overlap would start. Over 8,000 characters, so the text is cut on its own.
    const unit = String.raw`\"k\":\"v\",`;
    const value = longToken(262);
    const cut = 3 * (PIECE - LONG_RUN_REPEAT) + PIECE;
    const repeatFrom = cut - LONG_RUN_REPEAT;
    const text = `${"x".repeat(repeatFrom)}"${unit.repeat(21)}${value}${unit.repeat(20)}"`;
    const texts = [text];
    const pieces = splitCalls(texts).flatMap((call) => call.pieces);
    const answers: PieceAnswer[] = pieces.map((piece) =>
      answerOf({ text: texts[piece.text]!, value, piece }),
    );

    expect(piecePlacementOf(text.slice(repeatFrom))).toBe("pre_json");
    expect(text.indexOf(value)).toBeLessThan(cut - 200);
    expect(text.indexOf(value) + value.length).toBeGreaterThan(cut);
    expect(clearedTextsOf({ texts, answers })).toEqual([text.replace(value, LOCATION)]);
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("moves a start after a cut at whitespace on where its piece would be a JSON string", () => {
    // Hard cuts at 4,000, 7,500 and 11,000 move the pieces 300 earlier than before v15, so the
    // cut at whitespace after them leaves a last piece that is one JSON string literal from its
    // word's start; a start one character on is placeable.
    const text = `${"x".repeat(10_400)} "${"x".repeat(298)} ${"x".repeat(396)}\\n"`;
    const pieces = cutPiecesOf(text);
    const lastPiece = pieces.at(-1)!;

    expect(piecePlacementOf(text.slice(lastPiece.start - 1, lastPiece.end))).toBe("pre_json");
    expectSendable(text);
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("cuts a 1,000,000-character text with no whitespace into 286 pieces, 264 before v15", () => {
    const text = "x".repeat(1_000_000);
    const pieces = cutPiecesOf(text);
    // Pieces of 4,000 starting 3,500 apart; before v15 3,800 apart, about 8% fewer.
    const piecesApart = (apart: number) => Math.ceil((text.length - PIECE) / apart) + 1;

    expect(pieces.length).toBe(piecesApart(PIECE - LONG_RUN_REPEAT));
    expect([piecesApart(PIECE - LONG_RUN_REPEAT), piecesApart(PIECE - 200)]).toEqual([286, 264]);
    expectSendable(text);
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it.each([262, 500])(
    "masks a %i-character value in minified text far longer than a piece, at every offset of a cut",
    (length) => {
      const value = longToken(length);
      for (let at = PIECE - length - 2; at <= PIECE + 2; at++) {
        const text = `${"x".repeat(at)}${value}${"y".repeat(10_000 - at)}`;
        expect(clearedWith({ text, value })).toEqual([text.replace(value, LOCATION)]);
      }
    },
    30_000,
  );

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("masks a 262-character address across a cut of a 14,000-character minified tool output", () => {
    // The load test's case: fields before and after, no whitespace anywhere.
    const value = `addr:${Array.from({ length: 19 }, (_, k) => `Kade${k}straat`).join("/")}`.slice(
      0,
      262,
    );
    const fill = (length: number, from: number) => {
      let fields = "";
      for (let k = from; fields.length < length; k++) fields += `"field_${k}":"value_${k}",`;
      return fields.slice(0, length);
    };
    const text = `{${fill(3_750, 0)}"where":"${value}",${fill(10_000, 10_000)}}`;

    expect(/\s/.test(text)).toBe(false);
    expect(clearedWith({ text, value })).toEqual([text.replace(value, LOCATION)]);
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it.each([
    { run: 3_800, before: 54, now: 61 },
    { run: 3_999, before: 56, now: 60 },
    { run: 5_300, before: 57, now: 57 },
  ])(
    "cuts records of $run characters into $now pieces, $before before v15",
    ({ run, before, now }) => {
      const text = recordsOf(run);

      expect(cutPiecesOf(text).length).toBe(now);
      expect(piecesBefore(text)).toBe(before);
      expectSendable(text);
    },
  );

  /** @scenario "A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked" */
  it("repeats no less than 200 characters at any cut, at whitespace or inside a run", () => {
    for (const text of [
      `${"x".repeat(3_990)}MariavanderBerg${"y".repeat(6_000)}`,
      `${filler(1_950)} ${"q".repeat(3_000)} ${filler(6_000)}`,
      `${filler(12_000)}`,
    ]) {
      const pieces = cutPiecesOf(text);
      for (const [i, piece] of pieces.slice(1).entries()) {
        expect(pieces[i]!.end - piece.start).toBeGreaterThanOrEqual(200);
      }
    }
  });
});

describe("what the longer repeat at a hard cut costs (ADR-207 v15)", () => {
  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("takes at most 1.2 times the pieces before v15 for records of 2,000 to 20,000", () => {
    // The most is 66 pieces for 55, at records of about 9,300.
    for (let run = 2_000; run <= 20_000; run += run < 10_000 ? 100 : 400) {
      const text = recordsOf(run);
      const within = cutPiecesOf(text).length * 5 <= piecesBefore(text) * 6;
      expect({ run, within }).toEqual({ run, within: true });
    }
  }, 30_000);
});

describe("a hard cut in a text sent by lines (ADR-207 decision 16 and v15)", () => {
  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("masks a 262-character value across a hard cut of a new line beside one already answered", () => {
    const answered = `${filler(60)}.`;
    const value = longToken(262);
    for (let at = PIECE - value.length - 2; at <= PIECE + 2; at++) {
      const text = `${answered}\n${"x".repeat(at)}${value}${"y".repeat(14_000 - at)}`;
      const layouts = [layoutOf(text)];
      const held = layouts.map(({ segments }) =>
        segments.map((segment, line) =>
          line === 0 ? findHeldLines({ text, segment, findings: [] })[0] : undefined,
        ),
      );
      const plan = planBatch({ texts: [text], layouts, held, splitting: true });
      const answers = plan.pieces.map((piece) => answerOf({ text, value, piece }));

      expect(plan.texts).toMatchObject([{ kind: "lines", held: [{ start: 0 }] }]);
      expect(plan.pieces.every((piece) => piece.start > answered.length)).toBe(true);
      expect(clearPlannedBatch({ texts: [text], layouts, plan, answers })).toMatchObject({
        texts: [text.replace(value, LOCATION)],
      });
    }
  });
});

describe("piecePlacementOf", () => {
  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("refuses a piece with a backslash that reads as JSON, or a trimmed edge, and accepts an emoji", () => {
    expect(piecePlacementOf('{"log":"a\\nb","payee":"x"}')).not.toBe("placeable");
    expect(piecePlacementOf('"Maria\\nlives here"')).not.toBe("placeable");
    expect(piecePlacementOf('{"v":NaN,"log":"a\\nb"}')).not.toBe("placeable");
    expect(piecePlacementOf('[-Infinity,"a\\tb"]')).not.toBe("placeable");
    expect(piecePlacementOf("\u0085Maria")).not.toBe("placeable");
    expect(piecePlacementOf("Maria ")).not.toBe("placeable");
    expect(piecePlacementOf("call 😀 Maria now")).toBe("placeable");
  });

  /** @scenario "A piece the model could reshape sends the whole span to the fallback" */
  it("names why a piece is refused: JSON it could unfold, or an edge it would trim", () => {
    expect(piecePlacementOf('"Maria\\nlives here"')).toBe("pre_json");
    expect(piecePlacementOf("Maria ")).toBe("pre_space");
    expect(piecePlacementOf("")).toBe("pre_space");
    expect(piecePlacementOf("call 😀 Maria now")).toBe("placeable");
  });

  /** @scenario "A piece whose findings do not rebuild the model's own masked piece sends the whole span to the fallback" */
  it("names findings that do not parse as schema", () => {
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: 11, whole: false },
        findings: [{ entity_type: "PERSON" }],
        anonymized: "hello <PERSON>",
      },
    ];

    expect(clearedTextsOf({ texts: ["hello Maria"], answers })).toEqual({ unplaceable: "schema" });
  });

  /** @scenario "A long escaped JSON message list splits and every piece is placed" */
  it("places every cut piece of a long escaped JSON message list", () => {
    const turn = (index: number) => ({
      role: index % 2 ? "assistant" : "user",
      content: `Turn ${index}: "Maria Lopez" moved to 742 Evergreen Terrace.\nShe asked about order ${index}.\t(${filler(120)})`,
    });
    const text = JSON.stringify(Array.from({ length: 80 }, (_, index) => turn(index))).slice(
      0,
      20_000,
    );
    const pieces = splitCalls([text]).flatMap((call) => call.pieces);

    expect(text).toContain("\\n");
    expect(pieces.length).toBeGreaterThan(4);
    for (const piece of pieces) {
      expect(piecePlacementOf(text.slice(piece.start, piece.end))).toBe("placeable");
    }
  });
});

describe("the findings a cleared span counts", () => {
  const person = (start: number, end: number) => ({
    entity_type: "PERSON",
    start,
    end,
    score: 0.9,
  });

  /** @scenario "A split span's usage line counts its calls" */
  it("counts a name two pieces both found once, after an emoji earlier in the text", () => {
    const text = `${"😀".repeat(3)}${"x".repeat(20)}Alice${"y".repeat(50)}`;
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: 40, whole: false },
        findings: [person(23, 28)],
        anonymized: `${"😀".repeat(3)}${"x".repeat(20)}<PERSON>${"y".repeat(9)}`,
      },
      {
        piece: { text: 0, start: 20, end: text.length, whole: false },
        findings: [person(6, 11)],
        anonymized: `${"x".repeat(6)}<PERSON>${"y".repeat(50)}`,
      },
    ];

    expect(clearSplitSpan({ texts: [text], answers })).toMatchObject({ findings: 1 });
  });

  /** @scenario "A name added across pieces counts in the usage line, and a spared text counts none" */
  it("counts a name added in another piece, and no name of a spared text", () => {
    const text = "Ana Silva wrote. Ana left.";
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: 16, whole: false },
        findings: [person(0, 9)],
        anonymized: "<PERSON> wrote.",
      },
      {
        piece: { text: 0, start: 17, end: text.length, whole: false },
        findings: [],
        anonymized: "Ana left.",
      },
    ];
    const mark = formatPiiMarker("PERSON");

    expect(clearSplitSpan({ texts: [text], answers })).toEqual({
      texts: [`${mark} wrote. ${mark} left.`],
      findings: 2,
    });
    expect(clearSplitSpan({ texts: [text], answers, spareNamesAndPlaces: [true] })).toEqual({
      texts: [null],
      findings: 0,
    });
  });

  /** @scenario "A name added across pieces counts in the usage line, and a spared text counts none" */
  it("counts no name of a spared text sent whole, and the name of one that is not spared", () => {
    const text = "Ana Silva wrote.";
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: text.length, whole: true },
        findings: [person(0, 9)],
        anonymized: "<PERSON> wrote.",
      },
    ];

    expect(clearSplitSpan({ texts: [text], answers, spareNamesAndPlaces: [true] })).toEqual({
      texts: [null],
      findings: 0,
    });
    expect(clearSplitSpan({ texts: [text], answers })).toMatchObject({ findings: 1 });
  });
});

describe("clearSplitSpan", () => {
  const PERSON = formatPiiMarker("PERSON");
  const IBAN = formatPiiMarker("IBAN_CODE");

  /** @scenario "A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked" */
  it.each([
    { shortScore: 0.6, wholeScore: 0.9, label: "LOCATION" },
    { shortScore: 0.9, wholeScore: 0.6, label: "PERSON" },
  ])(
    "masks a name found short in one piece and whole in the next over the widest range, as $label",
    ({ shortScore, wholeScore, label }) => {
      const text = "hello Maria van der Berg there";
      const answers: PieceAnswer[] = [
        {
          piece: { text: 0, start: 0, end: 15, whole: false },
          findings: [{ entity_type: "PERSON", start: 6, end: 11, score: shortScore }],
          anonymized: "hello <PERSON> van",
        },
        {
          piece: { text: 0, start: 6, end: 30, whole: false },
          findings: [{ entity_type: "LOCATION", start: 0, end: 18, score: wholeScore }],
          anonymized: "<LOCATION> there",
        },
      ];

      expect(clearedTextsOf({ texts: [text], answers })).toEqual([
        `hello ${formatPiiMarker(label)} there`,
      ]);
    },
  );

  /** @scenario "A long escaped JSON message list splits and every piece is placed" */
  it("masks a name in a cut of escaped JSON and keeps the escapes as stored", () => {
    const text = 'x","content":"Hi\\nMaria Lopez lives here\\tok"},{"role":"user';
    const start = text.indexOf("Maria");
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: text.length, whole: false },
        findings: [{ entity_type: "PERSON", start, end: start + 11, score: 0.9 }],
        anonymized: `${text.slice(0, start)}<PERSON>${text.slice(start + 11)}`,
      },
    ];

    expect(clearedTextsOf({ texts: [text], answers })).toEqual([
      `x","content":"Hi\\n${PERSON} lives here\\tok"},{"role":"user`,
    ]);
  });

  /** @scenario "A piece whose findings do not rebuild the model's own masked piece sends the whole span to the fallback" */
  it("refuses a piece whose findings do not rebuild the model's own masked piece", () => {
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: 17, whole: false },
        findings: [{ entity_type: "PERSON", start: 7, end: 12, score: 0.9 }],
        anonymized: "hello <PERSON> now x",
      },
    ];

    const honest: PieceAnswer[] = [
      { ...answers[0]!, findings: [{ entity_type: "PERSON", start: 6, end: 11, score: 0.9 }] },
    ];

    expect(clearedTextsOf({ texts: ["hello Maria now x"], answers })).toEqual({
      unplaceable: "rebuild",
    });
    expect(clearedTextsOf({ texts: ["hello Maria now x"], answers: honest })).toEqual([
      `hello ${PERSON} now x`,
    ]);
  });

  /** @scenario "A piece whose findings do not rebuild the model's own masked piece sends the whole span to the fallback" */
  it("places a name after an emoji on the name, the model counting code points", () => {
    const text = "hi 😀 Maria ok";
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: text.length, whole: false },
        findings: [{ entity_type: "PERSON", start: 5, end: 10, score: 0.9 }],
        anonymized: "hi 😀 <PERSON> ok",
      },
    ];

    expect(clearedTextsOf({ texts: [text], answers })).toEqual([`hi 😀 ${PERSON} ok`]);
  });

  /** @scenario "A piece whose findings do not rebuild the model's own masked piece sends the whole span to the fallback" */
  it("refuses a finding that ends past the piece, even where the emoji conversion would clamp it", () => {
    const text = "hi 😀 Maria";
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: text.length, whole: false },
        findings: [{ entity_type: "PERSON", start: 5, end: 11, score: 0.9 }],
        anonymized: "hi 😀 <PERSON>",
      },
    ];

    expect(clearedTextsOf({ texts: [text], answers })).toEqual({ unplaceable: "offsets" });
  });

  /** @scenario "A spared text in a split span keeps its names and places but still masks an IBAN they overlap" */
  it("drops spared names before merging, so an IBAN a name overlaps is still masked", () => {
    const text = "pay Anna NL91ABNA0417164300 now";
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: text.length, whole: false },
        findings: [
          { entity_type: "PERSON", start: 4, end: 14, score: 0.95 },
          { entity_type: "IBAN_CODE", start: 9, end: 27, score: 0.8 },
        ],
        anonymized: "pay <PERSON> now",
      },
    ];

    expect(clearedTextsOf({ texts: [text], answers, spareNamesAndPlaces: [true] })).toEqual([
      `pay Anna ${IBAN} now`,
    ]);
  });

  /** @scenario "A piece whose findings do not rebuild the model's own masked piece sends the whole span to the fallback" */
  it("refuses a whole text the model answered without its masked text, unless it is blank", () => {
    const answer = (
      text: string,
      findings: unknown,
      anonymized: string | null = null,
    ): PieceAnswer => ({
      piece: { text: 0, start: 0, end: text.length, whole: true },
      findings,
      anonymized,
    });
    const found = [{ entity_type: "PERSON", start: 6, end: 11, score: 0.9 }];

    expect(
      clearedTextsOf({ texts: ["hello Maria"], answers: [answer("hello Maria", found)] }),
    ).toEqual({ unplaceable: "no_masked" });
    expect(
      clearedTextsOf({ texts: ["hello Maria"], answers: [answer("hello Maria", undefined)] }),
    ).toEqual({ unplaceable: "no_masked" });
    expect(
      clearedTextsOf({ texts: ["hello Maria"], answers: [answer("hello Maria", found, "")] }),
    ).toEqual({ unplaceable: "no_masked" });
    expect(clearedTextsOf({ texts: ["  \n"], answers: [answer("  \n", undefined)] })).toEqual([
      null,
    ]);
    expect(clearedTextsOf({ texts: ["  \n"], answers: [answer("  \n", [], "")] })).toEqual([null]);
  });

  /** @scenario "A whole text in a split call keeps the model's own masked text" */
  it("keeps the model's own masked text for a whole JSON text", () => {
    const json = '{"note":"line\\nMaria"}';
    const answers: PieceAnswer[] = [
      {
        piece: { text: 0, start: 0, end: json.length, whole: true },
        findings: [{ entity_type: "PERSON", start: 14, end: 19, score: 0.9 }],
        anonymized: '{"note":"line\\n<PERSON>"}',
      },
    ];

    expect(clearedTextsOf({ texts: [json], answers })).toEqual([`{"note":"line\\n${PERSON}"}`]);
  });
});

describe("splitEvaluationOf", () => {
  const email = (start: number, score = 1) => ({
    entity_type: "EMAIL_ADDRESS",
    score,
    start,
    end: start + 15,
  });

  describe("when the model finds two entities on the same characters", () => {
    /** @scenario "Two kinds of finding on the same characters are both answered" */
    it("answers both, merges the overlap's repeat of one, and masks the characters once", () => {
      const text = "Reach ana@example.com";
      const person = { entity_type: "PERSON", score: 0.6, start: 6, end: 21 };
      const piece = { text: 0, start: 0, end: text.length, whole: false };
      const anonymized = "Reach <EMAIL_ADDRESS>";

      const answer = splitEvaluationOf({
        text,
        answers: [
          { piece, findings: [email(6), person], anonymized },
          { piece, findings: [email(6)], anonymized },
        ],
      });

      expect(answer).toEqual({ findings: [email(6), person], anonymized });
    });
  });

  describe("when a name one piece found stands in another piece", () => {
    const text = "😀 Ana Silva wrote. Then Ana left.";
    const found = { entity_type: "PERSON", score: 0.6, start: 2, end: 11 };
    const later = (anonymized: string): PieceAnswer => ({
      piece: { text: 0, start: 20, end: text.length, whole: false },
      findings: anonymized.includes("<") ? [{ ...found, start: 5, end: 8 }] : [],
      anonymized,
    });
    const first: PieceAnswer = {
      piece: { text: 0, start: 0, end: 19, whole: false },
      // As the model answers a name of two words: the name, and each word its rule adds.
      findings: [found, { ...found, score: 1, end: 5 }, { ...found, score: 1, start: 6 }],
      anonymized: "😀 <PERSON> wrote.",
    };

    /** @scenario "A name found in one piece of a long check is a finding wherever else it stands" */
    it("answers it as a person with the score the model gives a name its rule adds", () => {
      expect(splitEvaluationOf({ text, answers: [first, later("Then Ana left.")] })).toEqual({
        findings: [
          { ...found, score: 1 },
          { entity_type: "PERSON", score: 1, start: 24, end: 27 },
        ],
        anonymized: "😀 <PERSON> wrote. Then <PERSON> left.",
      });
    });

    /** @scenario "A name found in one piece of a long check is a finding wherever else it stands" */
    it("keeps the finding and the score of a name the other piece found itself", () => {
      expect(splitEvaluationOf({ text, answers: [first, later("Then <PERSON> left.")] })).toEqual({
        findings: [
          { ...found, score: 1 },
          { ...found, start: 24, end: 27 },
        ],
        anonymized: "😀 <PERSON> wrote. Then <PERSON> left.",
      });
    });

    /** @scenario "A name whose place cannot be trusted is not looked for in the rest of a long check" */
    it("looks for no name of a piece whose offsets cannot be trusted", () => {
      const untrusted = { ...first, anonymized: "😀 Ana Silva wrote." };

      const answer = splitEvaluationOf({ text, answers: [untrusted, later("Then Ana left.")] });

      const overPiece = { ...found, start: 0, end: 18 };
      expect(answer).toEqual({
        findings: [overPiece, { ...overPiece, score: 1 }, { ...overPiece, score: 1 }],
        anonymized: undefined,
      });
    });
  });

  describe("when a piece may have been unfolded as JSON before the model looked", () => {
    /** @scenario "A long text whose offsets cannot be trusted has findings and no masked text" */
    it("answers each finding over its whole piece, without a masked text", () => {
      const before = "ana@example.com \u{1F600} ";
      const json = String.raw`{"note":"hi\nbob@example.com eve@example.com"}`;
      const text = before + json;
      const at = { start: Array.from(before).length, end: Array.from(text).length };

      const answer = splitEvaluationOf({
        text,
        answers: [
          {
            piece: { text: 0, start: 0, end: 15, whole: false },
            findings: [email(0)],
            anonymized: "<EMAIL_ADDRESS>",
          },
          {
            piece: { text: 0, start: before.length, end: text.length, whole: false },
            findings: [email(11), email(27, 0.6)],
            anonymized: String.raw`{"note":"hi\n<EMAIL_ADDRESS> <EMAIL_ADDRESS>"}`,
          },
        ],
      });

      expect(answer).toEqual({
        findings: [email(0), { ...email(0), ...at }, { ...email(0, 0.6), ...at }],
        anonymized: undefined,
      });
    });
  });

  describe("when a finding lies outside its piece or does not rebuild the masked piece", () => {
    /** @scenario "A long text whose offsets cannot be trusted has findings and no masked text" */
    it.each([
      ["past the end of the piece", 1_000],
      ["before the start of the piece", -1],
      ["on other characters than the model masked", 3],
    ])("keeps a finding %s, over the whole piece", (_what, start) => {
      const text = "Reach ana@example.com today";

      const answer = splitEvaluationOf({
        text,
        answers: [
          {
            piece: { text: 0, start: 6, end: text.length, whole: false },
            findings: [email(start)],
            anonymized: "<EMAIL_ADDRESS> today",
          },
        ],
      });

      expect(answer).toEqual({
        findings: [{ ...email(0), start: 6, end: text.length }],
        anonymized: undefined,
      });
    });
  });
});

describe("singleEvaluationOf", () => {
  /** @scenario "A short text whose offsets cannot be trusted keeps its findings and the model's masked text" */
  it("answers a JSON text's finding over the whole text, with the model's masked text", () => {
    const text = String.raw`{"note":"hi\nana@example.com"}`;
    const anonymized = String.raw`{"note":"hi\n<EMAIL_ADDRESS>"}`;
    const finding = { entity_type: "EMAIL_ADDRESS", score: 1, start: 11, end: 26 };

    expect(singleEvaluationOf({ text, answer: { findings: [finding], anonymized } })).toEqual({
      findings: [{ ...finding, start: 0, end: text.length }],
      anonymized,
    });
  });

  /** @scenario "A short text whose offsets cannot be trusted keeps its findings and the model's masked text" */
  it("leaves the offsets the model's masked text confirms as they are", () => {
    const text = "\u{1F600} ana@example.com";
    const finding = { entity_type: "EMAIL_ADDRESS", score: 1, start: 2, end: 17 };
    const anonymized = "\u{1F600} <EMAIL_ADDRESS>";

    expect(singleEvaluationOf({ text, answer: { findings: [finding], anonymized } })).toEqual({
      findings: [finding],
      anonymized,
    });
  });
});

describe("first-person pronouns in the model's answer", () => {
  const person = (start: number, end: number) => ({
    entity_type: "PERSON",
    score: 0.85,
    start,
    end,
  });

  /** @scenario "The masked text of an evaluated text leaves out a pronoun finding" */
  it("leaves the pronoun out of an evaluated text's findings and masked text", () => {
    const text = "I am Ivan";

    const evaluated = singleEvaluationOf({
      text,
      answer: { findings: [person(0, 1), person(5, 9)], anonymized: "<PERSON> am <PERSON>" },
    });

    expect(evaluated.findings).toEqual([person(5, 9)]);
    expect(evaluated.anonymized).toBe("I am <PERSON>");
  });

  /** @scenario "A first-person pronoun in escaped JSON stays when the model's mask is kept" */
  it("keeps I'm and redacts the name in JSON with a line break, as the model folds it", () => {
    const text = String.raw`{"content":"I'm sorry, Ivan.\nBye"}`;
    const answer = {
      piece: { text: 0, start: 0, end: text.length, whole: true },
      findings: [person(12, 13), person(23, 27)],
      anonymized: String.raw`{"content":"<PERSON>'m sorry, <PERSON>.\nBye"}`,
    };

    expect(clearWholeText({ text, answer, spared: false })).toEqual({
      text: String.raw`{"content":"I'm sorry, [PERSON].\nBye"}`,
      findings: 1,
    });
    expect(singleEvaluationOf({ text, answer }).anonymized).toBe(
      String.raw`{"content":"I'm sorry, <PERSON>.\nBye"}`,
    );
  });

  /** @scenario "A first-person pronoun in escaped JSON stays when the model's mask is kept" */
  it("keeps I'm in JSON with escaped quotes, which the model does not unfold", () => {
    const text = String.raw`{"content":"\"I'm here\", said Maria Silva."}`;
    const start = text.indexOf("Maria");
    const answer = {
      piece: { text: 0, start: 0, end: text.length, whole: true },
      findings: [person(text.indexOf("I'm"), text.indexOf("I'm") + 1), person(start, start + 11)],
      anonymized: String.raw`{"content":"\"<PERSON>'m here\", said <PERSON>."}`,
    };

    expect(clearWholeText({ text, answer, spared: false })).toEqual({
      text: String.raw`{"content":"\"I'm here\", said [PERSON]."}`,
      findings: 1,
    });
  });

  /** @scenario "A first-person pronoun in escaped JSON stays when the model's mask is kept" */
  it("keeps I'm after an escaped backslash, where the model still unfolds the \\n", () => {
    const text = String.raw`{"content":"I'm in C:\\new, Ivan."}`;
    const ivan = text.indexOf("Ivan");
    const answer = {
      piece: { text: 0, start: 0, end: text.length, whole: true },
      // The model's offsets: the `\n` after the backslash is one character there.
      findings: [person(12, 13), person(ivan - 1, ivan + 3)],
      anonymized: String.raw`{"content":"<PERSON>'m in C:\\new, <PERSON>."}`,
    };

    expect(clearWholeText({ text, answer, spared: false })).toEqual({
      text: String.raw`{"content":"I'm in C:\\new, [PERSON]."}`,
      findings: 1,
    });
  });

  /** @scenario "A first-person pronoun in escaped JSON stays when the model's mask is kept" */
  it("keeps I'm in pretty-printed JSON that also holds an escaped line break", () => {
    const text = `{\n  "content": "I'm here.\\nBye, Ivan"\n}`;
    const unfolded = text.replace("\\n", "\n");
    const ivan = unfolded.indexOf("Ivan");
    const start = unfolded.indexOf("I'm");
    const answer = {
      piece: { text: 0, start: 0, end: text.length, whole: true },
      findings: [person(start, start + 1), person(ivan, ivan + 4)],
      anonymized: `{\n  "content": "<PERSON>'m here.\\nBye, <PERSON>"\n}`,
    };

    expect(clearWholeText({ text, answer, spared: false })).toEqual({
      text: `{\n  "content": "I'm here.\\nBye, [PERSON]"\n}`,
      findings: 1,
    });
  });
});
