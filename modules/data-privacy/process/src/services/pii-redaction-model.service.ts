import type {
  PiiEvaluationAccess,
  PiiEvaluationOnModel,
  PiiEvaluationOnModelInput,
} from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ConcurrencyLimiter } from "@langwatch/limiter";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import { modelTextOf, modelTextsOf, pieceAnswersOf } from "../rules/pii-field-pack.rules.ts";
import { clearPlannedBatch } from "../rules/pii-line-answers.rules.ts";
import { layoutOf } from "../rules/pii-line-layout.rules.ts";
import { planBatch, sentCharactersOf } from "../rules/pii-line-plan.rules.ts";
import type { PieceAnswerScope } from "../rules/pii-piece-answers.rules.ts";
import {
  batchCharactersOf,
  errorDetailOf,
  failureName,
  type ModelClearInput,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
  PII_REDACTION_MODEL_SPLIT_FLAG,
  retryFieldsOf,
  SINGLE_CALL_RULES,
  SPLIT_RUN_RULES,
  splitRetryFieldsOf,
  usageCallOf,
} from "../rules/pii-redaction-model.rules.ts";
import {
  isBlankText,
  isTooLongForModel,
  packCalls,
  type PieceAnswer,
  piecePlacementOf,
  pieceTextOf,
  type SplitPiece,
} from "../rules/pii-redaction-split.rules.ts";
import { spendRecordsOf } from "../rules/pii-span-calls.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiModelMetrics } from "./pii-analysis-metrics-otel.service.ts";
import type { PiiCheckPayerService } from "./pii-check-payer.service.ts";
import { PiiEvaluationModelService } from "./pii-evaluation-model.service.ts";
import { PiiLineAnswersService } from "./pii-line-answers.service.ts";
import type { PiiModelFinancingService } from "./pii-model-financing.service.ts";
import type { PiiPieceAnswersService } from "./pii-piece-answers.service.ts";
import { PiiRedactionModelBreakersService } from "./pii-redaction-model-breakers.service.ts";
import { PiiRedactionModelRetryService } from "./pii-redaction-model-retry.service.ts";
import { PiiRedactionModelRoutingService } from "./pii-redaction-model-routing.service.ts";
import {
  type FallbackOutcome,
  type UsageCall,
  type UsageLogger,
  PiiRedactionModelUsageService,
} from "./pii-redaction-model-usage.service.ts";
import type { PiiRedactionPayerService } from "./pii-redaction-payer.service.ts";
import type { PiiRedactionSpendService } from "./pii-redaction-spend.service.ts";
import { PiiRedactionSplitCallsService } from "./pii-redaction-split-calls.service.ts";
import { PiiStretchModelService } from "./pii-stretch-model.service.ts";
import type { PresidioRedactionService } from "./presidio-redaction.service.ts";

const logger = createLogger("langwatch:data-privacy:pii-redaction-model");

/** A batch that went to Presidio, as its count and usage line name it. */
type Fallback = Parameters<PiiRedactionModelUsageService["fellBack"]>[0];

/** A batch kept off the model for a reason that is counted. */
type Refusal = Parameters<PiiRedactionModelUsageService["countRefused"]>[0];

/** Strict is stopped for the organization: its texts stay as they are, with no other analysis. */
export class PiiCheckStoppedError extends Error {
  override readonly name = "PiiCheckStoppedError";
}

/** A batch's pieces as the model answered them, and the usage line of their calls. */
type SentPieces = Readonly<{
  answers: readonly PieceAnswer[];
  callDurationsMs: number[];
  durationMs: number;
  line: UsageCall;
}>;

/** An answer that could not be put back into the texts, which its calls cost all the same. */
type UnusedAnswer = Omit<SentPieces, "answers"> & Readonly<{ unplaceable: Fallback["detail"] }>;

/** What the model service is built from; `log` and `now` default in `create`. */
type ModelServiceInput = {
  model: PresidioRedactionService;
  /** The process's split call slots; one per process, eight by default (ADR-207 decision 9). */
  splitSlots?: ConcurrencyLimiter | undefined;
  featureFlags: FeatureFlagApi;
  /** Whether an organization admin accepted the model's price, which Cloud needs (ADR-201). */
  organizations: Pick<OrganizationApi, "isPiiRedactionModelAccepted">;
  scopes: DataPrivacyProjectScopeService;
  /** Self-hosted, the model comes with the Enterprise license; Cloud prices it. */
  selfHosted: boolean;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  /** Who pays for a priced Strict batch once credits are released (ADR-250). */
  payers: Pick<PiiRedactionPayerService, "paymentOf">;
  /** Whether LangWatch pays for the organization's model, and until when. */
  financing: Pick<PiiModelFinancingService, "stateOf">;
  /** Who stands behind an evaluator or guardrail check on Cloud. */
  checkPayers: Pick<PiiCheckPayerService, "coverOf">;
  spend: PiiRedactionSpendService;
  metrics: PiiModelMetrics;
  pieceAnswers?: PiiPieceAnswersService | undefined;
};

/**
 * The PII redaction model, for allowlisted organizations; on Cloud only for the free list or once
 * an admin accepted its price. Every other batch, and every failed one, is left to Presidio then
 * DLP: this never answers a failure with unredacted text or an empty result.
 */
export class PiiRedactionModelService {
  static create(
    input: ModelServiceInput & { log?: UsageLogger; now?: () => number },
  ): PiiRedactionModelService {
    return new PiiRedactionModelService({
      ...input,
      log: input.log ?? logger,
      now: input.now ?? (() => nowInstant().epochMilliseconds),
    });
  }

  /** The same model reading only the stretches around a rule's patterns (ADR-278). */
  readonly stretches: PiiStretchModelService;
  /** The model's breakers, per process, shared with evaluator checks. */
  private readonly breakers: PiiRedactionModelBreakersService;
  /** Evaluator and guardrail checks on the same model (ADR-213). */
  private readonly evaluation: PiiEvaluationModelService;
  private readonly model: PresidioRedactionService;
  /** A single call and its further tries, under its breaker (ADR-207 decision 15). */
  private readonly retry: PiiRedactionModelRetryService;
  /** The model's split calls over the process's split slots (ADR-207). */
  private readonly splitCalls: PiiRedactionSplitCallsService;
  /** Where each project's batches go: the model, priced or not, or Presidio. */
  private readonly routing: PiiRedactionModelRoutingService;
  /** Line answers kept for a day (ADR-207 decision 16). */
  private readonly lineAnswers: PiiLineAnswersService;
  private readonly featureFlags: FeatureFlagApi;
  private readonly spend: PiiRedactionSpendService;
  private readonly metrics: PiiModelMetrics;
  private readonly log: UsageLogger;
  /** Every fallback's count and usage line. */
  private readonly usage: PiiRedactionModelUsageService;

  private constructor(input: ModelServiceInput & { log: UsageLogger; now: () => number }) {
    this.model = input.model;
    this.breakers = PiiRedactionModelBreakersService.create({ now: input.now });
    this.splitCalls = PiiRedactionSplitCallsService.create({
      model: input.model,
      breakers: this.breakers,
      metrics: input.metrics,
      slots: input.splitSlots,
      pieceAnswers: input.pieceAnswers,
    });
    this.routing = PiiRedactionModelRoutingService.create(input);
    this.lineAnswers = PiiLineAnswersService.create({ pieceAnswers: input.pieceAnswers });
    this.featureFlags = input.featureFlags;
    this.spend = input.spend;
    this.metrics = input.metrics;
    this.log = input.log;
    this.retry = PiiRedactionModelRetryService.create({
      breakers: this.breakers,
      metrics: input.metrics,
    });
    this.evaluation = PiiEvaluationModelService.create({
      ...input,
      splitCalls: this.splitCalls,
      routing: this.routing,
      breakers: this.breakers,
      retry: this.retry,
    });
    this.usage = PiiRedactionModelUsageService.create({
      metrics: input.metrics,
      log: input.log,
      routing: this.routing,
    });
    this.stretches = PiiStretchModelService.create({
      splitCalls: this.splitCalls,
      usage: this.usage,
    });
  }

  /**
   * The model's clearing of one batch, or null when the batch stays on Presidio. Throws
   * `PiiCheckStoppedError` past the cap of what LangWatch pays: then nothing analyses the batch.
   */
  async findClearing(input: ModelClearInput): Promise<(string | null)[] | null> {
    // A custom level, or a policy that could not be resolved, stays on Presidio exactly as
    // today: the request's own level says STRICT for both, so only the effective one counts.
    const projectId = input.projectId;
    if (!projectId) return null;
    if (input.effectivePiiLevel !== "strict") {
      // Counted on the side: the batch goes to Presidio without waiting for the count's reads.
      if (input.levelUnresolved)
        void this.usage.countUnresolvedLevel({ texts: input.texts, projectId });
      return null;
    }
    const characters = batchCharactersOf(input.texts);
    const texts = input.texts.length;
    const routing = await this.usage.routingOf({ projectId, use: "traces" });
    if (routing.kind === "presidio") return null;
    if (routing.kind !== "model" && routing.kind !== "financing_capped") {
      return this.#refused({ routing, projectId, texts, characters });
    }
    const { organizationId } = routing;
    const call = usageCallOf({ organizationId, projectId, texts, characters });
    // The whole batch passes the size gates first; held lines only shrink what is sent.
    const splitting =
      characters > PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS &&
      (await this.#isSplitting({ organizationId, projectId }));
    if (routing.kind === "financing_capped") return this.#stop({ routing, call, splitting });
    // An unread flag is a routing failure, not a length the model refused.
    if (splitting === "unread") return this.#fellBack({ call, outcome: "routing_error" });
    if (isTooLongForModel({ characters, splitting })) {
      return this.#fellBack({ call, outcome: "too_long" });
    }
    const { priced } = routing;
    // Only whitespace, which the model would trim away: nothing to find, send, hold or price.
    if (splitting && input.texts.every(isBlankText)) {
      this.usage.unsent({ line: { ...call, calls: 0 }, outcome: "ok" });
      return input.texts.map(() => null);
    }
    return this.#clearByLines({ input, organizationId, projectId, priced, splitting, call });
  }

  /** Counts what the model would have read, for the estimate, then stops the batch. */
  #stop({
    routing,
    call,
    splitting,
  }: {
    routing: Refusal["routing"];
    call: UsageCall;
    splitting: boolean | "unread";
  }): never {
    const { projectId, texts, characters } = call;
    if (splitting !== "unread" && isTooLongForModel({ characters, splitting })) {
      this.#fellBack({ call, outcome: "too_long" });
    } else {
      this.#refused({ routing, projectId, texts, characters });
    }
    throw new PiiCheckStoppedError("LangWatch stopped paying for this check this month");
  }

  /**
   * A routed batch by lines (ADR-207 decision 16): lines answered in the last day are cleared from
   * those answers, the rest sent in one call or split, and the new lines' answers kept.
   */
  async #clearByLines({
    input,
    organizationId,
    projectId,
    priced,
    splitting,
    call,
  }: {
    input: ModelClearInput;
    organizationId: string;
    projectId: string;
    priced: boolean;
    splitting: boolean;
    call: UsageCall;
  }): Promise<(string | null)[] | null> {
    const scope: PieceAnswerScope = {
      projectId,
      piiRedactionLevel: input.piiRedactionLevel,
      entities: input.entities,
    };
    const layouts = input.texts.map(layoutOf);
    const { held, keeping } = await this.lineAnswers.heldLines({
      scope,
      texts: input.texts,
      layouts,
      fields: input.fields,
    });
    const plan = planBatch({ texts: input.texts, layouts, held, splitting, keeping });
    const sentTexts = new Set(plan.pieces.map((piece) => piece.text));
    const heldTexts = plan.texts.filter(
      (text, index) => text.kind === "lines" && text.held.length > 0 && !sentTexts.has(index),
    ).length;
    const clearOf = (answers: readonly PieceAnswer[]) =>
      clearPlannedBatch({
        texts: input.texts,
        layouts,
        plan,
        answers,
        spareNamesAndPlaces: input.spareNamesAndPlaces,
        fields: input.fields,
      });
    // Side by side: with both stores stalled, a call of many records waits one record's bound.
    const record = (callDurationsMs: number[]) =>
      Promise.all(
        spendRecordsOf({ input, callDurationsMs }).map((share) =>
          this.spend.record({ organizationId, projectId, ...share, priced }),
        ),
      );
    if (plan.pieces.length === 0) {
      // Every line held, or nothing worth sending: priced as the batch, with no call to cost.
      const cleared = clearOf([]);
      if ("unplaceable" in cleared) return this.#fellBack({ call, outcome: "unplaceable" });
      this.metrics.modelRepeatsHeld(heldTexts);
      const line = { ...call, texts: 0, characters: 0, held: heldTexts || undefined };
      this.usage.unsent({ line, outcome: heldTexts > 0 ? "held" : "ok" });
      await record([]);
      return cleared.texts;
    }
    const sentCall = {
      ...call,
      texts: sentTexts.size,
      characters: sentCharactersOf({ texts: input.texts, plan }),
      held: heldTexts || undefined,
    };
    const sent = splitting
      ? await this.#sendSplit({ input, pieces: plan.pieces, call: sentCall, priced })
      : await this.#sendSingle({ input, pieces: plan.pieces, projectId, call: sentCall });
    if (!sent) return null;
    const cleared = "unplaceable" in sent ? sent : clearOf(sent.answers);
    if ("unplaceable" in cleared) {
      const { callDurationsMs } = sent;
      const { texts } = input;
      this.spend.countUnusedAnswer({ organizationId, projectId, texts, callDurationsMs, priced });
      return this.#fellBack({
        call: sent.line,
        outcome: "unplaceable",
        durationMs: sent.durationMs,
        detail: cleared.unplaceable,
        level: "warn",
      });
    }
    this.usage.answered({
      line: sent.line,
      findings: cleared.findings,
      durationMs: sent.durationMs,
    });
    this.metrics.modelRepeatsHeld(heldTexts);
    await record(sent.callDurationsMs);
    this.lineAnswers.remember({ scope, lines: cleared.lines });
    return cleared.texts;
  }

  /** One evaluator or guardrail text on the model (ADR-213); see `PiiEvaluationModelService`. */
  evaluate(input: PiiEvaluationOnModelInput): Promise<PiiEvaluationOnModel> {
    return this.evaluation.evaluate(input);
  }

  /** Whether the project's organization can run the PII evaluator, as `evaluate` would route it. */
  evaluationAccessOf(input: { projectId: string }): Promise<PiiEvaluationAccess> {
    return this.evaluation.evaluationAccessOf(input);
  }

  /** A batch of 8,000 characters or less: one call and its further tries (ADR-207 decision 15). */
  async #sendSingle({
    input,
    pieces,
    projectId,
    call,
  }: {
    input: ModelClearInput;
    pieces: readonly SplitPiece[];
    projectId: string;
    call: UsageCall;
  }): Promise<SentPieces | UnusedAnswer | null> {
    const admission = this.breakers.admit("single");
    if (admission === "refused") return this.#fellBack({ call, outcome: "breaker_open" });

    const startedAt = performance.now();
    const modelTexts = modelTextsOf({ texts: input.texts, pieces, fields: input.fields });
    const tried = await this.retry.run({
      kind: "single",
      admission,
      rules: SINGLE_CALL_RULES.redaction,
      attempt: () =>
        this.model.answersAttempt({
          pieces: modelTexts,
          textOf: (modelText) => modelTextOf({ texts: input.texts, modelText }),
          piiRedactionLevel: input.piiRedactionLevel,
          entities: input.entities,
          projectId,
        }),
    });
    const { result } = tried;
    const durationMs = elapsedSince(startedAt);
    const line = { ...call, ...retryFieldsOf(tried) };
    if (result.kind === "failed") {
      // A fallback is counted by its first failure; the last retry's is `retryOutcome`.
      const { reason, error } = tried.retried ? tried.first : result;
      return this.#fellBack({
        call: line,
        outcome: reason,
        durationMs,
        detail: reason === "error" ? errorDetailOf(error) : undefined,
        level: "warn",
        error,
      });
    }
    const answers = pieceAnswersOf({ answers: result.answers });
    const sent = { callDurationsMs: [result.durationMs], durationMs, line };
    return "unplaceable" in answers
      ? { ...sent, unplaceable: answers.unplaceable }
      : { ...sent, answers };
  }

  /**
   * A long batch through split calls to the model (ADR-207): its waits and calls within one 15
   * minute deadline, a failed piece tried again on its own; else the whole span goes to Presidio.
   */
  async #sendSplit({
    input,
    pieces,
    call,
    priced,
  }: {
    input: ModelClearInput;
    pieces: readonly SplitPiece[];
    call: UsageCall;
    priced: boolean;
  }): Promise<SentPieces | null> {
    const calls = packCalls(pieces);
    const spanCall = { ...call, calls: calls.length };
    const fallBack = (
      outcome: FallbackOutcome,
      {
        line = spanCall,
        ...how
      }: Pick<Fallback, "durationMs" | "detail" | "error"> & { line?: UsageCall } = {},
    ) => this.#fellBack({ call: line, outcome, level: "warn", ...how });
    const refused = pieces
      .filter((piece) => !piece.whole)
      .map((p) => piecePlacementOf(pieceTextOf({ texts: input.texts, piece: p })))
      .find((placement): placement is "pre_json" | "pre_space" => placement !== "placeable");
    if (refused) return fallBack("unplaceable", { detail: refused });

    const startedAt = performance.now();
    // The oldest span first, or shed when it cannot finish (ADR-207 v14).
    const { organizationId, projectId } = call;
    const queue = { organizationId, deadlineMs: PII_REDACTION_MODEL_SPAN_DEADLINE_MS, startedAt };
    const { texts } = input;
    const countUnused = (callDurationsMs: number[]) =>
      this.spend.countUnusedAnswer({ organizationId, projectId, texts, callDurationsMs, priced });
    const result = await withDeadline({
      ms: PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
      run: (deadline) =>
        this.splitCalls.run({
          input,
          calls,
          deadline,
          rules: SPLIT_RUN_RULES.redaction,
          queue,
          reuseAnswers: false,
          onLateAnswer: (callMs) => countUnused([callMs]),
        }),
    });
    const durationMs = elapsedSince(startedAt);
    const line = { ...spanCall, ...splitRetryFieldsOf(result) };
    if (result.kind === "failed") {
      const { reason, error, shed, callDurationsMs } = result;
      if (callDurationsMs) countUnused(callDurationsMs);
      const detail = reason === "error" ? errorDetailOf(error) : shed;
      return fallBack(reason, { line, durationMs, detail, error });
    }
    return { answers: result.answers, callDurationsMs: result.callDurationsMs, durationMs, line };
  }

  #refused(refusal: Refusal): null {
    this.usage.countRefused(refusal);
    return null;
  }

  /** A fallback counted and logged in the one place, then the null that sends it to Presidio. */
  #fellBack(fallback: Fallback): null {
    this.usage.fellBack(fallback);
    return null;
  }

  /**
   * Whether this batch may split: a channel that takes split calls, and the org's split flag;
   * `unread` when the flag could not be read, so the batch is not split either.
   */
  async #isSplitting({
    organizationId,
    projectId,
  }: {
    organizationId: string;
    projectId: string;
  }): Promise<boolean | "unread"> {
    if (!this.splitCalls.canSplit()) return false;
    try {
      return await this.featureFlags.isEnabled(PII_REDACTION_MODEL_SPLIT_FLAG, {
        kind: "project",
        projectId,
        organizationId,
      });
    } catch (error) {
      this.log.warn(
        { projectId, reason: failureName(error) },
        "PII redaction model split flag could not be read; not splitting",
      );
      return "unread";
    }
  }
}

function elapsedSince(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

/** `run` under a deadline of `ms` from now, its timer gone once it settles. */
async function withDeadline<T>({
  ms,
  run,
}: {
  ms: number;
  run: (deadline: AbortSignal) => Promise<T>;
}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}
