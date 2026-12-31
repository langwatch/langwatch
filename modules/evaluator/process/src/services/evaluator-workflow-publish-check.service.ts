import {
  EvaluatorGuardrailsStoppedError,
  type Evaluator,
  type EvaluatorWorkflowPublish,
} from "@langwatch/evaluator-contract";
import type { GatewayStoppedGuardrail } from "@langwatch/gateway-contract";

import type { EvaluatorChannels } from "../channels/evaluator.channels.ts";
import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import type { EvaluatorGuardrailCheckService } from "./evaluator-guardrail-check.service.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";

type Dependencies = {
  repository: Pick<EvaluatorRepository, "findById" | "findLabels">;
  versions: Pick<EvaluatorVersionService, "atLabelOrLatest">;
  attached: Pick<EvaluatorChannels["guardrails"], "listGuardrails">;
  guardrails: Pick<EvaluatorGuardrailCheckService, "findStopped" | "findRunning">;
};

/** An evaluator's version a guardrail may run: the one at a label, or the latest. */
type RunVersion = Readonly<{ version: Evaluator; label: string | undefined }>;

/**
 * The guardrails a workflow's publish or unpublish stops, at each evaluator's latest version and
 * labels: a new version can require more inputs, and an unpublished workflow answers no run.
 * Spec: modules/evaluator/specs/evaluator-guardrail-check.feature
 */
export class EvaluatorWorkflowPublishCheckService {
  static create(deps: Dependencies): EvaluatorWorkflowPublishCheckService {
    return new EvaluatorWorkflowPublishCheckService(deps);
  }

  private constructor(private readonly deps: Dependencies) {}

  /** @throws EvaluatorGuardrailsStoppedError naming the guardrails the publish would stop. */
  async assertPublishable({
    projectId,
    workflowId,
    workflowVersionId,
  }: EvaluatorWorkflowPublish): Promise<void> {
    const versions = await this.runVersionsOf({ projectId, workflowId });
    const following = versions.filter(
      ({ version }) => (version.workflowVersionId ?? null) === null,
    );
    const found = await Promise.all(
      following.map(async ({ version: before, label }) => {
        const after = { ...before, workflowVersionId };
        return { label, stopped: await this.deps.guardrails.findStopped({ before, after, label }) };
      }),
    );
    const guardrails = namesOf(found.map(({ stopped }) => stopped));
    if (guardrails.length === 0) return;
    const labels = found.flatMap(({ label, stopped }) => (label && stopped.length ? [label] : []));
    throw new EvaluatorGuardrailsStoppedError({
      workflowId,
      guardrails,
      labels: [...new Set(labels)],
    });
  }

  /** @throws EvaluatorGuardrailsStoppedError naming the guardrails that run the workflow. */
  async assertUnpublishable({
    projectId,
    workflowId,
  }: Omit<EvaluatorWorkflowPublish, "workflowVersionId">): Promise<void> {
    const versions = await this.runVersionsOf({ projectId, workflowId });
    const guardrails = namesOf(
      await Promise.all(
        versions.map(({ version: evaluator, label }) =>
          this.deps.guardrails.findRunning({ evaluator, label }),
        ),
      ),
    );
    if (guardrails.length === 0) return;
    throw new EvaluatorGuardrailsStoppedError({ workflowId, unpublishes: true, guardrails });
  }

  /** The versions on this workflow that a guardrail of the project may run. */
  private async runVersionsOf({
    projectId,
    workflowId,
  }: {
    projectId: string;
    workflowId: string;
  }): Promise<RunVersion[]> {
    const guardrails = await this.deps.attached.listGuardrails(projectId);
    const ids = [...new Set(guardrails.map(({ evaluatorId }) => evaluatorId))];
    const versions = await Promise.all(ids.map((id) => this.versionsOf({ projectId, id })));
    return versions
      .flat()
      .filter(({ version }) => version.type === "workflow" && version.workflowId === workflowId);
  }

  private async versionsOf({
    projectId,
    id,
  }: {
    projectId: string;
    id: string;
  }): Promise<RunVersion[]> {
    const evaluator = await this.deps.repository.findById({ id, projectId });
    if (!evaluator || evaluator.archivedAt) return [];
    const labels = await this.deps.repository.findLabels({ projectId, ids: [id] });
    return Promise.all(
      [undefined, ...labels.map(({ label }) => label)].map(async (label) => ({
        label,
        version: await this.deps.versions.atLabelOrLatest({ evaluator, label: label ?? null }),
      })),
    );
  }
}

/** The names of the guardrails found, each guardrail once. */
function namesOf(found: GatewayStoppedGuardrail[][]): string[] {
  return [...new Map(found.flat().map(({ id, name }) => [id, name])).values()];
}
