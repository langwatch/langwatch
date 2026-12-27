import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { FakeMonitorEvaluators } from "../../app/__tests__/monitor.fixture.ts";
import type { MonitorPromptRow } from "../../rules/monitor-prompt-conditions.rules.ts";
import { MonitorParametersService } from "../monitor-parameters.service.ts";

const JUDGE = "langevals/llm_boolean";
const row: MonitorPromptRow = {
  monitorId: "monitor_1",
  projectId: "project_1",
  enabled: false,
  checkType: JUDGE,
  parameters: { prompt: "{% if input %}Asked{% endif %}{% if contexts %}" },
  evaluatorId: null,
  evaluatorLabel: null,
  evaluator: null,
};
const ANSWERED = [
  {
    projectId: "project_1",
    monitorId: "monitor_1",
    enabled: false,
    tags: { closedConditions: 1, unclosedConditions: 1, otherTags: 0 },
  },
];
const evaluatorOf = (config: unknown) => ({ id: "evaluator_1", type: "evaluator", config });
const SAVED = { evaluatorType: JUDGE, settings: { prompt: "Is it right?" } };

function answersOf({
  isRecoveryDisabled = false,
  atProduction,
  ...changed
}: Partial<MonitorPromptRow> & { isRecoveryDisabled?: boolean; atProduction?: unknown }) {
  const evaluators = new FakeMonitorEvaluators();
  evaluators.labelled.evaluator_1 = { production: atProduction };
  const service = MonitorParametersService.create({
    evaluators,
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => isRecoveryDisabled }),
  });
  return service.promptConditionsOf([{ ...row, ...changed }]);
}

describe("the tags in a monitor's own judge prompt", () => {
  /** @scenario "A monitor's own judge prompt is counted only when it is what runs" */
  it.each([
    ["it has no saved evaluator", {}],
    ["its evaluator saves no settings", { evaluator: evaluatorOf({ evaluatorType: JUDGE }) }],
    [
      "its evaluator's top-level settings are not recovered",
      { evaluator: evaluatorOf({ prompt: "Right?" }), isRecoveryDisabled: true },
    ],
  ])("are answered when %s", async (_, changed) => {
    await expect(answersOf(changed)).resolves.toEqual(ANSWERED);
  });

  /** @scenario "A monitor's own judge prompt is counted only when it is what runs" */
  it.each([
    ["its evaluator saves its own settings", { evaluator: evaluatorOf(SAVED) }],
    ["its evaluator's top-level settings run", { evaluator: evaluatorOf({ prompt: "Right?" }) }],
    ["it runs another check", { checkType: "langevals/exact_match" }],
    ["its prompt holds no tag", { parameters: { prompt: "Right?", note: "{%" } }],
  ])("are not answered when %s", async (_, changed) => {
    await expect(answersOf(changed)).resolves.toEqual([]);
  });

  /** @scenario "A monitor's own judge prompt is counted only when it is what runs" */
  it("follow the version the monitor is pinned to, not the latest", async () => {
    const pinned = {
      evaluatorId: "evaluator_1",
      evaluatorLabel: "production",
      evaluator: evaluatorOf({ evaluatorType: JUDGE }),
    };

    await expect(answersOf({ ...pinned, atProduction: SAVED })).resolves.toEqual([]);
  });

  /** @scenario "Monitors pinned to the same deploy label share one read of its version" */
  it("reads each evaluator and label once, a few at a time", async () => {
    const reads: string[] = [];
    let inFlight = 0;
    let most = 0;
    const known = new FakeMonitorEvaluators(Array.from({ length: 30 }, (_, i) => `evaluator_${i}`));
    const service = MonitorParametersService.create({
      evaluators: {
        getById: (input) => known.getById(input),
        findById: async (input) => {
          reads.push(input.id);
          inFlight += 1;
          most = Math.max(most, inFlight);
          await Promise.resolve();
          inFlight -= 1;
          return known.findById(input);
        },
        atLabelOrLatest: async (input) => {
          inFlight += 1;
          most = Math.max(most, inFlight);
          await Promise.resolve();
          inFlight -= 1;
          return known.atLabelOrLatest(input);
        },
      },
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    });
    const rows = Array.from({ length: 300 }, (_, i) => ({
      ...row,
      monitorId: `monitor_${i}`,
      evaluatorId: `evaluator_${i % 30}`,
      evaluatorLabel: "production",
    }));

    await expect(service.promptConditionsOf(rows)).resolves.toHaveLength(300);
    expect(reads).toHaveLength(30);
    expect(known.versionReads).toHaveLength(30);
    expect(new Set(known.versionReads.map(([id, label]) => `${id} ${label}`)).size).toBe(30);
    expect(most).toBeLessThanOrEqual(8);
  });
});
