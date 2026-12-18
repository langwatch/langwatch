import type { AgentApi } from "@langwatch/agent-contract";

import type { WorkflowService } from "./workflow.service.ts";

type WorkflowStandaloneServiceOptions = {
  workflows: Pick<WorkflowService, "list">;
  agents: Pick<AgentApi, "listLinkedWorkflowIds">;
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
    const candidates = (await this.options.workflows.list({ projectId })).filter(
      (workflow) => !workflow.isEvaluator,
    );
    if (candidates.length === 0) return false;
    const agentRun = new Set(await this.options.agents.listLinkedWorkflowIds({ projectId }));
    return candidates.some((workflow) => !agentRun.has(workflow.id));
  }
}
