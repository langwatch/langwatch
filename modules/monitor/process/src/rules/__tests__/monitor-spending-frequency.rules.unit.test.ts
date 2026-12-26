/**
 * @vitest-environment node
 * @see specs/langy/langy-spending-confirmation.feature
 */
import type { Monitor, MonitorPatchInput } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import {
  conditionsChange,
  endRuleChange,
  scheduleChange,
} from "../monitor-spending-frequency.rules.ts";

const NOW = new Date("2026-12-26T00:00:00.000Z");
const HELLO = { field: "input", rule: "contains", value: "hello" };
const ORDER = { field: "input", rule: "contains", value: "order" };

const saved: Monitor = {
  id: "monitor-1",
  projectId: "project-1",
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Angry customers",
  slug: "angry-customers",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: {},
  mappings: null,
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
};
type Changes = MonitorPatchInput["changes"];

describe("conditionsChange", () => {
  const monitor = { ...saved, preconditions: [HELLO, ORDER] };

  /** @scenario "Raising the cost of an online evaluation that is on waits for a click" */
  it.each<[string, Changes["preconditions"], boolean]>([
    ["one is removed", [HELLO], false],
    ["one is replaced", [HELLO, { ...ORDER, value: "refund" }], false],
    ["all are removed", [], true],
    ["the empty object replaces them", {}, true],
  ])("names a change when %s", (_what, preconditions, isEmptied) => {
    expect(conditionsChange({ monitor, changes: { preconditions } })).toEqual([
      { kind: "conditions", isEmptied },
    ]);
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it.each<[string, Changes]>([
    ["one is added", { preconditions: [HELLO, ORDER, { ...HELLO, value: "late" }] }],
    [
      "they only move",
      { preconditions: [ORDER, { value: "hello", rule: "contains", field: "input" }] },
    ],
    ["none is named", {}],
  ])("names nothing when %s", (_what, changes) => {
    expect(conditionsChange({ monitor, changes })).toEqual([]);
  });
});

describe("scheduleChange", () => {
  const daily = { cron: "0 9 * * *", timezone: "Europe/Amsterdam" };
  const batch: Monitor = { ...saved, level: "batch", schedule: daily };
  const weekly = { ...daily, cron: "0 9 * * 1", windowDays: 7 };

  /** @scenario "A schedule that runs more often waits for a click" */
  it("names more runs and more days read", () => {
    const changeTo = (schedule: Changes["schedule"], monitor = batch) =>
      scheduleChange({ monitor, changes: { schedule } });

    expect(changeTo({ ...daily, cron: "0 * * * *" })).toEqual([
      { kind: "schedule", to: "more_runs" },
    ]);
    expect(changeTo(daily, { ...batch, schedule: weekly })).toEqual([
      { kind: "schedule", to: "more_runs" },
    ]);
    expect(changeTo({ ...daily, windowDays: 7 })).toEqual([{ kind: "schedule", to: "more_days" }]);
    expect(changeTo({ ...weekly, windowDays: 30 })).toEqual([
      { kind: "schedule", to: "more_days" },
    ]);
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it.each<[string, Changes["schedule"]]>([
    ["a rarer schedule", { ...daily, cron: "0 9 * * 1" }],
    ["another hour", { ...daily, cron: "30 17 * * *" }],
    ["another time zone", { ...daily, timezone: "UTC" }],
    ["the same schedule", daily],
    ["no schedule", null],
  ])("names nothing for %s", (_what, schedule) => {
    expect(scheduleChange({ monitor: batch, changes: { schedule } })).toEqual([]);
  });
});

describe("endRuleChange", () => {
  const quiet = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 30 };
  const conversation: Monitor = {
    ...saved,
    level: "conversation",
    query: "SELECT ConversationId, Input AS input FROM conversations",
    endRule: quiet,
    threadIdleTimeout: 1800,
  };

  /** @scenario "An end rule that ends conversations sooner or more often waits for a click" */
  it.each<[string, Changes]>([
    ["fewer quiet minutes", { endRule: { ...quiet, quietMinutes: 5 } }],
    ["a shorter idle timeout", { threadIdleTimeout: 60 }],
    ["an end on the attribute", { endRule: { ...quiet, onEndedAttribute: true } }],
    ["an end on a condition", { endRule: { ...quiet, alsoEndsWhen: "HasError" } }],
  ])("names a change for %s", (_what, changes) => {
    expect(endRuleChange({ monitor: conversation, changes })).toEqual([{ kind: "end_rule" }]);
  });

  /** @scenario "Lowering the cost of an online evaluation that is on asks for no click" */
  it.each<[string, Changes]>([
    ["more quiet minutes", { endRule: { ...quiet, quietMinutes: 60 } }],
    ["the same rule", { endRule: quiet }],
    ["a rule that never ends", { endRule: null }],
    ["another field", { name: "Upset customers" }],
  ])("names nothing for %s", (_what, changes) => {
    expect(endRuleChange({ monitor: conversation, changes })).toEqual([]);
  });

  /** @scenario "An end rule that ends conversations sooner or more often waits for a click" */
  it("names a change when one without a query stops waiting for quiet", () => {
    const thread: Monitor = { ...saved, level: "thread", threadIdleTimeout: 300 };

    expect(endRuleChange({ monitor: thread, changes: { threadIdleTimeout: null } })).toEqual([
      { kind: "end_rule" },
    ]);
    expect(
      endRuleChange({
        monitor: { ...thread, threadIdleTimeout: null },
        changes: { threadIdleTimeout: 300 },
      }),
    ).toEqual([]);
  });
});
