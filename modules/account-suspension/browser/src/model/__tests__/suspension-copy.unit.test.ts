/**
 * The suspend result's heading never says "suspended" alone when a step did not finish.
 * Spec: modules/account-suspension/specs/account-suspension.feature
 */
import type { AccountSuspensionBatchResult } from "@langwatch/account-suspension-contract";
import { describe, expect, it } from "vitest";

import { suspension } from "../../testing.tsx";
import { paidSeatWarning, suspendResultTitle } from "../suspension-copy.ts";

type Outcome = AccountSuspensionBatchResult["outcomes"][number];

const done = (failedSteps: ("memberships" | "runners")[] = []): Outcome => {
  const row = suspension({ failedSteps, status: failedSteps.length > 0 ? "suspending" : "active" });
  return {
    userId: row.userId,
    outcome: "suspended",
    result: { suspension: row, changed: row.counts },
  };
};
const lifted = (status: "lifted" | "lifting" = "lifted"): Outcome => {
  const row = suspension({ status, failedSteps: [] });
  return {
    userId: row.userId,
    outcome: "suspended",
    result: { suspension: row, changed: row.counts },
  };
};
const refused: Outcome = {
  userId: "user_priya",
  outcome: "refused",
  code: "account_suspension_operator_refused",
  message: "A platform operator cannot be suspended.",
};

describe("suspendResultTitle", () => {
  /** @scenario "The Ops page says when a suspension finished only part way" */
  it.each([
    [[done()], "Account suspended"],
    [[done(["memberships"])], "Account suspended part way"],
    [[done(), done()], "Accounts suspended"],
    [[done(), done(["runners"])], "Accounts suspended, some part way"],
    [[done(), done(), refused], "2 of 3 accounts suspended"],
    [[done(["memberships"]), refused], "1 of 2 accounts suspended, some part way"],
    [[refused], "Account not suspended"],
    [[refused, refused], "No accounts suspended"],
  ] as [Outcome[], string][])("heads %# as %s", (outcomes, title) => {
    expect(suspendResultTitle({ outcomes })).toBe(title);
  });

  /** @scenario "The Ops page says when a lift took the suspension back while it ran" */
  it.each([
    [[lifted()], "Suspension lifted before it finished"],
    [[lifted("lifting")], "Suspension lifted before it finished"],
    [[done(), lifted()], "1 of 2 accounts suspended, some lifted before finishing"],
    [
      [done(["runners"]), lifted("lifting")],
      "1 of 2 accounts suspended, some part way, some lifted before finishing",
    ],
    [[lifted(), lifted()], "No accounts suspended"],
  ] as [Outcome[], string][])("heads lifted case %#", (outcomes, title) => {
    expect(suspendResultTitle({ outcomes })).toBe(title);
  });
});

describe("paidSeatWarning()", () => {
  /** @scenario "The Ops switch-off dialog warns about a paid seat and still lets the operator go on" */
  it("names several organizations in one sentence", () => {
    const organizations = [{ organizationName: "Acme Ltd" }, { organizationName: "Beta Corp" }];

    expect(paidSeatWarning({ organizations })).toEqual({
      title: "Holds a paid seat",
      body: "This person holds a paid seat in Acme Ltd and Beta Corp. They may be a paying customer. You can still suspend them.",
    });
  });
});
