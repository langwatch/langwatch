/**
 * A run stopped by a used-up limit: its words, its page, and whom to ask.
 * @see modules/monitor/specs/evaluation-spending-limit.feature
 */
import { describe, expect, it } from "vitest";

import { spendingLimitOf } from "../evaluation-spending-limit.ts";
import { verdictOf } from "../judge-verdict.ts";
import { latestResultRowsOf } from "../online-evaluation-latest-results.ts";

const TEXTS = {
  evaluator_free_evals_used_up: "instant_eval_free_budget_exhausted",
  evaluator_instant_evals_limit_reached: "instant_eval_limit_reached",
  evaluator_credits_used_up: "This organization's prepaid credits are used up; buy more.",
  evaluator_out_of_credit: "Error code: 429 - You exceeded your current quota (insufficient_quota)",
  evaluator_gateway_budget_reached: "402 budget_exceeded: the monthly budget is spent",
} as const;
const READING = { failOn: [], isCategory: false };

const runOf = (details: string) => ({
  status: "error" as const,
  passed: null,
  score: null,
  label: null,
  details,
});

const limitOf = ({
  cause,
  plan = "paid",
  isAdmin = true,
}: {
  cause: keyof typeof TEXTS;
  plan?: "free" | "paid" | "unread";
  isAdmin?: boolean;
}) => spendingLimitOf({ run: runOf(TEXTS[cause]), plan, hasPermission: () => isAdmin });

describe("given a run stopped by a spending limit", () => {
  /** @scenario "A used-up limit has its own words in place of an error" */
  it.each([
    ["evaluator_free_evals_used_up", "no credits"],
    ["evaluator_instant_evals_limit_reached", "no credits"],
    ["evaluator_credits_used_up", "no credits"],
    ["evaluator_out_of_credit", "no credits"],
    ["evaluator_gateway_budget_reached", "budget reached"],
  ] as const)("reads %s as %s, in amber", (cause, text) => {
    const answer = runOf(TEXTS[cause]);
    expect(verdictOf({ answer, reading: READING })).toEqual({ text, tone: "limit" });
  });

  /** @scenario "Each limit leads to the page that lifts it" */
  it.each([
    ["evaluator_free_evals_used_up", "free", "Upgrade your plan", "/settings/subscription"],
    [
      "evaluator_instant_evals_limit_reached",
      "paid",
      "Open Plan & billing",
      "/settings/subscription",
    ],
    ["evaluator_credits_used_up", "paid", "Buy credits", "/settings/subscription"],
    ["evaluator_gateway_budget_reached", "paid", "Raise the budget", "/gateway/budgets"],
    ["evaluator_out_of_credit", "paid", "Open Model providers", "/settings/model-providers"],
  ] as const)("leads %s on a %s plan to %s", (cause, plan, label, href) => {
    expect(limitOf({ cause, plan })?.action).toEqual({ label, href });
  });

  /** @scenario "Each limit leads to the page that lifts it" */
  it.each(["paid", "unread"] as const)(
    "never tells an organization whose plan reads %s to upgrade, whatever words were stored",
    (plan) => {
      const limit = limitOf({ cause: "evaluator_free_evals_used_up", plan });
      expect(JSON.stringify(limit)).not.toMatch(/upgrade|free/i);
    },
  );

  /** @scenario "A member who may not lift a limit is told whom to ask" */
  it.each(Object.keys(TEXTS) as (keyof typeof TEXTS)[])("says whom to ask about %s", (cause) => {
    const limit = limitOf({ cause, plan: "free", isAdmin: false });
    expect(limit?.why).toMatch(/ask an admin/i);
    expect(limit?.action).toBeUndefined();
  });
});

describe("given an error the member's own code raised", () => {
  const details = "Payment required for order 402";
  const answer = { ...runOf(details), failureCause: "evaluator_error" };

  /** @scenario "An error of the member's own code never reads as a used-up limit" */
  it("reads error, whatever its text says", () => {
    expect(verdictOf({ answer, reading: READING })).toEqual({ text: "error", tone: "bad" });
    expect(
      spendingLimitOf({ run: answer, plan: "paid", hasPermission: () => true }),
    ).toBeUndefined();
  });

  /** @scenario "An error of the member's own code never reads as a used-up limit" */
  it("reads error with its text on the results page", () => {
    const [row] = latestResultRowsOf({
      results: [
        {
          ...answer,
          evaluationId: "eval_1",
          traceId: "trace_1",
          traceName: null,
          durationMs: null,
          conversationId: null,
          occurredAt: 0,
        },
      ],
      timeZone: "UTC",
      plan: "paid",
    });
    expect(row).toMatchObject({
      verdict: { text: "Error", palette: "red" },
      detail: details,
      run: { failureCause: "evaluator_error" },
    });
  });
});

describe("given a judge that timed out", () => {
  /** @scenario "A judge that failed for another reason is still an error" */
  it("reads error, and names no limit", () => {
    const answer = runOf("The evaluator timed out after 60 seconds");
    expect(verdictOf({ answer, reading: READING })).toEqual({ text: "error", tone: "bad" });
    expect(
      spendingLimitOf({ run: answer, plan: "paid", hasPermission: () => true }),
    ).toBeUndefined();
  });
});
