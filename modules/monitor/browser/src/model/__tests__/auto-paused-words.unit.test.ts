/** @see modules/monitor/specs/monitor-auto-pause.feature */
import { describe, expect, it } from "vitest";

import { autoPausedWordsOf } from "../auto-paused-words.ts";

const FREE_EVALS_REASON =
  "100% of evaluations failed in the last hour (10 of 10). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";
const KEY_REASON =
  "95% of evaluations failed in the last hour (19 of 20). Most common error: The evaluator's model provider rejected its credentials.";

describe("autoPausedWordsOf", () => {
  /** @scenario "The monitor list says a monitor paused because its free evals are used up" */
  it("names the used-up free evals and points to Plan & billing", () => {
    expect(autoPausedWordsOf(FREE_EVALS_REASON)).toEqual({
      badge: "Paused: free evals used up",
      title: "Paused: your free Instant Evals budget is used up",
      upgradeHref: "/settings/subscription",
    });
  });

  it("reads only the top error, so run counts like 413 never hide the free evals", () => {
    const reason =
      "93% of evaluations failed in the last hour (413 of 444). Most common error: Your free Instant Evals budget is used up. Upgrade your plan under Settings, Plan & billing to keep judging.";
    expect(autoPausedWordsOf(reason).badge).toBe("Paused: free evals used up");
  });

  it("keeps the generic words for any other reason", () => {
    expect(autoPausedWordsOf(KEY_REASON)).toEqual({
      badge: "Paused automatically",
      title: "This online evaluation paused itself",
    });
  });
});
