/**
 * PII detection as the editor reads and writes it: the draft, the saved evaluator and what stops
 * a save.
 * @see modules/monitor/specs/online-evaluation-editor-pii.feature
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_JUDGE,
  judgeIssuesOf,
  judgeOfEvaluator,
  judgeWriteOf,
  type JudgeDraft,
} from "../online-evaluation-judge.ts";
import { PII_ENTITY_CHOICES } from "../online-evaluation-pii.ts";

const VARIABLES = ["input", "output"];

function piiDraft(pii: Partial<JudgeDraft["pii"]>): JudgeDraft {
  return { ...DEFAULT_JUDGE, engine: "pii", pii: { ...DEFAULT_JUDGE.pii, ...pii } };
}

function savedPii(settings: Record<string, unknown>) {
  return {
    id: "evaluator_pii",
    type: "evaluator",
    config: { evaluatorType: "presidio/pii_detection", settings },
    engine: { kind: "specialised", evaluatorType: "presidio/pii_detection" },
  };
}

describe("a PII draft", () => {
  /** @scenario "A PII draft saves the PII detection evaluator with the specialised engine naming it" */
  it("writes the PII detection evaluator with only the kinds picked, its threshold and the specialised engine", () => {
    const write = judgeWriteOf({
      judge: piiDraft({ entities: ["person", "email_address"], minThreshold: 0.7 }),
      variables: VARIABLES,
    });

    expect(write.type).toBe("evaluator");
    expect(write.evaluatorType).toBe("presidio/pii_detection");
    expect(write.engine).toEqual({ kind: "specialised", evaluatorType: "presidio/pii_detection" });
    const entities = write.settings.entities as Record<string, boolean>;
    expect(Object.keys(entities)).toHaveLength(PII_ENTITY_CHOICES.length);
    expect(Object.entries(entities).filter(([, on]) => on)).toEqual([
      ["person", true],
      ["email_address", true],
    ]);
    expect(write.settings.min_threshold).toBe(0.7);
    expect(write.config).toMatchObject({ evaluatorType: "presidio/pii_detection" });
  });
});

describe("a saved PII evaluator", () => {
  /** @scenario "A saved PII evaluator opens in the PII body" */
  it("opens with its kinds and threshold, a kind it does not name keeping the catalogue default", () => {
    const reading = judgeOfEvaluator(
      savedPii({ entities: { person: true, email_address: false }, min_threshold: 0.8 }),
    );

    expect(reading.kind).toBe("editable");
    if (reading.kind !== "editable") return;
    expect(reading.judge.engine).toBe("pii");
    expect(reading.judge.pii.minThreshold).toBe(0.8);
    expect(reading.judge.pii.entities).toContain("person");
    expect(reading.judge.pii.entities).not.toContain("email_address");
    // Not named in the settings: the catalogue switches phone numbers on and locations off.
    expect(reading.judge.pii.entities).toContain("phone_number");
    expect(reading.judge.pii.entities).not.toContain("location");
  });

  /** @scenario "A PII evaluator saved before the national ID kinds opens with them ticked" */
  it("ticks Aadhaar, CPF and every national ID kind on a check saved before they existed", () => {
    const reading = judgeOfEvaluator(
      savedPii({ entities: { email_address: true, in_aadhaar: false }, min_threshold: 0.5 }),
    );
    if (reading.kind !== "editable") throw new Error("not editable");

    expect(reading.judge.pii.entities).toEqual(
      expect.arrayContaining(["in_aadhaar", "br_cpf", "es_nif", "uk_nino", "ru_snils"]),
    );
  });

  /** @scenario "A save keeps the settings the PII body does not show" */
  it("keeps a settings key the body does not edit when the threshold changes", () => {
    const reading = judgeOfEvaluator(
      savedPii({ entities: { person: true }, min_threshold: 0.5, language: "nl" }),
    );
    if (reading.kind !== "editable") throw new Error("not editable");

    const write = judgeWriteOf({
      judge: { ...reading.judge, pii: { ...reading.judge.pii, minThreshold: 0.6 } },
      variables: VARIABLES,
      base: reading.base,
    });

    expect(write.settings).toMatchObject({ language: "nl", min_threshold: 0.6 });
  });
});

describe("what stops a PII draft from saving", () => {
  /** @scenario "PII detection reads the input and the output" */
  it("asks for input or output when the query selects neither", () => {
    expect(judgeIssuesOf({ judge: piiDraft({}), variables: ["conversation"] })).toEqual([
      {
        field: "pii",
        message:
          "PII detection reads input and output. Select at least one of them in What to evaluate.",
      },
    ]);
    expect(judgeIssuesOf({ judge: piiDraft({}), variables: ["output"] })).toEqual([]);
  });

  /** @scenario "PII detection needs a kind to look for" */
  it("asks for at least one kind", () => {
    expect(judgeIssuesOf({ judge: piiDraft({ entities: [] }), variables: VARIABLES })).toEqual([
      { field: "pii", message: "Pick at least one kind of personal data to find." },
    ]);
  });

  /** @scenario "A threshold outside 0 to 1 is refused" */
  it("refuses a threshold of 1.5 and one that is not a number", () => {
    for (const minThreshold of [1.5, Number.NaN]) {
      expect(judgeIssuesOf({ judge: piiDraft({ minThreshold }), variables: VARIABLES })).toEqual([
        { field: "pii", message: "The confidence is a number from 0 to 1." },
      ]);
    }
  });
});
