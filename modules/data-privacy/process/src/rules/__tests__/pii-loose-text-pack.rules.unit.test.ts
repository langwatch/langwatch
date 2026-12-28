/** Spec: modules/data-privacy/specs/pii-loose-text-pack.feature */
import { describe, expect, it } from "vitest";

import { modelTextOf, modelTextsOf, pieceAnswersOf } from "../pii-field-pack.rules.ts";
import { rebuiltModelMask, type SplitPiece } from "../pii-redaction-split.rules.ts";

const whole = (text: number, value: string): SplitPiece => ({
  text,
  start: 0,
  end: value.length,
  whole: true,
});

function sentTextsOf({
  texts,
  fields,
}: {
  texts: string[];
  fields?: (string | undefined)[];
}): string[] {
  const pieces = texts.map((text, index) => whole(index, text));
  return modelTextsOf({ texts, pieces, fields }).map((modelText) =>
    modelTextOf({ texts, modelText }),
  );
}

/** What the model finds in a packed text: `source` names the rule, as its answer does. */
type Found = Readonly<{ value: string; at?: number; source: string }>;

/** Each text as it is masked from the one packed answer holding `found`. */
function maskedFrom({ texts, found }: { texts: string[]; found: Found[] }) {
  const pieces = texts.map((text, index) => whole(index, text));
  const [packed] = modelTextsOf({ texts, pieces });
  if (packed?.kind !== "packed") throw new Error("the texts were not packed");
  const findings = found.map(({ value, at = 0, source }) => {
    const start = packed.text.indexOf(value, at);
    return {
      entity_type: "PERSON",
      start,
      end: start + value.length,
      score: 1,
      recognition_metadata: { source },
    };
  });
  const rebuilt = rebuiltModelMask({ text: packed.text, findings });
  const anonymized = rebuilt.kind === "rebuilt" ? rebuilt.masked : "";
  const answers = pieceAnswersOf({ answers: [{ piece: packed, findings, anonymized }] });
  if (!Array.isArray(answers)) throw new Error(answers.unplaceable);
  return answers.map((answer) => answer.anonymized);
}

describe("modelTextsOf", () => {
  describe("when a batch holds short texts with no field", () => {
    /** @scenario "Short texts with no field rule reach the model as one text" */
    it("packs them into one text, each on lines of its own", () => {
      expect(
        sentTextsOf({ texts: ["Hi Maria", " order\nshipped ", '{"city":"Utrecht"}'] }),
      ).toEqual(['Hi Maria\n---\norder\nshipped\n---\n{"city":"Utrecht"}']);
    });

    it("starts another text before one would pass 1,000 characters", () => {
      const texts = ["a".repeat(600), "b".repeat(500), "c".repeat(200), "d".repeat(1_001)];

      expect(sentTextsOf({ texts }).map((text) => text.length)).toEqual([1_001, 805, 500]);
    });
  });

  describe("when a text has none to share with", () => {
    /** @scenario "A text alone in its call is sent as it was" */
    it("sends it untouched", () => {
      expect(sentTextsOf({ texts: [" Hi Maria "] })).toEqual([" Hi Maria "]);
    });
  });

  describe("when listed values and unlisted texts share a batch", () => {
    /** @scenario "Listed values and unlisted texts are never packed together" */
    it("packs each kind on its own", () => {
      const texts = ["Maria", "free text", "Utrecht", "more text"];
      const fields = ["user_name", undefined, "city", undefined];

      expect(sentTextsOf({ texts, fields })).toEqual([
        "user_name: Maria\ncity: Utrecht",
        "free text\n---\nmore text",
      ]);
    });
  });

  describe("when a text is JSON the model would unfold", () => {
    /** @scenario "A JSON text the model would unfold is sent by itself" */
    it("sends it alone and packs the plain ones", () => {
      const escaped = JSON.stringify({ note: "line one\nline two" });

      expect(sentTextsOf({ texts: ["Hi Maria", escaped, "thanks"] })).toEqual([
        escaped,
        "Hi Maria\n---\nthanks",
      ]);
    });
  });
});

describe("pieceAnswersOf", () => {
  describe("when the model repeats a name of one text in an unrelated one", () => {
    /** @scenario "A name found in one text does not mask the same word in an unrelated one" */
    it("masks the name in its own text only", () => {
      const texts = ["Grace Hopper ordered a sofa", "Is there a Grace period?"];

      expect(
        maskedFrom({
          texts,
          found: [
            { value: "Grace Hopper", source: "model" },
            { value: "Grace", source: "name_rule" },
            { value: "Grace", at: texts[0]!.length, source: "name_rule" },
          ],
        }),
      ).toEqual(["<PERSON> ordered a sofa", "Is there a Grace period?"]);
    });

    it("keeps a name the model found in the second text itself", () => {
      const texts = ["Grace Hopper ordered a sofa", "Grace asked again, Grace waits"];
      const second = texts[0]!.length;

      expect(
        maskedFrom({
          texts,
          found: [
            { value: "Grace Hopper", source: "model" },
            { value: "Grace", at: second, source: "model" },
            { value: "Grace", at: second + 8, source: "name_rule" },
          ],
        })[1],
      ).toBe("<PERSON> asked again, <PERSON> waits");
    });
  });

  describe("when a text repeats its own name", () => {
    /** @scenario "A repeated name stays masked everywhere in its own text" */
    it("masks both places", () => {
      const texts = ["Grace Hopper called. Grace waits", "thanks"];

      expect(
        maskedFrom({
          texts,
          found: [
            { value: "Grace Hopper", source: "model" },
            { value: "Grace", at: 10, source: "name_rule" },
          ],
        })[0],
      ).toBe("<PERSON> called. <PERSON> waits");
    });

    it("masks both places of a name written without letter case", () => {
      const texts = [
        "\u738b\u5c0f\u660e\u6765\u4e86\uff0c\u738b\u5c0f\u660e\u8d70\u4e86",
        "thanks",
      ];
      const name = "\u738b\u5c0f\u660e";

      expect(
        maskedFrom({
          texts,
          found: [
            { value: name, source: "model" },
            { value: name, at: 3, source: "name_rule" },
          ],
        })[0],
      ).toBe("<PERSON>\u6765\u4e86\uff0c<PERSON>\u8d70\u4e86");
    });
  });

  describe("when the name rule puts a surname and its comma in front of a found name", () => {
    /** @scenario "A surname before a comma keeps its mask in a packed text" */
    it("keeps the mask, also when the same name is found in another text", () => {
      expect(
        maskedFrom({
          texts: ["Lucie Moreau called", "Moreau, Lucie"],
          found: [
            { value: "Lucie Moreau", source: "model" },
            { value: "Moreau, Lucie", source: "name_rule" },
          ],
        }),
      ).toEqual(["<PERSON> called", "<PERSON>"]);
    });

    it("masks the found name's later repeat too, though only the name rule answers", () => {
      const text = "Patient: Moreau, Lucie. Lucie called back";

      expect(
        maskedFrom({
          texts: [text, "thanks"],
          found: [
            { value: "Moreau, Lucie", source: "name_rule" },
            { value: "Lucie", at: 24, source: "name_rule" },
          ],
        }),
      ).toEqual(["Patient: <PERSON>. <PERSON> called back", "thanks"]);
    });
  });

  describe("when a repeated name is a joined word", () => {
    /** @scenario "A joined surname keeps its mask in a packed text" */
    it.each(["Tarn-Veldt", "O'Veldt"])("keeps %s whole, though another text names it", (name) => {
      const texts = [`Ilse ${name} called`, `${name} waits`];

      expect(
        maskedFrom({
          texts,
          found: [
            { value: `Ilse ${name}`, source: "model" },
            { value: name, at: texts[0]!.length, source: "name_rule" },
          ],
        }),
      ).toEqual(["<PERSON> called", "<PERSON> waits"]);
    });

    it.each(["Tarn-Veldt", "Veldt-Tarn", "Tarn\u2019Veldt"])(
      "keeps the mask of one half of %s",
      (joined) => {
        const texts = ["Ilse Tarn called", `${joined} waits`];
        const second = texts[0]!.length;

        expect(
          maskedFrom({
            texts,
            found: [
              { value: "Ilse Tarn", source: "model" },
              { value: "Tarn", at: second, source: "name_rule" },
              { value: "Veldt", at: second, source: "model" },
            ],
          })[1],
        ).toBe(`${joined.replace(/\p{L}+/gu, "<PERSON>")} waits`);
      },
    );
  });

  describe("when a repeated name is written without letter case", () => {
    /** @scenario "A name written without letter case keeps its mask in a packed text" */
    it("keeps the mask, which may stand in place of a shorter name found there", () => {
      const name = "\u738b\u5c0f\u660e";

      expect(
        maskedFrom({
          texts: [`${name}\u6765\u4e86`, `${name}\u8d70\u4e86`],
          found: [
            { value: name, source: "model" },
            { value: name, at: 5, source: "name_rule" },
          ],
        }),
      ).toEqual(["<PERSON>\u6765\u4e86", "<PERSON>\u8d70\u4e86"]);
    });
  });

  describe("when a name stands after an escaped line break", () => {
    it("masks its repeats in the same text", () => {
      const text = String.raw`from:\nGrace asked, then Grace left`;

      expect(
        maskedFrom({
          texts: [text, "thanks"],
          found: [
            { value: String.raw`\nGrace`, source: "model" },
            { value: "Grace", at: 12, source: "name_rule" },
          ],
        })[0],
      ).toBe("from:<PERSON> asked, then <PERSON> left");
    });
  });

  describe("when a repeated name was found in no text by another rule", () => {
    it("keeps its mask", () => {
      expect(
        maskedFrom({
          texts: ["Grace waits", "thanks"],
          found: [{ value: "Grace", source: "name_rule" }],
        })[0],
      ).toBe("<PERSON> waits");
    });
  });

  describe("when a finding of the model runs from one text into the next", () => {
    /** @scenario "A finding of the model across two packed texts masks both" */
    it("masks each over its own part", () => {
      expect(
        maskedFrom({
          texts: ["ask Maria", "Jansen today"],
          found: [{ value: "Maria\n---\nJansen", source: "model" }],
        }),
      ).toEqual(["ask <PERSON>", "<PERSON> today"]);
    });
  });

  describe("when the answer does not name the rules it used", () => {
    it("keeps every finding", () => {
      const texts = ["Grace Hopper", "Grace period"];
      const pieces = texts.map((text, index) => whole(index, text));
      const [packed] = modelTextsOf({ texts, pieces });
      const findings = [
        { entity_type: "PERSON", start: 0, end: 12, score: 1 },
        { entity_type: "PERSON", start: 17, end: 22, score: 1 },
      ];
      const answers = pieceAnswersOf({
        answers: [{ piece: packed!, findings, anonymized: "<PERSON>\n---\n<PERSON> period" }],
      });

      expect(answers).toMatchObject([
        { anonymized: "<PERSON>" },
        { anonymized: "<PERSON> period" },
      ]);
    });
  });
});
