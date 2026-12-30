/** Spec: modules/data-privacy/specs/span-pii-redaction.feature */
import { describe, expect, it } from "vitest";

import type { PresidioFinding } from "../pii-analysis.rules.ts";
import { clearPlannedBatch } from "../pii-line-answers.rules.ts";
import { layoutOf } from "../pii-line-layout.rules.ts";
import { planBatch } from "../pii-line-plan.rules.ts";
import {
  type PieceAnswer,
  singleEvaluationOf,
  splitEvaluationOf,
} from "../pii-redaction-split.rules.ts";
import { withWholeSurnames } from "../pii-surname-first.rules.ts";

const personAt = (text: string, name: string): PresidioFinding => {
  const start = text.lastIndexOf(name);
  return { entity_type: "PERSON", start, end: start + name.length, score: 0.85 };
};

/** The texts of the findings added for the given names. */
function addedFor({ text, names }: { text: string; names: readonly string[] }): string[] {
  const findings = names.map((name) => personAt(text, name));
  const all = withWholeSurnames({ text, findings });
  expect(all.slice(0, findings.length)).toEqual(findings);
  return all.slice(findings.length).map(({ start, end }) => text.slice(start, end));
}

describe("withWholeSurnames", () => {
  describe("given a surname of several words before the comma", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it.each([
      ["VAN DER KWAST, Gerben", "Gerben", "VAN DER KWAST, Gerben"],
      ["VAN DER KWAST,    Gerben", "Gerben", "VAN DER KWAST,    Gerben"],
      ["VAN DER KWAST,             Gerben", "Gerben", "VAN DER KWAST,             Gerben"],
      ["VAN DER KWAST,\r\n  Gerben", "Gerben", "VAN DER KWAST,\r\n  Gerben"],
      ["de Kwast,\nGerben", "Gerben", "de Kwast,\nGerben"],
      ["van der Kwast, Gerben belde", "Gerben", "van der Kwast, Gerben"],
      ["Report\nVAN 'T HOFF, Ilse", "Ilse", "VAN 'T HOFF, Ilse"],
      ["ROOM 4\nDELLA TORRE, Fiorella", "Fiorella", "DELLA TORRE, Fiorella"],
      ["PROJECT LEAD: DOS SANTOS, Luzia", "Luzia", "DOS SANTOS, Luzia"],
      ["VAN  DER   KWAST, Gerben", "Gerben", "VAN  DER   KWAST, Gerben"],
      ["VAN\tDER    KWAST, Gerben", "Gerben", "VAN\tDER    KWAST, Gerben"],
      ["Paid to von Ahlefeld, Traudel", "Traudel", "von Ahlefeld, Traudel"],
      ["ROOM          DE KWAST, Gerben", "Gerben", "DE KWAST, Gerben"],
      ["Seen by Dal Pozzo, Ubaldo", "Ubaldo", "Dal Pozzo, Ubaldo"],
      ["Present: GARCÍA LLORENTE, Iker", "Iker", "GARCÍA LLORENTE, Iker"],
      ["1. Le Goff, Apolline", "Apolline", "Le Goff, Apolline"],
      ["- Del Rio, Amancio", "Amancio", "Del Rio, Amancio"],
      ["| de la Peña, Rocío |", "Rocío", "de la Peña, Rocío"],
      ['{"name": "ter Horst, Sietske"}', "Sietske", "ter Horst, Sietske"],
    ])("adds the whole name in %j", (text, name, whole) => {
      expect(addedFor({ text, names: [name] })).toEqual([whole]);
    });
  });

  describe("given a surname with a hyphen or an apostrophe", () => {
    it.each([
      ["see also O'HANLON, Colm", "Colm", "O'HANLON, Colm"],
      ["D’Angelis, Ornella", "Ornella", "D’Angelis, Ornella"],
      ["Smit-Bakker, Wim", "Wim", "Smit-Bakker, Wim"],
      ["AL-KHATIB, Nour", "Nour", "AL-KHATIB, Nour"],
      ["'GARCIA LOPEZ, Ana'", "Ana", "GARCIA LOPEZ, Ana"],
      ["('Garcia Lopez, Ana')", "Ana", "Garcia Lopez, Ana"],
      ["O'HANLON SMIT, Colm", "Colm", "O'HANLON SMIT, Colm"],
      ["'O'HANLON, Colm'", "Colm", "O'HANLON, Colm"],
      ["'t Hoff Smit, Ilse", "Ilse", "'t Hoff Smit, Ilse"],
    ])("adds the whole name in %j", (text, name, whole) => {
      expect(addedFor({ text, names: [name] })).toEqual([whole]);
    });
  });

  describe("given words before the comma that are no such surname", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it.each([
      ["one plain surname", "BAKKER, Wim", "Wim"],
      ["an ordinary word", "Kind regards, Wim", "Wim"],
      ["the end of a line", "Tuin Kwekerij,\nWim", "Wim"],
      ["a list over two lines", "Tyra,\nWim", "Wim"],
      ["a heading", "TERMS AND CONDITIONS, Wim", "Wim"],
      ["a role", "Vice President, Wim Bakker", "Wim Bakker"],
      ["a list of people", "Flemming Vik, Tyra Ekdahl", "Tyra Ekdahl"],
      ["the end of a sentence part", "According to the report, Wim left", "Wim"],
      ["no comma", "VAN DER KWAST Gerben", "Gerben"],
      ["a line break before the comma's line", "VAN DER\n, Gerben", "Gerben"],
    ])("adds nothing after %s", (_, text, name) => {
      expect(addedFor({ text, names: [name] })).toEqual([]);
    });
  });

  it("reaches back when the finding holds part of the surname and the comma", () => {
    const text = "Paid to VAN DER KWAST, Gerben";
    expect(addedFor({ text, names: ["KWAST, Gerben"] })).toEqual(["VAN DER KWAST, Gerben"]);
  });

  it("adds nothing when a finding reaches the start of the surname already", () => {
    const text = "VAN DER KWAST, Gerben";
    expect(addedFor({ text, names: ["VAN DER KWAST", "Gerben"] })).toEqual([]);
    expect(addedFor({ text, names: [text] })).toEqual([]);
  });

  it("adds a person once when it is given twice", () => {
    const text = "VAN DER KWAST, Gerben";
    expect(addedFor({ text, names: ["Gerben", "Gerben"] })).toEqual([text]);
  });

  it("reads an escaped line break as a line break and keeps the places", () => {
    const text = '"Report\\nVAN DER KWAST, Gerben"';
    expect(addedFor({ text, names: ["Gerben"] })).toEqual(["VAN DER KWAST, Gerben"]);
  });

  it("leaves other kinds alone", () => {
    const text = "VAN DER KWAST, Gerben";
    const findings = [{ entity_type: "LOCATION", start: 15, end: 21, score: 0.8 }];
    expect(withWholeSurnames({ text, findings })).toEqual(findings);
  });

  it("stays fast on many findings", () => {
    const line = "VAN DER KWAST, Gerben\n";
    const text = line.repeat(20_000);
    const findings = Array.from({ length: 20_000 }, (_, at) => ({
      entity_type: "PERSON",
      start: at * line.length + 15,
      end: at * line.length + 21,
      score: 0.8,
    }));
    const before = performance.now();
    expect(withWholeSurnames({ text, findings })).toHaveLength(40_000);
    expect(performance.now() - before).toBeLessThan(3000);
  });
});

/** The model's answer for a whole text that holds one name: its finding and its masked text. */
function modelAnswerOf({ text, name }: { text: string; name: string }): Omit<PieceAnswer, "piece"> {
  return { findings: [personAt(text, name)], anonymized: text.replace(name, "<PERSON>") };
}

const textsOf = ({ text, findings }: { text: string; findings: readonly PresidioFinding[] }) =>
  findings.map(({ start, end }) => text.slice(start, end));

describe("a whole surname through the model's answers", () => {
  const text = "Paid to VAN DER KWAST, Gerben in March.";
  const answer = modelAnswerOf({ text, name: "KWAST, Gerben" });

  /** @scenario "A surname written first is masked whole after the model's name rule" */
  it("masks the whole surname when a text is cleared whole", () => {
    const layouts = [layoutOf(text)];
    const plan = planBatch({ texts: [text], layouts, held: [[]], splitting: false });
    const answers = plan.pieces.map((piece) => ({ piece, ...answer }));

    const cleared = clearPlannedBatch({ texts: [text], layouts, plan, answers });

    expect(cleared).toMatchObject({ texts: ["Paid to [PERSON] in March."] });
  });

  /** @scenario "A surname written first is masked whole after the model's name rule" */
  it("answers the whole surname when the text is evaluated in pieces", () => {
    const piece = { text: 0, start: 0, end: text.length, whole: false };

    const evaluated = splitEvaluationOf({ text, answers: [{ piece, ...answer }] });

    expect(textsOf({ text, findings: evaluated.findings })).toEqual(["VAN DER KWAST, Gerben"]);
    expect(evaluated.anonymized).toBe("Paid to <PERSON> in March.");
  });

  /** @scenario "A single evaluated text with a whole surname added gets a masked text that matches its findings" */
  it("answers the whole surname once and masks it when one text is evaluated", () => {
    const evaluated = singleEvaluationOf({ text, answer });

    expect(textsOf({ text, findings: evaluated.findings })).toEqual(["VAN DER KWAST, Gerben"]);
    expect(evaluated.anonymized).toBe("Paid to <PERSON> in March.");
  });

  /** @scenario "A single evaluated text with a whole surname added gets a masked text that matches its findings" */
  it("keeps the model's masked text where nothing is added", () => {
    const plain = "Paid to BAKKER, Wim.";
    const own = modelAnswerOf({ text: plain, name: "BAKKER, Wim" });

    expect(singleEvaluationOf({ text: plain, answer: own }).anonymized).toBe(own.anonymized);
  });
});
