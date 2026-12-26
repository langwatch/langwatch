import { describe, expect, it } from "vitest";

import { deliverySummary } from "../delivery-draft.ts";
import {
  buildFollowUpActions,
  deriveFollowUpIssues,
  hasFollowUpIssues,
  parseFollowUpBlock,
  seenFollowUpIds,
  withLiveFollowUps,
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
      name: "Refunds: label failures",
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

describe("the follow-up block's annotation queue action", () => {
  /** @scenario "A saved annotation queue action reads back into its controls" */
  it("draws who it sends to and saves it back under the same trigger", () => {
    const annotators = [
      { id: "queue-q-1", name: "Refund review" },
      { id: "user-u-1", name: "Sam" },
    ];
    const stored = {
      ...storedLabel,
      id: "trigger-review",
      name: "Refunds: failures to review",
      action: "ADD_TO_ANNOTATION_QUEUE",
      actionParams: { annotators, createdByUserId: "u-9" },
    };
    const state = parseFollowUpBlock({ triggers: [stored], monitorId: MONITOR, email: null });

    expect(state.undrawn).toEqual([]);
    expect(state.annotation).toMatchObject({ on: true, annotators });
    expect(seenFollowUpIds(state)).toEqual(["trigger-review"]);
    expect(buildFollowUpActions({ state, monitorId: MONITOR, evaluationName: "Refunds" })).toEqual([
      expect.objectContaining({ triggerId: "trigger-review", actionParams: { annotators } }),
    ]);
  });
});

describe("the follow-up block's alert", () => {
  const storedFailAlert = {
    ...storedLabel,
    id: "trigger-alert",
    name: "Refunds: alert on fail",
    action: "SEND_WEBHOOK",
    actionParams: { url: "https://hooks.example.com/fail" },
  };

  /** @scenario "Switching a saved alert between every fail and the pass rate saves a new one" */
  it("saves a switched alert as a new trigger named for the pass rate", () => {
    const state = parseFollowUpBlock({
      triggers: [storedFailAlert],
      monitorId: MONITOR,
      email: null,
    });
    const switched = {
      ...state,
      alert: {
        ...state.alert,
        when: { kind: "rate" as const, thresholdPercent: 90, windowMinutes: 60 },
      },
    };

    const [action] = buildFollowUpActions({
      state: switched,
      monitorId: MONITOR,
      evaluationName: "Refunds",
    });

    expect(action).toMatchObject({
      kind: "save",
      name: "Refunds: pass rate alert",
      replaces: storedFailAlert.id,
    });
    expect(action).not.toHaveProperty("triggerId");
  });

  it("saves an unswitched alert back under the same trigger and name", () => {
    const state = parseFollowUpBlock({
      triggers: [storedFailAlert],
      monitorId: MONITOR,
      email: null,
    });

    expect(buildFollowUpActions({ state, monitorId: MONITOR, evaluationName: "Refunds" })).toEqual([
      expect.objectContaining({ triggerId: "trigger-alert", name: "Refunds: alert on fail" }),
    ]);
  });
});

describe("a fail under a line on the score", () => {
  const scored = (id: string, line: number) => ({
    ...storedLabel,
    id,
    query: `SELECT TraceId FROM evaluations WHERE EvaluatorId = '${MONITOR}' AND Score < ${line}`,
  });

  /** @scenario "On fail reads the score of an evaluation that answers with one" */
  it("draws the actions sharing the line and keeps one under another line undrawn", () => {
    const state = parseFollowUpBlock({
      triggers: [
        scored("trigger-label", 3),
        {
          ...scored("trigger-alert", 3),
          action: "SEND_EMAIL",
          actionParams: { members: ["a@b.c"] },
        },
        {
          ...scored("trigger-review", 2),
          action: "ADD_TO_ANNOTATION_QUEUE",
          actionParams: { annotators: [{ id: "user-1", name: "Sam" }] },
        },
      ],
      monitorId: MONITOR,
      email: null,
    });

    expect(state.failLine).toEqual({ line: 3 });
    expect(state.undrawn.map(({ id }) => id)).toEqual(["trigger-review"]);
    const actions = buildFollowUpActions({ state, monitorId: MONITOR, evaluationName: "Refunds" });
    expect(actions.filter(({ kind }) => kind === "save")).toEqual([
      expect.objectContaining({ triggerId: "trigger-alert", query: scored("", 3).query }),
      expect.objectContaining({ triggerId: "trigger-label", query: scored("", 3).query }),
    ]);
  });
});

describe("deriveFollowUpIssues", () => {
  const empty = parseFollowUpBlock({ triggers: [], monitorId: MONITOR, email: null });

  it("finds nothing while no action is ticked", () => {
    expect(hasFollowUpIssues(deriveFollowUpIssues({ state: empty, slackConnections: [] }))).toBe(
      false,
    );
  });

  /** @scenario "An action adding to a deleted dataset says so and asks for another" */
  it("marks a dataset action whose dataset is gone once the datasets have loaded", () => {
    const state = { ...empty, dataset: { ...empty.dataset, on: true, datasetId: "ds-gone" } };
    const live = [{ id: "ds-1", name: "Failures" }];

    expect(deriveFollowUpIssues({ state, slackConnections: [], datasets: live }).dataset).toBe(
      "The dataset this action added to was deleted. Pick another dataset.",
    );
    expect(deriveFollowUpIssues({ state, slackConnections: [] }).dataset).toBeUndefined();
    const draft = { action: "ADD_TO_DATASET" as const, datasetId: "ds-gone" };
    expect(
      deliverySummary({ draft, slackConnections: [], datasets: live, datasetsLoaded: true }),
    ).toBe("a deleted dataset");
    expect(deliverySummary({ draft, slackConnections: [], datasets: [] })).toBe("a dataset");
  });

  /** @scenario "A review action naming someone who left asks for another" */
  it("names the people and queues that are gone, once both lists have loaded", () => {
    const annotators = [
      { id: "queue-q-1", name: "Refund review" },
      { id: "user-u-1", name: "Sam" },
    ];
    const state = { ...empty, annotation: { on: true, annotators } };
    const issueWith = (participants?: { id: string; name: string }[]) =>
      deriveFollowUpIssues({ state, slackConnections: [], participants }).annotation;

    expect(issueWith([{ id: "queue-q-1", name: "Refund review" }])).toBe(
      "No longer here: Sam. Pick another person or queue.",
    );
    expect(issueWith(annotators)).toBeUndefined();
    expect(issueWith()).toBeUndefined();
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

  /** @scenario "A save from a tab that read the set earlier keeps an action saved since in another tab" */
  it("says which stored actions the draft was read from", () => {
    const paused = { ...storedLabel, id: "trigger-paused", active: false };
    const state = parseFollowUpBlock({
      triggers: [storedLabel, paused],
      monitorId: MONITOR,
      email: null,
    });

    expect(seenFollowUpIds(state).toSorted()).toEqual(["trigger-label", "trigger-paused"]);
    expect(seenFollowUpIds(empty)).toEqual([]);
  });

  /** @scenario "A paused follow-up action is kept as it is" */
  it("keeps a paused action undrawn so an unrelated save does not delete it", () => {
    const paused = { ...storedLabel, active: false };
    const state = parseFollowUpBlock({ triggers: [paused], monitorId: MONITOR, email: null });

    expect(state.label.on).toBe(false);
    expect(buildFollowUpActions({ state, monitorId: MONITOR, evaluationName: "Refunds" })).toEqual([
      { kind: "keep", triggerId: "trigger-label" },
    ]);
  });

  /** @scenario "An alert with custom message templates is kept as it is" */
  it("keeps an alert with its own message templates undrawn", () => {
    const alert = {
      ...storedLabel,
      id: "trigger-alert",
      action: "SEND_EMAIL",
      actionParams: { members: ["ops@acme.com"] },
      notificationCadence: "15min_digest",
      templates: {
        slackTemplateType: null,
        slackTemplate: null,
        emailSubjectTemplate: "Refund fail on {{trace_id}}",
        emailBodyTemplate: null,
      },
    };
    const state = parseFollowUpBlock({ triggers: [alert], monitorId: MONITOR, email: null });

    expect(state.alert.on).toBe(false);
    expect(state.undrawn.map((trigger) => trigger.id)).toEqual(["trigger-alert"]);
  });
});

describe("the follow-up block after a failed save", () => {
  const storedAlert = {
    ...storedLabel,
    id: "trigger-alert",
    name: "Refunds: alert on fail",
    action: "SEND_EMAIL",
    actionParams: { members: ["ops@acme.com"] },
    notificationCadence: "15min_digest",
  };

  /** @scenario "A switch that failed after removing the old alert saves the alert again" */
  it("never takes an action it kept undrawn into the emptied slot", () => {
    const kept = { ...storedAlert, id: "trigger-kept", name: "Page on-call" };
    const state = parseFollowUpBlock({
      triggers: [storedAlert, kept],
      monitorId: MONITOR,
      email: null,
    });
    expect(state.undrawn.map((trigger) => trigger.id)).toEqual(["trigger-kept"]);

    const after = withLiveFollowUps({ state, live: [kept], monitorId: MONITOR });

    expect(after.alert.triggerId).toBeUndefined();
    expect(after.undrawn.map((trigger) => trigger.id)).toEqual(["trigger-kept"]);
    expect(
      buildFollowUpActions({ state: after, monitorId: MONITOR, evaluationName: "Refunds" })[0],
    ).toEqual({ kind: "keep", triggerId: "trigger-kept" });
  });
});
