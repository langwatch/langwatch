/**
 * Answers one LLM judge on Instant Evals through the judge leaf, before any provider lookup
 * (ADR-174 d1, 7, 9, 16); a refusal is an error result, never thrown. LangWatch's model is routed
 * under ADR-190's flag; a monitor's verdict is recalled and kept (ADR-189); extra asks: ADR-240.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import type { GuardrailCheckDirection } from "@langwatch/evaluation-contract";
import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { instantEvalJudgeModelOf } from "@langwatch/instant-eval-contract";
import {
  instantEvalOwnDecisionModelOf,
  GUARDRAIL_ROUTE,
  SEARCH_ROUTE,
  instantEvalUnavailableDecisionModelSkipOf,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCall,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { ProjectApi } from "@langwatch/project-contract";
import type { Trace } from "@langwatch/trace-contract";

import {
  decisionExtraQuestionsOf,
  withDecisionAnswers,
} from "../../../rules/evaluation-decision-questions.rules.ts";
import type { JudgeTraceMedia } from "../../../rules/evaluation-judge-media-scan.rules.ts";
import type { JudgeMediaView } from "../../../rules/evaluation-judge-media.rules.ts";
import { decisionJudgeResultOf } from "../../../rules/evaluation-judge-provider.rules.ts";
import { withJudgedOn } from "../../../rules/evaluation-judged-on.rules.ts";
import { instantEvalGuardrailSkipOf } from "../../../rules/instant-eval-guardrail-skip.rules.ts";
import { instantEvalJudgeInputsOf } from "../../../rules/instant-eval-judge-dispatch.rules.ts";
import {
  buildInstantEvalJudgeRequest,
  type InstantEvalJudge,
} from "../../../rules/instant-eval-judge-question.rules.ts";
import {
  instantEvalJudgeResult,
  instantEvalRecalledResultOf,
  instantEvalSkipResultOf,
} from "../../../rules/instant-eval-judge-result.rules.ts";
import { EvaluationDecisionMediaService } from "./evaluation-decision-media.service.ts";
import type { EvaluationJudgeMediaService } from "./evaluation-judge-media.service.ts";
import {
  EvaluationJudgeRefusalService,
  type EvaluationPlanReader,
} from "./evaluation-judge-refusal.service.ts";
import type { EvaluationLlmJudgeService } from "./evaluation-llm-judge.service.ts";
import type {
  EvaluationMonitorJudgmentsService,
  EvaluationMonitorRun,
} from "./evaluation-monitor-judgments.service.ts";

type EvaluationJudgingDeps = Readonly<{
  /** `routedSearchCall` is read only with a routed Instant flag on. */
  judges: Pick<InstantEvalJudgeApi, "judge" | "routedSearchCall">;
  /** The project's Instant Evals column: LangWatch's classifier or its own model (ADR-182). */
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel">;
  /** The shared augmenter every judge's result runs through, so a leak is never hidden. */
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  /** What the project's organization's flags say about LangWatch's hosted judge. */
  judgeRouting: EvaluationJudgeRouting;
  /** A monitor's kept verdicts, behind `release_instant_eval_results` (ADR-189 section 5). */
  monitorJudgments: Pick<EvaluationMonitorJudgmentsService, "recall" | "keep">;
  /** The project's organization, looked up at most once per judge call for every flag read. */
  projects: Pick<ProjectApi, "findOrganizationId">;
  /** Whether release_online_evaluations_editor is on; absent, no extra question is asked. */
  llmJudge?: Pick<EvaluationLlmJudgeService, "isOn"> | undefined;
  /** Reads the images and audio of the content for a decision model that takes them. */
  media: Pick<EvaluationJudgeMediaService, "read">;
  /** The organization's plan, read only on a $1 refusal; absent, the free words stand. */
  plans?: EvaluationPlanReader | undefined;
}>;

type RecallCall = Parameters<EvaluationJudgingDeps["monitorJudgments"]["recall"]>[0];
type DecisionResolution = Awaited<
  ReturnType<EvaluationJudgingDeps["decisionModels"]["resolveDecisionModel"]>
>;

/** The project and its organization, which every organization-ruled flag is read for. */
type EvaluationFlagTarget = { projectId: string; organizationId: string | undefined };

/** One Instant judge call, asking which route it sends. */
type InstantRouteCall = Readonly<{
  projectId: string;
  organizationOf: () => Promise<string | undefined>;
  text: string;
  questions: readonly InstantEvalQuestion[];
}>;

export type EvaluationJudgeRouting = Readonly<{
  /** The judge router flag (ADR-190 decision 8). */
  isRouted: (input: EvaluationFlagTarget) => Promise<boolean>;
  /**
   * The routed Instant flag (ADR-190 decision 14): yes or no questions on LangWatch Instant
   * (preview). With `isEveryCall`, the flag that routes the rest too (decision 18).
   */
  isInstantRouted: (input: EvaluationFlagTarget & { isEveryCall?: true }) => Promise<boolean>;
  /** Whether LangWatch switched its hosted model off for the organization, whatever its plan. */
  isHostedOff: (input: EvaluationFlagTarget) => Promise<boolean>;
}>;

/** A judge call's result, and the judgement it read when the classifier answered. */
type JudgedAnswer = {
  result: SingleEvaluationResult;
  judgement?: InstantEvalJudgement;
  judgedOn?: JudgeMediaView["judgedOn"];
};

const logger = createLogger("langwatch:evaluation:judging");

/** What an LLM-as-judge evaluator asks the router for; the table picks its slot and mode. */
const LLM_JUDGE_ROUTE: InstantEvalJudgeRouteRequest = { job: "llm_judge" };

/** A verdict with the files its judge did not read named after its details. */
function withUnreadNote({
  result,
  note,
}: {
  result: SingleEvaluationResult;
  note: string;
}): SingleEvaluationResult {
  if (!note || result.status !== "processed") return result;
  return { ...result, details: [result.details, note].filter(Boolean).join("\n\n") };
}

/** What a call carries only when it is so: the files read, the project's own model, the route. */
function judgeOptionsOf({
  resolved,
  route,
  parts,
}: {
  resolved: DecisionResolution;
  route: InstantEvalJudgeRouteRequest | undefined;
  parts: JudgeMediaView["parts"];
}): Pick<InstantEvalJudgeCall, "media" | "decisionModel" | "route"> {
  return {
    ...(parts.length === 0 ? {} : { media: parts }),
    ...(resolved.kind === "own" ? { decisionModel: instantEvalOwnDecisionModelOf(resolved) } : {}),
    ...(route ? { route } : {}),
  };
}

export class EvaluationJudgingService {
  private readonly decisionMedia: EvaluationDecisionMediaService;
  private readonly refusals: EvaluationJudgeRefusalService;

  private constructor(private readonly deps: EvaluationJudgingDeps) {
    this.decisionMedia = EvaluationDecisionMediaService.create(deps);
    this.refusals = EvaluationJudgeRefusalService.create(deps);
  }

  static create(deps: EvaluationJudgingDeps): EvaluationJudgingService {
    return new EvaluationJudgingService(deps);
  }

  async answer({
    judge,
    data,
    settings,
    droppedCategories,
    ...call
  }: {
    projectId: string;
    judge: InstantEvalJudge;
    data: Readonly<{ data: Record<string, unknown> }>;
    settings?: Record<string, unknown> | undefined;
    droppedCategories: string[];
    /** The decision model this judge picked; the resolver weighs it, the guards are unchanged. */
    decisionModel?: string | undefined;
    /** The judge picked LangWatch Evals (preview), so the router flag decides if it is routed. */
    isRoutable?: boolean | undefined;
    /** Only a queued monitor command carries one; it becomes the retry key (decision 9). */
    idempotencyKey?: string | undefined;
    guardrailDirection?: GuardrailCheckDirection | undefined;
    isGuardrail?: boolean | undefined;
    signal?: AbortSignal | undefined;
    /** Only a queued monitor's run carries one; with a trace, its verdict is kept (ADR-189). */
    monitor?: EvaluationMonitorRun | undefined;
    trace?: Pick<Trace, "trace_id" | "timestamps"> | undefined;
    /** The online evaluation the call's spend row names (ADR-275). */
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
    /** The files of the trace's input and output, which its captured text leaves out. */
    traceMedia?: JudgeTraceMedia | undefined;
  }): Promise<SingleEvaluationResult> {
    // One lookup per call, made only when a flag read needs it, never cached across calls.
    let organization: Promise<string | undefined> | undefined;
    const organizationOf = () =>
      (organization ??= this.deps.projects.findOrganizationId(call.projectId));
    const extraQuestions = await this.extraQuestionsOf({ ...call, judge, organizationOf });
    const {
      result,
      judgement,
      judgedOn = "text",
    } = await this.judged({
      ...call,
      judge,
      extraQuestions,
      organizationOf,
      mappedData: data.data,
    });
    const augmented = this.deps.evaluators.augmentResult({
      evaluatorType: judge.evaluatorType,
      mappedData: data.data,
      settings,
      droppedCategories,
      result,
    });
    if (!judgement) return augmented;
    const answered = withDecisionAnswers({
      result: augmented,
      verdictQuestion: judge.settings.prompt,
      extraQuestions,
      judgement,
    });
    // Only a monitor's run records what it was judged on; a caller parses the fields it knows.
    return call.monitor ? withJudgedOn({ result: answered, judgedOn }) : answered;
  }

  /**
   * A monitor's decision engine asks its questions and reasons while the project has
   * release_online_evaluations_editor on; any other run asks the verdict question alone.
   */
  private async extraQuestionsOf({
    projectId,
    judge,
    monitor,
    organizationOf,
  }: {
    projectId: string;
    judge: InstantEvalJudge;
    monitor?: EvaluationMonitorRun | undefined;
    organizationOf: () => Promise<string | undefined>;
  }): Promise<InstantEvalQuestion[]> {
    const extra = decisionExtraQuestionsOf({
      engine: monitor?.engine,
      verdictInstructions: judge.settings.prompt,
    });
    if (extra.length === 0 || !this.deps.llmJudge) return [];
    return (await this.deps.llmJudge.isOn({ projectId, organizationOf })) ? extra : [];
  }

  /** Whether the resolved model may judge, or the skip that says why it may not. */
  private async offerOf({
    resolved,
    projectId,
    organizationOf,
  }: {
    resolved: DecisionResolution;
    projectId: string;
    organizationOf: () => Promise<string | undefined>;
  }): Promise<{ kind: "offered" } | { kind: "none"; result: SingleEvaluationResult }> {
    // A broken own key never falls back to LangWatch's classifier (ADR-182 decision 9).
    if (resolved.kind === "own_unavailable") {
      const result = instantEvalSkipResultOf(instantEvalUnavailableDecisionModelSkipOf(resolved));
      return { kind: "none", result: decisionJudgeResultOf({ resolved, result }) };
    }
    if (resolved.kind !== "langwatch") return { kind: "offered" };
    // An organization LangWatch keeps on its own models never reaches the hosted judge.
    const organizationId = await organizationOf();
    const isOff = await this.deps.judgeRouting.isHostedOff({ projectId, organizationId });
    return isOff
      ? { kind: "none", result: instantEvalSkipResultOf("classifier_not_configured") }
      : { kind: "offered" };
  }

  private async judged({
    projectId,
    judge,
    extraQuestions,
    organizationOf,
    mappedData,
    idempotencyKey,
    guardrailDirection,
    isGuardrail: isGuardrailRun = false,
    signal,
    decisionModel,
    isRoutable = false,
    monitor,
    trace,
    onlineEvaluation,
    traceMedia,
  }: {
    projectId: string;
    judge: InstantEvalJudge;
    extraQuestions: readonly InstantEvalQuestion[];
    organizationOf: () => Promise<string | undefined>;
    mappedData: Record<string, unknown>;
    idempotencyKey?: string | undefined;
    guardrailDirection?: GuardrailCheckDirection | undefined;
    isGuardrail?: boolean | undefined;
    signal?: AbortSignal | undefined;
    decisionModel?: string | undefined;
    isRoutable?: boolean | undefined;
    monitor?: EvaluationMonitorRun | undefined;
    trace?: Pick<Trace, "trace_id" | "timestamps"> | undefined;
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
    traceMedia?: JudgeTraceMedia | undefined;
  }): Promise<JudgedAnswer> {
    const guardrailSkip = instantEvalGuardrailSkipOf({ direction: guardrailDirection });
    if (guardrailSkip.kind === "skipped") return { result: guardrailSkip.result };

    const { prompt } = judge.settings;
    let resolution: Promise<DecisionResolution> | undefined;
    const resolve = () =>
      (resolution ??= this.deps.decisionModels.resolveDecisionModel({
        projectId,
        ...(decisionModel === undefined ? {} : { model: decisionModel }),
      }));
    const media = await this.decisionMedia.read({
      projectId,
      data: mappedData,
      prompt,
      traceMedia,
      hostedName: isRoutable ? "LangWatch Evals (preview)" : "LangWatch Instant (preview)",
      isOn: async () => (await this.deps.llmJudge?.isOn({ projectId, organizationOf })) ?? false,
      resolve,
      signal,
    });
    if (media.kind === "skip") return { result: media.result };
    const { view } = media;

    const inputs = instantEvalJudgeInputsOf({ data: { ...mappedData, ...view.values }, prompt });
    const request = buildInstantEvalJudgeRequest({ judge, inputs, extraQuestions });
    if (request.kind === "nothing_to_judge") {
      return { result: instantEvalSkipResultOf("nothing_to_judge") };
    }
    if (request.kind === "no_room_for_text") {
      return { result: instantEvalSkipResultOf("classifier_input_too_large") };
    }

    const resolved = await resolve();
    const offered = await this.offerOf({ resolved, projectId, organizationOf });
    if (offered.kind === "none") return { result: offered.result };
    const { route, recall } = await this.recalled({
      projectId,
      organizationOf,
      // A verdict is kept by the text it read, which does not tell one image from another.
      monitor: view.parts.length === 0 ? monitor : undefined,
      traceId: trace?.trace_id,
      occurredAt: trace?.timestamps.started_at,
      question: request.question,
      inputs,
      resolved,
      isRoutable,
      isGuardrail: guardrailDirection !== undefined || isGuardrailRun,
      text: request.text,
      questions: request.questions,
    });
    // A kept verdict holds the verdict question's answer only, so extra questions judge afresh.
    if (recall.kind === "recalled" && extraQuestions.length === 0) {
      const recalled = instantEvalRecalledResultOf({ judge, verdict: recall.verdict });
      return { result: withUnreadNote({ result: recalled, note: view.note }) };
    }
    const answer = await this.deps.judges.judge({
      projectId,
      text: request.text,
      questions: request.questions,
      ...(idempotencyKey === undefined ? {} : { requestKey: idempotencyKey }),
      onlineEvaluation,
      ...(signal === undefined ? {} : { signal }),
      ...judgeOptionsOf({ resolved, route, parts: view.parts }),
    });
    if (answer.outcome === "refused") {
      return { result: await this.refusals.resultOf({ answer, projectId, organizationOf }) };
    }
    await this.keepMissed({ recall, answer });
    const { judgement, priceUsd } = answer;
    const result = instantEvalJudgeResult({ judge, judgement, priceUsd });
    const noted = withUnreadNote({ result, note: view.note });
    return {
      result: decisionJudgeResultOf({ resolved, result: noted }),
      judgement,
      judgedOn: view.judgedOn,
    };
  }

  /** A call answered unrouted is never kept under the routed key (ADR-189). */
  private async keepMissed({
    recall,
    answer,
  }: {
    recall: Awaited<ReturnType<EvaluationMonitorJudgmentsService["recall"]>>;
    answer: { judgement: InstantEvalJudgement; isRouteDropped?: true };
  }): Promise<void> {
    if (recall.kind !== "missed" || answer.isRouteDropped) return;
    await this.deps.monitorJudgments.keep({
      judgment: recall.judgment,
      judgement: answer.judgement,
    });
  }

  /**
   * Decides routing first, then recalls, so a verdict is recalled only from the judge used.
   * One route at most: a guardrail's own, else `llm_judge`, else `search` (ADR-190 decision 18).
   */
  private async recalled({
    resolved,
    isRoutable,
    isGuardrail,
    text,
    questions,
    ...call
  }: Omit<RecallCall, "judgeModel"> & {
    resolved: DecisionResolution;
    isRoutable: boolean;
    isGuardrail: boolean;
    text: string;
    questions: readonly InstantEvalQuestion[];
  }) {
    const route = await this.routeOf({ resolved, isRoutable, isGuardrail, text, questions, call });
    const recall = await this.deps.monitorJudgments.recall({
      ...call,
      judgeModel: instantEvalJudgeModelOf({
        resolution: resolved,
        ...(route ? { route } : {}),
      }),
    });
    return { route, recall };
  }

  private async routeOf({
    resolved,
    isRoutable,
    isGuardrail,
    text,
    questions,
    call,
  }: {
    resolved: DecisionResolution;
    isRoutable: boolean;
    isGuardrail: boolean;
    text: string;
    questions: readonly InstantEvalQuestion[];
    call: Pick<RecallCall, "projectId" | "organizationOf">;
  }): Promise<InstantEvalJudgeRouteRequest | undefined> {
    // Never an own decision model: only LangWatch's hosted model is routed.
    if (resolved.kind !== "langwatch") return undefined;
    // A guardrail has 0.8 s or 5 s to answer: it asks one backend, or keeps what it had.
    const guardrail = isGuardrail
      ? await this.guardrailRouteOf({ ...call, text, questions })
      : undefined;
    if (guardrail) return guardrail;
    if (
      isRoutable &&
      (await this.deps.judgeRouting.isRouted({
        projectId: call.projectId,
        organizationId: await call.organizationOf(),
      }))
    ) {
      return LLM_JUDGE_ROUTE;
    }
    if (isGuardrail) return undefined;
    return this.instantRouteOf({ ...call, text, questions });
  }

  /**
   * The guardrail route behind the every-call flag, or with no flag read where no hosted
   * classifier can answer. The leaf is asked first: it reads its own table, the flag is a store.
   */
  private async guardrailRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
  }: InstantRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    const { judgeRouting, judges } = this.deps;
    let isLeafRead = false;
    try {
      const routed = await judges.routedSearchCall({
        text,
        questions,
        coverage: "every_call",
        isGuardrail: true,
      });
      isLeafRead = true;
      if (routed.outcome !== "routed") return undefined;
      if (routed.isOnlyAnswer) return GUARDRAIL_ROUTE;
      const organizationId = await organizationOf();
      const isFlagged = await judgeRouting.isInstantRouted({
        projectId,
        organizationId,
        isEveryCall: true,
      });
      return isFlagged ? GUARDRAIL_ROUTE : undefined;
    } catch (error) {
      logger.warn({ error, projectId, isLeafRead }, "routed guardrail read failed");
      // Past the leaf's answer a hosted classifier is there to ask; before it none may be, and a
      // call with no route would then take the search plan, which can ask a second model.
      return isLeafRead ? undefined : GUARDRAIL_ROUTE;
    }
  }

  /**
   * A leaf read that throws leaves the call unrouted, as runs and the door do. A flag read that
   * throws is off, and the leaf is still asked: it may have no classifier and route anyway.
   */
  private async instantRouteOf({
    projectId,
    organizationOf,
    text,
    questions,
  }: InstantRouteCall): Promise<InstantEvalJudgeRouteRequest | undefined> {
    try {
      const { isEveryCall, isFlagged } = await this.instantFlagsOf({ projectId, organizationOf });
      const routed = await this.deps.judges.routedSearchCall({
        text,
        questions,
        ...(isEveryCall ? { coverage: "every_call" } : {}),
      });
      if (routed.outcome !== "routed") return undefined;
      // With no hosted classifier here the call is routed anyway: recall it as one.
      return isFlagged || routed.isOnlyAnswer ? SEARCH_ROUTE : undefined;
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant read failed; unrouted");
      return undefined;
    }
  }

  /** The two rollout flags; the organization lookup is inside, so a failing one reads as off. */
  private async instantFlagsOf({
    projectId,
    organizationOf,
  }: Pick<InstantRouteCall, "projectId" | "organizationOf">): Promise<{
    isEveryCall: boolean;
    isFlagged: boolean;
  }> {
    const { judgeRouting } = this.deps;
    try {
      const target = { projectId, organizationId: await organizationOf() };
      const isEveryCall = await judgeRouting.isInstantRouted({ ...target, isEveryCall: true });
      return {
        isEveryCall,
        isFlagged: isEveryCall || (await judgeRouting.isInstantRouted(target)),
      };
    } catch (error) {
      logger.warn({ error, projectId }, "routed Instant flags could not be read; read as off");
      return { isEveryCall: false, isFlagged: false };
    }
  }
}
