/**
 * Runs an online evaluation's LLM judge in TypeScript through `ModelProviderApi.judgeStructured`
 * while the project has release_online_evaluations_editor on (ADR-238). Off, or when the flag
 * cannot be read, the run goes to langevals as before.
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { createHash } from "node:crypto";

import type {
  EvaluatorApi,
  EvaluatorEngine,
  EvaluatorJudgeEngine,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import {
  AiCallFailedError,
  type JudgeUsage,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Trace } from "@langwatch/trace-contract";

import { withJudgeTokens } from "../../../rules/evaluation-judge-tokens.rules.ts";
import {
  llmJudgeRequestOf,
  llmJudgeResultOf,
  llmJudgeSettingsOf,
  type LlmJudgeVerdict,
} from "../../../rules/evaluation-llm-judge.rules.ts";
import { judgeStableContextOf } from "../../../rules/evaluation-prompt-cache.rules.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";

const logger = createLogger("langwatch:evaluation:llm-judge");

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
  /** Whether a monitor's stable block repeats; without it, no cache marker is sent. */
  stableBlocks?: Pick<MonitorErrorRateService, "stableBlockRepeats">;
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
    return new EvaluationLlmJudgeService(deps, EvaluationEditorFlagService.create(deps));
  }

  private constructor(
    private readonly deps: EvaluationLlmJudgeDeps,
    private readonly editorFlag: EvaluationEditorFlagService,
  ) {}

  /** Whether the project's LLM judges run here; an unreadable flag leaves them on langevals. */
  isOn({
    projectId,
    organizationOf,
  }: {
    projectId: string;
    /** A judge call's shared organization lookup; without one, the project's is read. */
    organizationOf?: () => Promise<string | undefined>;
  }): Promise<boolean> {
    return this.editorFlag.isOn(projectId, organizationOf);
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
    variables,
    trace,
  }: {
    projectId: string;
    evaluatorType: string;
    data: LlmJudgeRunData;
    /** The matched trace; its own system instructions join the stable context (ADR-249). */
    trace?: Pick<Trace, "spans"> | undefined;
    /** The statement's variables; a built-in evaluator's data drops all but its own fields. */
    variables?: Readonly<Record<string, unknown>> | undefined;
    settings?: Record<string, unknown> | undefined;
    monitor?:
      | {
          id?: string;
          engine?: EvaluatorEngine | null | undefined;
          promptCache?: EvaluationMonitorPromptCache | undefined;
        }
      | undefined;
    droppedCategories: string[];
    signal?: AbortSignal | undefined;
  }): Promise<LlmJudgeHere> {
    const engine = monitor?.engine;
    if (engine?.kind !== "llm_judge" || data.type !== "default") return ELSEWHERE;
    if (!(await this.isOn({ projectId }))) return ELSEWHERE;
    const stable = judgeStableContextOf({
      variables,
      stableVariables: monitor?.promptCache?.stableVariables,
      spans: trace?.spans,
    });
    const judged = { ...stable.values, ...data.data };
    const args = { projectId, evaluatorType, engine, settings, data: judged, signal };
    const monitorId = monitor?.id === undefined ? {} : { monitorId: monitor.id };
    const promptCache = {
      promptCache: {
        ...monitor?.promptCache,
        stableVariables: stable.names,
        contextOnly: stable.contextOnly,
      },
    };
    return {
      kind: "judged",
      result: await this.judge({ ...args, ...monitorId, ...promptCache, droppedCategories }),
    };
  }

  /**
   * The marker's lifetime: the rate's pick, kept only when the monitor sent this same stable block
   * in the last hour, so a block that differs on every trace never pays the write premium.
   */
  private async cacheTtlOf({
    projectId,
    monitorId,
    ttl,
    stableText,
  }: {
    projectId: string;
    monitorId: string | undefined;
    ttl: EvaluationMonitorPromptCache["ttl"];
    stableText: string;
  }): Promise<EvaluationMonitorPromptCache["ttl"]> {
    if (!ttl || !stableText || monitorId === undefined || !this.deps.stableBlocks) return undefined;
    const digest = createHash("sha256").update(stableText).digest("hex");
    const repeats = await this.deps.stableBlocks.stableBlockRepeats({
      projectId,
      monitorId,
      digest,
    });
    return repeats ? ttl : undefined;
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
    monitorId,
    promptCache,
  }: {
    projectId: string;
    evaluatorType: string;
    engine: EvaluatorJudgeEngine;
    /** The online evaluation judging; its calls share one prompt cache key (ADR-249). */
    monitorId?: string | undefined;
    /** What repeats across the monitor's traces and how long its cache lasts (ADR-249). */
    promptCache?: EvaluationMonitorPromptCache | undefined;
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
      stableVariables: promptCache?.stableVariables,
      contextOnly: promptCache?.contextOnly,
    });
    if (request.kind === "skip") return { status: "skipped", details: request.details };
    signal?.throwIfAborted();
    const ttl = await this.cacheTtlOf({
      projectId,
      monitorId,
      ttl: promptCache?.ttl,
      stableText: request.stableText,
    });

    let answered: { object: LlmJudgeVerdict; usage: JudgeUsage; costUsd: number | null };
    try {
      answered = await this.deps.models.judgeStructured({
        projectId,
        featureKey: LLM_JUDGE_FEATURE_KEY,
        ...(judgeSettings.model === undefined ? {} : { model: judgeSettings.model }),
        system: request.system,
        messages: request.messages,
        schema: request.schema,
        timeoutMs: LLM_JUDGE_TIMEOUT_MS,
        promptCache: {
          key: `${projectId}:${monitorId ?? "draft"}`,
          ...(ttl ? { ttl } : {}),
        },
        ...(signal ? { signal } : {}),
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

    const augmented = this.deps.evaluators.augmentResult({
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
    return withJudgeTokens({ result: augmented, usage: answered.usage });
  }
}
