import type {
  EvaluatorApi,
  EvaluatorEngine,
  EvaluatorJudgeEngine,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
/**
 * Runs an online evaluation's LLM judge in TypeScript through `ModelProviderApi.judgeStructured`
 * while the project has release_online_evaluations_editor on (ADR-238). Off, or when the flag
 * cannot be read, the run goes to langevals as before.
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { generate } from "@langwatch/ksuid";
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

/** The run judged here, or handed on to the path it took before ADR-238. */
export type LlmJudgeHere =
  | { kind: "judged"; result: SingleEvaluationResult }
  | { kind: "elsewhere" };

const ELSEWHERE: LlmJudgeHere = { kind: "elsewhere" };

/** The mapped data of a run: built-in evaluators read `default`, workflows `custom`. */
type LlmJudgeRunData = { type: string; data: Record<string, unknown> };

export class EvaluationLlmJudgeService {
  static create(deps: EvaluationLlmJudgeDeps): EvaluationLlmJudgeService {
    return new EvaluationLlmJudgeService(deps);
  }

  private constructor(private readonly deps: EvaluationLlmJudgeDeps) {}

  /** Whether the project's LLM judges run here; an unreadable flag leaves them on langevals. */
  async isOn({
    projectId,
    organizationOf,
  }: {
    projectId: string;
    /** A judge call's shared organization lookup; without one, the project's is read here. */
    organizationOf?: () => Promise<string | undefined>;
  }): Promise<boolean> {
    try {
      const organizationId = organizationOf
        ? await organizationOf()
        : await this.deps.projects.findOrganizationId(projectId);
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

  /** A run's LLM judge engine judged here where the project has it on, else handed on. */
  async judgeHere({
    projectId,
    evaluatorType,
    data,
    settings,
    monitor,
    droppedCategories,
    signal,
  }: {
    projectId: string;
    evaluatorType: string;
    data: LlmJudgeRunData;
    settings?: Record<string, unknown> | undefined;
    monitor?: { engine?: EvaluatorEngine | null | undefined } | undefined;
    droppedCategories: string[];
    signal?: AbortSignal | undefined;
  }): Promise<LlmJudgeHere> {
    const engine = monitor?.engine;
    if (engine?.kind !== "llm_judge" || data.type !== "default") return ELSEWHERE;
    if (!(await this.isOn({ projectId }))) return ELSEWHERE;
    const args = { projectId, evaluatorType, engine, settings, data: data.data, signal };
    return { kind: "judged", result: await this.judge({ ...args, droppedCategories }) };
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
      // A provider's text can echo a key: it stays in the log, the run keeps the reference.
      const reference = generate("evaluation").toString();
      logger.warn(
        { projectId, reference, providerMessage: error.originalErrorMessage },
        "The LLM judge's model call failed",
      );
      const details = `The judge model call failed (reference ${reference}).`;
      return { status: "error", error_type: "JudgeCallFailed", details, traceback: [] };
    }

    return this.deps.evaluators.augmentResult({
      evaluatorType,
      mappedData: data,
      settings,
      droppedCategories,
      result: llmJudgeResultOf({
        engine,
        verdict: answered.object,
        costUsd: answered.costUsd,
        note: request.note,
      }),
    });
  }
}
