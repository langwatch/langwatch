/**
 * Runs an online evaluation's LLM judge in TypeScript through `ModelProviderApi.judgeStructured`
 * while the project has release_online_evaluations_editor on (ADR-238). Off, or when the flag
 * cannot be read, the run goes to langevals as before.
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type {
  EvaluatorApi,
  EvaluatorJudgeEngine,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { AiCallFailedError, type ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";

import {
  llmJudgeRequestOf,
  llmJudgeResultOf,
  llmJudgeSettingsOf,
  type LlmJudgeVerdict,
} from "../../../rules/evaluation-llm-judge.rules.ts";

const logger = createLogger("langwatch:evaluation:llm-judge");

export const ONLINE_EVALUATIONS_EDITOR_FLAG = "release_online_evaluations_editor" as const;

/** The feature the judge call names in the spend ledger; the evaluator's own model runs. */
const LLM_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** One judge call's ceiling, the provider's own retries included. */
const LLM_JUDGE_TIMEOUT_MS = 120_000;

type EvaluationLlmJudgeDeps = Readonly<{
  models: Pick<ModelProviderApi, "judgeStructured">;
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** The shared augmenter every judge's result runs through, so a leak is never hidden. */
  evaluators: Pick<EvaluatorApi, "augmentResult">;
}>;

export class EvaluationLlmJudgeService {
  static create(deps: EvaluationLlmJudgeDeps): EvaluationLlmJudgeService {
    return new EvaluationLlmJudgeService(deps);
  }

  private constructor(private readonly deps: EvaluationLlmJudgeDeps) {}

  /** Whether the project's LLM judges run here; an unreadable flag leaves them on langevals. */
  async isOn({ projectId }: { projectId: string }): Promise<boolean> {
    try {
      const organizationId = await this.deps.projects.findOrganizationId(projectId);
      if (!organizationId) return false;
      return await this.deps.flags.isEnabled(ONLINE_EVALUATIONS_EDITOR_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      logger.warn(
        { projectId, error: error instanceof Error ? error.message : String(error) },
        "Could not read whether the project runs the TypeScript LLM judge; running langevals",
      );
      return false;
    }
  }

  /**
   * One verdict. A provider failure after its retries records an error result; a refusal the
   * customer can fix (no provider for the model, media the model cannot read) is thrown.
   */
  async judge({
    projectId,
    evaluatorType,
    engine,
    settings,
    data,
    droppedCategories,
    signal,
  }: {
    projectId: string;
    evaluatorType: string;
    engine: EvaluatorJudgeEngine;
    settings: Record<string, unknown> | undefined;
    data: Record<string, unknown>;
    droppedCategories: string[];
    signal?: AbortSignal | undefined;
  }): Promise<SingleEvaluationResult> {
    const judgeSettings = llmJudgeSettingsOf({ resultType: engine.resultType, settings });
    const request = llmJudgeRequestOf({
      resultType: engine.resultType,
      settings: judgeSettings,
      data,
    });
    if (request.kind === "skip") return { status: "skipped", details: request.details };
    signal?.throwIfAborted();

    let answered: { object: LlmJudgeVerdict; costUsd: number | null };
    try {
      answered = await this.deps.models.judgeStructured({
        projectId,
        featureKey: LLM_JUDGE_FEATURE_KEY,
        ...(judgeSettings.model === undefined ? {} : { model: judgeSettings.model }),
        system: request.system,
        messages: request.messages,
        schema: request.schema,
        timeoutMs: LLM_JUDGE_TIMEOUT_MS,
      });
    } catch (error) {
      if (!AiCallFailedError.is(error)) throw error;
      const details = `The judge model call failed: ${error.originalErrorMessage}`;
      return { status: "error", error_type: "JudgeCallFailed", details, traceback: [] };
    }

    return this.deps.evaluators.augmentResult({
      evaluatorType,
      mappedData: data,
      settings,
      droppedCategories,
      result: llmJudgeResultOf({ engine, verdict: answered.object, costUsd: answered.costUsd }),
    });
  }
}
