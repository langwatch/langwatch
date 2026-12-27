import type {
  PublishedWorkflowAnswer,
  PublishWorkflowCommand,
  Workflow,
} from "@langwatch/workflow-contract";

import type { WorkflowPublicationReads } from "../app/workflow.app.ts";
import type { WorkflowEvaluators } from "../channels/workflow.channels.ts";
import type { WorkflowService } from "./workflow.service.ts";

type WorkflowPublicationOptions = Readonly<{
  publications: WorkflowPublicationReads;
  workflows: Pick<WorkflowService, "publish">;
  evaluators: WorkflowEvaluators;
}>;

/** A workflow's publication: the version it offers the Optimization Studio, and its flags. */
export class WorkflowPublicationService {
  static create(options: WorkflowPublicationOptions): WorkflowPublicationService {
    return new WorkflowPublicationService(options);
  }

  readonly #options: WorkflowPublicationOptions;

  private constructor(options: WorkflowPublicationOptions) {
    this.#options = options;
  }

  /**
   * Publishes a version once evaluator says no guardrail on an evaluator following it would stop.
   * @throws EvaluatorGuardrailsStoppedError when one would, and then nothing is published.
   */
  async publish(command: PublishWorkflowCommand): Promise<Workflow> {
    const { id: workflowId, projectId, versionId: workflowVersionId } = command;
    await this.#options.evaluators.assertWorkflowPublishable({
      projectId,
      workflowId,
      workflowVersionId,
    });
    return this.#options.workflows.publish(command);
  }

  async getPublished(input: {
    workflowId: string;
    projectId: string;
  }): Promise<PublishedWorkflowAnswer> {
    const workflow = await this.#options.publications.findFlags(input);
    const publishedWorkflow = await this.#options.publications.findVersion({
      versionId: workflow?.publishedId ?? "",
      projectId: input.projectId,
    });

    if (!publishedWorkflow) return { published: false };

    return {
      published: true,
      workflow: {
        ...publishedWorkflow,
        isComponent: workflow?.isComponent,
        isEvaluator: workflow?.isEvaluator,
      },
    };
  }
}
