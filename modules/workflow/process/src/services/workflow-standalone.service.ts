import type { AgentApi } from "@langwatch/agent-contract";

import type { WorkflowService } from "./workflow.service.ts";

type WorkflowStandaloneServiceOptions = {
  workflows: Pick<WorkflowService, "list">;
  agents: Pick<AgentApi, "listWorkflowConfigs">;
};

/**
 * Whether a project holds a workflow of its own: a live workflow that is neither flagged as an
 * evaluator nor run by an agent. The navigation lists Workflows only then.
 * Spec: modules/workflow/specs/workflow-service.feature
 */
export class WorkflowStandaloneService {
  static create(options: WorkflowStandaloneServiceOptions): WorkflowStandaloneService {
    return new WorkflowStandaloneService(options);
  }

  private constructor(private readonly options: WorkflowStandaloneServiceOptions) {}

  async hasStandalone({ projectId }: { projectId: string }): Promise<boolean> {
    const workflows = await this.options.workflows.list({ projectId });
    for (const workflow of workflows) {
      if (workflow.isEvaluator) continue;
      const agents = await this.options.agents.listWorkflowConfigs({
        projectId,
        workflowId: workflow.id,
      });
      if (agents.length === 0) return true;
    }
    return false;
  }
}
