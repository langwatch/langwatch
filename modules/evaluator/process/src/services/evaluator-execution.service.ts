import {
  CODE_EVALUATOR_CHECK_PREFIX,
  codeEvaluatorConfigSchema,
  evaluatorExecutionConfigSchema,
  EvaluatorInvalidConfigError,
  EvaluatorWorkflowNotFoundError,
  parseEvaluatorAddress,
  resolvedEvaluatorExecutionSchema,
  readVerdictEngine,
  savedEvaluatorSettingsOf,
  type Evaluator,
  type EvaluatorIdOrSlugInput,
  type ResolvedEvaluatorExecution,
} from "@langwatch/evaluator-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { WorkflowNotFoundError } from "@langwatch/workflow-contract";

import type { EvaluatorRepository } from "../repositories/evaluator.repository.ts";
import type { EvaluatorVersionService } from "./evaluator-version.service.ts";
import { EvaluatorWorkflowVersionService } from "./evaluator-workflow-version.service.ts";

export class EvaluatorExecutionService {
  private readonly workflowVersions: EvaluatorWorkflowVersionService;

  static create(options: {
    repository: EvaluatorRepository;
    workflows: WorkflowApi;
    versions: EvaluatorVersionService;
  }): EvaluatorExecutionService {
    return new EvaluatorExecutionService(options);
  }

  private constructor(
    private readonly options: {
      repository: EvaluatorRepository;
      workflows: WorkflowApi;
      versions: EvaluatorVersionService;
    },
  ) {
    this.workflowVersions = EvaluatorWorkflowVersionService.create(options);
  }

  /** `toxicity`, `toxicity:production` or `toxicity:2`: the suffix picks the version run. */
  async resolve(addressed: EvaluatorIdOrSlugInput): Promise<ResolvedEvaluatorExecution> {
    const { evaluator, version } = await this.#evaluatorAt(addressed);
    const input = { ...addressed, idOrSlug: parseEvaluatorAddress(addressed.idOrSlug).idOrSlug };

    const config = evaluatorExecutionConfigSchema.safeParse(evaluator.config);
    const settings = config.success ? config.data.settings : void 0;

    if (evaluator.type === "workflow" && evaluator.workflowId) {
      return this.resolveWorkflow({
        input,
        evaluatorId: evaluator.id,
        name: evaluator.name,
        workflowId: evaluator.workflowId,
        workflowVersionId: evaluator.workflowVersionId ?? null,
        settings,
        version,
      });
    }

    if (evaluator.type === "code") {
      const codeConfig = codeEvaluatorConfigSchema.safeParse(evaluator.config);
      if (!codeConfig.success) {
        throw new EvaluatorInvalidConfigError(input.idOrSlug);
      }

      return resolvedEvaluatorExecutionSchema.parse({
        evaluatorId: evaluator.id,
        name: evaluator.name,
        checkType: `${CODE_EVALUATOR_CHECK_PREFIX}${evaluator.id}`,
        settings,
        requiredFields: codeConfig.data.inputs.map((field) => field.identifier),
        version,
      });
    }

    const verdict = readVerdictEngine(evaluator);
    return resolvedEvaluatorExecutionSchema.parse({
      evaluatorId: evaluator.id,
      name: evaluator.name,
      checkType: config.success
        ? (config.data.evaluatorType ?? `evaluators/${input.idOrSlug}`)
        : `evaluators/${input.idOrSlug}`,
      settings: config.success ? savedEvaluatorSettingsOf(evaluator.config).settings : undefined,
      version,
      verdictEngine: verdict.kind === "fails_on_answers" ? verdict.engine : null,
    });
  }

  /** The evaluator at the address, and the version that runs: the pinned one, else the latest. */
  async #evaluatorAt(
    input: EvaluatorIdOrSlugInput,
  ): Promise<{ evaluator: Evaluator; version: number | null }> {
    const { evaluator, pinned } = await this.options.versions.resolve({
      projectId: input.projectId,
      address: input.idOrSlug,
      bySlug: true,
    });
    if (pinned !== null) return { evaluator, version: pinned };
    // One read of the latest version row, so the config that runs is the version recorded.
    const latest = await this.options.versions.atLabelOrLatest({ evaluator, label: null });
    return { evaluator: latest, version: latest.version ?? null };
  }

  private async resolveWorkflow({
    input,
    evaluatorId,
    name,
    workflowId,
    workflowVersionId,
    settings,
    version,
  }: {
    input: EvaluatorIdOrSlugInput;
    evaluatorId: string;
    name: string;
    workflowId: string;
    workflowVersionId: string | null;
    settings: Record<string, unknown> | undefined;
    version: number | null;
  }): Promise<ResolvedEvaluatorExecution> {
    try {
      // The fields the run asks for are the ones of the version it runs.
      const { fields } = await this.workflowVersions.fieldsAt({
        workflowId,
        projectId: input.projectId,
        versionId: workflowVersionId,
      });

      return resolvedEvaluatorExecutionSchema.parse({
        evaluatorId,
        name,
        checkType: `custom/${workflowId}`,
        settings,
        requiredFields: fields.map((field) => field.identifier),
        version,
      });
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) {
        throw new EvaluatorWorkflowNotFoundError(input.idOrSlug, workflowId);
      }

      throw error;
    }
  }
}
