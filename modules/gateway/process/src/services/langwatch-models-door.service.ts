/**
 * The control-plane end of a LangWatch models call, `/api/internal/gateway/models/<op>`: System
 * One, Decisions, chat and Responses on the judge, PII on data-privacy. Specs, in specs/ai-gateway:
 * systemone-langwatch-models, decisions-endpoint and langwatch-models-chat-responses (.feature).
 */
import type { DataPrivacyApi, PiiCallInput } from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import {
  type InstantEvalBilledAs,
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCompletionAnswer,
  type InstantEvalJudgement,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import { nowEpochMs } from "@langwatch/time";
import { z } from "zod";

import { spendKeyOf } from "../rules/gateway-config-wire.rules.ts";
import { readJson } from "../rules/gateway-internal-door.rules.ts";
import {
  checkCompletion,
  type CompletionWire,
  completionDoorAnswerOf,
} from "../rules/langwatch-models-completion-wire.rules.ts";
import {
  checkDecisionsWire,
  decisionsAnswersOf,
  judgeQuestionsOfDecisions,
} from "../rules/langwatch-models-decisions-wire.rules.ts";
import {
  BALANCE_UNREAD,
  CREDITS_REFUSALS,
  handledAnswer,
  incompleteAnswer,
  JUDGE_REFUSALS,
  type LangwatchModelsDoorAnswer,
  publicRefusal,
  refusal,
  stoppedAnswer,
  type SystemOneUsage,
  unchargedSkipRefusal,
  unreleasedAnswer,
  usageWireOf,
} from "../rules/langwatch-models-door-refusals.rules.ts";
import { type LicenceStanding, licencePaymentOf } from "../rules/langwatch-models-licence.rules.ts";
import {
  checkSystemOne,
  EVALS_MAX_QUESTIONS,
  findQuestionModel,
  judgeQuestionOf,
  type QuestionModel,
  routeHeaderOf,
  verdictWireOf,
} from "../rules/langwatch-models-systemone-wire.rules.ts";
import { LangwatchModelsInstantRoutingService } from "./langwatch-models-instant-routing.service.ts";
import type {
  LangwatchModelsPayerService,
  ModelCallPayment,
} from "./langwatch-models-payer.service.ts";

/** The hosted operations the gateway posts to this door (ruling 1). */
const LANGWATCH_MODELS_OPERATIONS = [
  "systemone",
  "decisions",
  "chat",
  "responses",
  "pii-detect",
  "pii-redact",
] as const;
export type LangwatchModelsOperation = (typeof LANGWATCH_MODELS_OPERATIONS)[number];

type LangwatchModelsDoorCollaborators = Readonly<{
  /** `routedSearchCall` is asked only for Instant with the routed flag on (ADR-190 decision 14). */
  judge: Pick<InstantEvalJudgeApi, "judge" | "routedSearchCall" | "complete">;
  pii: Pick<DataPrivacyApi, "detectPii" | "redactPii">;
  /** Who pays for a System One or Decisions call (ADR-252); PII keeps its own Strict payer. */
  payer: Pick<LangwatchModelsPayerService, "paymentOf">;
  /** The routed Instant flag for the project within its organization. */
  isInstantRouted: (input: { organizationId: string; projectId: string }) => Promise<boolean>;
  /** release_langwatch_models_api: a virtual key never reaches a model its organisation lacks. */
  isModelsApiReleased: (input: { organizationId: string }) => Promise<boolean>;
  /** A licence's managed key: its contract pays when entitled, else refused (ADR-271). */
  licenceOf: (
    key: Pick<Envelope, "virtual_key_id" | "organization_id">,
  ) => Promise<LicenceStanding>;
}>;

/** The Playground's paid-only refusal: credits not released, so nothing runs (ADR-273 d3). */
const PAID_ONLY_UNRELEASED = refusal(
  403,
  "models_playground_not_enabled",
  "The Models Playground opens once LangWatch models and prepaid credits are on for this organisation. Nothing was charged",
);

/** One call's time at the door, payer read and judge together, under the gateway's 90 s wait. */
const LANGWATCH_MODELS_DOOR_DEADLINE_MS = 75_000;

const envelopeSchema = z.object({
  virtual_key_id: z.string().min(1),
  organization_id: z.string().min(1),
  project_id: z.string().min(1),
  payload: z.unknown(),
});
type Envelope = z.infer<typeof envelopeSchema>;

/** One PII call is one model call, at most the product's batch (the model was sized for it). */
const piiTooLongSchema = z.object({
  text: z.string().min(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS + 1),
});

const piiSchema = z.object({
  text: z.string().min(1),
  entities: z.array(z.string().min(1)).optional(),
});

/**
 * The judge's or PII model's request key: fresh for every call and namespaced by operation and
 * project, so every call runs and is charged once. The gateway refuses Idempotency-Key until
 * replays have a stored answer; see specs/ai-gateway/systemone-langwatch-models.feature.
 */
function getRequestKey({
  operation,
  envelope,
}: {
  operation: LangwatchModelsOperation;
  envelope: Envelope;
}): string {
  return `langwatch-models:${operation}:${envelope.project_id}:${generate("gateway").toString()}`;
}

export class LangwatchModelsDoorService {
  static create(collaborators: LangwatchModelsDoorCollaborators): LangwatchModelsDoorService {
    return new LangwatchModelsDoorService(collaborators);
  }

  private readonly instantRouting: LangwatchModelsInstantRoutingService;

  private constructor(private readonly collaborators: LangwatchModelsDoorCollaborators) {
    this.instantRouting = LangwatchModelsInstantRoutingService.create(collaborators);
  }

  /** The answer where this process serves no LangWatch models door: a 503, never silence. */
  static unavailable(): LangwatchModelsDoorAnswer {
    return refusal(503, "hosted_service_unavailable", "LangWatch models are not served here");
  }

  /**
   * The caller is the one the gateway resolved in the signed envelope, never the payload.
   * `paidOnly` refuses a call nobody pays for instead of admitting it free (ADR-273 decision 3).
   */
  async answer({
    operation,
    raw,
    paidOnly = false,
  }: {
    operation: string;
    raw: string;
    paidOnly?: boolean;
  }): Promise<LangwatchModelsDoorAnswer> {
    const envelope = envelopeSchema.safeParse(readJson(raw));
    if (!envelope.success) {
      return refusal(400, "bad_request", "the envelope names no caller");
    }
    try {
      switch (operation) {
        case "systemone":
          return await this.systemOne({ envelope: envelope.data, paidOnly });
        case "decisions":
          return await this.decisions({ envelope: envelope.data, paidOnly });
        case "chat":
        case "responses":
          return await this.completion({ wire: operation, envelope: envelope.data, paidOnly });
        case "pii-detect":
        case "pii-redact":
          return await this.pii({ operation, envelope: envelope.data, paidOnly });
        default:
          return refusal(
            404,
            "operation_unsupported",
            `no LangWatch models operation ${operation}`,
          );
      }
    } catch (error) {
      return handledAnswer(error);
    }
  }

  private async systemOne({
    envelope,
    paidOnly,
  }: {
    envelope: Envelope;
    paidOnly: boolean;
  }): Promise<LangwatchModelsDoorAnswer> {
    const checked = checkSystemOne(envelope.payload);
    if (checked.outcome === "refused") {
      return refusal(400, checked.refusal.code, checked.refusal.message);
    }
    const { model, text, questions } = checked;
    const judged = await this.judgeOnce({
      operation: "systemone",
      envelope,
      paidOnly,
      model,
      text,
      questions: questions.map(judgeQuestionOf),
    });
    if (judged.outcome === "refused") return judged.answer;
    return {
      status: 200,
      headers: { "x-langwatch-route": routeHeaderOf(model) },
      body: {
        model: model.id,
        verdicts: judged.judgement.verdicts.map(verdictWireOf),
        usage: judged.usage,
      },
    };
  }

  /** An OpenAI Decisions call on Instant or Evals, answered on the Decisions wire. */
  private async decisions({
    envelope,
    paidOnly,
  }: {
    envelope: Envelope;
    paidOnly: boolean;
  }): Promise<LangwatchModelsDoorAnswer> {
    const checked = checkDecisionsWire(envelope.payload);
    if (checked.outcome === "refused") {
      return refusal(400, checked.refusal.code, checked.refusal.message);
    }
    const { input, questions } = checked;
    const model = findQuestionModel(checked.model);
    if (!model)
      return refusal(400, "model_not_allowed", `${checked.model} does not answer Decisions`);
    if (model.job === "evals" && questions.length > EVALS_MAX_QUESTIONS) {
      return refusal(
        400,
        "invalid_request",
        `Evals answers at most ${EVALS_MAX_QUESTIONS} questions`,
      );
    }
    const judged = await this.judgeOnce({
      operation: "decisions",
      envelope,
      paidOnly,
      model,
      text: input,
      questions: judgeQuestionsOfDecisions(questions),
    });
    if (judged.outcome === "refused") return judged.answer;
    return {
      status: 200,
      headers: { "x-langwatch-route": routeHeaderOf(model) },
      body: {
        model: model.id,
        answers: decisionsAnswersOf({ questions, verdicts: judged.judgement.verdicts }),
        usage: judged.usage,
      },
    };
  }

  /** A chat completion or Responses call in the caller's JSON schema, paid as System One is. */
  private async completion({
    wire,
    envelope,
    paidOnly,
  }: {
    wire: CompletionWire;
    envelope: Envelope;
    paidOnly: boolean;
  }): Promise<LangwatchModelsDoorAnswer> {
    const checked = checkCompletion({ wire, payload: envelope.payload });
    if (checked.outcome === "refused") {
      return refusal(checked.status, checked.code, checked.message);
    }
    const deadline = startDeadline(LANGWATCH_MODELS_DOOR_DEADLINE_MS);
    try {
      const paid = await this.paymentOf({ envelope, paidOnly, signal: deadline.signal });
      if (paid.outcome === "refused") return paid.answer;
      let answer: InstantEvalJudgeCompletionAnswer;
      try {
        answer = await this.collaborators.judge.complete({
          ...(paid.billedAs ? { billedAs: paid.billedAs } : {}),
          projectId: envelope.project_id,
          job: checked.model.job,
          spendModel: checked.model.id,
          instructions: checked.instructions,
          transcript: checked.transcript,
          schema: checked.schema,
          requestKey: getRequestKey({ operation: wire, envelope }),
          signal: deadline.signal,
          ...spendKeyOf(envelope.virtual_key_id),
          ...(checked.model.job === "instant"
            ? {
                isInstantRouted: await this.instantRouting.isFlagOn({
                  organizationId: envelope.organization_id,
                  projectId: envelope.project_id,
                }),
              }
            : {}),
        });
      } catch (error) {
        return stoppedAnswer(error);
      }
      return completionDoorAnswerOf({
        wire,
        model: checked.model,
        answer,
        id: generate("gateway").toString(),
        createdAt: Math.floor(nowEpochMs() / 1000),
      });
    } finally {
      deadline.stop();
    }
  }

  /** Who pays, asked first; a failed or late read is an unreadable balance, never free. */
  private async paymentOf({
    envelope,
    paidOnly,
    signal,
  }: {
    envelope: Envelope;
    paidOnly: boolean;
    signal: AbortSignal;
  }): Promise<
    | Readonly<{ outcome: "refused"; answer: LangwatchModelsDoorAnswer }>
    | Readonly<{ outcome: "paid"; billedAs?: InstantEvalBilledAs }>
  > {
    const byLicence = licencePaymentOf(
      await beforeDeadline({ promise: this.collaborators.licenceOf(envelope), signal }).catch(
        () => undefined,
      ),
    );
    if (byLicence.outcome !== "not_licence") return byLicence;
    const released = await beforeDeadline({
      promise: this.collaborators.isModelsApiReleased({ organizationId: envelope.organization_id }),
      signal,
    }).catch(() => undefined);
    if (released !== true) return { outcome: "refused", answer: unreleasedAnswer(released) };
    const payment = await beforeDeadline({
      promise: this.collaborators.payer.paymentOf({ organizationId: envelope.organization_id }),
      signal,
    }).catch((): ModelCallPayment => ({ kind: "unreadable" }));
    if (payment.kind === "refused") {
      return { outcome: "refused", answer: publicRefusal(CREDITS_REFUSALS[payment.code]) };
    }
    if (payment.kind === "unreadable") {
      return { outcome: "refused", answer: publicRefusal(BALANCE_UNREAD) };
    }
    if (payment.kind === "not_released" && paidOnly) {
      return { outcome: "refused", answer: PAID_ONLY_UNRELEASED };
    }
    return payment.kind === "paid"
      ? { outcome: "paid", billedAs: "model_call" }
      : { outcome: "paid" };
  }

  /** One metered judgement: its verdicts and usage, or the answer a refusal or a stop earns. */
  private async judgeOnce({
    operation,
    envelope,
    paidOnly,
    model,
    text,
    questions,
  }: {
    operation: "systemone" | "decisions";
    envelope: Envelope;
    paidOnly: boolean;
    model: QuestionModel;
    text: string;
    questions: InstantEvalQuestion[];
  }): Promise<JudgedOnce> {
    const deadline = startDeadline(LANGWATCH_MODELS_DOOR_DEADLINE_MS);
    try {
      return await this.judgeBy({
        operation,
        envelope,
        paidOnly,
        model,
        text,
        questions,
        signal: deadline.signal,
      });
    } finally {
      deadline.stop();
    }
  }

  /** The payer's read and the judge share one deadline, so the door answers before the gateway. */
  private async judgeBy({
    operation,
    envelope,
    paidOnly,
    model,
    text,
    questions,
    signal,
  }: {
    operation: "systemone" | "decisions";
    envelope: Envelope;
    paidOnly: boolean;
    model: QuestionModel;
    text: string;
    questions: InstantEvalQuestion[];
    signal: AbortSignal;
  }): Promise<JudgedOnce> {
    const paid = await this.paymentOf({ envelope, paidOnly, signal });
    if (paid.outcome === "refused") return paid;
    let answered: Awaited<ReturnType<InstantEvalJudgeApi["judge"]>>;
    try {
      answered = await this.collaborators.judge.judge({
        ...(paid.billedAs ? { billedAs: paid.billedAs } : {}),
        projectId: envelope.project_id,
        text,
        questions,
        requestKey: getRequestKey({ operation, envelope }),
        signal,
        spendModel: model.id,
        ...spendKeyOf(envelope.virtual_key_id),
        ...(model.job === "evals" ? { route: { job: "llm_judge" } } : {}),
        ...(model.job === "instant"
          ? await this.instantRouting.routeOf({
              organizationId: envelope.organization_id,
              projectId: envelope.project_id,
              text,
              questions,
            })
          : {}),
      });
    } catch (error) {
      return { outcome: "refused", answer: stoppedAnswer(error) };
    }
    if (answered.outcome === "refused") {
      return { outcome: "refused", answer: publicRefusal(JUDGE_REFUSALS[answered.code]) };
    }
    const { judgement, priceUsd } = answered;
    const usage: SystemOneUsage = {
      input_tokens: judgement.inputTokens,
      output_tokens: judgement.outputTokens ?? 0,
      cost_usd: priceUsd,
    };
    if (judgement.skippedReason) {
      // A routed step the judge paid for is charged even when no answer came back; say so.
      if (priceUsd > 0) return { outcome: "refused", answer: incompleteAnswer(usage) };
      const skipped = unchargedSkipRefusal(judgement.skippedReason);
      return { outcome: "refused", answer: publicRefusal(skipped) };
    }
    return { outcome: "judged", judgement, usage };
  }

  private async pii({
    operation,
    envelope,
    paidOnly,
  }: {
    operation: "pii-detect" | "pii-redact";
    envelope: Envelope;
    paidOnly: boolean;
  }): Promise<LangwatchModelsDoorAnswer> {
    if (piiTooLongSchema.validate(envelope.payload)) {
      const limit = PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS.toLocaleString("en-GB");
      return refusal(413, "payload_too_large", `a PII call takes at most ${limit} characters`);
    }
    const parsed = piiSchema.safeParse(envelope.payload);
    if (!parsed.success) return refusal(400, "invalid_request", "a PII call needs a text");
    const input: PiiCallInput = {
      organizationId: envelope.organization_id,
      projectId: envelope.project_id,
      requestKey: getRequestKey({ operation, envelope }),
      text: parsed.data.text,
      ...(parsed.data.entities ? { entities: parsed.data.entities } : {}),
      ...(paidOnly ? { paidOnly } : {}),
    };
    const headers = { "x-langwatch-route": "pii" };
    if (operation === "pii-detect") {
      const found = await this.collaborators.pii.detectPii(input);
      return {
        status: 200,
        headers,
        body: { entities: found.entities, usage: usageWireOf(found.usage) },
      };
    }
    const redacted = await this.collaborators.pii.redactPii(input);
    return {
      status: 200,
      headers,
      body: {
        text: redacted.text,
        entities: redacted.entities,
        usage: usageWireOf(redacted.usage),
      },
    };
  }
}

type JudgedOnce =
  | Readonly<{ outcome: "refused"; answer: LangwatchModelsDoorAnswer }>
  | Readonly<{ outcome: "judged"; judgement: InstantEvalJudgement; usage: SystemOneUsage }>;

/** The call's one deadline, on the process clock; `stop` releases its timer once answered. */
function startDeadline(ms: number): { signal: AbortSignal; stop: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new DOMException("deadline", "TimeoutError")),
    ms,
  );
  return { signal: controller.signal, stop: () => clearTimeout(timer) };
}

/** The promise's answer, or the signal's reason once it fires first. */
async function beforeDeadline<T>({
  promise,
  signal,
}: {
  promise: Promise<T>;
  signal: AbortSignal;
}): Promise<T> {
  let onAbort = () => {};
  const late = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
