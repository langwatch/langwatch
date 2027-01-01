/**
 * @vitest-environment node
 * @see specs/langy/langy-spending-confirmation.feature
 */
import { describe, expect, it } from "vitest";

import { spendingChangeWords } from "../evaluator-spending-card.rules.ts";

const settings = { model: "", embeddingsModel: "", textLimit: 128_000, mostCalls: 1 };

describe("spendingChangeWords", () => {
  /** @scenario "Another workflow version of an evaluator that runs waits for a click" */
  it("says the workflow would run another version", () => {
    const words = spendingChangeWords({
      preview: {
        name: "Order check",
        settings: { from: settings, to: settings },
        added: { questions: [], reason: false },
        isAnotherWorkflowVersion: true,
        running: [{ id: "monitor_1", name: "Orders" }],
        runsOn: null,
      },
    });

    expect(words).toBe("run another version of the workflow");
  });
});
