/**
 * @vitest-environment node
 * A long evaluator text on the PII model: cut into pieces, merged, billed whole, refused over the
 * limit.
 * Spec: modules/evaluation/specs/pii-evaluator-on-model.feature
 */
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";

/** 40 characters, holding one email address. */
const TEXT = "Reach me at ana@example.com any weekday.";

const CHECK = {
  projectId: "project-1",
  text: TEXT,
  entities: ["email_address", "phone_number"],
  minThreshold: 0.5,
} as const;

describe("given an evaluator text checked on the PII model", () => {
  describe("when the text reaches 1,000,000 characters", () => {
    /** @scenario "A text over 1,000,000 characters is refused as too long" */
    it("refuses one character more, calls nothing and records nothing", async () => {
      const org = await dataPrivacyOverMemory();

      await expect(
        org.app.evaluatePiiOnModel({ ...CHECK, text: "x".repeat(1_000_001) }),
      ).rejects.toMatchObject({ code: "pii_text_too_long", httpStatus: 413 });
      expect(org.modelCalls()).toEqual([]);
      expect(org.presidioCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A text of exactly 1,000,000 characters is checked" */
    it("checks exactly 1,000,000 characters and bills them all", async () => {
      const org = await dataPrivacyOverMemory();
      const text = "word ".repeat(200_000);
      expect(text).toHaveLength(1_000_000);

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      expect(answer.kind).toBe("answered");
      expect((await org.priced())[0]).toMatchObject({ characters: 1_000_000 });
    });
  });

  describe("when the text is over 8,000 characters", () => {
    /** @scenario "A long evaluator text is split into pieces and their findings are merged" */
    it("sends it in pieces and merges every piece's findings in the text's offsets", async () => {
      const org = await dataPrivacyOverMemory();
      const filler = (words: number) => "lorem ipsum ".repeat(words);
      const text = [
        "ana@example.com ",
        filler(520),
        "bob@example.com ",
        filler(500),
        "eve@example.com",
      ].join("");
      expect(text.length).toBeGreaterThan(12_000);

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      const pieces = org.modelCalls().flatMap((call) => call.texts);
      expect(pieces.length).toBeGreaterThan(2);
      expect(pieces.every((piece) => piece.length <= 4_000)).toBe(true);
      expect(answer).toMatchObject({ kind: "answered" });
      if (answer.kind !== "answered") return;
      expect(answer.findings.map((finding) => text.slice(finding.start, finding.end))).toEqual([
        "ana@example.com",
        "bob@example.com",
        "eve@example.com",
      ]);
      expect(answer.anonymized?.match(/<EMAIL_ADDRESS>/g)).toHaveLength(3);
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ characters: text.length, priceNanoUsd: text.length * 500 });
    });

    /** @scenario "A long text is checked in as many pieces as it needs" */
    it("checks a 100,000-character text in pieces and bills every character", async () => {
      const org = await dataPrivacyOverMemory();
      const text = `${"lorem ipsum ".repeat(8_400)}zed@example.com`;
      expect(text.length).toBeGreaterThan(100_000);

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      const pieces = org.modelCalls().flatMap((call) => call.texts);
      expect(pieces.length).toBeGreaterThan(25);
      expect(pieces.every((piece) => piece.length <= 4_000)).toBe(true);
      expect(answer).toMatchObject({ kind: "answered" });
      if (answer.kind !== "answered") return;
      expect(answer.findings.map((finding) => text.slice(finding.start, finding.end))).toEqual([
        "zed@example.com",
      ]);
      const facts = await org.priced();
      expect(facts).toHaveLength(1);
      expect(facts[0]).toMatchObject({ characters: text.length, priceNanoUsd: text.length * 500 });
      expect(org.presidioCalls()).toEqual([]);
    });

    /** @scenario "A long text's findings count code points, as a short text's do" */
    it("counts findings in code points and masks the right characters after an emoji", async () => {
      const org = await dataPrivacyOverMemory();
      const before = `\u{1F600} ${"lorem ipsum ".repeat(800)}`;
      const text = `${before}ana@example.com and more`;

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      const start = Array.from(before).length;
      expect(answer).toEqual({
        kind: "answered",
        findings: [{ entity_type: "EMAIL_ADDRESS", score: 1, start, end: start + 15 }],
        anonymized: `${before}<EMAIL_ADDRESS> and more`,
      });
    });

    /** @scenario "An empty text or one of only whitespace passes without a call" */
    it.each([
      ["an empty text", ""],
      ["a short text of only whitespace", " \n\t"],
      ["a long text of only whitespace", " ".repeat(9_000)],
      ["a text of only whitespace over the length limit", " ".repeat(1_000_001)],
    ])("answers %s with no finding, no call and no spend", async (_what, text) => {
      const org = await dataPrivacyOverMemory();

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      expect(answer).toEqual({ kind: "answered", findings: [], anonymized: text });
      expect(org.modelCalls()).toEqual([]);
      expect(await org.priced()).toEqual([]);
    });

    /** @scenario "A long text on a model endpoint that takes one request at a time is still checked" */
    it("sends the pieces one after another to an endpoint that cannot split", async () => {
      const org = await dataPrivacyOverMemory({ splits: false });
      const text = `${"lorem ipsum ".repeat(1_000)}zed@example.com`;

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      expect(answer).toMatchObject({
        kind: "answered",
        findings: [{ entity_type: "EMAIL_ADDRESS" }],
      });
      expect(org.modelCalls().length).toBeGreaterThan(1);
      expect(org.mostCallsAtOnce()).toBe(1);
      expect(await org.priced()).toHaveLength(1);
    });

    /** @scenario "A piece answered without a list of findings fails the whole check" */
    it("fails the check when a piece comes back without a list of findings, retry included", async () => {
      const org = await dataPrivacyOverMemory({ unlistedText: "zed@example.com" });
      const text = `ana@example.com ${"lorem ipsum ".repeat(1_000)}zed@example.com`;

      const answer = await org.app.evaluatePiiOnModel({ ...CHECK, text });

      expect(answer).toEqual({ kind: "failed", reason: "error" });
      const pieces = org.modelCalls().flatMap((call) => call.texts);
      expect(pieces.filter((piece) => piece.includes("zed@example.com"))).toHaveLength(2);
      expect(pieces.filter((piece) => piece.includes("ana@example.com"))).toHaveLength(1);
      expect(await org.priced()).toEqual([]);
    });
  });
});
