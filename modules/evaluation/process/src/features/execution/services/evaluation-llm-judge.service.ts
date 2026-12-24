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
import {
  type JudgeTraceMedia,
  judgeMediaScanOf,
} from "../../../rules/evaluation-judge-media-scan.rules.ts";
import {
  deafJudgeModelOf,
  type JudgeMediaRead,
  judgeMediaSkipOf,
  type JudgeMediaView,
  judgeMediaViewOf,
} from "../../../rules/evaluation-judge-media.rules.ts";
import { judgeProviderNameOf } from "../../../rules/evaluation-judge-provider.rules.ts";
import { withJudgeTokens } from "../../../rules/evaluation-judge-tokens.rules.ts";
import { withJudgedOn } from "../../../rules/evaluation-judged-on.rules.ts";
import {
  callEngineReadingOf,
  callResultOf,
  sentFieldsOf,
} from "../../../rules/evaluation-llm-judge-call.rules.ts";
import {
  hasJudgeContent,
  getLlmJudgeCatalogueModel,
  llmJudgeFieldNamesOf,
  type LlmJudgeRequest,
  llmJudgeRequestOf,
  llmJudgeResultOf,
  type LlmJudgeSettings,
  llmJudgeSettingsOf,
  llmJudgeTemplateOf,
  type LlmJudgeVerdict,
} from "../../../rules/evaluation-llm-judge.rules.ts";
import {
  judgeStableContextOf,
  traceSystemInstructionsOf,
  promptCacheLifetimeMsOf,
} from "../../../rules/evaluation-prompt-cache.rules.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationJudgeMediaService } from "./evaluation-judge-media.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";

const logger = createLogger("langwatch:evaluation:llm-judge");

/** The feature the judge call names in the spend ledger; the evaluator's own model runs. */
const LLM_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** One judge call's ceiling, the provider's own retries included. */
const LLM_JUDGE_TIMEOUT_MS = 120_000;

/** A failed call no cause names; the provider's own words are in the log under its reference. */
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
  // A provider's text can echo a key: it stays in the log, the run keeps its cause.
  const reference = generate("evaluation").toString();
  logger.warn(
    { projectId, reference, cause: failure.cause, providerMessage: error.originalErrorMessage },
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
  };
}

type EvaluationLlmJudgeDeps = Readonly<{
  models: Pick<ModelProviderApi, "judgeStructured" | "assertEvaluatorModelEnabled">;
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** The shared augmenter every judge's result runs through, so a leak is never hidden. */
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  /** Reads the images and audio of the content, so none is judged as if it were not there. */
  media: Pick<EvaluationJudgeMediaService, "read">;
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

/** One judge run: the content, the engine, and the monitor and evaluation it is for. */
type LlmJudgeCall = Readonly<{
  projectId: string;
  evaluatorType: string;
  engine: EvaluatorJudgeEngine;
  settings: Record<string, unknown> | undefined;
  data: Record<string, unknown>;
  droppedCategories: string[];
  /** The online evaluation judging; its calls share one prompt cache key (ADR-249). */
  monitorId?: string | undefined;
  /** What repeats across the monitor's traces and how long its cache lasts (ADR-249). */
  promptCache?: EvaluationMonitorPromptCache | undefined;
  /** The files of the trace's input and output, which its captured text leaves out. */
  traceMedia?: JudgeTraceMedia | undefined;
  signal?: AbortSignal | undefined;
  queued?: boolean;
  /** The online evaluation the call's spend row names (ADR-275). */
  onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
}>;

type LlmJudgeAsk = Pick<
  LlmJudgeCall,
  "projectId" | "data" | "monitorId" | "promptCache" | "signal" | "onlineEvaluation"
> &
  Readonly<{
    resultType: EvaluatorJudgeEngine["resultType"];
    settings: LlmJudgeSettings;
    queued: boolean;
    view: JudgeMediaView;
  }>;

type LlmJudgeAnswer = { object: LlmJudgeVerdict; usage: JudgeUsage; costUsd: number | null };

type LlmJudgeAsked =
  | Extract<LlmJudgeRequest, { kind: "skip" }>
  | { kind: "refused"; error: unknown }
  | {
      kind: "answered";
      answered: LlmJudgeAnswer;
      note: string;
      judgedOn: JudgeMediaView["judgedOn"];
    };

const HEARS = { kind: "hears" } as const;

function skippedResultOf({
  details,
  reason,
}: Extract<LlmJudgeRequest, { kind: "skip" }>): CausedEvaluationResult {
  return { status: "skipped", details, reason };
}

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
    settings: savedSettings,
    monitor,
    droppedCategories,
    signal,
    variables,
    trace,
    onlineEvaluation,
    systemInstructions,
    traceMedia,
  }: {
    projectId: string;
    evaluatorType: string;
    data: LlmJudgeRunData;
    /** The matched trace; its own system instructions join the stable context (ADR-249). */
    trace?: Pick<Trace, "spans"> | undefined;
    /** Those instructions, for a caller that holds them and not the trace. */
    systemInstructions?: string | undefined;
    /** The files of the trace's input and output, which its captured text leaves out. */
    traceMedia?: JudgeTraceMedia | undefined;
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
      : callEngineReadingOf({ evaluatorType, settings: savedSettings });
    if (reading.kind !== "engine" || data.type !== "default") return ELSEWHERE;
    const { engine } = reading;
    if (engine?.kind !== "llm_judge") return ELSEWHERE;
    if (!(await this.isOn({ projectId }))) return ELSEWHERE;
    // A call that names no model runs, and is checked, on the catalogue's, as in langevals.
    const settings =
      monitor || savedSettings?.model
        ? savedSettings
        : { ...savedSettings, model: getLlmJudgeCatalogueModel(engine.resultType) };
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
      traceMedia,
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

  /** The files of the fields the judge reads, or the skip of a field that is one unread file. */
  private async readMedia({
    projectId,
    settings,
    data,
    stableVariables,
    traceMedia,
    signal,
  }: {
    projectId: string;
    settings: LlmJudgeSettings;
    data: Record<string, unknown>;
    stableVariables: readonly string[] | undefined;
    traceMedia: JudgeTraceMedia | undefined;
    signal: AbortSignal | undefined;
  }): Promise<JudgeMediaRead> {
    const names = llmJudgeFieldNamesOf({ prompt: llmJudgeTemplateOf(settings), stableVariables });
    const scan = judgeMediaScanOf({ data, names, traceMedia });
    const { found } = scan;
    if (found.length === 0) return { scan, outcomes: [] };
    const { model } = settings;
    return { scan, outcomes: await this.deps.media.read({ found, projectId, model, signal }) };
  }

  /**
   * One verdict. A provider failure after its retries records an error result; a refusal the
   * customer can fix (no provider for the model, media the model cannot read) is thrown. A
   * queued run makes one attempt and throws a passing failure back to its queue.
   */
  async judge({
    evaluatorType,
    engine,
    settings,
    droppedCategories,
    traceMedia,
    queued = false,
    ...call
  }: LlmJudgeCall): Promise<CausedEvaluationResult> {
    const { projectId, data, promptCache, signal } = call;
    const judgeSettings = llmJudgeSettingsOf({ resultType: engine.resultType, settings });
    const media = await this.readMedia({
      projectId,
      settings: judgeSettings,
      data,
      stableVariables: promptCache?.stableVariables,
      traceMedia,
      signal,
    });
    const unread = judgeMediaSkipOf({ found: media.scan.found, outcomes: media.outcomes });
    if (unread.kind === "skip") return skippedResultOf(unread);

    const ask = (view: JudgeMediaView) =>
      this.ask({ ...call, queued, resultType: engine.resultType, settings: judgeSettings, view });
    const first = await ask(judgeMediaViewOf(media));
    const deaf = first.kind === "refused" ? deafJudgeModelOf({ ...media, ...first }) : HEARS;
    const asked =
      deaf.kind === "deaf"
        ? await ask(judgeMediaViewOf({ ...media, deafModel: deaf.model }))
        : first;
    if (asked.kind === "skip") return skippedResultOf(asked);
    if (asked.kind === "refused") {
      const { error } = asked;
      return judgeCallFailure({ error, queued, projectId, model: judgeSettings.model });
    }
    const { answered, note, judgedOn } = asked;
    const augmented = this.deps.evaluators.augmentResult({
      evaluatorType,
      mappedData: data,
      settings,
      droppedCategories,
      result: llmJudgeResultOf({
        engine,
        verdict: answered.object,
        costUsd: answered.costUsd,
        note,
      }),
    });
    return withJudgedOn({
      result: withJudgeTokens({ result: augmented, usage: answered.usage }),
      judgedOn,
    });
  }

  /** One model call over the content as the judge reads it, or why there is nothing to ask. */
  private async ask({
    projectId,
    resultType,
    settings,
    data,
    view,
    monitorId,
    promptCache,
    queued,
    onlineEvaluation,
    signal,
  }: LlmJudgeAsk): Promise<LlmJudgeAsked> {
    const request = llmJudgeRequestOf({
      resultType,
      settings,
      data: { ...data, ...view.values },
      stableVariables: promptCache?.stableVariables,
      contextOnly: promptCache?.contextOnly,
      media: view,
    });
    if (request.kind === "skip") return request;
    signal?.throwIfAborted();
    const block = this.stableBlockOf({ projectId, monitorId, stableText: request.stableText });
    const ttl = await this.cacheTtlOf({ block, ttl: promptCache?.ttl });

    let answered: LlmJudgeAnswer;
    try {
      answered = await this.deps.models.judgeStructured({
        projectId,
        featureKey: LLM_JUDGE_FEATURE_KEY,
        ...(settings.model === undefined ? {} : { model: settings.model }),
        system: request.system,
        messages: request.messages,
        schema: request.schema,
        timeoutMs: LLM_JUDGE_TIMEOUT_MS,
        deterministic: true,
        ...(settings.temperature === undefined ? {} : { temperature: settings.temperature }),
        ...(settings.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: settings.reasoningEffort }),
        promptCache: {
          key: `${projectId}:${monitorId ?? "draft"}`,
          ...(ttl ? { ttl } : {}),
        },
        ...(signal ? { signal } : {}),
        ...(queued ? { maxRetries: 0 } : {}),
        ...(onlineEvaluation ? { onlineEvaluation } : {}),
      });
    } catch (error) {
      return { kind: "refused", error };
    }
    // Only a block the provider answered counts as sent; a refused call leaves no record.
    if (block && promptCache?.ttl) await this.deps.stableBlocks?.stableBlockSent(block);
    const note = [request.note, view.note].filter(Boolean).join(" ");
    return { kind: "answered", answered, note, judgedOn: view.judgedOn };
  }
}
