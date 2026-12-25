/** @see modules/monitor/specs/monitor-auto-pause.feature */
import { describe, expect, it } from "vitest";

import { autoPausedWordsOf, limitWordsOf } from "../auto-paused-words.ts";

const FREE_EVALS_REASON =
  "100% of evaluations failed in the last hour (10 of 10). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";
const KEY_REASON =
  "95% of evaluations failed in the last hour (19 of 20). Most common error: The evaluator's model provider rejected its credentials.";

describe("autoPausedWordsOf", () => {
  /** @scenario "The monitor list says a monitor paused because its free evals are used up" */
  it("names the used-up free evals and points to Plan & billing", () => {
    expect(autoPausedWordsOf({ reason: FREE_EVALS_REASON, cause: null, plan: "free" })).toEqual({
      badge: "Paused: free evals used up",
      title: "Paused: your free Instant Evals budget is used up",
      upgradeHref: "/settings/subscription",
      reason: FREE_EVALS_REASON,
    });
  });

  it("reads only the top error, so run counts like 413 never hide the free evals", () => {
    const reason =
      "93% of evaluations failed in the last hour (413 of 444). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";
    expect(autoPausedWordsOf({ reason, cause: null, plan: "free" }).badge).toBe(
      "Paused: free evals used up",
    );
  });

  it("keeps the generic words for any other reason", () => {
    expect(autoPausedWordsOf({ reason: KEY_REASON, cause: null, plan: "free" })).toEqual({
      badge: "Paused automatically",
      title: "This online evaluation paused itself",
      reason: KEY_REASON,
    });
  });
  /** @scenario "The pause notice is chosen by the stored cause, not by its text" */
  it.each([
    ["the free evals cause", "Reworded.", "evaluator_free_evals_used_up", "free evals used up"],
    ["a code error naming a free budget", FREE_EVALS_REASON, "evaluator_error", "automatically"],
    ["a pause stored without a cause", FREE_EVALS_REASON, undefined, "free evals used up"],
    [
      "the paying limit cause",
      "Reworded.",
      "evaluator_instant_evals_limit_reached",
      "limit reached",
    ],
  ])("reads %s", (_name, reason, cause, badge) => {
    expect(autoPausedWordsOf({ reason, cause, plan: "free" }).badge).toContain(badge);
  });
});

describe("autoPausedWordsOf for a pause at the Instant Evals limit", () => {
  it("gives a paying organization the limit words for a pause stored with the free evals cause", () => {
    const words = autoPausedWordsOf({
      reason: FREE_EVALS_REASON,
      cause: "evaluator_free_evals_used_up",
      plan: "paid",
    });
    expect(words.badge).toBe("Paused: Instant Evals limit reached");
    expect(words.upgradeHref).toBeUndefined();
  });

  const LIMIT_REASON =
    "100% of evaluations failed in the last hour (10 of 10). Most common error: Your organization reached its Instant Evals limit. Pick another model for this evaluator, or contact LangWatch to keep judging.";

  describe("given a pause whose stored cause is the paying organization's limit", () => {
    /** @scenario "A paying organization's pause at the Instant Evals limit never offers an upgrade" */
    it("names the limit, says what helps and offers no upgrade, whatever the plan read says", () => {
      for (const plan of ["paid", "free", "unread"] as const) {
        const words = autoPausedWordsOf({ reason: LIMIT_REASON, cause: null, plan });
        expect(words.badge).toBe("Paused: Instant Evals limit reached");
        expect(words.title).toBe("Paused: your organization reached its Instant Evals limit");
        expect(words.upgradeHref).toBeUndefined();
        expect(words.reason).toMatch(/pick another model/i);
        expect(words.reason).toMatch(/contact LangWatch/i);
      }
    });
  });

  describe("given a pause stored with the free words, for an organization that now pays", () => {
    /** @scenario "A pause stored with the free words reads right for an organization that now pays" */
    it("shows the paying words and rewrites the reason so it no longer says to upgrade", () => {
      const words = autoPausedWordsOf({ reason: FREE_EVALS_REASON, cause: null, plan: "paid" });

      expect(words.badge).toBe("Paused: Instant Evals limit reached");
      expect(words.upgradeHref).toBeUndefined();
      expect(words.reason).toBe(
        "100% of evaluations failed in the last hour (10 of 10). Most common error: Your organization reached its Instant Evals limit. Pick another model for this evaluator, or contact LangWatch to keep judging.",
      );
      expect(`${words.badge} ${words.title} ${words.reason}`).not.toMatch(/upgrade|free/i);
    });
  });

  describe("given a free organization's pause", () => {
    /** @scenario "A free organization's pause keeps its upgrade words" */
    it("keeps today's words when the plan reads free", () => {
      expect(autoPausedWordsOf({ reason: FREE_EVALS_REASON, cause: null, plan: "free" })).toEqual({
        badge: "Paused: free evals used up",
        title: "Paused: your free Instant Evals budget is used up",
        upgradeHref: "/settings/subscription",
        reason: FREE_EVALS_REASON,
      });
    });
  });

  /** @scenario "A pause reads the generic words while the organization's plan is unread" */
  it("shows the generic words and a neutral reason, with no upgrade and no limit, while the plan is unread", () => {
    expect(autoPausedWordsOf({ reason: FREE_EVALS_REASON, cause: null, plan: "unread" })).toEqual({
      badge: "Paused automatically",
      title: "This online evaluation paused itself",
      reason:
        "100% of evaluations failed in the last hour (10 of 10). Most common error: Your organization used up its Instant Evals budget. Pick another model for this evaluator to keep judging.",
    });
  });

  it("keeps any other reason as it is, with the generic words", () => {
    expect(autoPausedWordsOf({ reason: KEY_REASON, cause: null, plan: "paid" })).toEqual({
      badge: "Paused automatically",
      title: "This online evaluation paused itself",
      reason: KEY_REASON,
    });
  });
});

describe("limitWordsOf", () => {
  const FREE_HINT =
    "Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";

  /** @scenario "A pause stored with the free words reads right for an organization that now pays" */
  it("rewords a run stored with the free words for a paying organization", () => {
    expect(limitWordsOf({ text: FREE_HINT, plan: "paid" })).toBe(
      "Your organization reached its Instant Evals limit. Pick another model for this evaluator, or contact LangWatch to keep judging.",
    );
  });

  it("gives a run stored with the free words neutral words while the plan is unread", () => {
    expect(limitWordsOf({ text: FREE_HINT, plan: "unread" })).toBe(
      "Your organization used up its Instant Evals budget. Pick another model for this evaluator to keep judging.",
    );
  });

  it("keeps the stored words for a free plan, and any other error as it is", () => {
    expect(limitWordsOf({ text: FREE_HINT, plan: "free" })).toBe(FREE_HINT);
    expect(limitWordsOf({ text: "The judge model timed out.", plan: "paid" })).toBe(
      "The judge model timed out.",
    );
  });
});

describe("autoPausedWordsOf for a query the privacy settings refuse", () => {
  const reason =
    "This online evaluation reads trace output, which your privacy settings hide from online evaluations.";

  /** @scenario "The monitor list names the privacy settings as why a monitor is paused" */
  it("names the privacy settings, whatever the plan is, with the stored reason", () => {
    expect(
      autoPausedWordsOf({ reason, cause: "monitor_query_refused", plan: "unread" }),
    ).toMatchObject({ badge: "Paused: hidden by privacy settings", reason });
  });
});
