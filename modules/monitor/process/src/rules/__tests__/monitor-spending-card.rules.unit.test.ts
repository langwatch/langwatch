/**
 * @vitest-environment node
 * @see specs/langy/langy-spending-confirmation.feature
 */
import { describe, expect, it } from "vitest";

import {
  changeWords,
  dailyLimitSentence,
  estimateSentence,
  templatesCost,
  templatesTitle,
} from "../monitor-spending-card.rules.ts";

describe("changeWords", () => {
  /** @scenario "One card names every change one update makes" */
  it("joins every change in one phrase", () => {
    expect(
      changeWords([
        { kind: "daily_cap", fromUsd: 0.5, toUsd: 2.25 },
        { kind: "sample", of: "conversations", from: 0.125, to: 1 },
        {
          kind: "judge",
          from: { model: "", embeddingsModel: "", textLimit: 2048, mostCalls: 1 },
          to: { model: "openai/gpt-5.5", embeddingsModel: "", textLimit: 2048, mostCalls: 1 },
        },
      ]),
    ).toBe(
      "raise the daily limit from $0.50 to $2.25, raise the share of conversations checked from " +
        "12.5% to 100% and change the judge model from the default model to openai/gpt-5.5",
    );
  });
});

describe("the amounts a card names", () => {
  it("writes whole dollars plainly and less than a cent in full", () => {
    expect(dailyLimitSentence(5)).toBe("It stops at $5 a day.");
    expect(dailyLimitSentence(0.005)).toBe("It stops at $0.005 a day.");
  });

  it("never reads two daily limits that differ the same", () => {
    expect(dailyLimitSentence(0.014)).toBe("It stops at $0.014 a day.");
    expect(dailyLimitSentence(0.0149)).toBe("It stops at $0.0149 a day.");
  });

  /** @scenario "The card shows no price when none is known" */
  it("says nothing of a price that is not known", () => {
    expect(estimateSentence(null)).toEqual({});
  });

  it("does not round a small price to nothing", () => {
    expect(estimateSentence({ costPerDayUsd: 0.0004, isAtLeast: false })).toEqual({
      estimate: "Under $0.01 a day.",
    });
    expect(estimateSentence({ costPerDayUsd: 0, isAtLeast: false })).toEqual({
      estimate: "About $0 a day.",
    });
  });
});

describe("templatesTitle", () => {
  it("names up to three templates", () => {
    expect(templatesTitle(["Prompt injection"])).toBe("Prompt injection");
    expect(templatesTitle(["Prompt injection", "Harmful content", "Off topic"])).toBe(
      "Prompt injection, Harmful content, Off topic",
    );
  });

  /** @scenario "The card counts the templates it has no room to name" */
  it("counts the ones after the third", () => {
    expect(templatesTitle(["Prompt injection", "Harmful content", "Off topic", "Rude"])).toBe(
      "Prompt injection, Harmful content, Off topic and 1 more",
    );
  });

  /** @scenario "The card counts the templates it has no room to name" */
  it("names fewer when the names are long, and never cuts one of them", () => {
    const names = [
      "Tool arguments match the request",
      "Confirmation code matches the reply",
      "Tool arguments are complete and valid",
    ];

    expect(templatesTitle(names)).toBe(
      "Tool arguments match the request, Confirmation code matches the reply and 1 more",
    );
    expect(templatesTitle([...names, "Rude"])).toBe(
      "Tool arguments match the request, Confirmation code matches the reply and 2 more",
    );
  });

  it("cuts a single name longer than the card at a word", () => {
    const title = templatesTitle([`${"word ".repeat(20)}end`, "Rude"]);

    expect(title).toMatch(/word… and 1 more$/);
    expect(title.length).toBeLessThanOrEqual(80);
  });
});

describe("templatesCost", () => {
  /** @scenario "One template is named in the singular" */
  it("speaks of one template or of all of them together", () => {
    expect(templatesCost({ count: 1, dailyCapUsd: 1 })).toEqual({
      cost: "It stops at $1 a day.",
    });
    expect(templatesCost({ count: 2, dailyCapUsd: 2 })).toEqual({
      cost: "Together they stop at $2 a day.",
    });
  });

  it("says nothing of a limit when none of them has one", () => {
    expect(templatesCost({ count: 2, dailyCapUsd: 0 })).toEqual({});
  });
});
