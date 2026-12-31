/**
 * @vitest-environment node
 * An evaluator's text checked inside the process, through the whole module.
 * Spec: modules/data-privacy/specs/pii-local-evaluation.feature
 */
import { PII_SIMPLE_CHECK_OUTCOME } from "@langwatch/data-privacy-contract";
import { PRESIDIO_STRICT_ENTITIES } from "@langwatch/redaction";
import { describe, expect, it } from "vitest";

import { dataPrivacyOverMemory } from "../../__tests__/testing.ts";

const TEXT = "🙂 My name is Julia Brandt from Rotterdam, reach me at julia@example.com.";
const CHECK = { projectId: "project-1", text: TEXT, entities: PRESIDIO_STRICT_ENTITIES };

describe("given an evaluator text checked in the process", () => {
  /** @scenario "A text is answered with its findings and charged to nobody" */
  it("answers with every finding in code points, calls nothing and prices nothing", async () => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally(CHECK);

    expect(answer).toEqual({
      kind: "answered",
      findings: [
        { entity_type: "PERSON", score: 1, start: 13, end: 25 },
        { entity_type: "LOCATION", score: 1, start: 31, end: 40 },
        { entity_type: "EMAIL_ADDRESS", score: 1, start: 54, end: 71 },
      ],
      anonymized: "🙂 My name is <PERSON> from <LOCATION>, reach me at <EMAIL_ADDRESS>.",
      notLookedFor: [],
    });
    expect(org.modelCalls()).toEqual([]);
    expect(org.presidioCalls()).toEqual([]);
    expect(await org.priced()).toEqual([]);
  });

  /** @scenario "A check the simple check answered is tallied for staff" */
  it.each([
    { guardrail: false, use: "evaluator" },
    { guardrail: true, use: "guardrail" },
  ])("tallies one $use check with its characters", async ({ guardrail, use }) => {
    const org = await dataPrivacyOverMemory();

    await org.app.evaluatePiiLocally({ ...CHECK, guardrail });

    const usage = await org.app.findPiiRedactionUsage({ since: 0, until: Date.now() + 1 });
    expect(usage).toEqual([
      expect.objectContaining({
        organizationId: "organization-1",
        use,
        outcome: PII_SIMPLE_CHECK_OUTCOME,
        batches: 1,
        texts: 1,
        characters: TEXT.length,
        calls: 0,
      }),
    ]);
    await expect(
      org.app.countPiiRedactionOutcomes({ since: 0, until: Date.now() + 1 }),
    ).resolves.toEqual([]);
  });

  /** @scenario "Only the asked entities are answered" */
  it("answers only the asked entities, in any case", async () => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally({ ...CHECK, entities: ["email_address"] });

    expect(answer.findings.map(({ entity_type }) => entity_type)).toEqual(["EMAIL_ADDRESS"]);
  });

  /** @scenario "An identifier written with an escape is a finding" */
  it("finds a passport number with an escaped letter, at its place in the text sent", async () => {
    const org = await dataPrivacyOverMemory();
    const text = "passport \\u004B1234567 of the guest";

    const answer = await org.app.evaluatePiiLocally({
      ...CHECK,
      text,
      entities: ["IN_PASSPORT"],
    });

    expect(answer.findings).toEqual([{ entity_type: "IN_PASSPORT", start: 9, end: 22, score: 1 }]);
    expect(answer.anonymized).toBe("passport <IN_PASSPORT> of the guest");
  });

  /** @scenario "A name inside an identifier is one finding" */
  it("answers an email address that holds a name once", async () => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally({
      ...CHECK,
      text: "Write to Julia.Brandt@example.com",
      entities: ["PERSON", "EMAIL_ADDRESS"],
    });

    expect(answer.findings.map(({ entity_type }) => entity_type)).toEqual(["EMAIL_ADDRESS"]);
  });

  /** @scenario "An ordinary word with a capital is no finding" */
  it.each([
    "How do I reset my Password in Settings?",
    "Set the Priority to High",
    "Was kostet der Versand?",
    "Compare Claude, Gemini and Llama",
  ])("finds nothing in %s", async (text) => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally({ ...CHECK, text });

    expect(answer.findings).toEqual([]);
  });

  /** @scenario "An ordinary word with a capital is no finding" */
  it.each([
    ["Our office is in Rotterdam", "Our office is in <LOCATION>"],
    ["Send it to 12 High Street, Leeds", "Send it to <LOCATION>, <LOCATION>"],
    ["My name is Xabro Quimplet", "My name is <PERSON>"],
  ])("still finds the name or place in %s", async (text, anonymized) => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally({ ...CHECK, text });

    expect(answer.anonymized).toBe(anonymized);
  });

  /** @scenario "An entity the check cannot find is named in the answer" */
  it("names an entity it has no way to find", async () => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally({
      ...CHECK,
      entities: ["PERSON", "DATE_TIME"],
    });

    expect(answer.notLookedFor).toEqual(["DATE_TIME"]);
  });

  /** @scenario "Names in a script the lists do not hold are named as not looked for" */
  it.each([
    ["Hebrew", "שמי דוד כהן ואני גר בחיפה", ["PERSON", "LOCATION"]],
    ["pointed Hebrew", "דָּוִד", ["PERSON", "LOCATION"]],
    ["escaped Hebrew", "\\u05d3\\u05d5\\u05d3 \\u05db\\u05d4\\u05df", ["PERSON", "LOCATION"]],
    ["Japanese", "私の名前は田中太郎です。", ["PERSON", "LOCATION"]],
    ["Korean", "제 이름은 김민수입니다.", ["PERSON", "LOCATION"]],
    ["Thai", "ผมชื่อสมชาย ใจดี", ["PERSON", "LOCATION"]],
    ["English with one Japanese drawing", "It works now ¯\\_(ツ)_/¯", []],
    ["Russian", "Меня зовут Ирина Соколова", []],
    ["Chinese", "我叫王小明，我想退货。", []],
  ])("says for %s whether names were looked for", async (_, text, notLookedFor) => {
    const org = await dataPrivacyOverMemory();

    const answer = await org.app.evaluatePiiLocally({
      ...CHECK,
      text,
      entities: ["PERSON", "LOCATION", "EMAIL_ADDRESS"],
    });

    expect(answer.notLookedFor).toEqual(notLookedFor);
  });

  /** @scenario "A full name of two everyday words is a finding" */
  it.each(["Mark Young", "Mark King", "Grace Hill", "Frank Stone"])(
    "finds the full name %s",
    async (name) => {
      const org = await dataPrivacyOverMemory();

      const answer = await org.app.evaluatePiiLocally({
        ...CHECK,
        text: `${name} called about his bill`,
        entities: ["PERSON"],
      });

      expect(answer.anonymized).toBe("<PERSON> called about his bill");
    },
  );

  /** @scenario "A text over the model's own limit is refused" */
  it("refuses a text over a million characters", async () => {
    const org = await dataPrivacyOverMemory();

    await expect(
      org.app.evaluatePiiLocally({ ...CHECK, text: "x".repeat(1_000_001) }),
    ).rejects.toMatchObject({ code: "pii_text_too_long" });
  });

  /** @scenario "A long text is read to its end in slices" */
  it("finds the name in every line of a long text and lets other work run", async () => {
    const org = await dataPrivacyOverMemory();
    const text = "Ticket from Julia Brandt about her order.\n".repeat(3_000);
    // The first check of a process prepares the lists, in turns of its own.
    await org.app.evaluatePiiLocally(CHECK);
    let turns = 0;
    const timer = setInterval(() => turns++, 0);

    const answer = await org.app.evaluatePiiLocally({ ...CHECK, text, entities: ["PERSON"] });

    clearInterval(timer);
    expect(answer.findings).toHaveLength(3_000);
    expect(turns).toBeGreaterThan(0);
  });
});
