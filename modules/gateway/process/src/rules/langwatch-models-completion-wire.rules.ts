/**
 * The chat completions and Responses wires on LangWatch models: a body read into one completion
 * call before any charge, and the judge's answer written back in each wire's own shape.
 * Spec: specs/ai-gateway/langwatch-models-chat-responses.feature
 */
import type {
  InstantEvalCompletionJob,
  InstantEvalJudgeCompletionAnswer,
} from "@langwatch/instant-eval-judge-contract";
import {
  checkInstantEvalJsonSchemaSize,
  type InstantEvalJsonSchemaSize,
} from "@langwatch/instant-eval-judge-contract/json-schema-size";
import {
  findLangWatchHostedModel,
  type LangWatchHostedModel,
} from "@langwatch/model-provider-contract";
import { z } from "zod";

import {
  incompleteAnswer,
  JUDGE_REFUSALS,
  type LangwatchModelsDoorAnswer,
  publicRefusal,
  refusal,
  NOT_ANSWERED_IN_TIME,
  unchargedSkipRefusal,
} from "./langwatch-models-door-refusals.rules.ts";

export type CompletionWire = "chat" | "responses";

/** A LangWatch model that answers a completion on the gateway: Instant, Evals or Judge. */
export type CompletionModel = LangWatchHostedModel & { job: InstantEvalCompletionJob };

const COMPLETION_JOBS: readonly string[] = ["instant", "evals", "judge"];

export function findCompletionModel(requested: string): CompletionModel | undefined {
  const model = findLangWatchHostedModel(requested);
  if (!model?.offeredOnGateway || !COMPLETION_JOBS.includes(model.job)) return undefined;
  return { ...model, job: model.job as InstantEvalCompletionJob };
}

const textPartSchema = z.object({ type: z.string(), text: z.string().optional() });
const contentSchema = z.union([z.string(), z.array(textPartSchema), z.null()]).optional();
const messageSchema = z.object({ role: z.string().min(1), content: contentSchema });

const jsonSchemaSchema = z.object({ name: z.string().min(1), schema: z.unknown().optional() });

const chatSchema = z.object({
  model: z.string().min(1),
  messages: z.array(messageSchema).min(1),
  response_format: z
    .object({ type: z.string(), json_schema: jsonSchemaSchema.optional() })
    .nullish(),
});

const responsesSchema = z.object({
  model: z.string().min(1),
  instructions: z.string().nullish(),
  input: z.union([z.string(), z.array(messageSchema)]),
  text: z
    .object({
      format: z
        .object({ type: z.string(), name: z.string().optional(), schema: z.unknown().optional() })
        .optional(),
    })
    .nullish(),
});

/** The part types that carry text; any other part (an image, a file) is refused, never dropped. */
const TEXT_PART_TYPES: readonly string[] = ["text", "input_text", "output_text"];

/** The roles whose text instructs the judge rather than being judged. */
const INSTRUCTING_ROLES: readonly string[] = ["system", "developer"];

export type CheckedCompletion =
  | Readonly<{ outcome: "refused"; status: 400; code: string; message: string }>
  | Readonly<{
      outcome: "valid";
      model: CompletionModel;
      instructions: string;
      transcript: string;
      schema: Readonly<{ name: string; schema: unknown }>;
    }>;

const refusedWith = (code: string, message: string): CheckedCompletion => ({
  outcome: "refused",
  status: 400,
  code,
  message,
});

const JSON_SCHEMA_REQUIRED = refusedWith(
  "json_schema_required",
  "LangWatch models answer in a JSON schema: send response_format (chat) or text.format " +
    '(Responses) of type "json_schema". Nothing was charged',
);

const TEXT_ONLY = refusedWith(
  "invalid_request",
  "LangWatch models read text only: send every message part as text. Nothing was charged",
);

/** A chat completions or Responses body the judge may be asked, or the 400 that refuses it. */
export function checkCompletion({
  wire,
  payload,
}: {
  wire: CompletionWire;
  payload: unknown;
}): CheckedCompletion {
  return wire === "chat" ? checkChat(payload) : checkResponses(payload);
}

function checkChat(payload: unknown): CheckedCompletion {
  const parsed = chatSchema.safeParse(payload);
  if (!parsed.success) return refusedWith("invalid_request", "a chat completion needs messages");
  const { model: requested, messages, response_format: format } = parsed.data;
  const model = findCompletionModel(requested);
  if (!model) return refusedWith("model_not_allowed", `${requested} does not answer chat`);
  if (!isTextOnly(messages)) return TEXT_ONLY;
  const jsonSchema = format?.type === "json_schema" ? format.json_schema : undefined;
  if (jsonSchema?.schema === undefined) return JSON_SCHEMA_REQUIRED;
  const size = checkInstantEvalJsonSchemaSize(jsonSchema.schema);
  if (size.outcome !== "within") return sizeRefusal(size);
  const schema = { name: jsonSchema.name, schema: jsonSchema.schema };
  return { outcome: "valid", model, ...conversationOf({ messages }), schema };
}

function checkResponses(payload: unknown): CheckedCompletion {
  const parsed = responsesSchema.safeParse(payload);
  if (!parsed.success) return refusedWith("invalid_request", "a Responses call needs an input");
  const { model: requested, instructions, input, text } = parsed.data;
  const model = findCompletionModel(requested);
  if (!model) return refusedWith("model_not_allowed", `${requested} does not answer Responses`);
  const format = text?.format;
  if (format?.type !== "json_schema" || format.schema === undefined) return JSON_SCHEMA_REQUIRED;
  const size = checkInstantEvalJsonSchemaSize(format.schema);
  if (size.outcome !== "within") return sizeRefusal(size);
  const messages = typeof input === "string" ? [{ role: "user", content: input }] : input;
  if (!isTextOnly(messages)) return TEXT_ONLY;
  const conversation = conversationOf({ messages });
  return {
    outcome: "valid",
    model,
    instructions: [instructions ?? "", conversation.instructions].filter(Boolean).join("\n\n"),
    transcript: conversation.transcript,
    schema: { name: format.name ?? "answer", schema: format.schema },
  };
}

/** The 400 for a schema too large to check on the shared api. */
function sizeRefusal(
  size: Extract<InstantEvalJsonSchemaSize, { outcome: "too_large" }>,
): CheckedCompletion {
  const code = size.limit === "references" ? "json_schema_unsupported" : "json_schema_too_large";
  return refusedWith(
    code,
    `${size.message}: see the limits in the LangWatch models docs. Nothing was charged`,
  );
}

function isTextOnly(messages: readonly z.infer<typeof messageSchema>[]): boolean {
  return messages.every(
    ({ content }) =>
      !Array.isArray(content) ||
      content.every((part) => TEXT_PART_TYPES.includes(part.type) && part.text !== undefined),
  );
}

/** System and developer turns become the instructions; every other turn is the transcript. */
function conversationOf({ messages }: { messages: readonly z.infer<typeof messageSchema>[] }) {
  const textOf = (content: z.infer<typeof contentSchema>) =>
    typeof content === "string"
      ? content
      : (content ?? []).flatMap((part) => (part.text === undefined ? [] : [part.text])).join("\n");
  const instructing = messages.filter((message) => INSTRUCTING_ROLES.includes(message.role));
  const judged = messages.filter((message) => !INSTRUCTING_ROLES.includes(message.role));
  return {
    instructions: instructing.map((message) => textOf(message.content)).join("\n\n"),
    transcript: judged.map((message) => `${message.role}: ${textOf(message.content)}`).join("\n"),
  };
}

type Completed = Extract<InstantEvalJudgeCompletionAnswer, { outcome: "completed" }>;

/** A completed answer in the caller's wire: a chat completion, or a Responses response. */
export function completionWireOf({
  wire,
  model,
  answer,
  id,
  createdAt,
}: {
  wire: CompletionWire;
  model: CompletionModel;
  answer: Completed;
  /** A fresh id for the answer, without its wire prefix. */
  id: string;
  /** Unix seconds. */
  createdAt: number;
}): Record<string, unknown> {
  const { json, route, inputTokens, outputTokens, priceUsd } = answer;
  const total = inputTokens + outputTokens;
  if (wire === "chat") {
    return {
      id: `chatcmpl-lw-${id}`,
      object: "chat.completion",
      created: createdAt,
      model: model.id,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: json, refusal: null },
          finish_reason: "stop",
          logprobs: null,
        },
      ],
      usage: {
        prompt_tokens: inputTokens,
        completion_tokens: outputTokens,
        total_tokens: total,
        cost_usd: priceUsd,
      },
      langwatch: { route },
    };
  }
  return {
    id: `resp-lw-${id}`,
    object: "response",
    created_at: createdAt,
    status: "completed",
    model: model.id,
    output: [
      {
        type: "message",
        id: `msg-lw-${id}`,
        status: "completed",
        role: "assistant",
        content: [{ type: "output_text", text: json, annotations: [] }],
      },
    ],
    output_text: json,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: total,
      cost_usd: priceUsd,
    },
    langwatch: { route },
  };
}

const SCHEMA_NEEDS_LLM =
  "only an LLM can write this json_schema: call langwatch/evals-preview or " +
  "langwatch/judge-preview. Nothing was charged";

/** The judge's completion as the door answers it: the wire's own shape, or a named refusal. */
export function completionDoorAnswerOf({
  wire,
  model,
  answer,
  id,
  createdAt,
}: {
  wire: CompletionWire;
  model: CompletionModel;
  answer: InstantEvalJudgeCompletionAnswer;
  id: string;
  createdAt: number;
}): LangwatchModelsDoorAnswer {
  switch (answer.outcome) {
    case "completed":
      return {
        status: 200,
        headers: { "x-langwatch-route": answer.route },
        body: completionWireOf({ wire, model, answer, id, createdAt }),
      };
    case "skipped":
      return publicRefusal(unchargedSkipRefusal(answer));
    case "incomplete":
      return incompleteAnswer({
        usage: {
          input_tokens: answer.inputTokens,
          output_tokens: answer.outputTokens,
          cost_usd: answer.priceUsd,
        },
        mayStillBeCharged: answer.mayStillBeCharged,
        isRefused: answer.reason === "model_refused",
      });
    case "refused":
      switch (answer.code) {
        case "schema_needs_llm":
          return refusal(400, answer.code, SCHEMA_NEEDS_LLM);
        case "schema_unusable":
          return refusal(400, answer.code, answer.message);
        case "llm_unavailable":
          if (answer.mayStillBeCharged) return publicRefusal(NOT_ANSWERED_IN_TIME);
          return refusal(503, answer.code, answer.message);
        default:
          return publicRefusal(JUDGE_REFUSALS[answer.code]);
      }
  }
}
