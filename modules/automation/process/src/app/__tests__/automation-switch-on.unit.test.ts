/**
 * The app's own switch: a stored query is checked for whoever switches it on, before the write.
 * @see specs/trigger-query.feature
 * @vitest-environment node
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { afterEach, describe, expect, it } from "vitest";

import { createCanonicalAutomationApp } from "./automation-app.fixture.ts";

const COST_QUERY = "SELECT TraceId FROM traces WHERE TotalCost > 1";
const COST_REFUSED = { code: "GATED_COLUMN", message: "column TotalCost is hidden" };

/** Analytics hides cost from this member alone. */
const describeForSaver: AnalyticsApi["describeLangWatchQLStatement"] = async ({ saver }) => {
  if (saver && "userId" in saver && saver.userId === "user-without-cost") {
    return { valid: false, issues: [COST_REFUSED] };
  }
  return {
    valid: true,
    view: "traces",
    conditions: [],
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
  };
};

const resources: ReturnType<typeof createCanonicalAutomationApp>["resources"][] = [];

afterEach(async () => {
  await Promise.all(resources.splice(0).map((resource) => resource.close()));
});

describe("given an automation that is off and whose stored query reads trace cost", () => {
  function switchOnAs(userId: string) {
    const fixture = createCanonicalAutomationApp({
      storedRow: { id: "trigger_1", active: false, query: COST_QUERY },
      describeLangWatchQLStatement: describeForSaver,
    });
    resources.push(fixture.resources);
    fixture.write.mockRejectedValue(new Error("the switch was written"));
    const switched = fixture.app.setAutomationActive(
      { projectId: "project_1", triggerId: "trigger_1", active: true },
      { id: userId },
    );
    return { switched, write: fixture.write };
  }

  /** @scenario "A member who may not see cost does not switch on a query that reads it" */
  it("refuses a member who may not see cost, and writes nothing", async () => {
    const { switched, write } = switchOnAs("user-without-cost");

    await expect(switched).rejects.toMatchObject({ code: "trigger_query_invalid" });
    expect(write).not.toHaveBeenCalled();
  });

  /** @scenario "A member who may not see cost does not switch on a query that reads it" */
  it("writes the switch for a member who may see cost", async () => {
    const { switched, write } = switchOnAs("user-with-cost");

    await expect(switched).rejects.toThrow("the switch was written");
    expect(write).toHaveBeenCalledOnce();
  });
});
