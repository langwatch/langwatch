/**
 * @vitest-environment node
 * Every redaction batch Presidio analyses is counted and logged at error, one line per level per
 * minute, so an alert can match it (ADR-213).
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { presidioAnswer, setup } from "./pii-redaction-model.split-setup.fixture.ts";

describe("given redaction batches the PII model did not clear", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when Presidio analyses one", () => {
    /** @scenario "A redaction batch Presidio analyses logs an error line and counts the call" */
    it("logs one error line with the event and the level, and counts the batch", async () => {
      const service = setup();
      service.presidio.answerWith(presidioAnswer(1));

      await service.clear(["Call Ana on +31 6 1234 5678"], { effectivePiiLevel: "essential" });

      expect(service.presidioCalls()).toHaveLength(1);
      expect(service.presidioLevels).toEqual(["essential"]);
      expect(service.presidioLines).toEqual([
        {
          fields: expect.objectContaining({
            event: "pii_presidio_called",
            level: "essential",
            batches: 1,
          }),
          message: "PII check ran on Presidio at level essential",
        },
      ]);
    });
  });

  describe("when the model leaves a batch to Presidio", () => {
    /** @scenario "A batch Presidio reads says why the model did not clear it" */
    it.each([
      { level: "custom", reason: "level_not_strict", options: {} },
      { level: "unresolved", reason: "level_unresolved", options: { levelUnresolved: true } },
      { level: "strict", reason: "too_long", options: {}, splitFlag: false, length: 9_000 },
      { level: "strict", reason: "error", options: {}, turn: "fail" },
    ] as const)("tallies $level as $reason", async (row) => {
      const service = setup({
        ...("splitFlag" in row ? { splitFlag: row.splitFlag } : {}),
        ...("turn" in row ? { singleTurnOf: () => row.turn } : {}),
      });
      service.presidio.answerWith(presidioAnswer(1));
      const text = "a".repeat("length" in row ? row.length : 20);

      await service.clear([text], {
        effectivePiiLevel: row.level === "unresolved" ? undefined : row.level,
        ...row.options,
      });

      expect(service.presidioTallied).toEqual([
        expect.objectContaining({ level: row.level, reason: row.reason, texts: [text] }),
      ]);
    });
  });

  describe("when Presidio analyses many batches of one level within a minute", () => {
    /** @scenario "Repeated Presidio calls log one line per level per minute" */
    it("logs one line for the minute, then one carrying the batches it stands for", async () => {
      const service = setup();
      for (let i = 0; i < 4; i++) service.presidio.answerWith(presidioAnswer(1));

      await service.clear(["one"], { effectivePiiLevel: "essential" });
      await service.clear(["two"], { effectivePiiLevel: "essential" });
      await service.clear(["three"], { effectivePiiLevel: "essential" });
      vi.advanceTimersByTime(61_000);
      await service.clear(["four"], { effectivePiiLevel: "essential" });

      expect(service.presidioLevels).toHaveLength(4);
      expect(service.presidioLines.map((line) => line.fields.batches)).toEqual([1, 3]);
    });
  });

  describe("when one value is longer than one analysis pass", () => {
    /** @scenario "A value longer than one analysis pass is scanned in several" */
    it("analyses every part and joins the value back", async () => {
      const service = setup({ splitFlag: false });
      service.presidio.answerWith({
        kind: "detected",
        results: [
          { status: "skipped" },
          { status: "processed", raw_response: { anonymized: "call <PHONE_NUMBER>" } },
        ],
      });
      const first = `${"x".repeat(249_999)} `;

      const cleared = await service.clear([`${first}call +31 6 1234 5678`], {
        effectivePiiLevel: "strict",
      });

      const sent = service.presidioCalls().flatMap((call) => call.texts);
      expect(sent.join("")).toBe(`${first}call +31 6 1234 5678`);
      expect(cleared).toEqual([`${first}call [PHONE_NUMBER]`]);
    });
  });

  describe("when one holds more characters than a Presidio request carries", () => {
    /** @scenario "A large batch reaches Presidio in requests of bounded size" */
    it("sends it in bounded requests and returns every text's result in order", async () => {
      const service = setup({ splitFlag: false });
      const answer = (anonymized: string) => ({
        status: "processed" as const,
        raw_response: { anonymized },
      });
      service.presidio.answerWith({
        kind: "detected",
        results: [answer("first"), answer("second")],
      });
      service.presidio.answerWith({ kind: "detected", results: [answer("third")] });
      const texts = ["a".repeat(100_000), "b".repeat(240_000), "c".repeat(240_000)];

      const cleared = await service.clear(texts, { effectivePiiLevel: "strict" });

      expect(service.presidioCalls().map((call) => call.texts)).toEqual([
        [texts[0], texts[1]],
        [texts[2]],
      ]);
      expect(cleared).toEqual(["first", "second", "third"]);
    });
  });
});
