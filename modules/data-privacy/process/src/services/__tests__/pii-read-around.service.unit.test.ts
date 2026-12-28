/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryPiiDailySpendRepository } from "../../repositories/memory/memory.pii-daily-spend.repository.ts";
import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import type { PresidioFinding } from "../../rules/pii-analysis.rules.ts";
import { PII_DAILY_LIMIT_NANO_USD, utcDayOf } from "../../rules/pii-daily-spend.rules.ts";
import { NAME_SLICE } from "../../rules/pii-local-check.rules.ts";
import { piiPieceAnswerKey } from "../../rules/pii-piece-answers.rules.ts";
import { matcherOf, PATTERN_SEARCH_BUDGET_MS } from "../../rules/pii-read-around.rules.ts";
import { piiRedactionCostNanoUsd } from "../../rules/pii-redaction-spend.rules.ts";
import { PiiDailySpendService } from "../pii-daily-spend.service.ts";
import { PiiReadAroundService, type StretchReader } from "../pii-read-around.service.ts";
import { PiiWindowAnswersService } from "../pii-window-answers.service.ts";
import { turnsDuring } from "./turns-during.fixture.ts";

const NOW = Date.parse("2026-12-22T23:30:00Z");
const ORGANIZATION = { organizationId: "org-1", projectId: "project-1" };
const PATTERNS = [{ named: "sign_off" }] as const;
const FILLER = "the train leaves from the last platform and stops at each small town. ".repeat(5);
const LETTER = `The booking of Tillemans is open. ${FILLER}\nKind regards,\nOrla Tillemans`;
const CALL_MS = 100;
const COST = piiRedactionCostNanoUsd({ durationMs: CALL_MS });

/** A model that knows one person. */
function findingsIn(text: string): PresidioFinding[] {
  const start = text.indexOf("Orla Tillemans");
  return start === -1 ? [] : [{ entity_type: "PERSON", start, end: start + 14, score: 0.9 }];
}

function setup({
  read = async ({ texts }) => ({
    kind: "read",
    callDurationsMs: [CALL_MS],
    findings: texts.map(findingsIn),
  }),
  clock,
}: Partial<StretchReader> & { clock?: () => number } = {}) {
  const repository = MemoryPiiDailySpendRepository.create();
  const time = { now: NOW };
  const log = { warn: vi.fn() };
  const spend = PiiDailySpendService.create({ spend: repository, log, now: () => time.now });
  const reader = { read: vi.fn(read) };
  const answers = PiiWindowAnswersService.create({
    repository: MemoryPiiPieceAnswerRepository.create({ now: () => time.now }),
    key: piiPieceAnswerKey("pepper"),
    model: "model-1",
    metrics: { pieceAnswers: () => undefined },
  });
  const service = PiiReadAroundService.create({
    reader,
    answers,
    spend,
    compile: ({ source }) => matcherOf(new RegExp(source, "gu")),
    ...(clock && { clock }),
  });
  const day = { organizationId: "org-1", day: utcDayOf(NOW) };
  /** What is left of the day, found by asking for it. */
  const isFree = (amountNanoUsd: number) =>
    MemoryPiiDailySpendRepository.prototype.reserve.call(repository, {
      ...day,
      amountNanoUsd,
      limitNanoUsd: PII_DAILY_LIMIT_NANO_USD,
    });
  const find = async (texts: readonly string[] = [LETTER], asked: object = ORGANIZATION) => {
    const input = { ...ORGANIZATION, texts, patterns: PATTERNS, ...asked };
    const { billed, ...result } = await service.findPersonalData(input);
    return { ...result, billedCharacters: billed.flat().join("").length };
  };
  return { repository, reader, find, isFree, time, day, log };
}

function maskedWords(text: string, findings: readonly PresidioFinding[] = []): string[] {
  return findings.map(({ start, end }) => text.slice(start, end));
}

describe("PiiReadAroundService", () => {
  /** @scenario "A name found in one stretch is masked everywhere in its text" */
  it("masks the name far from any pattern too", async () => {
    const { find, reader } = setup();
    const { source, findings, sentCharacters, billedCharacters } = await find();

    expect(source).toBe("model");
    expect([sentCharacters, billedCharacters]).toEqual([28, 28]);
    expect(reader.read.mock.calls[0]?.[0].texts).toEqual(["Kind regards,\nOrla Tillemans"]);
    expect(new Set(maskedWords(LETTER, findings[0]))).toEqual(
      new Set(["Tillemans", "Orla Tillemans", "Orla"]),
    );
    expect(findings[0]?.[0]?.start).toBe(LETTER.indexOf("Tillemans"));
  });

  /** @scenario "A name found in one stretch is masked in its text however JSON escaped it" */
  it.each([
    ["away from the stretch", "Zo\\u00eb", "Zoë"],
    ["in the stretch", "Zoë", "Zo\\u00eb"],
  ])("masks the name with a letter escaped %s", async (_, far, near) => {
    const { find, reader } = setup({
      read: async ({ texts }) => ({
        kind: "read",
        callDurationsMs: [CALL_MS],
        findings: texts.map((sent) => {
          const start = sent.indexOf("Zoë Tillemans");
          return start === -1
            ? []
            : [{ entity_type: "PERSON", start, end: start + 13, score: 0.9 }];
        }),
      }),
    });
    const text = `The booking of ${far} is open. ${FILLER}\nKind regards,\n${near} Tillemans`;
    const { source, findings } = await find([text]);

    expect(source).toBe("model");
    expect(reader.read.mock.calls[0]?.[0].texts).toEqual(["Kind regards,\nZoë Tillemans"]);
    expect(maskedWords(text, findings[0])).toEqual(
      expect.arrayContaining([far, `${near} Tillemans`]),
    );
    expect(findings[0]?.[0]?.start).toBe(text.indexOf(far));
  });

  /** @scenario "The same stretch in two texts is asked once" */
  it("asks one stretch for two texts", async () => {
    const { find, reader } = setup();
    const second = `${FILLER}\nKind regards,\nOrla Tillemans`;
    const { findings, sentCharacters, billedCharacters } = await find([LETTER, second]);

    expect(reader.read.mock.calls[0]?.[0].texts).toHaveLength(1);
    expect([sentCharacters, billedCharacters]).toEqual([28, 56]);
    expect(maskedWords(second, findings[1])).toContain("Orla Tillemans");
  });

  it("asks nothing for texts without a match", async () => {
    const { find, reader } = setup();

    expect(await find([FILLER])).toEqual({
      source: "none",
      sentCharacters: 0,
      billedCharacters: 0,
      callDurationsMs: [],
      unanswered: [],
      findings: [[]],
    });
    expect(reader.read).not.toHaveBeenCalled();
  });

  /** @scenario "A name found in one text of a batch is masked in the others" */
  it("masks a name in a text of the batch without a pattern", async () => {
    const { find } = setup();
    const other = `${FILLER} Tillemans called, then Orla did.`;
    const { findings } = await find([LETTER, other]);

    expect(maskedWords(other, findings[1])).toEqual(["Tillemans", "Orla"]);
  });

  /** @scenario "A model, provider or tool name names nobody in the other texts" */
  it("does not pass on a name found only in a tool's name", async () => {
    const { find } = setup();
    const tool = "Kind regards,\nOrla Tillemans";
    const other = "Tillemans called.";
    const isNameExempt = [true, false];
    const asked = { ...ORGANIZATION, isNameExempt };

    expect((await find([tool, other], asked)).findings[1]).toEqual([]);
    const { findings } = await find([tool, other], { ...asked, isNameExempt: [false, false] });
    expect(maskedWords(other, findings[1])).toEqual(["Tillemans"]);
  });

  /** @scenario "Names do not pass from one batch to the next" */
  it("leaves the name in a later batch", async () => {
    const { find } = setup();
    await find();

    expect((await find(["Tillemans called."])).findings).toEqual([[]]);
  });

  /** @scenario "Names masked without the model stay in their own text" */
  it("does not search other texts for likely names", async () => {
    const { find, isFree } = setup();
    await isFree(PII_DAILY_LIMIT_NANO_USD);
    const { findings } = await find([LETTER, "Tillemans called."]);

    expect(maskedWords(LETTER, findings[0])).toContain("Tillemans");
    expect(findings[1]).toEqual([]);
  });

  /** @scenario "A stretch answered in the last day is not sent again" */
  it("answers a stretch again without a call or a reservation", async () => {
    const { find, reader, isFree } = setup();
    const first = await find();
    await isFree(PII_DAILY_LIMIT_NANO_USD - COST);
    const second = await find();

    expect(reader.read).toHaveBeenCalledOnce();
    expect(second).toEqual({ ...first, sentCharacters: 0, callDurationsMs: [] });
    expect(second.billedCharacters).toBe(28);
  });

  /** @scenario "Only the stretches without a kept answer are sent" */
  it("sends only the new stretch", async () => {
    const { find, reader } = setup();
    await find();
    const { findings, sentCharacters } = await find([LETTER, "Kind regards,\nTeam Roof"]);

    expect(reader.read.mock.calls[1]?.[0].texts).toEqual(["Kind regards,\nTeam Roof"]);
    expect(sentCharacters).toBe(23);
    expect(maskedWords(LETTER, findings[0])).toContain("Orla Tillemans");
  });

  /** @scenario "Kept answers still mask when the model may not be asked" */
  it("masks from kept answers over the limit, and bills only those", async () => {
    const { find, reader, isFree } = setup();
    await find();
    await isFree(PII_DAILY_LIMIT_NANO_USD - COST);
    const other = "Kind regards,\nLotte Zorgvliet";
    const { source, findings, billedCharacters, unanswered } = await find([LETTER, other]);

    expect(source).toBe("over_limit");
    expect(unanswered).toEqual([other]);
    expect(reader.read).toHaveBeenCalledOnce();
    expect(billedCharacters).toBe(28);
    expect(maskedWords(LETTER, findings[0])).toContain("Orla Tillemans");
    expect(maskedWords(other, findings[1])).toEqual(["Lotte Zorgvliet"]);
  });

  /** @scenario "Over the day's limit likely names are masked and the model is not asked" */
  it("masks likely names over the limit", async () => {
    const { find, reader, isFree } = setup();
    await isFree(PII_DAILY_LIMIT_NANO_USD);
    const { source, findings, billedCharacters } = await find();

    expect(source).toBe("over_limit");
    expect(billedCharacters).toBe(0);
    expect(reader.read).not.toHaveBeenCalled();
    expect(maskedWords(LETTER, findings[0])).toEqual(["Tillemans", "Orla Tillemans"]);
  });

  /** @scenario "Likely names leave ordinary words alone" */
  it.each([
    ["Kind regards,\nCarolina", "Carolina"],
    ["Kind regards,\nMia", "Mia"],
  ])("masks the first name in %j over the limit, though it is a word too", async (end, name) => {
    const { find, isFree } = setup();
    await isFree(PII_DAILY_LIMIT_NANO_USD);
    const text = `${FILLER}\n${end}`;
    const { findings } = await find([text]);

    expect(maskedWords(text, findings[0])).toEqual([name]);
  });

  /** @scenario "A batch of many texts leaves the event loop its turns" */
  it("gives other work its turns while many stretches are masked locally", async () => {
    const { find, isFree } = setup();
    await isFree(PII_DAILY_LIMIT_NANO_USD);
    const letter = `${FILLER}\nKind regards,\nMia\n`;
    const turnsFor = (texts: readonly string[]) => turnsDuring(() => find(texts));
    await find([letter]);

    expect(await turnsFor([letter])).toBeLessThan(2);
    const many = Math.ceil(NAME_SLICE / letter.length);
    expect(await turnsFor([letter.repeat(many)])).toBeGreaterThan(0);
    expect(await turnsFor(Array.from({ length: many * 3 }, () => letter))).toBeGreaterThan(2);
  });

  /** @scenario "The model is not asked while the day's spend cannot be read" */
  it("masks likely names while the store is down", async () => {
    const { find, reader, repository, log } = setup();
    vi.spyOn(repository, "reserve").mockRejectedValue(new Error("down"));
    const { source, findings } = await find();

    expect(source).toBe("unavailable");
    expect(reader.read).not.toHaveBeenCalled();
    expect(maskedWords(LETTER, findings[0])).toContain("Orla Tillemans");
    expect(log.warn).toHaveBeenCalledOnce();
  });

  /** @scenario "A failed model call masks likely names" */
  /** @scenario "A call that was never made gives its reservation back" */
  it.each<[string, StretchReader["read"], number, boolean]>([
    ["fails", async () => ({ kind: "failed" }), PII_DAILY_LIMIT_NANO_USD - COST, false],
    ["is not made", async () => ({ kind: "failed", unsent: true }), PII_DAILY_LIMIT_NANO_USD, true],
    [
      "answers too few",
      async () => ({ kind: "read", callDurationsMs: [CALL_MS], findings: [] }),
      PII_DAILY_LIMIT_NANO_USD - COST,
      true,
    ],
    [
      "throws",
      async () => Promise.reject(new Error("gone")),
      PII_DAILY_LIMIT_NANO_USD - COST,
      false,
    ],
  ])("masks likely names when the call %s", async (_, read, amount, isLeft) => {
    const { find, isFree } = setup({ read });
    const { source, findings } = await find();

    expect(source).toBe("failed");
    expect(maskedWords(LETTER, findings[0])).toEqual(["Tillemans", "Orla Tillemans"]);
    expect(await isFree(amount)).toBe(isLeft);
  });

  /** @scenario "A call settles at what it cost" */
  it("holds the cost of an answered call", async () => {
    const { find, isFree } = setup();
    await find();

    expect(await isFree(PII_DAILY_LIMIT_NANO_USD - COST + 1)).toBe(false);
    expect(await isFree(PII_DAILY_LIMIT_NANO_USD - COST)).toBe(true);
  });

  /** @scenario "The limit starts again each UTC day" */
  it("reserves again on the next UTC day", async () => {
    const { find, isFree, time } = setup();
    await isFree(PII_DAILY_LIMIT_NANO_USD);
    time.now = Date.parse("2026-12-23T00:00:00Z");

    expect((await find()).source).toBe("model");
  });

  /** @scenario "Text the search did not reach is masked locally" */
  it("masks likely names in text the search did not reach", async () => {
    let time = 0;
    const { find, reader } = setup({ clock: () => (time += PATTERN_SEARCH_BUDGET_MS + 1) });
    const { findings } = await find();

    expect(reader.read).not.toHaveBeenCalled();
    expect(maskedWords(LETTER, findings[0])).toEqual(["Tillemans", "Orla Tillemans"]);
  });

  /** @scenario "An organization the model may not be asked for has likely names masked" */
  it("asks and reserves nothing without an organization, and masks from kept answers", async () => {
    const { find, reader, isFree } = setup();
    const refused = { organizationId: undefined };
    const { source, findings } = await find([LETTER], refused);

    expect(source).toBe("refused");
    expect(maskedWords(LETTER, findings[0])).toEqual(["Tillemans", "Orla Tillemans"]);
    expect(reader.read).not.toHaveBeenCalled();
    expect(await isFree(PII_DAILY_LIMIT_NANO_USD)).toBe(true);
  });

  /** @scenario "An answer that cannot be placed masks likely names and is not kept" */
  it("masks a stretch locally whose answer has no place, and asks it again", async () => {
    const { find, reader } = setup({
      read: async () => ({ kind: "read", callDurationsMs: [CALL_MS], findings: [null] }),
    });
    const { findings, billedCharacters } = await find();
    await find();

    expect(maskedWords(LETTER, findings[0])).toEqual(["Tillemans", "Orla Tillemans"]);
    expect(billedCharacters).toBe(0);
    expect(reader.read).toHaveBeenCalledTimes(2);
  });
});
