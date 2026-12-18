import { describe, expect, it } from "vitest";

import {
  buildFollowUpActions,
  deriveFollowUpIssues,
  hasFollowUpIssues,
  parseFollowUpBlock,
} from "../follow-up-block.ts";

const MONITOR = "monitor_1";
const FAIL = `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Passed = 0`;

const storedLabel = {
  id: "trigger-label",
  name: "Refunds: label failures",
  action: "ADD_LABEL",
  query: FAIL,
  matchPlan: null,
  monitorId: MONITOR,
  customGraphId: null,
  actionParams: { label: "needs-review", removeOnPass: false },
  notificationCadence: "immediate",
  active: true,
};

describe("the follow-up block's label action", () => {
  it("reads a label the block wrote back into its controls", () => {
    const state = parseFollowUpBlock({ triggers: [storedLabel], monitorId: MONITOR, email: null });

    expect(state.label).toEqual({
      triggerId: "trigger-label",
      on: true,
      label: "needs-review",
      removeOnPass: false,
    });
    expect(state.undrawn).toEqual([]);
  });

  it("saves it back under the same trigger", () => {
    const state = parseFollowUpBlock({ triggers: [storedLabel], monitorId: MONITOR, email: null });

    expect(buildFollowUpActions({ state, monitorId: MONITOR, evaluationName: "Refunds" })).toEqual([
      expect.objectContaining({
        kind: "save",
        triggerId: "trigger-label",
        action: "ADD_LABEL",
        query: FAIL,
        actionParams: { label: "needs-review", removeOnPass: false },
      }),
    ]);
  });

  it("keeps a label over another statement as undrawn", () => {
    const state = parseFollowUpBlock({
      triggers: [{ ...storedLabel, query: `${FAIL} AND CostUsd > 1` }],
      monitorId: MONITOR,
      email: null,
    });

    expect(state.label.on).toBe(false);
    expect(state.undrawn.map(({ id }) => id)).toEqual(["trigger-label"]);
  });
});

describe("deriveFollowUpIssues", () => {
  const empty = parseFollowUpBlock({ triggers: [], monitorId: MONITOR, email: null });

  it("finds nothing while no action is ticked", () => {
    expect(hasFollowUpIssues(deriveFollowUpIssues({ state: empty, slackConnections: [] }))).toBe(
      false,
    );
  });

  it("names each ticked action that has no destination", () => {
    const state = {
      ...empty,
      alert: { ...empty.alert, on: true },
      dataset: { ...empty.dataset, on: true },
      label: { ...empty.label, on: true, label: "  " },
    };

    const issues = deriveFollowUpIssues({ state, slackConnections: [] });

    expect(issues.alert).toBe("Add an email address.");
    expect(issues.dataset).toBe("Pick a dataset.");
    expect(issues.label).toBeDefined();
    expect(hasFollowUpIssues(issues)).toBe(true);
  });
});
