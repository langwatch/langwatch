import type {
  EvaluatorApi,
  EvaluatorEngine,
  EvaluatorVerdictEngine,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
/**
 * Runs an LLM judge, for a monitor or a caller, through `ModelProviderApi.judgeStructured`
 * (ADR-238), whatever the project's release_online_evaluations_editor says (ADR-292).
 * @see modules/evaluation/specs/evaluate-api-llm-judge.feature
 */
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { type JudgeUsage, type ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Trace } from "@langwatch/trace-contract";

import type { CausedEvaluationResult } from "../../../rules/evaluation-failure-cause.rules.ts";
import { llmJudgeExampleTurnsOf } from "../../../rules/evaluation-judge-examples.rules.ts";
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
import { withJudgeTokens } from "../../../rules/evaluation-judge-tokens.rules.ts";
import { withJudgedOn } from "../../../rules/evaluation-judged-on.rules.ts";
import {
  isLangevalsAzureCheck,
  type LangevalsAzureCheck,
} from "../../../rules/evaluation-langevals-azure.rules.ts";
import { llmJudgeTokenBudgetOf } from "../../../rules/evaluation-llm-judge-budget.rules.ts";
import {
  callResultOf,
  runEngineReadingOf,
  sentFieldsOf,
} from "../../../rules/evaluation-llm-judge-call.rules.ts";
import {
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
} from "../../../rules/evaluation-prompt-cache.rules.ts";
import { settledJudgeRunOf } from "../../../rules/evaluation-settled-judge.rules.ts";
import type { MonitorErrorRateService } from "../../monitors/services/monitor-error-rate.service.ts";
import {
  EvaluationAgentJudgeService,
  type EvaluationAgentJudgeDeps,
} from "./evaluation-agent-judge.service.ts";
import { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import {
  EvaluationJudgeCallRefusalService,
  type NamedJudgeModel,
} from "./evaluation-judge-call-refusal.service.ts";
import { EvaluationJudgeFailureService } from "./evaluation-judge-failure.service.ts";
import type { EvaluationJudgeMediaService } from "./evaluation-judge-media.service.ts";
import type { EvaluationMonitorPromptCache } from "./evaluation-monitor-judgments.service.ts";
import { EvaluationProjectChatModelsService } from "./evaluation-project-chat-models.service.ts";
import { EvaluationStableBlockService } from "./evaluation-stable-block.service.ts";

/** The feature the judge call names in the spend ledger; the evaluator's own model runs. */
const LLM_JUDGE_FEATURE_KEY = "evaluator.create_default";
/** One judge call's ceiling, the provider's own retries included. */
const LLM_JUDGE_TIMEOUT_MS = 120_000;

type EvaluationLlmJudgeDeps = Readonly<{
  models: Pick<
    ModelProviderApi,
    "judgeStructured" | "assertEvaluatorModelEnabled" | "getExecutionProviders"
  >;
  flags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** The shared augmenter every judge's result runs through, so a leak is never hidden. */
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  /** Reads the images and audio of the content, so none is judged as if it were not there. */
  media: Pick<EvaluationJudgeMediaService, "read">;
  /** Whether a monitor's stable block repeats; without it, no cache marker is sent. */
  stableBlocks?: Pick<MonitorErrorRateService, "stableBlockRepeats" | "stableBlockSent">;
  /** What an agent judge's tools read; a process that gives none runs no agent judge (ADR-293). */
  agent?: EvaluationAgentJudgeDeps;
  /** Whether the deployment names a langevals service; without one, no check is left to it. */
  hasLangevals?: boolean;
}>;

/** The run judged here, or handed on because its evaluator is not an LLM judge. */
export type LlmJudgeHere =
  | { kind: "judged"; result: SingleEvaluationResult }
  | { kind: "elsewhere" };

const ELSEWHERE: LlmJudgeHere = { kind: "elsewhere" };

/** Why a run on the agent engine is skipped while its project's editor flag is off. */
const AGENT_JUDGE_OFF: CausedEvaluationResult = {
  status: "skipped",
  details: "Agent judges are not turned on for this project",
  reason: "evaluator_cannot_run",
};

/** The mapped data of a run: built-in evaluators read `default`, workflows `custom`. */
type LlmJudgeRunData = {
  type: string;
  data: Record<string, unknown>;
  /** Names the prompt may read beyond the canonical fields, which win on a shared name. */
  placeholders?: Record<string, unknown>;
  /** Whether those names are content on their own, as on a guardrail that fails closed. */
  judgesPlaceholders?: true;
};

/** One judge run: the content, the engine, and the monitor and evaluation it is for. */
type LlmJudgeCall = Readonly<{
  projectId: string;
  evaluatorType: string;
  engine: EvaluatorVerdictEngine;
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
  /** The judged trace, or its id alone, which an agent judge's tools read. */
  trace?: Trace | undefined;
  traceId?: string | undefined;
}>;

type LlmJudgeAsk = Omit<
  LlmJudgeCall,
  "evaluatorType" | "settings" | "droppedCategories" | "traceMedia" | "queued"
> &
  Readonly<{
    settings: LlmJudgeSettings;
    queued: boolean;
    view: JudgeMediaView;
  }>;

type LlmJudgeAnswer = { object: LlmJudgeVerdict; usage: JudgeUsage; costUsd: number | null };

type LlmJudgeAsked =
  | Extract<LlmJudgeRequest, { kind: "skip" }>
  | { kind: "refused"; error: unknown }
  | { kind: "unanswered"; result: CausedEvaluationResult }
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

  private readonly failures = EvaluationJudgeFailureService.create();
  private readonly refusals: EvaluationJudgeCallRefusalService;
  private readonly stableBlocks: EvaluationStableBlockService;
  private readonly agent: EvaluationAgentJudgeService | undefined;

  private constructor(
    private readonly deps: EvaluationLlmJudgeDeps,
    private readonly editorFlag: EvaluationEditorFlagService,
  ) {
    this.refusals = EvaluationJudgeCallRefusalService.create(deps);
    this.stableBlocks = EvaluationStableBlockService.create(deps);
    this.agent = deps.agent && EvaluationAgentJudgeService.create(deps.agent);
  }

  /** Whether the project has the editor's judge options on; an unreadable flag is off. */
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

  /** A run's LLM or agent judge engine judged here; a run of any other engine is handed on. */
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
    traceId,
    onlineEvaluation,
    systemInstructions,
    traceMedia,
    isModelChecked = false,
  }: {
    projectId: string;
    evaluatorType: string;
    data: LlmJudgeRunData;
    /** The matched trace; its own system instructions join the stable context (ADR-249). */
    trace?: Trace | undefined;
    /** The trace's id, for a caller that holds no trace: an agent judge's tools read it. */
    traceId?: string | undefined;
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
    /** Whether the choice of the model just found that the project can call it. */
    isModelChecked?: boolean | undefined;
  }): Promise<LlmJudgeHere> {
    const reading = runEngineReadingOf({
      engine: monitor?.engine,
      evaluatorType,
      settings: savedSettings,
    });
    if (reading.kind !== "engine" || data.type !== "default") return ELSEWHERE;
    const { engine } = reading;
    if (engine.kind !== "llm_judge" && engine.kind !== "agent") return ELSEWHERE;
    if (engine.kind === "agent" && !(await this.isOn({ projectId }))) {
      return { kind: "judged", result: AGENT_JUDGE_OFF };
    }
    // A call that names no model runs, and is checked, on the catalogue's.
    const settings =
      monitor || savedSettings?.model
        ? savedSettings
        : { ...savedSettings, model: getLlmJudgeCatalogueModel(engine.resultType) };
    if (!isModelChecked) await this.assertModelEnabled({ projectId, settings });
    if (!monitor) {
      const check = this.refusals.checkCall({ settings, data });
      if (check.kind === "skip") return { kind: "judged", result: check.result };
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
      trace,
      traceId,
    });
    return { kind: "judged", result: monitor ? result : callResultOf(result) };
  }

  /**
   * Whether langevals answers the check because its model is on Azure (ADR-292): the NLP service
   * does not send the provider's API version or headers. With the editor flag on, none goes there.
   */
  async isLangevalsAzure({
    projectId,
    ...check
  }: LangevalsAzureCheck & { projectId: string }): Promise<boolean> {
    if (!this.deps.hasLangevals || !isLangevalsAzureCheck(check)) return false;
    return !(await this.isOn({ projectId }));
  }

  /** Refuses a model the project did not enable, before it is asked. */
  assertModelEnabled(named: NamedJudgeModel): Promise<void> {
    return this.refusals.assertModelEnabled(named);
  }

  /** The project's chat models, for one choice of the model a judge asks. */
  chatModelsOf({ projectId }: { projectId: string }): EvaluationProjectChatModelsService {
    return EvaluationProjectChatModelsService.create({ models: this.deps.models, projectId });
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
    const run = settledJudgeRunOf({
      settings: llmJudgeSettingsOf({ resultType: engine.resultType, settings }),
      data,
      traceMedia,
    });
    const media = await this.readMedia({
      projectId,
      settings: run.settings,
      data: run.data,
      stableVariables: promptCache?.stableVariables,
      traceMedia,
      signal,
    });
    const unread = judgeMediaSkipOf({ found: media.scan.found, outcomes: media.outcomes });
    if (unread.kind === "skip") return skippedResultOf(unread);

    const ask = (view: JudgeMediaView) => this.ask({ ...call, ...run, queued, engine, view });
    const first = await ask(judgeMediaViewOf(media));
    const deaf = first.kind === "refused" ? deafJudgeModelOf({ ...media, ...first }) : HEARS;
    const asked =
      deaf.kind === "deaf"
        ? await ask(judgeMediaViewOf({ ...media, deafModel: deaf.model }))
        : first;
    if (asked.kind === "skip") return skippedResultOf(asked);
    if (asked.kind === "unanswered") return asked.result;
    if (asked.kind === "refused") {
      const { error } = asked;
      return this.failures.resultOf({ error, queued, projectId, model: run.settings.model });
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
        list: { scoreFromList: run.settings.scoreFromList, data },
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
    engine,
    settings,
    data,
    view,
    monitorId,
    promptCache,
    queued,
    onlineEvaluation,
    signal,
    trace,
    traceId,
  }: LlmJudgeAsk): Promise<LlmJudgeAsked> {
    const budget = llmJudgeTokenBudgetOf({ ...settings, mediaTokens: view.tokens });
    const { skipOverMaxTokens, scoreFromList, maxTokens } = settings;
    const examples =
      engine.kind === "agent"
        ? { messages: [], tokens: 0 }
        : llmJudgeExampleTurnsOf({ engine, budget, isScored: !scoreFromList });
    const request = llmJudgeRequestOf({
      resultType: engine.resultType,
      settings: {
        ...settings,
        // A limit that skips is on the content alone, so examples take nothing of it.
        maxTokens: skipOverMaxTokens ? maxTokens : budget - examples.tokens,
      },
      data: { ...data, ...view.values },
      stableVariables: promptCache?.stableVariables,
      contextOnly: promptCache?.contextOnly,
      media: view,
    });
    if (request.kind === "skip") return request;
    signal?.throwIfAborted();
    const block = this.stableBlocks.blockOf({
      projectId,
      monitorId,
      stableText: request.stableText,
    });
    const ttl = await this.stableBlocks.ttlOf({ block, ttl: promptCache?.ttl });
    const call = {
      projectId,
      featureKey: LLM_JUDGE_FEATURE_KEY,
      ...(settings.model === undefined ? {} : { model: settings.model }),
      system: request.system,
      messages: [...examples.messages, ...request.messages],
      schema: request.schema,
      timeoutMs: LLM_JUDGE_TIMEOUT_MS,
      deterministic: true,
      ...(settings.temperature === undefined ? {} : { temperature: settings.temperature }),
      ...(settings.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: settings.reasoningEffort }),
      promptCache: { key: `${projectId}:${monitorId ?? "draft"}`, ...(ttl ? { ttl } : {}) },
      ...(signal ? { signal } : {}),
      ...(queued ? { maxRetries: 0 } : {}),
      ...(onlineEvaluation ? { onlineEvaluation } : {}),
    };

    let answered: LlmJudgeAnswer;
    let agentNote = "";
    try {
      if (engine.kind === "agent") {
        if (!this.agent) throw new Error("This process runs no agent judge");
        const run = { call, engine, content: data, maxTokens: budget, monitorId, trace, traceId };
        const looked = await this.agent.ask(run);
        if (looked.kind === "unanswered") return looked;
        ({ answered, note: agentNote } = looked);
      } else {
        answered = await this.deps.models.judgeStructured(call);
      }
    } catch (error) {
      return { kind: "refused", error };
    }
    if (block && promptCache?.ttl) await this.stableBlocks.sent(block);
    const note = [request.note, view.note, agentNote].filter(Boolean).join(" ");
    return { kind: "answered", answered, note, judgedOn: view.judgedOn };
  }
}
