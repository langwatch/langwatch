import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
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
  monitorId: "monitor_1",
  name: "Relevancy",
  hasQuery: false,
  projectId: "project_1",
  evaluatorId: "evaluator_1",
  evaluatorLabel: "production",
  executionMode: "ON_MESSAGE",
  parameters: { model: OWN },
  evaluator: { type: "evaluator", config: {} },
};

function serviceOver({
  row,
  atLabel,
  isRecoveryDisabled = false,
}: {
  row: MonitorModelRunRow;
  atLabel?: unknown;
  isRecoveryDisabled?: boolean;
}) {
  const evaluators = new FakeMonitorEvaluators();
  evaluators.labelled.evaluator_1 = { production: atLabel };
  return MonitorService.create({
    repository: createApiFixture<MonitorRepository>({
      findEnabledOnModels: async () => [row],
      findNamingModels: async () => [row],
    }),
    evaluators,
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (flag) =>
        isRecoveryDisabled && flag === "ops_evaluator_settings_recovery_disabled",
    }),
    users: createApiFixture<UserApi>({}),
    privacy: createApiFixture<DataPrivacyApi>({
      getPiiEvaluationAccess: async () => ({ kind: "available" }),
    }),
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

  describe("when the saved evaluator keeps its settings at the top level of its config", () => {
    const evaluator = { type: "evaluator", config: { model: SAVED } };
    const row = { ...pinned, evaluatorLabel: null, evaluator };

    /** @scenario "The settings recovery switch decides whose model a monitor runs" */
    it("runs the saved evaluator's settings while the recovery is on", async () => {
      await expect(serviceOver({ row }).findEnabledOnModels(input)).resolves.toMatchObject([
        { isOnOwnSettings: false, ownModels: [] },
      ]);
    });

    /** @scenario "The settings recovery switch decides whose model a monitor runs" */
    it("runs the monitor's own settings once operators switch the recovery off", async () => {
      const service = serviceOver({ row, isRecoveryDisabled: true });

      await expect(service.findEnabledOnModels(input)).resolves.toMatchObject([
        { isOnOwnSettings: true, ownModels: [OWN] },
      ]);
    });

    /** @scenario "The settings recovery switch decides whether a monitor counts on a model of its own" */
    it.each([
      { isRecoveryDisabled: false, counted: [] },
      {
        isRecoveryDisabled: true,
        counted: [{ model: OWN, projectId: "project_1", monitors: 1 }],
      },
    ])(
      "counts the monitor's own model as the switch says: $isRecoveryDisabled",
      async ({ isRecoveryDisabled, counted }) => {
        const service = serviceOver({ row, isRecoveryDisabled });

        await expect(service.countByOwnModel({ models: [OWN] })).resolves.toEqual(counted);
      },
    );

    /** @scenario "The settings recovery switch decides whose model a monitor runs" */
    it("runs settings the evaluator saves in their own place whatever the switch says", async () => {
      const nested = { type: "evaluator", config: { settings: { model: SAVED } } };
      const service = serviceOver({ row: { ...row, evaluator: nested }, isRecoveryDisabled: true });

      await expect(service.findEnabledOnModels(input)).resolves.toMatchObject([
        { isOnOwnSettings: false, ownModels: [] },
      ]);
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

  describe("when staff count the monitors on a model of their own", () => {
    const saved = { type: "evaluator", config: { settings: { model: SAVED } } };
    const counted = [{ model: OWN, projectId: "project_1", monitors: 1 }];

    /** @scenario "A monitor pinned to a deploy label counts on the model of that version" */
    it("counts it when the pinned version saves no settings and the latest does", async () => {
      const service = serviceOver({ row: { ...pinned, evaluator: saved }, atLabel: {} });

      await expect(service.countByOwnModel({ models: [OWN] })).resolves.toEqual(counted);
    });

    /** @scenario "A monitor pinned to a deploy label counts on the model of that version" */
    it("leaves it out when the pinned version saves its own settings and the latest does not", async () => {
      const service = serviceOver({ row: pinned, atLabel: saved.config });

      await expect(service.countByOwnModel({ models: [OWN] })).resolves.toEqual([]);
    });
  });
});
