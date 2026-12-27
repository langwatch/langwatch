import {
  EvaluatorGuardrailsStoppedError,
  type Evaluator,
  type EvaluatorWorkflowPublish,
} from "@langwatch/evaluator-contract";

import type { EvaluatorChannels } from "../channels/evaluator.channels.ts";
import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";

type Dependencies = {
  repository: Pick<EvaluatorRepository, "findById" | "findLabels">;
  versions: Pick<EvaluatorVersionService, "atLabelOrLatest">;
  attached: Pick<EvaluatorChannels["guardrails"], "listGuardrails">;
  guardrails: Pick<EvaluatorGuardrailCheckService, "findStopped">;
};

/**
 * What publishing a workflow version does to the guardrails on the evaluators that follow it, at
 * their latest version and at each label: a new version can require an input a guardrail lacks.
 * Spec: modules/evaluator/specs/evaluator-guardrail-check.feature
 */
export class EvaluatorWorkflowPublishCheckService {
  static create(deps: Dependencies): EvaluatorWorkflowPublishCheckService {
    return new EvaluatorWorkflowPublishCheckService(deps);
  }

  private constructor(private readonly deps: Dependencies) {}

  /** @throws EvaluatorGuardrailsStoppedError naming the guardrails the publish would stop. */
  async assertPublishable(publish: EvaluatorWorkflowPublish): Promise<void> {
    const { projectId, workflowId } = publish;
    const guardrails = await this.deps.attached.listGuardrails(projectId);
    const ids = [...new Set(guardrails.map(({ evaluatorId }) => evaluatorId))];
    const stopped = (
      await Promise.all(ids.map((id) => this.findStoppedOn({ ...publish, evaluatorId: id })))
    ).flat();
    if (stopped.length === 0) return;
    const names = new Map(stopped.map(({ id, name }) => [id, name]));
    throw new EvaluatorGuardrailsStoppedError({ workflowId, guardrails: [...names.values()] });
  }

  private async findStoppedOn({
    projectId,
    workflowId,
    workflowVersionId,
    evaluatorId,
  }: EvaluatorWorkflowPublish & { evaluatorId: string }) {
    const evaluator = await this.deps.repository.findById({ id: evaluatorId, projectId });
    if (!evaluator || evaluator.archivedAt) return [];
    const labels = await this.deps.repository.findLabels({ projectId, ids: [evaluatorId] });
    const stopped = await Promise.all(
      [undefined, ...labels.map(({ label }) => label)].map(async (label) => {
        const before = await this.deps.versions.atLabelOrLatest({
          evaluator,
          label: label ?? null,
        });
        if (!followsWorkflow({ evaluator: before, workflowId })) return [];
        const after = { ...before, workflowVersionId };
        return this.deps.guardrails.findStopped({ before, after, label });
      }),
    );
    return stopped.flat();
  }
}

/** Whether a version runs whatever its workflow publishes, so a publish changes it. */
function followsWorkflow({
  evaluator,
  workflowId,
}: {
  evaluator: Evaluator;
  workflowId: string;
}): boolean {
  return (
    evaluator.type === "workflow" &&
    evaluator.workflowId === workflowId &&
    (evaluator.workflowVersionId ?? null) === null
  );
}
