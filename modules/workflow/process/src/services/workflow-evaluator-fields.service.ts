import {
  WorkflowNotFoundError,
  WorkflowVersionNotFoundError,
  type WorkflowEvaluatorFields,
  type WorkflowVersion,
  type WorkflowVersionRef,
  type WorkflowWithVersion,
} from "@langwatch/workflow-contract";

import type { WorkflowRepository } from "../repositories/workflow.repository.ts";
import { WorkflowDslService } from "./workflow-dsl.service.ts";

/** The fields a workflow asks for and answers with when it runs as an evaluator. */
export class WorkflowEvaluatorFieldsService {
  private readonly dsl = WorkflowDslService.create();

  static create(options: { repository: WorkflowRepository }): WorkflowEvaluatorFieldsService {
    return new WorkflowEvaluatorFieldsService(options);
  }

  private constructor(private readonly options: { repository: WorkflowRepository }) {}

  /** At `versionId` when named, else at the current version; names the published version. */
  async getFields(input: {
    workflowId: string;
    projectId: string;
    versionId?: string | null;
  }): Promise<WorkflowEvaluatorFields> {
    const workflow = await this.options.repository.findById({
      id: input.workflowId,
      projectId: input.projectId,
      includeVersion: true,
    });
    if (!workflow) throw new WorkflowNotFoundError(input.workflowId, input.projectId);
    const named = await this.#versionOf({ workflow, id: input.versionId });
    if (input.versionId && !named) throw new WorkflowVersionNotFoundError(input.versionId);
    const published = await this.#versionOf({ workflow, id: workflow.publishedId });

    return {
      workflowId: workflow.id,
      workflowName: workflow.name,
      ...(workflow.icon ? { workflowIcon: workflow.icon } : {}),
      ...this.dsl.evaluatorFields((named ?? workflow.currentVersion)?.dsl),
      ...(named ? { version: refOf(named) } : {}),
      published: published ? refOf(published) : null,
    };
  }

  async #versionOf({
    workflow,
    id,
  }: {
    workflow: WorkflowWithVersion;
    id: string | null | undefined;
  }): Promise<WorkflowVersion | null> {
    if (!id) return null;
    return this.options.repository.findVersion({
      id,
      workflowId: workflow.id,
      projectId: workflow.projectId,
    });
  }
}

function refOf(version: WorkflowVersion): WorkflowVersionRef {
  return { id: version.id, version: version.version };
}
