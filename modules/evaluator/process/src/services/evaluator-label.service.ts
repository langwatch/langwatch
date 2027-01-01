import {
  EvaluatorLabelInvalidError,
  EvaluatorNotFoundError,
  EvaluatorVersionNotFoundError,
  checkEvaluatorLabel,
  type AssignEvaluatorLabelInput,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorLabel,
  type RemoveEvaluatorLabelInput,
} from "@langwatch/evaluator-contract";
import { toDate } from "@langwatch/time";

import type {
  EvaluatorRepository,
  EvaluatorVersionRecord,
  HeldEvaluatorWrites,
} from "../repositories/evaluator.repository.ts";
import { evaluatorAtVersion } from "../rules/evaluator-at-version.rules.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";

type Dependencies = {
  repository: EvaluatorRepository;
  versions: Pick<EvaluatorVersionService, "atLabelOrLatest">;
  /** Refuses a move or removal that would stop a gateway guardrail on the label. */
  guardrails: Pick<EvaluatorGuardrailCheckService, "assertKeepsRunning">;
};

/** Points deploy labels at evaluator versions and removes them (evaluator-versioning.feature). */
export class EvaluatorLabelService {
  static create(deps: Dependencies): EvaluatorLabelService {
    return new EvaluatorLabelService(deps);
  }

  private constructor(private readonly deps: Dependencies) {}

  async assignLabel(
    input: AssignEvaluatorLabelInput & { caller?: EvaluatorCaller },
  ): Promise<EvaluatorLabel> {
    const { projectId, evaluatorId, label, caller } = input;
    const { evaluatorId: _evaluatorId, ...assigned } = await this.deps.repository.holdGuardrails({
      evaluators: [{ id: evaluatorId, projectId }],
      write: async (held) => {
        const { id: versionId } = await this.assertAssignable(input);
        return held.assignLabel({
          projectId,
          evaluatorId,
          label,
          versionId,
          actorId: caller?.type === "user" ? caller.id : null,
        });
      },
    });
    return { ...assigned, updatedAt: toDate(assigned.updatedAt) };
  }

  /**
   * Refuses a move the write would refuse, so a preview does not offer it.
   * @returns the version the label would point at.
   */
  async assertAssignable({
    projectId,
    evaluatorId,
    label,
    version,
  }: AssignEvaluatorLabelInput): Promise<EvaluatorVersionRecord> {
    const check = checkEvaluatorLabel(label);
    if (!check.valid) throw new EvaluatorLabelInvalidError({ label, reason: check.reason });
    const evaluator = await this.require({ projectId, evaluatorId });
    const row = await this.deps.repository.findVersion({ projectId, evaluatorId, version });
    if (!row) throw new EvaluatorVersionNotFoundError({ evaluatorId, version });
    await this.deps.guardrails.assertKeepsRunning({
      before: await this.deps.versions.atLabelOrLatest({ evaluator, label }),
      after: evaluatorAtVersion({ evaluator, row }),
      label,
    });
    return row;
  }

  /** What follows the label runs the latest version once it is gone. */
  removeLabel(input: RemoveEvaluatorLabelInput): Promise<void> {
    return this.deps.repository.holdGuardrails({
      evaluators: [{ id: input.evaluatorId, projectId: input.projectId }],
      write: (held) => this.removeHeldLabel({ ...input, held }),
    });
  }

  private async removeHeldLabel({
    projectId,
    evaluatorId,
    label,
    held,
  }: RemoveEvaluatorLabelInput & { held: HeldEvaluatorWrites }): Promise<void> {
    const evaluator = await this.require({ projectId, evaluatorId });
    await this.deps.guardrails.assertKeepsRunning({
      before: await this.deps.versions.atLabelOrLatest({ evaluator, label }),
      after: await this.deps.versions.atLabelOrLatest({ evaluator, label: null }),
      label,
    });
    const removed = await held.removeLabel({ projectId, evaluatorId, label });
    if (!removed) throw new EvaluatorVersionNotFoundError({ evaluatorId, label });
  }

  private async require({
    projectId,
    evaluatorId,
  }: {
    projectId: string;
    evaluatorId: string;
  }): Promise<Evaluator> {
    const evaluator = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!evaluator) throw new EvaluatorNotFoundError(evaluatorId);
    return evaluator;
  }
}
