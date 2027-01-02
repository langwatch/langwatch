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
  workflows: Pick<WorkflowService, "publish" | "unpublish" | "getById">;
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
   * With nothing published yet, no run is answered that could stop, so nothing is asked.
   * @throws EvaluatorGuardrailsStoppedError when one would, and then nothing is published.
   */
  async publish(command: PublishWorkflowCommand): Promise<Workflow> {
    const { id: workflowId, projectId, versionId: workflowVersionId } = command;
    return this.#options.publications.holdGuardrails({
      projectId,
      change: async (transaction) => {
        const flags = await this.#options.publications.findFlags({ workflowId, projectId });
        if (flags?.publishedId) {
          const publish = { projectId, workflowId, workflowVersionId };
          await this.#options.evaluators.assertWorkflowPublishable(publish);
        }
        return this.#options.workflows.publish(command, transaction);
      },
    });
  }

  /**
   * Withdraws the published version once evaluator says no guardrail runs an evaluator on it.
   * Writes nothing when none is published, so a publish made meanwhile is kept.
   * @throws EvaluatorGuardrailsStoppedError when one does, and then it stays published.
   */
  async unpublish(input: { id: string; projectId: string }): Promise<Workflow> {
    const workflow = { workflowId: input.id, projectId: input.projectId };
    return this.#options.publications.holdGuardrails({
      projectId: input.projectId,
      change: async (transaction) => {
        const flags = await this.#options.publications.findFlags(workflow);
        if (!flags?.publishedId) return this.#options.workflows.getById(input);
        await this.#options.evaluators.assertWorkflowUnpublishable(workflow);
        return this.#options.workflows.unpublish(input, transaction);
      },
    });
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
