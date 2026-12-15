/**
 * The control-plane end of a LangWatch models call, `/api/internal/gateway/models/<op>`: System
 * One and Decisions on the metered judge, PII on data-privacy.
 * Specs: specs/ai-gateway/systemone-langwatch-models and decisions-endpoint (.feature).
 */
import type { DataPrivacyApi, PiiCallInput } from "@langwatch/data-privacy-contract";
import { PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import { HandledError } from "@langwatch/handled-error";
import {
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
  type InstantEvalJudgeRefusalCode,
  InstantEvalJudgeStoppedError,
  type InstantEvalQuestion,
  type InstantEvalSkipReason,
  type InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import {
  findLangWatchHostedModel,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";
import { z } from "zod";

import {
  checkDecisionsWire,
  decisionsAnswersOf,
  judgeQuestionsOfDecisions,
} from "../rules/langwatch-models-decisions-wire.rules.ts";
import type {
  LangwatchModelsPayerService,
  ModelCallPayment,
} from "./langwatch-models-payer.service.ts";

/** The hosted operations the gateway posts to this door (ruling 1). */
const LANGWATCH_MODELS_OPERATIONS = ["systemone", "decisions", "pii-detect", "pii-redact"] as const;
export type LangwatchModelsOperation = (typeof LANGWATCH_MODELS_OPERATIONS)[number];

type LangwatchModelsDoorCollaborators = Readonly<{
  judge: Pick<InstantEvalJudgeApi, "judge">;
  pii: Pick<DataPrivacyApi, "detectPii" | "redactPii">;
  /** Who pays for a System One or Decisions call (ADR-252); PII keeps its own Strict payer. */
  payer: Pick<LangwatchModelsPayerService, "paymentOf">;
}>;

/** Evals sends each question to the router on its own, so one call asks at most this many. */
const EVALS_MAX_QUESTIONS = 20;

/** The judge's time on one call, under the gateway's 90 s wait, so the door always answers. */
const LANGWATCH_MODELS_DOOR_DEADLINE_MS = 75_000;

/** The refusal statuses this door answers with; anything else a peer raises reads as 503. */
const LANGWATCH_MODELS_REFUSAL_STATUSES = [400, 402, 403, 404, 409, 413, 422, 429, 503] as const;
type RefusalStatus = (typeof LANGWATCH_MODELS_REFUSAL_STATUSES)[number];

/** One door answer: the status, the JSON body and the headers the gateway relays. */
type LangwatchModelsDoorAnswer =
  | Readonly<{
      status: 200;
      headers: Readonly<Record<string, string>>;
      body: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      status: RefusalStatus;
      headers?: Readonly<Record<string, string>>;
      body: { error: { type: string; code: string; message: string }; usage?: SystemOneUsage };
    }>;

type SystemOneUsage = Readonly<{ input_tokens: number; output_tokens: number; cost_usd: number }>;

const envelopeSchema = z.object({
  virtual_key_id: z.string().min(1),
  organization_id: z.string().min(1),
  project_id: z.string().min(1),
  payload: z.unknown(),
});
type Envelope = z.infer<typeof envelopeSchema>;

const systemOneQuestionSchema = z.discriminatedUnion("kind", [
  z.object({ id: z.string().min(1), kind: z.literal("yes_no"), question: z.string().min(1) }),
  z.object({
    id: z.string().min(1),
    kind: z.literal("score"),
    question: z.string().min(1),
    min: z.number(),
    max: z.number(),
  }),
  z.object({
    id: z.string().min(1),
    kind: z.literal("category"),
    question: z.string().min(1),
    categories: z.array(z.string().min(1)).min(2),
  }),
]);
type SystemOneQuestion = z.infer<typeof systemOneQuestionSchema>;

const systemOneSchema = z.object({
  model: z.string().min(1),
  text: z.string().min(1),
  questions: z.array(systemOneQuestionSchema).min(1),
  stream: z.boolean().optional(),
});

/** One PII call is one model call, at most the product's batch (the model was sized for it). */
const piiTooLongSchema = z.object({
  text: z.string().min(PII_REDACTION_MODEL_MAX_BATCH_CHARACTERS + 1),
});

const piiSchema = z.object({
  text: z.string().min(1),
  entities: z.array(z.string().min(1)).optional(),
});

type PublicRefusal = Readonly<{ status: RefusalStatus; code: string; message: string }>;

const NOT_ANSWERED: PublicRefusal = {
  status: 503,
  code: "hosted_service_unavailable",
  message: "LangWatch models could not answer this call; nothing was charged",
};

/** The judge's refusals in LangWatch models' words: no backend or product name leaves the door. */
const JUDGE_REFUSALS: Record<InstantEvalJudgeRefusalCode, PublicRefusal> = {
  instant_eval_project_unknown: {
    ...NOT_ANSWERED,
    message: "this project is not ready for LangWatch models yet; retry in a few minutes",
  },
  classifier_not_configured: { ...NOT_ANSWERED, message: "LangWatch models are not served here" },
  instant_eval_free_budget_exhausted: {
    status: 402,
    code: "budget_exceeded",
    message: "this organization has used its free LangWatch models allowance",
  },
};

/** Nobody pays for the call (ADR-252 decision 3): refused before the judge, nothing charged. */
const CREDITS_REFUSALS: Record<"credits_required" | "credits_exhausted", PublicRefusal> = {
  credits_required: {
    status: 402,
    code: "credits_required",
    message:
      "LangWatch models calls are paid from prepaid credits; buy credits on Plan & billing to start. Nothing was charged",
  },
  credits_exhausted: {
    status: 402,
    code: "credits_exhausted",
    message:
      "this organization's prepaid credits are used up; buy more on Plan & billing to continue. Nothing was charged",
  },
};

/** The balance could not be read: never free, never charged, so the caller retries. */
const BALANCE_UNREAD: PublicRefusal = {
  ...NOT_ANSWERED,
  message:
    "LangWatch models could not read this organization's credit balance; nothing was charged, retry soon",
};

/** A skip that charged nothing: a busy or oversized call says so, anything else may be retried. */
function unchargedSkipRefusal(reason: InstantEvalSkipReason): PublicRefusal {
  if (reason === "classifier_rate_limited") {
    return { status: 429, code: "rate_limited", message: "LangWatch models are busy; retry soon" };
  }
  if (reason === "classifier_input_too_large") {
    return { status: 413, code: "payload_too_large", message: "the text is too long" };
  }
  return NOT_ANSWERED;
}

/** A call charged without an answer: 422, which clients do not retry on their own. */
function incompleteAnswer(usage: SystemOneUsage): LangwatchModelsDoorAnswer {
  const code = "model_call_incomplete";
  const message = "LangWatch models could not finish this call; usage shows what it was charged";
  return { status: 422, body: { error: { type: code, code, message }, usage } };
}

function publicRefusal({ status, code, message }: PublicRefusal): LangwatchModelsDoorAnswer {
  return refusal(status, code, message);
}

function refusal(status: RefusalStatus, code: string, message: string): LangwatchModelsDoorAnswer {
  return { status, body: { error: { type: code, code, message } } };
}

function refusalStatusOf(status: number): RefusalStatus {
  const declared = LANGWATCH_MODELS_REFUSAL_STATUSES.find((candidate) => candidate === status);
  return declared ?? (status >= 500 ? 503 : 400);
}

function readJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * The judge's or PII model's request key: fresh for every call and namespaced by operation and
 * project, so every call runs and is charged once. Idempotency-Key is not honoured until replays
 * have a stored answer (follow-up); see specs/ai-gateway/systemone-langwatch-models.feature.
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

function judgeQuestionOf(question: SystemOneQuestion): InstantEvalQuestion {
  switch (question.kind) {
    case "yes_no":
      return { id: question.id, kind: "boolean", instructions: question.question };
    case "score":
      return {
        id: question.id,
        kind: "score",
        instructions: question.question,
        range: { min: question.min, max: question.max },
      };
    case "category":
      return {
        id: question.id,
        kind: "category",
        instructions: question.question,
        options: question.categories.map((name) => ({ name, description: name })),
      };
  }
}

function verdictWireOf({ questionId, ...answer }: InstantEvalVerdict): Record<string, unknown> {
  return { id: questionId, ...answer };
}

export class LangwatchModelsDoorService {
  static create(collaborators: LangwatchModelsDoorCollaborators): LangwatchModelsDoorService {
    return new LangwatchModelsDoorService(collaborators);
  }

  private constructor(private readonly collaborators: LangwatchModelsDoorCollaborators) {}

  /** The answer where this process serves no LangWatch models door: a 503, never silence. */
  static unavailable(): LangwatchModelsDoorAnswer {
    return refusal(503, "hosted_service_unavailable", "LangWatch models are not served here");
  }

  /** The caller is the one the gateway resolved in the signed envelope, never the payload. */
  async answer({
    operation,
    raw,
  }: {
    operation: string;
    raw: string;
  }): Promise<LangwatchModelsDoorAnswer> {
    const envelope = envelopeSchema.safeParse(readJson(raw));
    if (!envelope.success) {
      return refusal(400, "bad_request", "the envelope names no caller");
    }
    try {
      switch (operation) {
        case "systemone":
          return await this.systemOne(envelope.data);
        case "decisions":
          return await this.decisions(envelope.data);
        case "pii-detect":
        case "pii-redact":
          return await this.pii({ operation, envelope: envelope.data });
        default:
          return refusal(
            404,
            "operation_unsupported",
            `no LangWatch models operation ${operation}`,
          );
      }
    } catch (error) {
      if (!HandledError.isHandled(error)) throw error;
      return refusal(refusalStatusOf(error.httpStatus), error.code, error.message);
    }
  }

  private async systemOne(envelope: Envelope): Promise<LangwatchModelsDoorAnswer> {
    const checked = checkSystemOne(envelope.payload);
    if (checked.outcome === "refused") return checked.answer;
    const { model, text, questions } = checked;
    const judged = await this.judgeOnce({
      operation: "systemone",
      envelope,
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
  private async decisions(envelope: Envelope): Promise<LangwatchModelsDoorAnswer> {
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

  /** One metered judgement: its verdicts and usage, or the answer a refusal or a stop earns. */
  private async judgeOnce({
    operation,
    envelope,
    model,
    text,
    questions,
  }: {
    operation: "systemone" | "decisions";
    envelope: Envelope;
    model: QuestionModel;
    text: string;
    questions: InstantEvalQuestion[];
  }): Promise<JudgedOnce> {
    // A failed flag or billing read is an unreadable balance: never free (ADR-252 decision 3).
    const payment = await this.collaborators.payer
      .paymentOf({ organizationId: envelope.organization_id })
      .catch((): ModelCallPayment => ({ kind: "unreadable" }));
    if (payment.kind === "refused") {
      return { outcome: "refused", answer: publicRefusal(CREDITS_REFUSALS[payment.code]) };
    }
    if (payment.kind === "unreadable") {
      return { outcome: "refused", answer: publicRefusal(BALANCE_UNREAD) };
    }
    let answered: Awaited<ReturnType<InstantEvalJudgeApi["judge"]>>;
    try {
      answered = await this.collaborators.judge.judge({
        ...(payment.kind === "paid" ? { billedAs: "model_call" as const } : {}),
        projectId: envelope.project_id,
        text,
        questions,
        requestKey: getRequestKey({ operation, envelope }),
        signal: AbortSignal.timeout(LANGWATCH_MODELS_DOOR_DEADLINE_MS),
        ...(model.job === "evals" ? { route: { job: "llm_judge" } } : {}),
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
  }: {
    operation: "pii-detect" | "pii-redact";
    envelope: Envelope;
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

/** A LangWatch model that answers questions about a text on the gateway: Instant or Evals. */
type QuestionModel = LangWatchHostedModel & { job: "instant" | "evals" };

function findQuestionModel(requested: string): QuestionModel | undefined {
  const model = findLangWatchHostedModel(requested);
  if (!model?.offeredOnGateway || (model.job !== "instant" && model.job !== "evals"))
    return undefined;
  return { ...model, job: model.job };
}

function routeHeaderOf(model: QuestionModel): string {
  return model.job === "instant" ? "decision" : "llm";
}

type JudgedOnce =
  | Readonly<{ outcome: "refused"; answer: LangwatchModelsDoorAnswer }>
  | Readonly<{ outcome: "judged"; judgement: InstantEvalJudgement; usage: SystemOneUsage }>;

type CheckedSystemOne =
  | Readonly<{ outcome: "refused"; answer: LangwatchModelsDoorAnswer }>
  | Readonly<{
      outcome: "valid";
      model: QuestionModel;
      text: string;
      questions: readonly SystemOneQuestion[];
    }>;

const unboundedScoreQuestionSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("score"),
  min: z.number().optional(),
  max: z.number().optional(),
});

/** The ids of the score questions missing `min` or `max`, so a refusal can name them. */
function findUnboundedScoreQuestions(payload: unknown): string[] {
  const questions = z.object({ questions: z.array(z.unknown()) }).safeParse(payload);
  if (!questions.success) return [];
  return questions.data.questions.flatMap((question) => {
    const score = unboundedScoreQuestionSchema.safeParse(question);
    const unbounded =
      score.success && (score.data.min === undefined || score.data.max === undefined);
    return unbounded ? [score.data.id] : [];
  });
}

/** A System One body the judge may be asked, or the 400 that refuses it before any charge. */
function checkSystemOne(payload: unknown): CheckedSystemOne {
  const invalid = (code: string, message: string): CheckedSystemOne => ({
    outcome: "refused",
    answer: refusal(400, code, message),
  });
  const [unbounded] = findUnboundedScoreQuestions(payload);
  if (unbounded !== undefined) {
    return invalid("invalid_request", `score question "${unbounded}" needs min and max`);
  }
  const parsed = systemOneSchema.safeParse(payload);
  if (!parsed.success)
    return invalid("invalid_request", "a System One call needs a text and its questions");
  const { model: requested, text, questions, stream } = parsed.data;
  if (stream) return invalid("operation_unsupported", "System One does not stream");
  const model = findQuestionModel(requested);
  if (!model) return invalid("model_not_allowed", `${requested} does not answer System One`);
  if (model.job === "evals" && questions.length > EVALS_MAX_QUESTIONS) {
    return invalid("invalid_request", `Evals answers at most ${EVALS_MAX_QUESTIONS} questions`);
  }
  if (questions.some((question) => question.kind === "score" && question.min >= question.max)) {
    return invalid("invalid_request", "a score question's min must be below its max");
  }
  return { outcome: "valid", model, text, questions };
}

/**
 * The judge stopped at the door's deadline: legs it paid for are named in usage, a stop that paid
 * nothing may be retried; any other failure is not the door's to answer.
 */
function stoppedAnswer(error: unknown): LangwatchModelsDoorAnswer {
  if (error instanceof InstantEvalJudgeStoppedError && (error.priceUsd ?? 0) > 0) {
    const usage = {
      input_tokens: error.inputTokens,
      output_tokens: 0,
      cost_usd: error.priceUsd ?? 0,
    };
    return incompleteAnswer(usage);
  }
  if (error instanceof InstantEvalJudgeStoppedError || isStopSignal(error)) {
    return publicRefusal(NOT_ANSWERED);
  }
  throw error;
}

/** `AbortSignal.timeout` aborts with a TimeoutError, a plain abort with an AbortError. */
function isStopSignal(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

function usageWireOf(usage: { characters: number; costUsd: number }) {
  return { characters: usage.characters, cost_usd: usage.costUsd };
}
