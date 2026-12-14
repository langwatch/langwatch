/**
 * Copying an evaluator between projects. Shared by `evaluators.copy` and `monitors.copy`,
 * producing an independent, editable copy that keeps the source's engine (ADR-240).
 * Spec: specs/monitors/replicate-monitor-to-project.feature.
 */
import {
  EvaluatorNotFoundError,
  EvaluatorWorkflowVersionRequiredError,
  newEvaluatorId,
  type Evaluator,
} from "@langwatch/evaluator-contract";

/**
 * Workflow replication, which the process owns: a workflow evaluator's backing
 * workflow is copied with the studio DSL and version history the Workflow
 * feature keeps, none of which the Evaluator feature reaches into.
 */
type EvaluatorReplicationMembers = Readonly<{
  /**
   * Clones the workflow into the target project and answers the new workflow
   * id. Refuses a workflow with no saved version — an evaluator created
   * against one would be a structurally broken replica.
   */
  replicateEvaluatorWorkflow(
    input: Readonly<{ workflowId: string; sourceProjectId: string; targetProjectId: string }>,
  ): Promise<string>;
  /** Removes a workflow this replication created, when the evaluator insert fails. */
  deleteReplicatedWorkflow(
    input: Readonly<{ workflowId: string; projectId: string }>,
  ): Promise<void>;
}>;

/** One replication, from the source project into the target. */
type EvaluatorCopyCommand = Readonly<{
  evaluators: {
    findById(input: { id: string; projectId: string }): Promise<Evaluator | undefined>;
    create(input: {
      id: string;
      projectId: string;
      name: string;
      type: "evaluator" | "code" | "workflow";
      config: Record<string, unknown>;
      workflowId?: string;
      copiedFromEvaluatorId?: string;
      /** The source, whose engine the copy carries: failing answers, questions and reasons. */
      engineFrom?: Evaluator;
    }): Promise<Evaluator>;
  };
  evaluatorId: string;
  sourceProjectId: string;
  targetProjectId: string;
  newEvaluatorId?: string;
}>;

/**
 * Copies an evaluator, and the workflow backing it, between projects.
 * Constructed per request, because the workflow ports it delegates to resolve
 * their work from that request's context.
 */
export class EvaluatorReplicationService {
  private constructor(private readonly ports: EvaluatorReplicationMembers) {}

  static create(ports: EvaluatorReplicationMembers): EvaluatorReplicationService {
    return new EvaluatorReplicationService(ports);
  }

  /**
   * Copies an evaluator (and its backing workflow, for workflow-type
   * evaluators) into another project and returns the created evaluator.
   */
  async copyToProject({
    evaluators,
    evaluatorId,
    sourceProjectId,
    targetProjectId,
    newEvaluatorId: copyId = newEvaluatorId(),
  }: EvaluatorCopyCommand): Promise<Evaluator> {
    const source = await evaluators.findById({ id: evaluatorId, projectId: sourceProjectId });

    if (!source) throw new EvaluatorNotFoundError(evaluatorId);

    const newWorkflowId = await this.copyWorkflowFor({
      source,
      sourceProjectId,
      targetProjectId,
    });

    try {
      return await evaluators.create({
        id: copyId,
        projectId: targetProjectId,
        name: source.name,
        type: source.type,
        config: source.config === null ? {} : (source.config as Record<string, unknown>),
        workflowId: newWorkflowId ?? undefined,
        copiedFromEvaluatorId: source.id,
        engineFrom: source,
      });
    } catch (createError) {
      if (newWorkflowId) {
        await this.ports
          .deleteReplicatedWorkflow({ workflowId: newWorkflowId, projectId: targetProjectId })
          .catch(() => undefined);
      }

      throw createError;
    }
  }

  /**
   * The new workflow id for a workflow evaluator, or null for every other
   * type. Throws when a workflow evaluator names no workflow at all — the same
   * refusal the process makes for a workflow that has never been saved.
   */
  private async copyWorkflowFor({
    source,
    sourceProjectId,
    targetProjectId,
  }: Readonly<{
    source: Evaluator;
    sourceProjectId: string;
    targetProjectId: string;
  }>): Promise<string | null> {
    if (source.type !== "workflow") {
      return null;
    }

    if (!source.workflowId) throw new EvaluatorWorkflowVersionRequiredError(source.id);

    return this.ports.replicateEvaluatorWorkflow({
      workflowId: source.workflowId,
      sourceProjectId,
      targetProjectId,
    });
  }
}
