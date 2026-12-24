/**
 * @vitest-environment node
 * @see modules/workflow/specs/workflow-service.feature
 */
import type { AgentApi } from "@langwatch/agent-contract";
import type { Workflow } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { WorkflowStandaloneService } from "../workflow-standalone.service.ts";
import type { WorkflowService } from "../workflow.service.ts";

const NOW = new Date("2026-12-16T00:00:00.000Z");

function workflow({ id, isEvaluator = false }: { id: string; isEvaluator?: boolean }): Workflow {
  return {
    id,
    projectId: "project_1",
    name: id,
    icon: null,
    description: null,
    latestVersionId: null,
    currentVersionId: null,
    publishedId: null,
    publishedById: null,
    copiedFromWorkflowId: null,
    isEvaluator,
    isComponent: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function serviceOver({
  workflows,
  agentWorkflowIds,
}: {
  workflows: Workflow[];
  agentWorkflowIds: string[];
}) {
  const asked: string[] = [];
  const service = WorkflowStandaloneService.create({
    workflows: { list: async () => workflows } satisfies Pick<WorkflowService, "list">,
    agents: {
      listLinkedWorkflowIds: async ({ projectId }) => {
        asked.push(projectId);
        return agentWorkflowIds;
      },
    } satisfies Pick<AgentApi, "listLinkedWorkflowIds">,
  });
  return { service, asked };
}

describe("whether a project holds a standalone workflow", () => {
  describe("when one live workflow is neither an evaluator nor run by an agent", () => {
    /** @scenario "A project holds a standalone workflow when one is neither an evaluator nor an agent's graph" */
    it("answers yes", async () => {
      const { service } = serviceOver({
        workflows: [
          workflow({ id: "agent_graph" }),
          workflow({ id: "judge", isEvaluator: true }),
          workflow({ id: "pipeline" }),
        ],
        agentWorkflowIds: ["agent_graph"],
      });

      expect(await service.hasStandalone({ projectId: "project_1" })).toBe(true);
    });
  });

  describe("when every live workflow backs an agent or an evaluator", () => {
    /** @scenario "A project whose workflows all back agents or evaluators has no standalone workflow" */
    it("answers no", async () => {
      const { service } = serviceOver({
        workflows: [workflow({ id: "agent_graph" }), workflow({ id: "judge", isEvaluator: true })],
        agentWorkflowIds: ["agent_graph"],
      });

      expect(await service.hasStandalone({ projectId: "project_1" })).toBe(false);
    });
  });

  describe("when many live workflows back agents", () => {
    /** @scenario "The standalone-workflow answer reads the agent links once per project" */
    it("asks agent once for the whole project", async () => {
      const ids = Array.from({ length: 50 }, (_, index) => `agent_graph_${index}`);
      const { service, asked } = serviceOver({
        workflows: ids.map((id) => workflow({ id })),
        agentWorkflowIds: ids,
      });

      expect(await service.hasStandalone({ projectId: "project_1" })).toBe(false);
      expect(asked).toEqual(["project_1"]);
    });
  });

  describe("when the project has no live workflow", () => {
    /** @scenario "A project with no workflows has no standalone workflow" */
    it("answers no without asking agent", async () => {
      const { service, asked } = serviceOver({ workflows: [], agentWorkflowIds: [] });

      expect(await service.hasStandalone({ projectId: "project_1" })).toBe(false);
      expect(asked).toEqual([]);
    });
  });
});
