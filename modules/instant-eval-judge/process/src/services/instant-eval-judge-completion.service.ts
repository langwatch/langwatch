/**
 * One completion in the caller's JSON schema: a fitting schema filled from one judge call, any
 * other written by one LLM tool call with the schema as its parameters, checked, priced once.
 * Decision: modules/instant-eval-judge/adrs/004-a-completion-answers-in-the-callers-schema.md
 * @see modules/instant-eval-judge/specs/instant-eval-judge-completion.feature
 */

import {
  fitInstantEvalJsonSchema,
  type InstantEvalJsonSchemaFit,
  isInstantEvalJudgeLlmBackend,
  isInstantEvalSpendBillable,
  type InstantEvalJudgeCompletionAnswer,
  type InstantEvalJudgeCompletionCall,
  type InstantEvalJudgement,
  type InstantEvalJudgeRoutePricing,
  type InstantEvalJudgeRouteRequest,
  type InstantEvalJudgeRouteTable,
  InstantEvalJudgeStoppedError,
  type InstantEvalRoutedSearchCall,
  type InstantEvalRoutedSearchCallInput,
  SEARCH_ROUTE,
} from "@langwatch/instant-eval-judge-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import type { InstantEvalRateLimiter } from "../channels/instant-eval-classifier.channel.ts";
import type { InstantEvalLlmJudgeChannel } from "../channels/instant-eval-llm-judge.channel.ts";
import { instantEvalJudgeCompletionWritersOf } from "../rules/instant-eval-judge-route.rules.ts";
import { InstantEvalJsonSchemaAnswerService } from "./instant-eval-json-schema-answer.service.ts";
import type { InstantEvalJudgeCallHoldService } from "./instant-eval-judge-call-hold.service.ts";
import {
  InstantEvalJudgeForcedToolSendService,
  type InstantEvalJudgeSendSpend,
} from "./instant-eval-judge-forced-tool-send.service.ts";
import type { InstantEvalJudgeService } from "./instant-eval-judge.service.ts";

const defaultLogger: Logger = createLogger("langwatch:instant-eval-judge:completion");

/** The fitted question's id; the caller never sees it. */
const QUESTION_ID = "answer";

/** The tool's name when the caller's schema name is not one a provider takes. */
const FALLBACK_TOOL_NAME = "answer";

type InstantEvalJudgeCompletionServiceDeps = Readonly<{
  /** Judges a fitted question, admits a written one and records its one priced fact. */
  judge: InstantEvalJudgeService;
  table: InstantEvalJudgeRouteTable;
  pricing: InstantEvalJudgeRoutePricing;
  llmJudge: InstantEvalLlmJudgeChannel;
  limiter: InstantEvalRateLimiter;
  /** Whether a routed Instant call sends `search`, as System One asks it. */
  searchCall: (input: InstantEvalRoutedSearchCallInput) => InstantEvalRoutedSearchCall;
  logger?: Pick<Logger, "error">;
}>;

type Fitted = Extract<InstantEvalJsonSchemaFit, { outcome: "fits" }>;

export class InstantEvalJudgeCompletionService {
  private readonly send: InstantEvalJudgeForcedToolSendService;
  private readonly answers = InstantEvalJsonSchemaAnswerService.create();

  private constructor(private readonly deps: InstantEvalJudgeCompletionServiceDeps) {
    this.send = InstantEvalJudgeForcedToolSendService.create({
      ...deps,
      logger: deps.logger ?? defaultLogger,
    });
  }

  static create(deps: InstantEvalJudgeCompletionServiceDeps): InstantEvalJudgeCompletionService {
    return new InstantEvalJudgeCompletionService(deps);
  }

  async complete(call: InstantEvalJudgeCompletionCall): Promise<InstantEvalJudgeCompletionAnswer> {
    const fit = fitInstantEvalJsonSchema({
      schema: call.schema.schema,
      questionId: QUESTION_ID,
      instructions: call.instructions,
    });
    if (fit.outcome === "fits") return this.decided({ call, fit });
    if (!this.answers.isSendable(call.schema.schema)) {
      return refused("schema_unusable", "the json_schema must be a valid schema of an object");
    }
    if (call.job === "instant") {
      return refused(
        "schema_needs_llm",
        "only an LLM can write this json_schema; call langwatch/evals-preview or langwatch/judge-preview",
      );
    }
    return this.written(call);
  }

  /** One judge call on the fitted question, its verdict written into the caller's schema. */
  private async decided({
    call,
    fit,
  }: {
    call: InstantEvalJudgeCompletionCall;
    fit: Fitted;
  }): Promise<InstantEvalJudgeCompletionAnswer> {
    const { projectId, transcript, requestKey, signal, spendModel, billedAs, virtualKeyId } = call;
    const answered = await this.deps.judge.judge({
      projectId,
      text: transcript,
      questions: [fit.question],
      needsLlm: call.job === "judge",
      spendModel,
      ...(requestKey ? { requestKey } : {}),
      ...(virtualKeyId ? { virtualKeyId } : {}),
      ...(signal ? { signal } : {}),
      ...(billedAs ? { billedAs } : {}),
      ...this.fittedRouteOf({ call, fit }),
    });
    if (answered.outcome === "refused") return answered;
    const { judgement, priceUsd } = answered;
    const spent = {
      inputTokens: judgement.inputTokens,
      outputTokens: judgement.outputTokens ?? 0,
      priceUsd,
    };
    const route = this.routeOf(judgement);
    const late = lateChargeOf(judgement);
    const [verdict] = judgement.verdicts;
    const filled = verdict ? fit.fill({ verdict, answeredBy: route }) : undefined;
    if (filled?.outcome !== "filled") {
      if (priceUsd === 0) {
        const reason = judgement.skippedReason ?? "classifier_failed";
        return { outcome: "skipped", reason, ...late };
      }
      const isRefused = judgement.skippedReason === "classifier_refused";
      const reason = isRefused ? "model_refused" : "decision_unwritable";
      return { outcome: "incomplete", reason, ...spent, ...late };
    }
    return { outcome: "completed", json: filled.content, route, ...spent };
  }

  /** Evals and Judge ask llm_judge; Instant sends `search` behind the routed flags. */
  private fittedRouteOf({ call, fit }: { call: InstantEvalJudgeCompletionCall; fit: Fitted }): {
    route?: InstantEvalJudgeRouteRequest;
  } {
    if (call.job !== "instant") return { route: { job: "llm_judge" } };
    if (!call.isInstantRouted && !call.isEveryCallRouted) return {};
    const routed = this.deps.searchCall({
      text: call.transcript,
      questions: [fit.question],
      ...(call.isEveryCallRouted ? { coverage: "every_call" } : {}),
    });
    return routed.outcome === "routed" ? { route: SEARCH_ROUTE } : {};
  }

  /** `llm` when a routed judgement was answered by an LLM backend; a decision otherwise. */
  private routeOf(judgement: InstantEvalJudgement): "decision" | "llm" {
    const { table } = this.deps;
    const backends = Object.keys(judgement.routing?.answeredBy ?? {});
    return backends.some((backend) => isInstantEvalJudgeLlmBackend({ backend, table }))
      ? "llm"
      : "decision";
  }

  /** One LLM tool call writing the caller's schema, held, checked and recorded once. */
  private async written(
    call: InstantEvalJudgeCompletionCall,
  ): Promise<InstantEvalJudgeCompletionAnswer> {
    const { projectId, billedAs } = call;
    const writers = instantEvalJudgeCompletionWritersOf({
      table: this.deps.table,
      text: call.transcript,
    });
    if (writers.length === 0) {
      return refused("llm_unavailable", "no LLM can write this json_schema here");
    }
    const admission = await this.deps.judge.admit({
      projectId,
      isRouted: true,
      needsLlm: true,
      checksFreeBudget: billedAs === undefined,
    });
    if (admission.outcome === "refused") return admission;
    const { organizationId, spentNanoUsd, posted } = admission;
    const capped =
      spentNanoUsd === undefined
        ? undefined
        : {
            spentNanoUsd,
            hold: this.deps.judge.callHoldOf({ organizationId, spentNanoUsd, posted }),
          };
    const hold = capped?.hold;
    let priceUsd: number | undefined;
    try {
      const spend: InstantEvalJudgeSendSpend = { inputTokens: 0, outputTokens: 0, costNanoUsd: 0 };
      const answer = await this.writeOn({ call, organizationId, writers, spend, hold }).catch(
        async (error) => {
          if (!call.signal?.aborted) throw error;
          priceUsd = await this.recordStop({ call, organizationId, spend, hold });
          throw new InstantEvalJudgeStoppedError({ ...spend, priceUsd, cause: error });
        },
      );
      priceUsd = await this.record({ call, organizationId, spend, hold });
      if (answer.outcome === "unsent" && capped && priceUsd === 0) {
        const { hold: refusing, spentNanoUsd: spent } = capped;
        return refusing.refusal({ spentNanoUsd: spent + BigInt(refusing.heldBesideNanoUsd) });
      }
      if (answer.outcome === "refused" && priceUsd === 0) {
        return { outcome: "skipped", reason: "classifier_refused", ...lateChargeOf(spend) };
      }
      if (answer.outcome !== "answered" && priceUsd === 0) {
        const unwritten = refused(
          "llm_unavailable",
          "no LLM could write this json_schema just now",
        );
        return { ...unwritten, ...lateChargeOf(spend) };
      }
      const spent = { inputTokens: spend.inputTokens, outputTokens: answer.outputTokens, priceUsd };
      const checked =
        answer.outcome === "answered"
          ? this.answers.checkAnswerInput({ schema: call.schema.schema, input: answer.input })
          : undefined;
      if (checked?.outcome !== "valid") {
        const late = lateChargeOf(spend);
        const isRefused = answer.outcome === "refused";
        const reason = isRefused ? "model_refused" : "answer_not_in_schema";
        return { outcome: "incomplete", reason, ...spent, ...late };
      }
      return { outcome: "completed", json: JSON.stringify(checked.json), route: "llm", ...spent };
    } finally {
      await hold?.finish({ priceUsd });
    }
  }

  /** The first writer that answers the tool; later ones are tried only when one gave nothing. */
  private async writeOn({
    call,
    organizationId,
    writers,
    spend,
    hold,
  }: {
    call: InstantEvalJudgeCompletionCall;
    organizationId: string;
    writers: readonly string[];
    spend: InstantEvalJudgeSendSpend;
    hold: InstantEvalJudgeCallHoldService | undefined;
  }): Promise<
    | Readonly<{ outcome: "answered"; input: unknown; outputTokens: number }>
    | Readonly<{ outcome: "unanswered" | "unsent" | "refused"; outputTokens: number }>
  > {
    const name = toolNameOf(call.schema.name);
    const { projectId, spendModel, billedAs, virtualKeyId } = call;
    const payer = { organizationId, projectId, spendModel, billedAs, virtualKeyId };
    const onLateSpend = this.deps.judge.lateSpendOf({ ...payer, model: spendModel });
    let outcome: "unanswered" | "unsent" | "refused" = "unsent";
    let outputTokens = 0;
    for (const backend of writers) {
      const sent = await this.send.send({
        backend,
        projectId,
        system: call.instructions,
        user: call.transcript,
        tools: [
          {
            name,
            description: "Answer in this shape.",
            parameters: toolParametersOf(call.schema.schema),
          },
        ],
        forcedTool: name,
        spend,
        hold,
        signal: call.signal,
        onLateSpend,
      });
      if (!sent.isSent) continue;
      const isRefused =
        sent.answer?.outcome === "skipped" && sent.answer.reason === "classifier_refused";
      outcome = isRefused ? "refused" : "unanswered";
      outputTokens += sent.answer?.outputTokens ?? 0;
      if (sent.answer?.outcome === "answered") {
        return { outcome: "answered", input: sent.answer.input, outputTokens };
      }
    }
    return { outcome, outputTokens };
  }

  /** A stopped call's paid attempts, under a fresh request id; a failed write is logged. */
  private async recordStop({
    call,
    organizationId,
    spend,
    hold,
  }: {
    call: InstantEvalJudgeCompletionCall;
    organizationId: string;
    spend: InstantEvalJudgeSendSpend;
    hold: InstantEvalJudgeCallHoldService | undefined;
  }): Promise<number | undefined> {
    try {
      return await this.record({
        call: { ...call, requestKey: undefined },
        organizationId,
        spend,
        hold,
      });
    } catch (error) {
      const logger = this.deps.logger ?? defaultLogger;
      logger.error(
        { error, organizationId, projectId: call.projectId, ...spend },
        "Instant Evals completion could not record a stopped call's paid attempts",
      );
      return undefined;
    }
  }

  /** The completion's one priced fact; nothing billed records nothing and costs nothing. */
  private async record({
    call,
    organizationId,
    spend,
    hold,
  }: {
    call: InstantEvalJudgeCompletionCall;
    organizationId: string;
    spend: InstantEvalJudgeSendSpend;
    hold: InstantEvalJudgeCallHoldService | undefined;
  }): Promise<number> {
    if (!isInstantEvalSpendBillable(spend)) return 0;
    const { projectId, requestKey, spendModel, billedAs, virtualKeyId } = call;
    return this.deps.judge.priceAndRecord({
      organizationId,
      projectId,
      requestKey,
      ...spend,
      model: spendModel,
      spendModel,
      requests: 1,
      ...(billedAs ? { billedAs } : {}),
      ...(virtualKeyId ? { virtualKeyId } : {}),
      ...(hold
        ? { holdId: hold.id, beforeRecord: (priceUsd: number) => hold.finish({ priceUsd }) }
        : {}),
    });
  }
}

function refused(
  code: Extract<InstantEvalJudgeCompletionAnswer, { outcome: "refused" }>["code"],
  message: string,
): Extract<InstantEvalJudgeCompletionAnswer, { outcome: "refused" }> {
  return { outcome: "refused", code, message };
}

/** Whether a send given up on may still be charged once its usage is known. */
function lateChargeOf({
  mayStillBeCharged,
}: Pick<InstantEvalJudgement, "mayStillBeCharged">): Pick<
  InstantEvalJudgement,
  "mayStillBeCharged"
> {
  return mayStillBeCharged ? { mayStillBeCharged } : {};
}

/** The schema as tool parameters: providers need the root type, and only as the string "object". */
function toolParametersOf(schema: unknown): Record<string, unknown> {
  return { ...(schema as Record<string, unknown>), type: "object" };
}

/** The caller's schema name when every provider takes it as a tool name, else a plain one. */
function toolNameOf(name: string): string {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(name) ? name : FALLBACK_TOOL_NAME;
}
