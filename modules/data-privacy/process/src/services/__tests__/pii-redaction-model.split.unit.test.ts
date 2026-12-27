import { ConcurrencyLimiter } from "@langwatch/limiter";
import { formatPiiMarker } from "@langwatch/redaction";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SplittingPiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import { clearingOfAnswer } from "../../rules/pii-analysis.rules.ts";
import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_TIMEOUT_MS,
} from "../../rules/pii-redaction-model.rules.ts";
import {
  piiRedactionCostNanoUsd,
  piiRedactionSpendRequestId,
} from "../../rules/pii-redaction-spend.rules.ts";
import { PII_REDACTION_MODEL_PIECE_CHARACTERS } from "../../rules/pii-redaction-split.rules.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";
import {
  PROJECT_ID,
  ORGANIZATION_ID,
  KEY,
  PRESIDIO_MASK,
  metrics,
  presidioAnswer,
  planSpanCalls,
  setup,
  piecesOf,
} from "./pii-redaction-model.split-setup.fixture.ts";
import {
  clearSplitSpan,
  type FakeTurn,
  filler,
  plantedText,
} from "./pii-redaction-split.fixture.ts";

afterEach(() => {
  vi.useRealTimers();
});

describe("PiiRedactionModelService, a long batch with splitting on (ADR-207)", () => {
  /** @scenario "With splitting on, a long batch is split across model calls and masked where the model found it" */
  it("masks every finding of a 20,000-character batch without calling Presidio", async () => {
    const { text, expected, planted } = plantedText([
      filler(2_000),
      { pii: "Maria van der Berg", entity: "PERSON" },
      filler(9_000, 100_000),
      { pii: "NL91ABNA0417164300", entity: "IBAN_CODE" },
      filler(9_000, 200_000),
    ]);
    const { clear, presidioCalls, splitModel } = setup({ planted });

    const cleared = await clear([text]);

    expect(cleared).toEqual([expected]);
    expect(presidioCalls()).toHaveLength(0);
    expect(splitModel.calls).toHaveLength(planSpanCalls([text]).length);
    for (const call of splitModel.calls) {
      expect(call.join("").length).toBeLessThanOrEqual(PII_REDACTION_MODEL_PIECE_CHARACTERS);
    }
    const pieces = piecesOf({ text, calls: splitModel.calls }).toSorted(
      (a, b) => a.start - b.start,
    );
    expect(pieces.every((piece) => piece.start >= 0)).toBe(true);
    expect(pieces[0]?.start).toBe(0);
    expect(pieces.at(-1)?.end).toBe(text.trimEnd().length);
    for (const [i, piece] of pieces.slice(1).entries()) {
      expect(piece.start).toBeLessThan(pieces[i]!.end);
    }
  });

  /** @scenario "A name, an address or an IBAN across a cut is masked whole and nothing found is left unmasked" */
  it("leaves no planted value unmasked at the cuts and in the overlaps", async () => {
    const values = [
      { pii: "Maria van der Berg", entity: "PERSON" },
      { pii: "Keizersgracht 123, Amsterdam", entity: "LOCATION" },
      { pii: "NL91ABNA0417164300", entity: "IBAN_CODE" },
      { pii: "Jan de Vries", entity: "PERSON" },
    ];
    // A value every ~100 characters, so every cut falls on or next to one.
    const parts = (count: number, offset: number) =>
      Array.from({ length: count }, (_, i) => [
        filler(71 + (i % 7)),
        values[(i + offset) % 4]!,
      ]).flat();
    const first = plantedText([filler(3_990), values[0]!, ...parts(90, 1), filler(40)]);
    const second = plantedText([filler(7_950), ...parts(30, 1), filler(40)]);
    const planted = [
      ...first.planted,
      ...second.planted,
      { value: "Maria", entity: "PERSON", score: 0.6 },
    ];
    const { clear, presidioCalls, splitModel } = setup({ planted });

    const cleared = await clear([first.text, second.text]);

    expect(cleared).toEqual([first.expected, second.expected]);
    for (const { value } of planted) {
      expect(cleared.join("\n")).not.toContain(value);
    }
    expect(presidioCalls()).toHaveLength(0);
    const cutInsideAName = splitModel.calls
      .flat()
      .filter((piece) =>
        values.some(
          ({ pii }) =>
            pii.includes(" ") &&
            [...pii.matchAll(/ /g)].some((space) => piece.endsWith(pii.slice(0, space.index))),
        ),
      );
    expect(cutInsideAName.length).toBeGreaterThan(0);
  });

  /** @scenario "No length sends a batch to Presidio where splitting is on" */
  it("masks every planted value of a 1,000,000-character batch without calling Presidio", async () => {
    const names = Array.from({ length: 100 }, (_, n) => `Maria${n} Lopez${n}`);
    const { text, expected, planted } = plantedText(
      names.flatMap((pii, n) => [filler(9_980, n * 10_000), { pii, entity: "PERSON" }]),
    );
    const long = text + filler(1_000_000 - text.length);
    // A process's eight slots: on the two of the other tests it would not fit in its 15 minutes.
    const slots = new ConcurrencyLimiter({ maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0 });
    const { clear, presidioCalls, usage, splitModel } = setup({ planted, slots });

    expect(await clear([long])).toEqual([expected + filler(1_000_000 - text.length)]);

    expect(presidioCalls()).toHaveLength(0);
    expect(splitModel.calls.flat().every((piece) => piece.length <= 4_000)).toBe(true);
    expect(usage.map((line) => [line.outcome, line.characters])).toEqual([["ok", 1_000_000]]);
  });

  /** @scenario "A long batch of only whitespace is cleared without a call" */
  it("clears 9,000 spaces as they were, with no call and no spend, however often they come", async () => {
    const { clear, presidioCalls, priced, splitModel, fallbacks, usage } = setup();
    const spaces = " ".repeat(9_000);

    expect(await clear([spaces], { recordKey: "trace:first" })).toEqual([null]);
    expect(await clear([spaces], { recordKey: "trace:second" })).toEqual([null]);

    expect(splitModel.calls).toHaveLength(0);
    expect([presidioCalls(), priced, fallbacks]).toEqual([[], [], []]);
    expect(usage.map((line) => line.outcome)).toEqual(["ok", "ok"]);
  });

  /** @scenario "A long batch of only whitespace is cleared without a call" */
  it("sends no call for 5,000 spaces beside a 9,000-character text, priced on all 14,000", async () => {
    const { clear, priced, splitModel } = setup();
    const spaces = " ".repeat(5_000);
    const text = filler(9_000);

    const cleared = await clear([text, spaces]);

    expect(cleared).toEqual([null, null]);
    expect(splitModel.calls.flat().some((piece) => piece.trim() === "")).toBe(false);
    expect(splitModel.calls.flat().join("").length).toBe(
      planSpanCalls([text])
        .flatMap((call) => call.pieces)
        .reduce((total, piece) => total + piece.end - piece.start, 0),
    );
    expect(planSpanCalls([text, spaces])).toEqual(planSpanCalls([text]));
    expect(priced.map((fact) => fact.characters)).toEqual([14_000]);
  });

  /** @scenario "The whole span passes the size limits before held texts are left out" */
  it("prices a held text beside new whitespace on the whole span, calling no model", async () => {
    const { clear, priced, splitModel } = setup({
      pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
    });
    const held = filler(9_000);
    await clear([held], { recordKey: "trace:first" });
    const sent = splitModel.calls.length;

    const cleared = await clear([held, " ".repeat(9_000)], { recordKey: "trace:second" });

    expect(cleared).toEqual([null, null]);
    expect(splitModel.calls).toHaveLength(sent);
    expect(priced.map((fact) => fact.characters)).toEqual([9_000, 18_000]);
  });

  /** @scenario "The whole span passes the size limits before held texts are left out" */
  it("sends a span of a held 6,000 and a new 3,000 to Presidio with splitting off, priced for nobody", async () => {
    const { clear, presidio, priced, single } = setup({ splitFlag: false });
    const held = filler(6_000);
    await clear([held]);
    presidio.answerWith(presidioAnswer(2));

    const cleared = await clear([held, filler(3_000, 9_000)]);

    expect(cleared).toEqual([PRESIDIO_MASK, PRESIDIO_MASK]);
    expect(single.calls).toHaveLength(1);
    expect(priced.map((fact) => fact.characters)).toEqual([6_000]);
  });

  /** @scenario "The whole span passes the size limits before held texts are left out" */
  it("prices a span whose every text is held on all its characters, calling no model", async () => {
    const { clear, priced, single } = setup({
      pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
    });
    const text = filler(6_000);
    await clear([text], { recordKey: "trace-1:span-1" });

    await clear([text], { recordKey: "trace-1:span-1" });

    expect(single.calls).toHaveLength(1);
    expect(priced).toHaveLength(2);
    expect(priced[1]?.characters).toBe(text.length);
    expect(priced[1]?.requestId).toBe(priced[0]?.requestId);
  });

  /** @scenario "A long text in a split span is sent whole, so it is cleared once and reused" */
  it("sends a 6,000-character system prompt shared by ten 30,000-character spans once, whole", async () => {
    const { text: prompt, planted } = plantedText([
      filler(3_900),
      { pii: "Maria van der Berg", entity: "PERSON" },
      filler(2_082, 50_000),
    ]);
    const { clear, splitModel, priced } = setup({
      planted,
      pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
    });
    const spans = Array.from({ length: 10 }, (_, span) => [
      prompt,
      filler(24_000, 100_000 * (span + 1)),
    ]);

    const cleared = [];
    for (const [index, texts] of spans.entries()) {
      cleared.push(await clear(texts, { recordKey: `trace:${index}` }));
    }

    const promptCalls = splitModel.calls.filter((call) => call.includes(prompt));
    const sent = splitModel.calls.flat().reduce((total, piece) => total + piece.length, 0);
    const alone = await setup({ planted }).clear([prompt]);
    expect(prompt).toHaveLength(6_000);
    expect(promptCalls).toEqual([[prompt]]);
    expect(splitModel.calls.flat().filter((piece) => prompt.includes(piece))).toEqual([prompt]);
    expect(cleared.map((texts) => texts[0])).toEqual(Array.from({ length: 10 }, () => alone[0]));
    expect(alone[0]).toContain(formatPiiMarker("PERSON"));
    expect(priced.map((fact) => fact.characters)).toEqual(Array.from({ length: 10 }, () => 30_000));
    // 258,170 characters sent, against 314,190 when the prompt was cut on every span (ADR-207 v12).
    const newText = spans.flatMap(([, text = ""]) =>
      planSpanCalls([text]).flatMap((call) => call.pieces.map((p) => p.end - p.start)),
    );
    expect(sent).toBe(6_000 + newText.reduce((total, length) => total + length, 0));
    expect(sent).toBe(258_170);
  });

  /** @scenario "A piece the model could reshape sends the whole span to Presidio" */
  it("sends a long escaped-JSON-lines text to Presidio, using no piece's findings", async () => {
    const line = `{"log":"${"step\\n".repeat(600)}","payee":"NL91ABNA0417164300"}`;
    const text = [line, line, line].join("\n");
    const unescaped = text.replaceAll("\\n", " n");
    const { clear, presidio, presidioCalls, splitModel, usage, fallbacks, priced } = setup({
      planted: [{ value: "NL91ABNA0417164300", entity: "IBAN_CODE", score: 0.9 }],
    });
    expect(await clear([unescaped])).toEqual([
      unescaped.replaceAll("NL91ABNA0417164300", formatPiiMarker("IBAN_CODE")),
    ]);
    const splitCalls = splitModel.calls.length;
    presidio.answerWith(presidioAnswer(1));

    const cleared = await clear([text]);

    expect(cleared).toEqual([PRESIDIO_MASK]);
    expect(presidioCalls()).toHaveLength(1);
    expect(splitModel.calls).toHaveLength(splitCalls);
    expect(fallbacks).toEqual(["unplaceable"]);
    expect(usage.at(-1)).toMatchObject({
      outcome: "unplaceable",
      detail: "pre_json",
      durationMs: 0,
      calls: planSpanCalls([text]).length,
    });
    expect(priced).toHaveLength(1); // the unescaped run only
  });

  /** @scenario "A piece whose findings do not rebuild the model's own masked piece sends the whole span to Presidio" */
  it("sends the span to Presidio when a piece's findings do not rebuild its masked text", async () => {
    const { text, expected, planted } = plantedText([
      filler(1_000),
      { pii: "Maria van der Berg", entity: "PERSON" },
      filler(9_000),
    ]);
    const honest = setup({ planted });
    expect(await honest.clear([text])).toEqual([expected]);
    const { clear, presidio, fallbacks, usage, splitModel, priced } = setup({
      planted,
      turns: Array<FakeTurn>(8).fill("lie"),
    });
    presidio.answerWith(presidioAnswer(1));

    expect(await clear([text])).toEqual([PRESIDIO_MASK]);
    expect(splitModel.calls).toHaveLength(planSpanCalls([text]).length);
    expect(fallbacks).toEqual(["unplaceable"]);
    expect(usage).toEqual([
      expect.objectContaining({
        outcome: "unplaceable",
        detail: "rebuild",
        calls: planSpanCalls([text]).length,
        durationMs: expect.any(Number),
      }),
    ]);
    expect(priced).toEqual([]);
  });

  /** @scenario "A model answer that could not be used still counts towards the cap" */
  it("counts what an unusable answer cost LangWatch, and nothing where the call is priced", async () => {
    const { text, planted } = plantedText([
      filler(1_000),
      { pii: "Maria van der Berg", entity: "PERSON" },
      filler(9_000),
    ]);
    const turns = Array<FakeTurn>(8).fill("lie");
    const financed = setup({ planted, turns, freeListed: true });
    const paying = setup({ planted, turns });
    financed.presidio.answerWith(presidioAnswer(1));
    paying.presidio.answerWith(presidioAnswer(1));

    expect(await financed.clear([text])).toEqual([PRESIDIO_MASK]);
    expect(await paying.clear([text])).toEqual([PRESIDIO_MASK]);

    expect(financed.freeCosts).toEqual([expect.any(Number)]);
    expect(financed.freeCosts[0]).toBeGreaterThan(0);
    expect(financed.priced).toEqual([]);
    expect(paying.freeCosts).toEqual([]);
  });

  /** @scenario "A model answer that could not be used still counts towards the cap" */
  it("counts the calls that were answered before another call of the text failed", async () => {
    const turns: FakeTurn[] = ["answer", ...Array<FakeTurn>(12).fill("fail")];
    const slots = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 });
    const financed = setup({ turns, slots, freeListed: true });
    const slotsOfPaying = new ConcurrencyLimiter({ maxConcurrent: 1, maxQueued: 100 });
    const paying = setup({ turns, slots: slotsOfPaying });
    financed.presidio.answerWith(presidioAnswer(1));
    paying.presidio.answerWith(presidioAnswer(1));

    expect(await financed.clear([filler(20_000)])).toEqual([PRESIDIO_MASK]);
    expect(await paying.clear([filler(20_000)])).toEqual([PRESIDIO_MASK]);

    expect(financed.freeCosts).toEqual([expect.any(Number)]);
    expect(financed.freeCosts[0]).toBeGreaterThan(0);
    expect(financed.priced).toEqual([]);
    expect(paying.freeCosts).toEqual([]);
  });

  /** @scenario "A model call answered after its text failed still counts towards the cap" */
  it("counts a call that is answered once its text went to Presidio, unless it is priced", async () => {
    const turns: FakeTurn[] = ["hold", ...Array<FakeTurn>(12).fill("fail")];
    const financed = setup({ turns: [...turns], freeListed: true });
    const paying = setup({ turns: [...turns] });
    for (const each of [financed, paying]) {
      each.presidio.answerWith(presidioAnswer(1));
      expect(await each.clear([filler(20_000)])).toEqual([PRESIDIO_MASK]);
      expect(each.freeCosts).toEqual([]);
      each.splitModel.held[0]?.release();
    }

    await vi.waitFor(() => expect(financed.freeCosts).toEqual([expect.any(Number)]));
    expect(financed.freeCosts[0]).toBeGreaterThan(0);
    expect(financed.priced).toEqual([]);
    expect(paying.freeCosts).toEqual([]);
  });

  /** @scenario "A whole text in a split call keeps the model's own masked text" */
  it("gives a whole JSON text and a whole spared text exactly a single call's masking", async () => {
    const json = '{"note":"line\\nMaria van der Berg","n":NaN}';
    const spared = "gpt-5-mini by Maria van der Berg";
    const planted = [{ value: "Maria van der Berg", entity: "PERSON", score: 0.9 }];
    const alone = setup({ planted, split: false });
    const single = await alone.clear([json, spared], { spareNamesAndPlaces: [false, true] });
    const { clear } = setup({ planted });

    const cleared = await clear([filler(9_000), json, spared], {
      spareNamesAndPlaces: [false, false, true],
    });

    expect(cleared.slice(1)).toEqual(single);
    expect(cleared[1]).toBe(`{"note":"line\\n${formatPiiMarker("PERSON")}","n":NaN}`);
  });

  /** @scenario "A whole text in a split call keeps the model's own masked text" */
  it("keeps the model's own mask on a spared whole text when the answer lists no findings", async () => {
    const channel: SplittingPiiRedactionModelChannel = {
      splits: true,
      detect: async () => ({
        kind: "detected",
        results: [{ status: "processed", raw_response: { anonymized: "<DATE_TIME>" } }],
      }),
    };
    const split = PiiRedactionModelCallsService.create({
      presidio: channel,
      metrics,
      timeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
      method: "pii_redaction_model",
    });
    const singleCallClearing = clearingOfAnswer({
      input: "June 12",
      rawResponse: { anonymized: "<DATE_TIME>" },
      spareNamesAndPlaces: true,
    });
    const answers = await split.answers({
      pieces: [{ text: 0, start: 0, end: 7, whole: true }],
      textOf: () => "June 12",
      piiRedactionLevel: "STRICT",
      signal: new AbortController().signal,
      context: "split",
    });

    expect(
      clearSplitSpan({
        texts: ["June 12"],
        answers,
        spareNamesAndPlaces: [true],
      }),
    ).toMatchObject({
      texts: [singleCallClearing.kind === "redacted" ? singleCallClearing.text : ""],
    });
    expect(singleCallClearing.kind).toBe("redacted");
  });

  /** @scenario "A name found in one piece is masked in every other piece of its text" */
  it("masks a bare first name 12,000 characters after the full name, in that text only", async () => {
    const person = formatPiiMarker("PERSON");
    const before = filler(12_000, 100_000);
    const after = filler(3_000, 200_000);
    const planted = [{ value: "Ana Silva", entity: "PERSON", score: 0.9 }];
    const { clear, presidioCalls, usage } = setup({ planted });

    const cleared = await clear([
      `Ana Silva ${before} "msg\\nAna asked about Silva's refund" Banana ana ${after}`,
      `Ana ${filler(9_000)}`,
    ]);

    expect(cleared).toEqual([
      `${person} ${before} "msg\\n${person} asked about ${person}'s refund" Banana ana ${after}`,
      null,
    ]);
    expect(usage).toEqual([expect.objectContaining({ outcome: "ok", findings: 3 })]);
    expect(presidioCalls()).toHaveLength(0);
  });

  /** @scenario "A split span's usage line counts its calls" */
  it("leaves one usage line with the outcome ok, the findings and the number of calls", async () => {
    const { text, planted } = plantedText([
      filler(1_000),
      { pii: "Maria van der Berg", entity: "PERSON" },
      filler(11_000),
    ]);
    const { clear, splitModel, usage } = setup({ planted });

    await clear([text]);

    expect(usage).toEqual([
      expect.objectContaining({
        organizationId: ORGANIZATION_ID,
        projectId: PROJECT_ID,
        texts: 1,
        characters: text.length,
        findings: 1,
        outcome: "ok",
        calls: splitModel.calls.length,
      }),
    ]);
    expect(splitModel.calls.length).toBeGreaterThan(1);
  });

  /** @scenario "An answered split span is tallied with its calls and as oversized" */
  it("tallies the answered span once with its characters, its calls and as one oversized batch", async () => {
    const { text, planted } = plantedText([
      filler(1_000),
      { pii: "Maria van der Berg", entity: "PERSON" },
      filler(11_000),
    ]);
    const { clear, splitModel, cleared } = setup({ planted });

    await clear([text]);

    expect(cleared).toEqual([
      {
        outcome: "ok",
        sizes: {
          texts: 1,
          characters: text.length,
          calls: splitModel.calls.length,
          heldTexts: 0,
          heldCalls: 0,
          oversizedBatches: 1,
        },
      },
    ]);
  });
});

/** A whitespace-free address of exactly `length` characters that no padding repeats. */
function longToken(length: number): string {
  let token = "addr:";
  for (let k = 0; token.length < length; k++) token += `Kade${k}straat/`;
  return token.slice(0, length);
}

describe("PiiRedactionModelService, a whitespace-free value across a hard cut (ADR-207 v15)", () => {
  const CUT = PII_REDACTION_MODEL_PIECE_CHARACTERS;
  /** Where `inRun` starts its run: under half a piece in, so the first cut is a hard one. */
  const RUN_START = 1_500;

  /** `run` after prose from `RUN_START`, then more prose: no whitespace near the first cut. */
  const inRun = (run: string) => `${filler(RUN_START - 1)} ${run} ${filler(6_000, 50_000)}`;

  /**
   * Where a value of `length` starts so it crosses the first cut: its edges and the cut's
   * neighbours, and a stride between. The rules' tests try every offset; this runs the service.
   */
  function offsetsAcross(length: number): number[] {
    const first = CUT - length - 2;
    const edges = [first, first + 1, first + 2, first + 3, CUT - 2, CUT - 1, CUT, CUT + 1, CUT + 2];
    const stride = Array.from(
      { length: 12 },
      (_, i) => first + Math.round(((i + 1) * length) / 13),
    );
    return [...new Set([...edges, ...stride])].toSorted((a, b) => a - b);
  }

  /** Clears `text` with `value` planted, expecting it masked and no call over a piece. */
  async function expectMasked({ text, value }: { text: string; value: string }) {
    const { clear, presidioCalls, splitModel } = setup({
      planted: [{ value, entity: "LOCATION", score: 0.9 }],
    });

    const [cleared] = await clear([text]);

    expect(cleared).toBe(text.replace(value, formatPiiMarker("LOCATION")));
    expect(presidioCalls()).toHaveLength(0);
    for (const call of splitModel.calls) {
      expect(call.join("").length).toBeLessThanOrEqual(PII_REDACTION_MODEL_PIECE_CHARACTERS);
    }
  }

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it.each([262, 500])(
    "masks a %i-character value in a minified run of a few thousand, across the first cut",
    async (length) => {
      const value = longToken(length);
      for (const at of offsetsAcross(length).filter(
        (at) => at >= RUN_START && at + length <= RUN_START + 3_900,
      )) {
        const before = at - RUN_START;
        const run = `${"x".repeat(before)}${value}${"y".repeat(3_900 - before - length)}`;
        await expectMasked({ text: inRun(run), value });
      }
    },
  );

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it.each([262, 500])("masks a %i-character value in a run longer than a piece", async (length) => {
    const value = longToken(length);
    for (const at of offsetsAcross(length)) {
      await expectMasked({ text: `${"x".repeat(at)}${value}${"y".repeat(12_000 - at)}`, value });
    }
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("masks a 262-character value of emoji and accents across a cut of emoji", async () => {
    // 5 + 28 x 9 + 5 code units: the slice ends after "Okon", on a whole character.
    const value = `Jos\u00e9:${"\u{1F600}Okonkwo".repeat(40)}`.slice(0, 262);
    for (const at of offsetsAcross(value.length)) {
      const before = at - RUN_START;
      const pad = "\u{1F642}".repeat(Math.floor(before / 2)) + "z".repeat(before % 2);
      await expectMasked({ text: inRun(`${pad}${value}${"\u{1F642}".repeat(400)}`), value });
    }
  });

  /** @scenario "A whitespace-free value across a hard cut is masked whole" */
  it("masks a 262-character value in escaped JSON with no spaces across the cut", async () => {
    const value = `\\"where\\":\\"${longToken(262 - 14)}\\"`;
    const record = (k: number) => `\\"field_${k}\\":\\"value_${k}\\",`;
    const padding = Array.from({ length: 300 }, (_, k) => record(k)).join("");
    for (const at of offsetsAcross(value.length)) {
      const head = padding.slice(0, at - RUN_START - 9);
      await expectMasked({
        text: inRun(`{"note":"${head}${value}${padding.slice(0, 1_000)}"}`),
        value,
      });
    }
  });
});

describe("PiiRedactionModelService, where splitting is on (ADR-207 v3)", () => {
  /** @scenario "Splitting is on only where the model is a Lambda function and the organization's split flag is on" */
  it("sends 8,001 characters to Presidio as too_long when the flag is off or the model cannot split", async () => {
    for (const off of [setup({ splitFlag: false }), setup({ split: false })]) {
      off.presidio.answerWith(presidioAnswer(1));
      await expect(off.clear([filler(8_001)])).resolves.toEqual([PRESIDIO_MASK]);
      expect(off.fallbacks).toEqual(["too_long"]);
      expect(off.contexts).toEqual([]);
    }
    const on = setup();
    await on.clear([filler(8_001)]);
    expect(on.contexts.length).toBeGreaterThan(1);
    expect(on.fallbacks).toEqual([]);
  });

  /** @scenario "Splitting is on only where the model is a Lambda function and the organization's split flag is on" */
  it("sends 8,001 characters to Presidio as routing_error, with one warning, when the flag cannot be read", async () => {
    const { clear, presidio, single, splitModel, usage, priced, warnings, fallbacks } = setup({
      splitFlag: "unreadable",
    });
    presidio.answerWith(presidioAnswer(1));

    expect(await clear([filler(8_001)])).toEqual([PRESIDIO_MASK]);
    expect(single.calls).toHaveLength(0);
    expect(splitModel.calls).toHaveLength(0);
    expect(priced).toEqual([]);
    expect(fallbacks).toEqual(["routing_error"]);
    expect(usage.map((line) => line.outcome)).toEqual(["routing_error"]);
    expect(warnings).toEqual(["PII redaction model split flag could not be read; not splitting"]);
  });

  /** @scenario "Splitting is on only where the model is a Lambda function and the organization's split flag is on" */
  it("reads the split flag only for a batch over 8,000 characters", async () => {
    const { clear, flagReads } = setup();

    await clear([filler(8_000)]);
    const afterShort = flagReads();
    await clear([filler(8_001)]);

    expect(afterShort).toBe(0);
    expect(flagReads()).toBe(1);
  });

  /** @scenario "With splitting on, only the 8,000 character limit routes a batch, to one call or to split calls" */
  it("sends 8,000 characters in one call and every longer batch in split calls", async () => {
    const { clear, contexts, fallbacks } = setup();

    await clear([filler(8_000)]);
    const afterShort = [...contexts];
    await clear([filler(8_001)]);
    await clear([filler(4_000), filler(4_001)]);
    await clear([filler(32_001)]);

    expect(afterShort).toEqual(["single"]);
    expect(contexts.slice(1).every((context) => context === "split")).toBe(true);
    expect(contexts.length).toBeGreaterThan(4);
    expect(fallbacks).toEqual([]);
  });

  /** @scenario "Split calls go to the model's one endpoint, each naming its context" */
  it("sends a short batch as one single call and a long one as split calls, on the one channel", async () => {
    const { clear, contexts, single, splitModel } = setup();

    await clear([filler(8_000)]);
    await clear([filler(20_000)]);

    expect(contexts[0]).toBe("single");
    expect(contexts.slice(1).every((context) => context === "split")).toBe(true);
    expect(contexts).toHaveLength(1 + planSpanCalls([filler(20_000)]).length);
    expect(single.calls).toHaveLength(1);
    expect(splitModel.calls).toHaveLength(contexts.length - 1);
  });
});

describe("PiiRedactionModelService, pricing a split span (ADR-201 rev, ADR-207)", () => {
  /** @scenario "A split span is priced once on its characters, never on its overlap" */
  it("records one priced fact on 20,000 characters, our cost summed over every call", async () => {
    vi.useFakeTimers();
    const durations = [1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 8_000];
    const { clear, splitModel, priced } = setup({
      turns: durations.map((slowMs) => ({ slowMs })),
    });

    const clearing = clear([filler(20_000)]);
    await vi.advanceTimersByTimeAsync(40_000);
    await clearing;

    const made = durations.slice(0, splitModel.calls.length);
    expect(priced).toHaveLength(1); // the unescaped run only
    expect(priced[0]).toMatchObject({ characters: 20_000, priceNanoUsd: 20_000 * 500 });
    expect(priced[0]?.costNanoUsd).toBe(
      made.reduce((total, durationMs) => total + piiRedactionCostNanoUsd({ durationMs }), 0),
    );
  });

  /** @scenario "A split span is priced once on its characters, never on its overlap" */
  it("prices every call on its own run time when the wall clock steps back mid-call", async () => {
    vi.useFakeTimers();
    const { clear, priced } = setup({
      turns: [{ slowMs: 3_000 }, { slowMs: 3_000 }, { slowMs: 3_000 }],
    });

    const clearing = clear([filler(9_000)]);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.setSystemTime(Date.now() - 60_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await clearing;

    expect(priced).toHaveLength(1); // the unescaped run only
    expect(priced[0]?.costNanoUsd).toBe(3 * piiRedactionCostNanoUsd({ durationMs: 3_000 }));
  });

  /** @scenario "The same split span redacted twice is one request" */
  it("gives both runs of a retried split span the request id of an unsplit call", async () => {
    const { clear, priced } = setup();
    const texts = [filler(15_000)];

    await clear(texts, { recordKey: "trace-1:span-1" });
    await clear(texts, { recordKey: "trace-1:span-1" });

    const expectedId = piiRedactionSpendRequestId({
      key: KEY,
      projectId: PROJECT_ID,
      recordKey: "trace-1:span-1",
      texts,
    });
    expect(priced.map((fact) => fact.requestId)).toEqual([expectedId, expectedId]);
  });

  /** @scenario "A fallback says which refusal it was and how large its batch was" */
  it("names a split call the model refused in its result on the counter and the usage line", async () => {
    const { clear, presidio, fallbacks, fallbackDetails, usage } = setup({
      turns: Array.from({ length: 12 }, () => "refuse" as const),
    });
    presidio.answerWith(presidioAnswer(1));

    expect(await clear([filler(12_000)])).toEqual([PRESIDIO_MASK]);

    expect(fallbacks).toEqual(["error"]);
    expect(fallbackDetails).toEqual(["result_error"]);
    expect(usage.at(-1)).toMatchObject({ outcome: "error", detail: "result_error" });
  });

  /** @scenario "A split span with a failed call is priced for nobody" */
  it("records nothing when one call fails, and answers with Presidio's clearing", async () => {
    const { clear, presidio, priced, splitModel } = setup({
      turns: ["answer", ...Array.from({ length: 11 }, () => "fail" as const)],
    });
    presidio.answerWith(presidioAnswer(1));

    expect(await clear([filler(12_000)])).toEqual([PRESIDIO_MASK]);

    expect(splitModel.calls.length).toBeGreaterThanOrEqual(4);
    expect(priced).toHaveLength(0);
  });

  /** @scenario "A span over 32,000 characters is split and priced once on its characters" */
  it("records one priced fact for 40,000 characters", async () => {
    const { clear, priced, presidioCalls } = setup();

    await clear([filler(40_000)]);

    expect(priced.map((fact) => [fact.characters, fact.priceNanoUsd])).toEqual([
      [40_000, 20_000_000],
    ]);
    expect(presidioCalls()).toHaveLength(0);
  });
});
