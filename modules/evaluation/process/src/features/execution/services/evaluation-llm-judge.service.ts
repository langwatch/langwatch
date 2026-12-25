import { createHash } from "node:crypto";

import {
  EvaluatorExecutionError,
  evaluatorFailureHintOf,
  evaluatorFailureOf,
  type EvaluatorFailure,
  providerErrorTextOf,
} from "@langwatch/evaluation-contract";
import type {
  EvaluatorApi,
  EvaluatorEngine,
  EvaluatorJudgeEngine,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
/**
 * Runs an LLM judge, for a monitor or a caller, through `ModelProviderApi.judgeStructured` while
 * the project has release_online_evaluations_editor on (ADR-238). Off or unreadable: langevals.
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { generate } from "@langwatch/ksuid";
import {
  AiCallFailedError,
  AiContentFilteredError,
  type JudgeUsage,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Trace } from "@langwatch/trace-contract";

import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import { llmJudgeExampleTurnsOf } from "../../../rules/evaluation-judge-examples.rules.ts";
import { judgeProviderNameOf } from "../../../rules/evaluation-judge-provider.rules.ts";
import { withJudgeTokens } from "../../../rules/evaluation-judge-tokens.rules.ts";
import { llmJudgeTokenBudgetOf } from "../../../rules/evaluation-llm-judge-budget.rules.ts";
import {
  callEngineReadingOf,
  callResultOf,
  sendsImage,
  sentFieldsOf,
} from "../../../rules/evaluation-llm-judge-call.rules.ts";
import {
  hasJudgeContent,
  llmJudgeRequestOf,
  llmJudgeResultOf,
  llmJudgeSettingsOf,
  type LlmJudgeVerdict,
} from "../../../rules/evaluation-llm-judge.rules.ts";
import {
  judgeStableContextOf,
  traceSystemInstructionsOf,
  promptCacheLifetimeMsOf,
} from "../../../rules/evaluation-prompt-cache.rules.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";

const logger = createLogger("langwatch:evaluation:llm-judge");

/** The feature the judge call names in the spend ledger; the evaluator's own model runs. */
const LLM_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** One judge call's ceiling, the provider's own retries included. */
const LLM_JUDGE_TIMEOUT_MS = 120_000;

/** A failed call no cause names; the log names the judge's model under the run's reference. */
const UNNAMED_FAILURE = "The judge model call failed. Run it again, or pick another model.";

/** A passing provider failure, retried later by the queue rather than inside the job's slot. */
function judgeProviderUnavailable({
  cause,
  failure,
  provider,
}: {
  cause: AiCallFailedError;
  failure: EvaluatorFailure;
  provider: string;
}): EvaluatorExecutionError {
  const message =
    failure.cause === "evaluator_rate_limited"
      ? failure.hint
      : "The judge model could not be reached";
  return new EvaluatorExecutionError(providerErrorTextOf({ provider, text: message }), {
    httpStatus: 503,
    retryable: true,
    reasons: [cause],
  });
}

/** The fields a refused verdict broke, e.g. a label outside the categories; names, never values. */
function schemaRefusalOf({
  failure,
  error,
}: {
  failure: EvaluatorFailure;
  error: AiCallFailedError;
}): string {
  if (failure.cause !== "evaluator_no_verdict") return "";
  const fields = /tool schema accepts \((.+)\)$/.exec(error.originalErrorMessage)?.[1];
  return fields ? ` What the judge got wrong: ${fields}.` : "";
}

/** The error result a failed judge call records, or the retryable refusal a queued one throws. */
function judgeCallFailure({
  error,
  queued,
  projectId,
  model,
}: {
  error: unknown;
  queued: boolean;
  projectId: string;
  model: string | undefined;
}): CausedEvaluationResult {
  if (AiContentFilteredError.is(error)) {
    const provider = judgeProviderNameOf(error.model ?? model);
    const text = evaluatorFailureHintOf("evaluator_content_filtered");
    const details = providerErrorTextOf({ provider, text });
    return {
      status: "error",
      error_type: "JudgeCallFailed",
      details,
      traceback: [],
      reason: "evaluator_content_filtered",
    };
  }
  if (!AiCallFailedError.is(error)) throw error;
  const provider = judgeProviderNameOf(error.model ?? model);
  const failure = evaluatorFailureOf(error.originalErrorMessage);
  // An empty account answers 429 too, but no retry refills it.
  const retryable = error.retryable && failure.cause !== "evaluator_out_of_credit";
  if (queued && retryable) throw judgeProviderUnavailable({ cause: error, failure, provider });
  // A provider's text can echo a key or the judged content: neither the run nor the log keeps it.
  const reference = generate("evaluation").toString();
  logger.warn(
    { projectId, reference, cause: failure.cause, model: error.model ?? model },
    "The LLM judge's model call failed",
  );
  const text = failure.cause === "evaluator_error" ? UNNAMED_FAILURE : failure.hint;
  const named = providerErrorTextOf({ provider, text });
  const details = `${named}${schemaRefusalOf({ failure, error })} (reference ${reference})`;
  return {
    status: "error",
    error_type: "JudgeCallFailed",
    details,
    traceback: [],
    reason: failure.cause,
    ...(error.costUsd !== undefined ? { cost: { currency: "USD", amount: error.costUsd } } : {}),
  };
}

type EvaluationLlmJudgeDeps = Readonly<{
  models: Pick<ModelProviderApi, "judgeStructured" | "assertEvaluatorModelEnabled">;
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** The shared augmenter every judge's result runs through, so a leak is never hidden. */
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  /** Whether a monitor's stable block repeats; without it, no cache marker is sent. */
  stableBlocks?: Pick<MonitorErrorRateService, "stableBlockRepeats" | "stableBlockSent">;
}>;

/** The run judged here, or handed on to the path it took before ADR-238. */
export type LlmJudgeHere =
  | { kind: "judged"; result: SingleEvaluationResult }
  | { kind: "elsewhere" };

const ELSEWHERE: LlmJudgeHere = { kind: "elsewhere" };

/** A monitor's stable block, by the digest of its text as sent (ADR-249). */
type StableBlock = { projectId: string; monitorId: string; digest: string };

/** The mapped data of a run: built-in evaluators read `default`, workflows `custom`. */
type LlmJudgeRunData = {
  type: string;
  data: Record<string, unknown>;
  /** Names the prompt may read beyond the canonical fields, which win on a shared name. */
  placeholders?: Record<string, unknown>;
};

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
    onlineEvaluation,
    systemInstructions,
  }: {
    projectId: string;
    evaluatorType: string;
    data: LlmJudgeRunData;
    /** The matched trace; its own system instructions join the stable context (ADR-249). */
    trace?: Pick<Trace, "spans"> | undefined;
    /** Those instructions, for a caller that holds them and not the trace. */
    systemInstructions?: string | undefined;
    /** The statement's variables; a built-in evaluator's data drops all but its own fields. */
    variables?: Readonly<Record<string, unknown>> | undefined;
    settings?: Record<string, unknown> | undefined;
    monitor?:
      | {
          id?: string;
          engine?: EvaluatorEngine | null | undefined;
          promptCache?: EvaluationMonitorPromptCache | undefined;
          queued?: boolean | undefined;
        }
      | undefined;
    droppedCategories: string[];
    signal?: AbortSignal | undefined;
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  }): Promise<LlmJudgeHere> {
    const reading = monitor
      ? ({ kind: "engine", engine: monitor.engine } as const)
      : callEngineReadingOf({ evaluatorType, settings });
    if (reading.kind !== "engine" || data.type !== "default") return ELSEWHERE;
    const { engine } = reading;
    if (engine?.kind !== "llm_judge") return ELSEWHERE;
    if (!monitor && sendsImage(data.data)) return ELSEWHERE;
    if (!(await this.isOn({ projectId }))) return ELSEWHERE;
    if (!monitor) {
      const refused = await this.callRefusalOf({ projectId, settings, data: data.data });
      if (refused) return { kind: "judged", result: refused };
    }
    const stable = judgeStableContextOf({
      variables,
      stableVariables: monitor?.promptCache?.stableVariables,
      instructions: systemInstructions ?? traceSystemInstructionsOf(trace?.spans),
    });
    const fields = monitor ? data.data : sentFieldsOf(data.data);
    const judged = { ...data.placeholders, ...stable.values, ...fields };
    const args = { projectId, evaluatorType, engine, settings, data: judged, signal };
    const monitorId = monitor?.id === undefined ? {} : { monitorId: monitor.id };
    const queued = monitor?.queued === true ? { queued: true } : {};
    const promptCache = {
      promptCache: {
        ...monitor?.promptCache,
        stableVariables: stable.names,
        contextOnly: stable.contextOnly,
      },
    };
    const result = await this.judge({
      ...args,
      ...monitorId,
      ...promptCache,
      ...queued,
      droppedCategories,
      onlineEvaluation,
    });
    return { kind: "judged", result: monitor ? result : callResultOf(result) };
  }

  /**
   * What langevals answers a call before asking a model: the thrown refusal of a model the project
   * did not enable, or a skip when input, output and contexts are empty, whatever else was sent.
   */
  private async callRefusalOf({
    projectId,
    settings,
    data,
  }: {
    projectId: string;
    settings: Record<string, unknown> | undefined;
    data: Record<string, unknown>;
  }): Promise<CausedEvaluationResult | undefined> {
    const model = settings?.model;
    if (typeof model === "string" && model) {
      await this.deps.models.assertEvaluatorModelEnabled({ projectId, model });
    }
    if (hasJudgeContent(data)) return undefined;
    return {
      status: "skipped",
      details: "No content to evaluate",
      reason: "evaluator_missing_field",
    };
  }

  /** The monitor's stable block by digest; none for a draft run or a request with no block. */
  private stableBlockOf({
    projectId,
    monitorId,
    stableText,
  }: {
    projectId: string;
    monitorId: string | undefined;
    stableText: string;
  }): StableBlock | undefined {
    if (!stableText || monitorId === undefined) return undefined;
    return { projectId, monitorId, digest: createHash("sha256").update(stableText).digest("hex") };
  }

  /**
   * The marker's lifetime: the rate's pick, kept only when the monitor sent this same stable block
   * within that lifetime, so a block that differs on every trace, or returns after its cache
   * expired, never pays the write premium.
   */
  private async cacheTtlOf({
    block,
    ttl,
  }: {
    block: StableBlock | undefined;
    ttl: EvaluationMonitorPromptCache["ttl"];
  }): Promise<EvaluationMonitorPromptCache["ttl"]> {
    if (!ttl || !block || !this.deps.stableBlocks) return undefined;
    const withinMs = promptCacheLifetimeMsOf(ttl);
    return (await this.deps.stableBlocks.stableBlockRepeats({ ...block, withinMs }))
      ? ttl
      : undefined;
  }

  /**
   * One verdict. A provider failure after its retries records an error result; a refusal the
   * customer can fix (no provider for the model, media the model cannot read) is thrown. A
   * queued run makes one attempt and throws a passing failure back to its queue.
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
    queued = false,
    onlineEvaluation,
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
    queued?: boolean;
    /** The online evaluation the call's spend row names (ADR-275). */
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  }): Promise<CausedEvaluationResult> {
    const judgeSettings = llmJudgeSettingsOf({ resultType: engine.resultType, settings });
    const budget = llmJudgeTokenBudgetOf(judgeSettings);
    const examples = llmJudgeExampleTurnsOf({ engine, budget });
    const request = llmJudgeRequestOf({
      resultType: engine.resultType,
      settings: { ...judgeSettings, maxTokens: budget - examples.tokens },
      data,
      stableVariables: promptCache?.stableVariables,
      contextOnly: promptCache?.contextOnly,
    });
    if (request.kind === "skip") {
      return { status: "skipped", details: request.details, reason: request.reason };
    }
    signal?.throwIfAborted();
    const block = this.stableBlockOf({ projectId, monitorId, stableText: request.stableText });
    const ttl = await this.cacheTtlOf({ block, ttl: promptCache?.ttl });

    let answered: { object: LlmJudgeVerdict; usage: JudgeUsage; costUsd: number | null };
    try {
      answered = await this.deps.models.judgeStructured({
        projectId,
        featureKey: LLM_JUDGE_FEATURE_KEY,
        ...(judgeSettings.model === undefined ? {} : { model: judgeSettings.model }),
        system: request.system,
        messages: [...examples.messages, ...request.messages],
        schema: request.schema,
        timeoutMs: LLM_JUDGE_TIMEOUT_MS,
        deterministic: true,
        ...(judgeSettings.temperature === undefined
          ? {}
          : { temperature: judgeSettings.temperature }),
        ...(judgeSettings.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: judgeSettings.reasoningEffort }),
        promptCache: {
          key: `${projectId}:${monitorId ?? "draft"}`,
          ...(ttl ? { ttl } : {}),
        },
        ...(signal ? { signal } : {}),
        ...(queued ? { maxRetries: 0 } : {}),
        ...(onlineEvaluation ? { onlineEvaluation } : {}),
      });
    } catch (error) {
      return judgeCallFailure({ error, queued, projectId, model: judgeSettings.model });
    }
    // Only a block the provider answered counts as sent; a refused call leaves no record.
    if (block && promptCache?.ttl) await this.deps.stableBlocks?.stableBlockSent(block);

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
