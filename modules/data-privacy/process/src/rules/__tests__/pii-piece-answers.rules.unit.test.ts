/**
 * @vitest-environment node
 * Spec: modules/data-privacy/specs/pii-piece-answer-reuse.feature
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  type PieceAnswerScope,
  pieceAnswerKeyOf,
  pieceAnswerOfStored,
  piiPieceAnswerKey,
  storedPieceAnswerOf,
} from "../pii-piece-answers.rules.ts";

const key = piiPieceAnswerKey("test-key-pepper");
const scope: PieceAnswerScope = {
  projectId: "project-1",
  piiRedactionLevel: "STRICT",
  entities: ["email_address", "person"],
  minThreshold: 0.5,
};
const text = "write to ana@example.com 🙂 or call Ana";
/** The model's answer: offsets in code points, its own masked text. */
const answer = {
  findings: [
    { entity_type: "EMAIL_ADDRESS", start: 9, end: 24, score: 1 },
    { entity_type: "PERSON", start: 35, end: 38, score: 0.85 },
  ],
  anonymized: "write to <EMAIL_ADDRESS> 🙂 or call <PERSON>",
};
const keyOf = (overrides: Partial<PieceAnswerScope> = {}, model = "model-a", of = text) =>
  pieceAnswerKeyOf({ key, model, scope: { ...scope, ...overrides }, text: of });

describe("pieceAnswerKeyOf", () => {
  describe("when anything the answer depends on changes", () => {
    /** @scenario "An answer is reused only under the same project and settings" */
    it("gives another key", () => {
      const keys = [
        keyOf(),
        keyOf({ projectId: "project-2" }),
        keyOf({ entities: ["email_address"] }),
        keyOf({ minThreshold: 0.6 }),
        keyOf({ minThreshold: undefined }),
        keyOf({ piiRedactionLevel: "ESSENTIAL" }),
        keyOf({}, "model-b"),
        keyOf({}, "model-a", `${text} `),
      ];

      expect(new Set(keys).size).toBe(keys.length);
    });

    it("keeps the key when only the order of the entities differs", () => {
      expect(keyOf({ entities: ["person", "email_address"] })).toBe(keyOf());
    });
  });

  describe("when the text is short and guessable", () => {
    /** @scenario "The stored answer holds no text" */
    it("is a keyed hash, not a hash anyone can recompute", () => {
      const short = keyOf({}, "model-a", "Ana");
      const otherKey = pieceAnswerKeyOf({
        key: piiPieceAnswerKey("another-pepper"),
        model: "model-a",
        scope,
        text: "Ana",
      });

      expect(short).toMatch(/^[0-9a-f]{64}$/);
      expect(short).not.toBe(otherKey);
      expect(short).not.toBe(createHash("sha256").update("Ana").digest("hex"));
    });
  });
});

describe("storedPieceAnswerOf", () => {
  describe("when the answer rebuilds from its findings", () => {
    /** @scenario "The stored answer holds no text" */
    it("keeps only entities, offsets and scores, and rebuilds the same answer", () => {
      const stored = storedPieceAnswerOf({ text, answer });
      const value = stored.kind === "kept" ? stored.value : "";

      expect(value).toBe('[["EMAIL_ADDRESS",9,24,1],["PERSON",35,38,0.85]]');
      expect(value).not.toContain("ana@example.com");
      expect(pieceAnswerOfStored({ text, stored: value })).toEqual({ kind: "answer", ...answer });
    });
  });

  describe("when the model's masked text is not its findings masked in place", () => {
    /** @scenario "An answer that cannot be rebuilt exactly is not kept" */
    it.each([
      ["another masked text", { ...answer, anonymized: "write to <EMAIL_ADDRESS> 🙂 or call Ana" }],
      ["no masked text", { ...answer, anonymized: null }],
      ["no list of findings", { findings: undefined, anonymized: text }],
      ["a finding past the end", { ...answer, findings: [{ ...answer.findings[0], end: 99 }] }],
    ])("keeps nothing for %s", (_case, unkept) => {
      expect(storedPieceAnswerOf({ text, answer: unkept })).toEqual({ kind: "unkept" });
    });
  });

  describe("when a kept value does not read or fit the text", () => {
    it.each(["not json", '[["EMAIL_ADDRESS",9,24]]', '[["EMAIL_ADDRESS",9,99,1]]'])(
      "reads no answer from %s",
      (stored) => {
        expect(pieceAnswerOfStored({ text, stored })).toEqual({ kind: "unreadable" });
      },
    );
  });
});
