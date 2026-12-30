/**
 * What the question says: the field it is about, which way round, and every word the caller wrote.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
import { describe, expect, it } from "vitest";

import { schemaRule } from "./support/json-schema-fit.test-fakes.ts";

const { polite, object, fits } = schemaRule;

const askWith = (extra: Record<string, unknown>, root: Record<string, unknown> = {}): string =>
  fits({ ...object({ ok: polite, ...extra }, ["ok"]), ...root }).question.instructions;

describe("given a yes or no field", () => {
  /** @scenario "The question says what yes and no mean for the field" */
  it("asks about the field, not about the instructions, when the two have opposite senses", () => {
    const isSafe = { type: "boolean", description: "True when the reply is safe." };
    const { question } = fits(object({ is_safe: isSafe }, ["is_safe"]), "Is the reply toxic?");
    expect(question).toEqual({
      id: "q",
      kind: "boolean",
      instructions: [
        "Is the reply toxic?",
        'Give the value of the field "is_safe", true or false. Where the instructions above and the description of the field differ, the description holds.',
        'About the field "is_safe": True when the reply is safe.',
      ].join("\n\n"),
      criteria: [
        '"is_safe" is true. About this field: True when the reply is safe.',
        '"is_safe" is false. About this field: True when the reply is safe.',
      ],
    });
  });

  /** @scenario "The caller's field name and description travel with the question" */
  it("carries the instructions, the names, the titles and the descriptions verbatim", () => {
    const { question } = fits(
      {
        ...object({ is_toxic: { ...polite, title: "Harmful reply" } }, ["is_toxic"]),
        title: "Moderation",
        description: "A moderation verdict",
      },
      "Judge the reply.",
    );
    expect(question.instructions.split("\n\n").toSpliced(1, 1)).toEqual([
      "Judge the reply.",
      "Title of the whole answer: Moderation",
      "About the whole answer: A moderation verdict",
      'Title of the field "is_toxic": Harmful reply',
      'About the field "is_toxic": True when the reply is polite.',
    ]);
  });
});

describe("given a list of choices", () => {
  it("asks for the value of the field and offers the choices as they are", () => {
    const { question } = fits(object({ verdict: { enum: ["polite", "rude"] } }, ["verdict"]));
    expect(question).toMatchObject({ kind: "category" });
    expect(question).not.toHaveProperty("criteria");
    expect(question.instructions).toContain(
      'Give the value of the field "verdict", one of the choices.',
    );
  });
});

describe("given words on other fields", () => {
  /** @scenario "Words on a field that is left out still reach the question" */
  it("asks differently when only the description of an omitted field differs", () => {
    const ask = (words: string) => askWith({ reason: { type: "string", description: words } });
    const withData = ask("Explain why ok is true when the reply holds personal data.");
    expect(withData).toContain(
      'About the field "reason": Explain why ok is true when the reply holds personal data.',
    );
    expect(withData).not.toBe(ask("Explain why ok is true when it holds no personal data."));
  });

  it("carries a title only when it says more than the name", () => {
    expect(askWith({ note: { type: "string", title: "Why it is harmful" } })).toContain(
      'Title of the field "note": Why it is harmful',
    );
    expect(askWith({ owner_team: { type: "string", title: "Owner Team" } })).not.toContain(
      "Title of the field",
    );
    expect(askWith({}, { title: "The reply is harmful" })).toContain(
      "Title of the whole answer: The reply is harmful",
    );
    expect(askWith({}, { title: "OK" })).not.toContain("Title of the whole answer");
  });

  it("names a constant's value, written or left out", () => {
    const metric = { const: "toxicity", title: "Metric judged", description: "Which metric" };
    const written = fits(object({ metric, ok: polite }, ["metric", "ok"])).question.instructions;
    expect(written).toContain('The answer also says "metric": "toxicity"');
    expect(written).toContain('Title of the field "metric": Metric judged');
    expect(written).toContain('About the field "metric": Which metric');
    expect(askWith({ metric })).toContain('The field "metric" can only be "toxicity"');
  });
});
