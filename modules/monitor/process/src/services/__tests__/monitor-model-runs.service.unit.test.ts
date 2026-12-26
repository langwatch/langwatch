import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { FakeMonitorEvaluators } from "../../app/__tests__/monitor.fixture.ts";
import type { MonitorRepository } from "../../repositories/monitor.repository.ts";
import type { MonitorModelRunRow } from "../../rules/monitor-model-count.rules.ts";
import { MonitorService } from "../monitor.service.ts";

const OWN = "openai/gpt-5.4-nano";
const SAVED = "openai/gpt-6-luna";
const pinned: MonitorModelRunRow = {
  projectId: "project_1",
  evaluatorId: "evaluator_1",
  evaluatorLabel: "production",
  executionMode: "ON_MESSAGE",
  parameters: { model: OWN },
  evaluator: { type: "evaluator", config: {} },
};

function serviceOver({ row, atLabel }: { row: MonitorModelRunRow; atLabel: unknown }) {
  const evaluators = new FakeMonitorEvaluators();
  evaluators.labelled.evaluator_1 = { production: atLabel };
  return MonitorService.create({
    repository: createApiFixture<MonitorRepository>({ findEnabledOnModels: async () => [row] }),
    evaluators,
    featureFlags: createApiFixture<FeatureFlagApi>({}),
    users: createApiFixture<UserApi>({}),
    generateId: () => "monitor_1",
  });
}

describe("which model a monitor pinned to a deploy label runs", () => {
  const input = { models: [OWN], evaluatorIds: [] };

  describe("when the pinned version saves its own settings and the latest does not", () => {
    /** @scenario "A monitor pinned to a deploy label runs the model of that version" */
    it("does not answer the model left in the monitor's own settings", async () => {
      const service = serviceOver({ row: pinned, atLabel: { settings: { model: SAVED } } });

      await expect(service.findEnabledOnModels(input)).resolves.toMatchObject([{ ownModels: [] }]);
    });
  });

  describe("when the pinned version saves no settings and the latest does", () => {
    /** @scenario "A monitor pinned to a deploy label runs the model of that version" */
    it("answers the model of the monitor's own settings", async () => {
      const evaluator = { type: "evaluator", config: { settings: { model: SAVED } } };
      const service = serviceOver({ row: { ...pinned, evaluator }, atLabel: {} });

      await expect(service.findEnabledOnModels(input)).resolves.toMatchObject([
        { ownModels: [OWN], evaluatorLabel: "production" },
      ]);
    });
  });
});
