import { describe, expect, it } from "vitest";

import { mergeOverlapping, type PresidioFinding } from "../pii-analysis.rules.ts";
import { type PlacedPiece, withNamesAcrossPieces } from "../pii-names-across-pieces.rules.ts";

type Found = readonly [value: string, entity?: string, score?: number];

/** A piece from where `from` starts to where `to` ends, with each value found where it stands. */
function pieceOf({
  text,
  from,
  to,
  found = [],
}: {
  text: string;
  from: string;
  to: string;
  found?: readonly Found[];
}): PlacedPiece {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start) + to.length;
  const findings = found.map(([value, entity = "PERSON", score = 0.9]): PresidioFinding => {
    const at = text.indexOf(value, start);
    return { entity_type: entity, start: at, end: at + value.length, score };
  });
  return { start, end, findings };
}

/** The text with each masked range as `<ENTITY>`, the label the merge gives it. */
function maskedBy({ text, pieces }: { text: string; pieces: readonly PlacedPiece[] }): string {
  let masked = "";
  let cursor = 0;
  for (const range of mergeOverlapping(withNamesAcrossPieces({ text, pieces }))) {
    masked += `${text.slice(cursor, range.start)}<${range.entity_type}>`;
    cursor = range.end;
  }
  return masked + text.slice(cursor);
}

describe("withNamesAcrossPieces", () => {
  describe("when a cut keeps the other half of Last, First from the piece that found the name", () => {
    const text = "from Moreau, Lucie, Duarte today";
    const masked = ({ other }: { other?: Found }) =>
      maskedBy({
        text,
        pieces: [
          pieceOf({ text, from: "from", to: "Moreau,", found: other ? [other] : [] }),
          pieceOf({ text, from: "Lucie", to: "Lucie,", found: [["Lucie"]] }),
          pieceOf({ text, from: "Duarte", to: "today" }),
        ],
      });

    /** @scenario "A name split from its other half by a cut is masked whole" */
    it("masks both halves as one person", () => {
      expect(masked({})).toBe("from <PERSON> today");
    });

    /** @scenario "A name split from its other half by a cut is masked whole" */
    it("leaves a half another finding is on to that finding", () => {
      expect(masked({ other: ["Moreau", "LOCATION"] })).toBe("from <LOCATION>, <PERSON> today");
    });

    /** @scenario "A name split from its other half by a cut is masked whole" */
    it("joins nothing the piece that found the name could read itself", () => {
      const whole = pieceOf({ text, from: "from", to: "today", found: [["Lucie"]] });

      expect(maskedBy({ text, pieces: [whole] })).toBe("from Moreau, <PERSON>, Duarte today");
    });
  });

  describe("when the model joined a name with the word across its comma", () => {
    /** @scenario "A word beside a name is spread only while the model may have found it as a name" */
    it("does not spread a word the same piece left unmasked", () => {
      const text = "Great, Ana wrote. Great news. | Great, said Ana.";
      const pieces = [
        pieceOf({ text, from: "Great", to: "news.", found: [["Great, Ana", "PERSON", 1]] }),
        pieceOf({ text, from: "|", to: "Ana." }),
      ];

      expect(maskedBy({ text, pieces })).toBe(
        "<PERSON> wrote. Great news. | Great, said <PERSON>.",
      );
    });

    /** @scenario "A word beside a name is spread only while the model may have found it as a name" */
    it("spreads both where either may be the name it found", () => {
      const text = "Ana, Bruno wrote. | Then Bruno and Ana left.";
      const pieces = [
        pieceOf({ text, from: "Ana", to: "wrote.", found: [["Ana, Bruno", "PERSON", 1]] }),
        pieceOf({ text, from: "|", to: "left." }),
      ];

      expect(maskedBy({ text, pieces })).toBe("<PERSON> wrote. | Then <PERSON> and <PERSON> left.");
    });

    /** @scenario "A word beside a name is spread only while the model may have found it as a name" */
    it("spreads a word another piece found by itself, whatever this one left unmasked", () => {
      const text = "Grant, Ana wrote. Grant left. | Grant came. | Grant again.";
      const pieces = [
        pieceOf({ text, from: "Grant", to: "left.", found: [["Grant, Ana", "PERSON", 1]] }),
        pieceOf({ text, from: "| Grant came", to: "came.", found: [["Grant"]] }),
        pieceOf({ text, from: "| Grant again", to: "again." }),
      ];

      expect(maskedBy({ text, pieces })).toBe(
        "<PERSON> wrote. <PERSON> left. | <PERSON> came. | <PERSON> again.",
      );
    });

    /** @scenario "A word beside a name is spread only while the model may have found it as a name" */
    it("spreads a name without case that was joined with a cased word", () => {
      const text = "Moreau, 王小明 wrote. | 我是王小明的朋友。";
      const pieces = [
        pieceOf({ text, from: "Moreau", to: "wrote.", found: [["Moreau, 王小明", "PERSON", 1]] }),
        pieceOf({ text, from: "|", to: "。" }),
      ];

      expect(maskedBy({ text, pieces })).toBe("<PERSON> wrote. | 我是<PERSON>的朋友。");
    });
  });

  describe("when a text without spaces is cut inside a name", () => {
    /** @scenario "A cut inside a name without letter case does not spread part of it" */
    it("spreads the whole name and not the part before the cut", () => {
      const text = "王小说了。我是王小明的朋友。王小红和王小明来了。";
      const cut = text.indexOf("明");
      const at = text.indexOf("王小明");
      const part = (start: number): PresidioFinding => ({
        entity_type: "PERSON",
        start,
        end: start + 2,
        score: 1,
      });
      const pieces: PlacedPiece[] = [
        { start: 0, end: cut, findings: [part(0), part(at)] },
        { start: at - 2, end: at + 5, findings: [{ ...part(at), end: at + 3 }] },
        { start: at + 5, end: text.length, findings: [] },
      ];

      expect(maskedBy({ text, pieces })).toBe(
        "<PERSON>说了。我是<PERSON>的朋友。王小红和<PERSON>来了。",
      );
    });
  });

  describe("when a cut falls inside a word of a name with capitals", () => {
    const text = "Mar.x.Maria.y.Mar.z.Maria.";
    const at = text.indexOf("Maria");
    const person = ({ start, end }: { start: number; end: number }): PresidioFinding => ({
      entity_type: "PERSON",
      start,
      end,
      score: 0.9,
    });
    const piecesWith = (found: readonly PresidioFinding[]): PlacedPiece[] => [
      { start: 0, end: at + 3, findings: [...found, person({ start: at, end: at + 3 })] },
      { start: at - 1, end: at + 7, findings: [person({ start: at, end: at + 5 })] },
      { start: at + 7, end: text.length, findings: [] },
    ];

    /** @scenario "A cut inside a word of a name does not spread part of the word" */
    it("spreads the whole word and not the part before the cut", () => {
      expect(maskedBy({ text, pieces: piecesWith([]) })).toBe("Mar.x.<PERSON>.y.Mar.z.<PERSON>.");
    });

    /** @scenario "A cut inside a word of a name does not spread part of the word" */
    it("spreads the part too when the piece also found it elsewhere", () => {
      expect(maskedBy({ text, pieces: piecesWith([person({ start: 0, end: 3 })]) })).toBe(
        "<PERSON>.x.<PERSON>.y.<PERSON>.z.<PERSON>.",
      );
    });
  });

  describe("when a name stands inside another finding of a later piece", () => {
    const text = "Ana Silva wrote. | Mail Ana.Silva@example.com or Ana Street 5 now.";
    const masked = (score: number) =>
      maskedBy({
        text,
        pieces: [
          pieceOf({ text, from: "Ana", to: "wrote.", found: [["Ana Silva"]] }),
          pieceOf({
            text,
            from: "|",
            to: "now.",
            found: [
              ["Ana.Silva@example.com", "EMAIL_ADDRESS", score],
              ["5", "LOCATION"],
            ],
          }),
        ],
      });

    /** @scenario "A name on another finding's characters is labelled as one unsplit call labels it" */
    it("masks both once, labelled by the name the model scores 1", () => {
      expect(masked(0.9)).toBe(
        "<PERSON> wrote. | Mail <PERSON> or <PERSON> Street <LOCATION> now.",
      );
    });

    /** @scenario "A name on another finding's characters is labelled as one unsplit call labels it" */
    it("gives equal scores the label of the range that ends first, as the model does", () => {
      expect(masked(1)).toContain("Mail <PERSON> or");
    });
  });
});
