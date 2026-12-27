/** Spec: modules/data-privacy/specs/pii-model-field-scope.feature */
import { describe, expect, it } from "vitest";

import { modelTextOf, modelTextsOf, pieceAnswersOf } from "../pii-field-pack.rules.ts";
import { rebuiltModelMask, type SplitPiece } from "../pii-redaction-split.rules.ts";

const whole = (text: number, value: string): SplitPiece => ({
  text,
  start: 0,
  end: value.length,
  whole: true,
});

describe("modelTextsOf", () => {
  describe("when a batch holds listed values", () => {
    /** @scenario "A span's listed values reach the model as one text in one call" */
    it("packs them into one text, a line per value after its key", () => {
      const texts = ["Jan de Vries", "  Maria Jansen ", "Card payment"];
      const modelTexts = modelTextsOf({
        texts,
        pieces: texts.map((text, index) => whole(index, text)),
        fields: ["counterparty", "user_name", "description"],
      });

      expect(modelTexts).toHaveLength(1);
      expect(modelTextOf({ texts, modelText: modelTexts[0]! })).toBe(
        "counterparty: Jan de Vries\nuser_name: Maria Jansen\ndescription: Card payment",
      );
    });
  });

  describe("when a value is JSON the model would unfold, or has no field", () => {
    /** @scenario "A value the model would read as JSON is not packed" */
    it("sends that value alone and packs the rest", () => {
      const escaped = JSON.stringify({ note: "line one\nline two" });
      const texts = [escaped, "Jan de Vries", "free text"];
      const modelTexts = modelTextsOf({
        texts,
        pieces: texts.map((text, index) => whole(index, text)),
        fields: ["note", "counterparty", undefined],
      });

      expect(modelTexts.map((modelText) => modelTextOf({ texts, modelText }))).toEqual([
        escaped,
        "free text",
        "counterparty: Jan de Vries",
      ]);
    });
  });
});

describe("pieceAnswersOf", () => {
  const texts = ["Ana", "Silva", "rent"];
  const modelTexts = modelTextsOf({
    texts,
    pieces: texts.map((text, index) => whole(index, text)),
    fields: ["first_name", "last_name", "reference"],
  });
  const packed = modelTextOf({ texts, modelText: modelTexts[0]! });

  describe("when one finding runs from one value into the next", () => {
    /** @scenario "A finding across two packed values masks both" */
    it("masks each value over its own part, never the key between them", () => {
      const start = packed.indexOf("Ana");
      const end = packed.indexOf("Silva") + "Silva".length;
      const findings = [{ entity_type: "PERSON", start, end, score: 0.9 }];
      const rebuilt = rebuiltModelMask({ text: packed, findings });
      const anonymized = rebuilt.kind === "rebuilt" ? rebuilt.masked : "";

      const answers = pieceAnswersOf({
        answers: [{ piece: modelTexts[0]!, findings, anonymized }],
      });

      expect(answers).toEqual([
        {
          piece: whole(0, "Ana"),
          findings: [{ entity_type: "PERSON", start: 0, end: 3, score: 0.9 }],
          anonymized: "<PERSON>",
        },
        {
          piece: whole(1, "Silva"),
          findings: [{ entity_type: "PERSON", start: 0, end: 5, score: 0.9 }],
          anonymized: "<PERSON>",
        },
        { piece: whole(2, "rent"), findings: [], anonymized: "rent" },
      ]);
    });
  });

  describe("when the model's offsets do not rebuild its own masked text", () => {
    /** @scenario "A packed answer that does not place goes to the local check" */
    it("refuses the answer", () => {
      const start = packed.indexOf("Ana") + 1;
      const findings = [{ entity_type: "PERSON", start, end: start + 3, score: 0.9 }];
      const anonymized = packed.replace("Ana", "<PERSON>");

      expect(
        pieceAnswersOf({ answers: [{ piece: modelTexts[0]!, findings, anonymized }] }),
      ).toEqual({ unplaceable: "rebuild" });
    });
  });
});
