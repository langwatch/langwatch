import {
  EvaluatorInvalidTypeError,
  EvaluatorNotFoundError,
  EvaluatorWorkflowNotPublishedError,
  EvaluatorWorkflowVersionNotPublishedError,
  evaluatorWriteAuthorOf,
  type Evaluator,
  type EvaluatorCaller,
} from "@langwatch/evaluator-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type {
  EvaluatorRepository,
  HeldEvaluatorWrites,
} from "../repositories/evaluator.repository.ts";
import {
  FOLLOW_LATEST_COMMIT_MESSAGE,
  workflowPinCommitMessage,
} from "../rules/evaluator-workflow-pin.rules.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";

type WorkflowPinInput = {
  id: string;
  projectId: string;
  workflowVersionId?: string;
  caller?: EvaluatorCaller;
};

type HeldPin = { input: WorkflowPinInput; held: HeldEvaluatorWrites };

type Dependencies = {
  repository: Pick<EvaluatorRepository, "findById" | "holdGuardrails">;
  workflows: Pick<WorkflowApi, "getFields">;
  /** Refuses a change of version that would stop a gateway guardrail on the evaluator. */
  guardrails: Pick<EvaluatorGuardrailCheckService, "assertKeepsRunning">;
};

/**
 * Pins a workflow evaluator to a version of its workflow on purpose, or lets it follow again.
 * Spec: modules/evaluator/specs/evaluator-workflow-version.feature
 */
export class EvaluatorWorkflowPinService {
  readonly #deps: Dependencies;

  private constructor(deps: Dependencies) {
    this.#deps = deps;
  }

  static create(deps: Dependencies): EvaluatorWorkflowPinService {
    return new EvaluatorWorkflowPinService(deps);
  }

  /**
   * Pins the evaluator to the version its workflow publishes now, as a new evaluator version. A
   * named version (the one the editor offered) must be that published version, so a stale
   * editor never pins a draft or an older publish.
   */
  useWorkflowVersion(input: WorkflowPinInput): Promise<Evaluator> {
    return this.#deps.repository.holdGuardrails({
      evaluators: [input],
      write: (held) => this.#pinToPublished({ input, held }),
    });
  }

  /** Unpins the evaluator, as a new evaluator version; unchanged when it follows already. */
  followLatestWorkflowVersion(
    input: Omit<WorkflowPinInput, "workflowVersionId">,
  ): Promise<Evaluator> {
    return this.#deps.repository.holdGuardrails({
      evaluators: [input],
      write: (held) => this.#unpin({ input, held }),
    });
  }

  async #pinToPublished({ input, held }: HeldPin): Promise<Evaluator> {
    const evaluator = await this.#workflowEvaluator(input);
    const { published } = await this.#deps.workflows.getFields({
      workflowId: evaluator.workflowId!,
      projectId: input.projectId,
    });
    if (!published) {
      throw new EvaluatorWorkflowNotPublishedError({
        evaluatorId: evaluator.id,
        workflowId: evaluator.workflowId!,
      });
    }
    if (input.workflowVersionId && input.workflowVersionId !== published.id) {
      throw new EvaluatorWorkflowVersionNotPublishedError({
        evaluatorId: evaluator.id,
        workflowVersionId: input.workflowVersionId,
      });
    }
    if (evaluator.workflowVersionId === published.id) return evaluator;
    await this.#assertKeepsRunning({ evaluator, workflowVersionId: published.id });

    return held.update({
      id: evaluator.id,
      projectId: input.projectId,
      data: {},
      onWorkflowId: evaluator.workflowId!,
      workflowVersionId: published.id,
      commitMessage: workflowPinCommitMessage(published.version),
      author: evaluatorWriteAuthorOf(input.caller),
    });
  }

  async #unpin({ input, held }: HeldPin): Promise<Evaluator> {
    const evaluator = await this.#workflowEvaluator(input);
    if ((evaluator.workflowVersionId ?? null) === null) return evaluator;
    await this.#assertKeepsRunning({ evaluator, workflowVersionId: null });
    return held.update({
      id: evaluator.id,
      projectId: input.projectId,
      data: {},
      onWorkflowId: evaluator.workflowId!,
      workflowVersionId: null,
      commitMessage: FOLLOW_LATEST_COMMIT_MESSAGE,
      author: evaluatorWriteAuthorOf(input.caller),
    });
  }

  #assertKeepsRunning({
    evaluator,
    workflowVersionId,
  }: {
    evaluator: Evaluator;
    workflowVersionId: string | null;
  }): Promise<void> {
    return this.#deps.guardrails.assertKeepsRunning({
      before: evaluator,
      after: { ...evaluator, workflowVersionId },
    });
  }

  async #workflowEvaluator(input: { id: string; projectId: string }): Promise<Evaluator> {
    const evaluator = await this.#deps.repository.findById(input);
    if (!evaluator) throw new EvaluatorNotFoundError(input.id);
    if (evaluator.type !== "workflow" || !evaluator.workflowId) {
      throw new EvaluatorInvalidTypeError(evaluator.type);
    }
    return evaluator;
  }
}
