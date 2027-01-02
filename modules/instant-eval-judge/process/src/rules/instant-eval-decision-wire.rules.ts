/**
 * An own decision model's request and answer (ADR-182 decision 8). The Jev body is shared by
 * every System One host; OpenAI's Decisions API (also Azure and Fireworks) takes a list of named
 * questions, turned back into the Jev answer shape; Gemini's answers in it natively.
 * @see specs/model-providers/instant-evals-decision-model.feature
 */

import {
  classifierResponseSchema,
  instantEvalTokenCountSchema,
  toClassifierQuestions,
  type InstantEvalDecisionWire,
  type InstantEvalMediaPart,
  type InstantEvalQuestion,
  type InstantEvalSkipReason,
} from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

type ClassifierResponse = z.infer<typeof classifierResponseSchema>;

export function decisionRequestBodyOf({
  wire,
  providerModel,
  text,
  questions,
  media = [],
  isCacheExplicit = false,
}: {
  wire: InstantEvalDecisionWire;
  providerModel: string;
  text: string;
  questions: readonly InstantEvalQuestion[];
  /** Images and audio beside the text; only Gemini's wire carries them. */
  media?: readonly InstantEvalMediaPart[] | undefined;
  /** Asks OpenAI to write no prompt cache of its own accord, which it charges more for. */
  isCacheExplicit?: boolean | undefined;
}): Record<string, unknown> {
  if (wire === "gemini_decisions") {
    const input = media.length === 0 ? text : [...media.map(toGeminiPart), { type: "text", text }];
    return { model: providerModel, input, questions: toGeminiDecisionQuestions(questions) };
  }
  if (wire !== "openai_decisions") {
    return { model: providerModel, state: text, questions: toClassifierQuestions(questions) };
  }
  return {
    model: providerModel,
    input: text,
    questions: questions.map(toOpenAiDecisionQuestion),
    ...(isCacheExplicit ? { prompt_cache_options: { mode: "explicit" } } : {}),
  };
}

function toGeminiPart(part: InstantEvalMediaPart): Record<string, unknown> {
  if (part.type === "text") return { type: "text", text: part.text };
  return { type: part.type, data: part.data, mime_type: part.mediaType };
}

/** The Jev questions, with a yes or no question's sides under Gemini's description keys. */
function toGeminiDecisionQuestions(
  questions: readonly InstantEvalQuestion[],
): Record<string, unknown> {
  const wire: Record<string, unknown> = toClassifierQuestions(questions);
  for (const question of questions) {
    if (question.kind !== "boolean" || !question.criteria) continue;
    const [whenTrue, whenFalse] = question.criteria;
    wire[question.id] = {
      type: "noul",
      instructions: question.instructions,
      criteria: { true_description: whenTrue, false_description: whenFalse },
    };
  }
  return wire;
}

function toOpenAiDecisionQuestion(question: InstantEvalQuestion): Record<string, unknown> {
  if (question.kind === "boolean") {
    const { criteria } = question;
    const instructions = criteria
      ? `${question.instructions}\nTrue when: ${criteria[0]}\nFalse when: ${criteria[1]}`
      : question.instructions;
    return { type: "predicate", name: question.id, instructions };
  }
  if (question.kind === "score") {
    const { min, max } = question.range;
    const levels = Array.from({ length: max - min + 1 }, (_, index) => ({
      label: String(min + index),
    }));
    return { type: "score", name: question.id, instructions: question.instructions, levels };
  }
  return {
    type: "choice",
    name: question.id,
    instructions: question.instructions,
    choices: question.options.map((option) => ({
      value: option.name,
      description: option.description,
    })),
  };
}

const openAiProbabilitySchema = z.object({
  value: z.union([z.string(), z.number(), z.boolean()]),
  probability: z.number(),
});

const openAiDecisionResponseSchema = z.object({
  model: z.string().optional(),
  answers: z.array(
    z.object({
      type: z.string(),
      name: z.string().optional(),
      probability: z.number().optional(),
      choice: z.union([z.string(), z.number(), z.boolean()]).optional(),
      score: z.number().optional(),
      confidence: z.number().optional(),
      probabilities: z.array(openAiProbabilitySchema).optional(),
    }),
  ),
  usage: z
    .object({
      input_tokens: instantEvalTokenCountSchema,
      output_tokens: instantEvalTokenCountSchema,
    })
    .optional(),
});

const geminiDecisionResponseSchema = z.object({
  answers: z.record(z.string(), z.unknown()),
  usage: z
    .object({
      total_input_tokens: instantEvalTokenCountSchema,
      total_output_tokens: instantEvalTokenCountSchema,
    })
    .optional(),
});

/** The answer as the Jev reader takes it, or undefined when it is not the provider's shape. */
export function parseDecisionResponse({
  wire,
  body,
}: {
  wire: InstantEvalDecisionWire;
  body: unknown;
}): ClassifierResponse | undefined {
  if (wire === "openai_decisions") return parseOpenAiDecision(body);
  if (wire === "gemini_decisions") return parseGeminiDecision(body);
  const unwrapped =
    wire === "cloudflare_jev" && isRecord(body) && isRecord(body.result) ? body.result : body;
  const parsed = classifierResponseSchema.safeParse(unwrapped);
  return parsed.success ? parsed.data : undefined;
}

const decisionUsageSchema = z.object({
  usage: z.object({
    input_tokens: instantEvalTokenCountSchema,
    output_tokens: instantEvalTokenCountSchema,
    total_input_tokens: instantEvalTokenCountSchema,
    total_output_tokens: instantEvalTokenCountSchema,
  }),
});

/** The tokens an answer reports under its wire's own names, whatever the rest of it looks like. */
export function readDecisionUsage({
  wire,
  body,
}: {
  wire: InstantEvalDecisionWire;
  body: unknown;
}): { inputTokens: number; outputTokens: number | undefined } {
  const usage = decisionUsageSchema.safeParse(body).data?.usage;
  if (wire === "gemini_decisions") {
    return {
      inputTokens: usage?.total_input_tokens ?? 0,
      outputTokens: usage?.total_output_tokens,
    };
  }
  return { inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens };
}

function parseGeminiDecision(body: unknown): ClassifierResponse | undefined {
  const envelope = geminiDecisionResponseSchema.safeParse(body);
  if (!envelope.success) return undefined;
  const parsed = classifierResponseSchema.safeParse({ answers: envelope.data.answers });
  if (!parsed.success) return undefined;
  const usage = envelope.data.usage;
  if (usage === undefined) return parsed.data;
  return {
    ...parsed.data,
    usage: {
      ...(usage.total_input_tokens === undefined ? {} : { input_tokens: usage.total_input_tokens }),
      ...(usage.total_output_tokens === undefined
        ? {}
        : { output_tokens: usage.total_output_tokens }),
    },
  };
}

function parseOpenAiDecision(body: unknown): ClassifierResponse | undefined {
  const parsed = openAiDecisionResponseSchema.safeParse(body);
  if (!parsed.success) return undefined;

  const answers = parseOpenAiAnswers(parsed.data.answers);
  const { usage } = parsed.data;
  // Read through the classifier's own schema, so its range checks hold on this wire too.
  const response = classifierResponseSchema.safeParse({
    ...(parsed.data.model ? { model: parsed.data.model } : {}),
    answers,
    // Both counts carry through, so a hosted leg is billed for every token OpenAI reports.
    ...(usage === undefined ? {} : { usage }),
  });
  return response.success ? response.data : undefined;
}

type OpenAiAnswer = z.infer<typeof openAiDecisionResponseSchema>["answers"][number];

function parseOpenAiAnswers(sent: OpenAiAnswer[]): ClassifierResponse["answers"] {
  const answers: ClassifierResponse["answers"] = {};
  for (const answer of sent) {
    if (!answer.name) continue;
    // Kept as a refusal with nothing else, so it reads as no verdict and not as no answer.
    answers[answer.name] =
      answer.type === "refusal" ? { type: "refusal" } : toClassifierAnswer(answer);
  }
  return answers;
}

function toClassifierAnswer(answer: OpenAiAnswer): ClassifierResponse["answers"][string] {
  const probabilities = answer.probabilities
    ? Object.fromEntries(answer.probabilities.map((p) => [String(p.value), p.probability]))
    : undefined;
  return {
    type: answer.type,
    ...(answer.probability === undefined ? {} : { noul: answer.probability }),
    ...(answer.choice === undefined ? {} : { choice: String(answer.choice) }),
    ...(answer.score === undefined ? {} : { score: answer.score }),
    ...(probabilities ? { probabilities } : {}),
    ...(answer.confidence === undefined ? {} : { confidence: answer.confidence }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What one failed send means (ADR-182 decision 9): a refused key is never retried, a rate limit
 * or an outage is retried, and anything else is the request's own fault. An own model's 404
 * (Azure's `DeploymentNotFound`) is the customer's setting to fix, not a failure to retry.
 */
export type DecisionFailure =
  | Readonly<{ kind: "final"; reason: InstantEvalSkipReason }>
  | Readonly<{ kind: "retry"; reason: InstantEvalSkipReason }>;

export function isKeyRefusal(status: number): boolean {
  return status === 401 || status === 402 || status === 403;
}

export function decisionFailureOf({
  status,
  isOwnModel,
  isGatewayMetered = false,
  isBudgetExceeded = false,
  isOperatorGatewayKey = false,
  isContentFiltered = false,
}: {
  status: number;
  isOwnModel: boolean;
  /** The gateway's 404 is a route or alias it lacks, a fault, never a model the account lacks. */
  isGatewayMetered?: boolean;
  /** The gateway's own 402 `budget_exceeded` is a cap; a 402 it relays stays a refusal. */
  isBudgetExceeded?: boolean;
  /**
   * LangWatch's own gateway key, not a customer's: a refusal of it is ours to fix, so it never
   * reads as a customer key problem. A budget cap is LangWatch's own limit, never a busy model.
   */
  isOperatorGatewayKey?: boolean;
  /** The provider's content filter refused the text, before or after the model read it. */
  isContentFiltered?: boolean;
}): DecisionFailure {
  if (isContentFiltered) return { kind: "final", reason: "classifier_refused" };
  if (isOperatorGatewayKey && isKeyRefusal(status)) {
    return operatorKeyFailureOf({ isBudgetCap: status === 402 && isBudgetExceeded });
  }
  if (status === 401 || status === 403) return { kind: "final", reason: "classifier_key_invalid" };
  if (status === 402 && isGatewayMetered && isBudgetExceeded)
    return { kind: "final", reason: "classifier_rate_limited" };
  if (status === 402) return { kind: "final", reason: "classifier_key_invalid" };
  if (status === 404 && isOwnModel && !isGatewayMetered)
    return { kind: "final", reason: "classifier_not_configured" };
  if (status === 413) return { kind: "final", reason: "classifier_input_too_large" };
  if (status === 429) return { kind: "retry", reason: "classifier_rate_limited" };
  if (status >= 500) return { kind: "retry", reason: "classifier_provider_unavailable" };
  return { kind: "final", reason: "classifier_failed" };
}

function operatorKeyFailureOf({ isBudgetCap }: { isBudgetCap: boolean }): DecisionFailure {
  return {
    kind: "final",
    reason: isBudgetCap ? "classifier_hosted_limit_reached" : "classifier_provider_unavailable",
  };
}

/**
 * Gemini answers a key it does not know with a 400, not a 401. Only the machine reason
 * (`API_KEY_INVALID`) is read, never the message, so no key text can reach a result or a log.
 */
export function isProviderKeyInvalidBody(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.error)) return false;
  const { details } = body.error;
  return (
    Array.isArray(details) &&
    details.some((detail) => isRecord(detail) && detail.reason === "API_KEY_INVALID")
  );
}

/** What an operator reads when the gateway refuses LangWatch's own key, by who has to fix what. */
export function operatorKeyRefusalLogOf({
  isBudgetExceeded,
}: {
  isBudgetExceeded: boolean;
}): string {
  return isBudgetExceeded
    ? "Instant Evals gateway key reached LangWatch's own budget; every hosted model call fails until it is raised"
    : "Instant Evals gateway key was refused by the gateway; every gateway leg skips until it is fixed";
}

/** Only the gateway's own error code is read off its refusal, never the message or the rest. */
export function isGatewayBudgetRefusal(body: unknown): boolean {
  if (typeof body !== "object" || body === null || !("error" in body)) return false;
  const { error } = body;
  return typeof error === "object" && error !== null && "type" in error
    ? error.type === "budget_exceeded"
    : false;
}
