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

/** A PERSON finding over the first place `needle` stands, as the model answers it. */
function person({ text, needle }: { text: string; needle: string }): PresidioFinding {
  const start = text.indexOf(needle);
  if (start < 0) throw new Error(`"${needle}" is not in the text`);
  return { entity_type: "PERSON", start, end: start + needle.length, score: 0.9 };
}

function namesOf({ text, findings }: { text: string; findings: readonly PresidioFinding[] }) {
  return findings.map(({ start, end }) => text.slice(start, end));
}

/** The model's answer for a whole text: its findings and its own masked text. */
function modelAnswerOf({
  text,
  needles,
}: {
  text: string;
  needles: readonly string[];
}): Omit<PieceAnswer, "piece"> {
  const findings = needles.map((needle) => person({ text, needle }));
  let anonymized = text;
  for (const needle of needles) anonymized = anonymized.replace(needle, "<PERSON>");
  return { findings, anonymized };
}

describe("withWholeSurnames", () => {
  describe("when the model's rule joined only the word next to the comma", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it.each([
      ["Ticket from DE LA CRUZ, Ana about the late refund.", "CRUZ, Ana", "DE LA CRUZ, Ana"],
      ["Ticket from GARCIA LOPEZ, Maria about it.", "LOPEZ, Maria", "GARCIA LOPEZ, Maria"],
      ["Ticket from O'BRIEN, Sean about it.", "BRIEN, Sean", "O'BRIEN, Sean"],
      ["Signed van der BERG, Anna", "BERG, Anna", "van der BERG, Anna"],
      ["Ticket FROM DE LA CRUZ, Ana", "CRUZ, Ana", "DE LA CRUZ, Ana"],
    ])("masks the whole surname in %j", (text, joined, whole) => {
      const findings = withWholeSurnames({ text, findings: [person({ text, needle: joined })] });

      expect(namesOf({ text, findings })).toEqual([whole, joined]);
    });
  });

  describe("when the model found only the name after the comma", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it("masks the surname before the comma with it", () => {
      const text = "OKONKWO, Tobias; DE LA CRUZ, Ana.";
      const found = [person({ text, needle: "Tobias" }), person({ text, needle: "Ana" })];

      const findings = withWholeSurnames({ text, findings: found });

      expect(namesOf({ text, findings })).toEqual(["Tobias", "DE LA CRUZ, Ana", "Ana"]);
    });
  });

  describe("when the word before the comma is one plain word", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it.each([
      ["Ticket from GONZALEZ, Maria", "GONZALEZ, Maria"],
      ["Migrated to the CRM, Maria approved it.", "CRM, Maria"],
      ["Migrated to the CRM, Maria approved it.", "Maria"],
      ["Call IT SUPPORT, Maria", "SUPPORT, Maria"],
      ["Rolled out the ERP, then Maria signed off.", "Maria"],
      ["Customer: Moreau, Lucie", "Moreau, Lucie"],
      ["Can you do Friday, Maria?", "Friday, Maria"],
      ["Migrated to the SAP CRM, Maria approved it.", "CRM, Maria"],
      ["Escalated to HR SUPPORT, Maria confirmed.", "SUPPORT, Maria"],
      ["PLEASE NOTE, Maria will call back.", "NOTE, Maria"],
      ["Call IT SUPPORT, Ana", "SUPPORT, Ana"],
      ["THE END, Maria", "END, Maria"],
      ["Sent to ACME CORP, Maria", "CORP, Maria"],
      ["Moved to E-MAIL, Maria", "MAIL, Maria"],
    ])("leaves %j as the model answered it", (text, needle) => {
      const found = [person({ text, needle })];

      expect(withWholeSurnames({ text, findings: found })).toEqual(found);
    });
  });
});

describe("a whole surname through the model's answers", () => {
  const text = "Ticket from DE LA CRUZ, Ana about the late refund.";
  const answer = modelAnswerOf({ text, needles: ["CRUZ, Ana"] });

  describe("when a text is cleared whole", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it("masks the whole surname", () => {
      const layouts = [layoutOf(text)];
      const plan = planBatch({ texts: [text], layouts, held: [[]], splitting: false });
      const answers = plan.pieces.map((piece) => ({ piece, ...answer }));

      const cleared = clearPlannedBatch({ texts: [text], layouts, plan, answers });

      expect(cleared).toMatchObject({ texts: ["Ticket from [PERSON] about the late refund."] });
    });
  });

  describe("when the text is evaluated in pieces", () => {
    /** @scenario "A surname written first is masked whole after the model's name rule" */
    it("answers the whole surname", () => {
      const piece = { text: 0, start: 0, end: text.length, whole: false };

      const evaluated = splitEvaluationOf({ text, answers: [{ piece, ...answer }] });

      expect(namesOf({ text, findings: evaluated.findings })).toEqual(["DE LA CRUZ, Ana"]);
      expect(evaluated.anonymized).toBe("Ticket from <PERSON> about the late refund.");
    });
  });

  describe("when one uncut text is evaluated", () => {
    /** @scenario "A single evaluated text with a whole surname added gets a masked text that matches its findings" */
    it("answers the whole surname once and masks it", () => {
      const evaluated = singleEvaluationOf({ text, answer });

      expect(namesOf({ text, findings: evaluated.findings })).toEqual(["DE LA CRUZ, Ana"]);
      expect(evaluated.anonymized).toBe("Ticket from <PERSON> about the late refund.");
    });

    /** @scenario "A single evaluated text with a whole surname added gets a masked text that matches its findings" */
    it("keeps the model's masked text where nothing is added", () => {
      const plain = "Ticket from GONZALEZ, Maria.";
      const own = modelAnswerOf({ text: plain, needles: ["GONZALEZ, Maria"] });

      expect(singleEvaluationOf({ text: plain, answer: own }).anonymized).toBe(own.anonymized);
    });
  });
});
