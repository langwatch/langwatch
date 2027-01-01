/**
 * What a Yes to switching an online evaluation on covers, as the service reads it.
 * @see specs/langy/langy-spending-confirmation.feature
 */
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { MonitorSpendingService } from "../monitor-spending.service.ts";

const NOW = new Date("2026-12-26T00:00:00.000Z");

const evaluator: Evaluator = {
  id: "evaluator_1",
  projectId: "project_1",
  name: "Order check",
  slug: null,
  type: "workflow",
  config: {},
  workflowId: "workflow_1",
  workflowVersionId: null,
  copiedFromEvaluatorId: null,
  archivedAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const monitor: MonitorWithEvaluator = {
  id: "monitor_1",
  projectId: "project_1",
  experimentId: null,
  evaluatorId: evaluator.id,
  checkType: "custom/workflow_1",
  name: "Orders",
  slug: "orders",
  executionMode: "ON_MESSAGE",
  enabled: false,
  preconditions: [],
  parameters: {},
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  dailyCapUsd: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};

/** What switching it on runs on, while its evaluator's workflow has this version published. */
async function runsOnWhile({ publishedId, saved }: { publishedId: string; saved: Evaluator }) {
  const service = MonitorSpendingService.create({
    monitors: { getById: async () => monitor, assertSwitchableOn: async () => undefined },
    saves: { assertCreatable: async () => undefined, assertPatchable: async () => undefined },
    estimates: { lastEstimate: async () => null },
    evaluators: createApiFixture<EvaluatorApi>({
      findById: async () => saved,
      atLabelOrLatest: async () => saved,
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({ resolveEnabledState: async () => "off" }),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization_1" }),
    switches: { readRecoveryDisabled: async () => false },
    workflows: createApiFixture<WorkflowApi>({
      findWorkflowFlags: async ({ workflowId }) => ({
        id: workflowId,
        name: "Order check",
        publishedId,
        isComponent: false,
        isEvaluator: true,
      }),
    }),
  });
  const { runsOn } = await service.previewEnable(
    { id: monitor.id, projectId: monitor.projectId },
    { askerId: "user_1" },
  );
  return runsOn;
}

describe("given an online evaluation judged by a workflow", () => {
  /** @scenario "A click does not cover a workflow version published since" */
  it("names the published version while the evaluator follows its workflow", async () => {
    const before = await runsOnWhile({ publishedId: "version_1", saved: evaluator });
    const after = await runsOnWhile({ publishedId: "version_2", saved: evaluator });

    expect(before).toMatchObject({ evaluator: { workflowVersionId: "version_1" } });
    expect(after).toMatchObject({ evaluator: { workflowVersionId: "version_2" } });
  });

  it("names the version the evaluator stays on, whatever is published", async () => {
    const saved = { ...evaluator, workflowVersionId: "version_1" };

    expect(await runsOnWhile({ publishedId: "version_2", saved })).toMatchObject({
      evaluator: { workflowVersionId: "version_1" },
    });
  });
});
