/**
 * What a Yes to a change of an evaluator covers, as the service reads it.
 * @see specs/langy/langy-spending-confirmation.feature
 */
import type { Evaluator } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { EvaluatorSpendingService } from "../evaluator-spending.service.ts";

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
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
};

/** What a save of this evaluator runs on, while its workflow has this version published. */
async function runsOnWhile({ publishedId, saved }: { publishedId: string; saved: Evaluator }) {
  const service = EvaluatorSpendingService.create({
    evaluators: { getById: async () => saved },
    versions: {
      resolve: async () => {
        throw new Error("A save reads no older version");
      },
      atLabelOrLatest: async () => saved,
      summaries: async () => new Map(),
    },
    engines: { forSave: async () => ({}) },
    monitors: { findRunningByEvaluator: async () => [] },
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
  const { runsOn } = await service.previewUpdate({
    id: saved.id,
    projectId: saved.projectId,
    data: { name: "Order check 2" },
    caller: { type: "user", id: "user_1" },
  });
  return runsOn;
}

describe("given an evaluator on a workflow", () => {
  /** @scenario "A click does not cover a workflow version published since" */
  it("names the published version while the evaluator follows its workflow", async () => {
    const before = await runsOnWhile({ publishedId: "version_1", saved: evaluator });
    const after = await runsOnWhile({ publishedId: "version_2", saved: evaluator });

    expect(before).toMatchObject({ workflowVersionId: "version_1" });
    expect(after).toMatchObject({ workflowVersionId: "version_2" });
  });

  it("names the version it stays on, whatever is published", async () => {
    const saved = { ...evaluator, workflowVersionId: "version_1" };

    expect(await runsOnWhile({ publishedId: "version_2", saved })).toMatchObject({
      workflowVersionId: "version_1",
    });
  });
});
