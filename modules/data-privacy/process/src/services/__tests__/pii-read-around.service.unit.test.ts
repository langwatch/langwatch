/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it, vi } from "vitest";

import { MemoryPiiDailySpendRepository } from "../../repositories/memory/memory.pii-daily-spend.repository.ts";
import type { PresidioFinding } from "../../rules/pii-analysis.rules.ts";
import { PII_DAILY_LIMIT_NANO_USD, utcDayOf } from "../../rules/pii-daily-spend.rules.ts";
import { matcherOf, PATTERN_SEARCH_BUDGET_MS } from "../../rules/pii-read-around.rules.ts";
import { PiiDailySpendService } from "../pii-daily-spend.service.ts";
import { PiiReadAroundService, type StretchReader } from "../pii-read-around.service.ts";

const NOW = Date.parse("2026-12-22T23:30:00Z");
const ORGANIZATION = { organizationId: "org-1", projectId: "project-1" };
const PATTERNS = [{ named: "sign_off" }] as const;
const FILLER = "the policy covers damage to the roof and the walls of the house. ".repeat(5);
const LETTER = `The file of Oldenkamp is open. ${FILLER}\nKind regards,\nMira Oldenkamp`;
const COST = 40_000;

/** A model that knows one person. */
function findingsIn(text: string): PresidioFinding[] {
  const start = text.indexOf("Mira Oldenkamp");
  return start === -1 ? [] : [{ entity_type: "PERSON", start, end: start + 14, score: 0.9 }];
}

function setup({
  read = async ({ texts }) => ({
    kind: "read",
    costNanoUsd: COST,
    findings: texts.map(findingsIn),
  }),
  unheldOf = async ({ texts }) => texts,
  clock,
}: Partial<StretchReader> & { clock?: () => number } = {}) {
  const repository = MemoryPiiDailySpendRepository.create();
  const time = { now: NOW };
  const log = { warn: vi.fn() };
  const spend = PiiDailySpendService.create({ spend: repository, log, now: () => time.now });
  const reader = { read: vi.fn(read), unheldOf: vi.fn(unheldOf) };
  const service = PiiReadAroundService.create({
    reader,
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
  const find = (texts: readonly string[] = [LETTER]) =>
    service.findPersonalData({ ...ORGANIZATION, texts, patterns: PATTERNS });
  return { repository, service, reader, find, isFree, time, day, log };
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
    expect(reader.read.mock.calls[0]?.[0].texts).toEqual(["Kind regards,\nMira Oldenkamp"]);
    expect(new Set(maskedWords(LETTER, findings[0]))).toEqual(
      new Set(["Oldenkamp", "Mira Oldenkamp", "Mira"]),
    );
    expect(findings[0]?.[0]?.start).toBe(LETTER.indexOf("Oldenkamp"));
  });

  /** @scenario "The same stretch in two texts is asked once" */
  it("asks one stretch for two texts", async () => {
    const { find, reader } = setup();
    const second = `${FILLER}\nKind regards,\nMira Oldenkamp`;
    const { findings, sentCharacters, billedCharacters } = await find([LETTER, second]);

    expect(reader.read.mock.calls[0]?.[0].texts).toHaveLength(1);
    expect([sentCharacters, billedCharacters]).toEqual([28, 56]);
    expect(maskedWords(second, findings[1])).toContain("Mira Oldenkamp");
  });

  it("asks nothing for texts without a match", async () => {
    const { find, reader } = setup();

    expect(await find([FILLER])).toEqual({
      source: "none",
      sentCharacters: 0,
      billedCharacters: 0,
      findings: [[]],
    });
    expect(reader.read).not.toHaveBeenCalled();
  });

  /** @scenario "Stretches with a kept answer reserve nothing" */
  it("reserves nothing for kept answers", async () => {
    const { find, isFree } = setup({
      unheldOf: async () => [],
      read: async ({ texts }) => ({
        kind: "read",
        costNanoUsd: 0,
        findings: texts.map(findingsIn),
      }),
    });
    const { source, findings } = await find();

    expect(source).toBe("model");
    expect(maskedWords(LETTER, findings[0])).toContain("Mira Oldenkamp");
    expect(await isFree(PII_DAILY_LIMIT_NANO_USD)).toBe(true);
  });

  /** @scenario "Over the day's limit likely names are masked and the model is not asked" */
  it("masks likely names over the limit", async () => {
    const { find, reader, isFree } = setup();
    await isFree(PII_DAILY_LIMIT_NANO_USD);
    const { source, findings, billedCharacters } = await find();

    expect(source).toBe("over_limit");
    expect(billedCharacters).toBe(0);
    expect(reader.read).not.toHaveBeenCalled();
    expect(maskedWords(LETTER, findings[0])).toEqual(["Oldenkamp", "Mira", "Oldenkamp"]);
  });

  /** @scenario "The model is not asked while the day's spend cannot be read" */
  it("masks likely names while the store is down", async () => {
    const { find, reader, repository, log } = setup();
    vi.spyOn(repository, "reserve").mockRejectedValue(new Error("down"));
    const { source, findings } = await find();

    expect(source).toBe("unavailable");
    expect(reader.read).not.toHaveBeenCalled();
    expect(maskedWords(LETTER, findings[0])).toContain("Mira");
    expect(log.warn).toHaveBeenCalledOnce();
  });

  /** @scenario "A failed model call masks likely names" */
  it.each<[string, StretchReader["read"], boolean]>([
    ["fails", async () => ({ kind: "failed", costNanoUsd: COST }), true],
    ["answers too few", async () => ({ kind: "read", costNanoUsd: COST, findings: [] }), true],
    ["throws", async () => Promise.reject(new Error("gone")), false],
  ])("masks likely names when the call %s", async (_, read, isSettled) => {
    const { find, isFree } = setup({ read });
    const { source, findings } = await find();

    expect(source).toBe("failed");
    expect(maskedWords(LETTER, findings[0])).toEqual(["Oldenkamp", "Mira", "Oldenkamp"]);
    expect(await isFree(PII_DAILY_LIMIT_NANO_USD - COST)).toBe(isSettled);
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
    expect(maskedWords(LETTER, findings[0])).toEqual(["Oldenkamp", "Mira", "Oldenkamp"]);
  });

  /** @scenario "Compare mode answers with counts only" */
  it("counts what both and each mask", async () => {
    const { service } = setup();
    const signed = LETTER.indexOf("Mira Oldenkamp");
    const compared = await service.compare({
      ...ORGANIZATION,
      texts: [LETTER],
      patterns: PATTERNS,
      current: [
        [
          { start: signed, end: signed + 4 },
          { start: 40, end: 46 },
        ],
      ],
    });

    expect(compared).toEqual({
      both: 1,
      onlyCurrent: 1,
      onlyPatterns: 1,
      source: "model",
      sentCharacters: 28,
    });
  });
});
