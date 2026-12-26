/**
 * @vitest-environment node
 * @see specs/langy/langy-spending-confirmation.feature
 */
import { describe, expect, it } from "vitest";

import { templatesCost, templatesTitle } from "../monitor-spending-card.rules.ts";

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
      cost: "It stops at USD 1 a day.",
    });
    expect(templatesCost({ count: 2, dailyCapUsd: 2 })).toEqual({
      cost: "Together they stop at USD 2 a day.",
    });
  });

  it("says nothing of a limit when none of them has one", () => {
    expect(templatesCost({ count: 2, dailyCapUsd: 0 })).toEqual({});
  });
});
