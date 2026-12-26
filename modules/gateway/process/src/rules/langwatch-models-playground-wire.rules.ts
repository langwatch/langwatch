/**
 * A Playground run as the models door reads it, and the door's 200 as the page shows it: Judge is
 * chat in a fixed verdict schema, Decision is System One, PII is pii-redact (ADR-276 decision 4).
 * Spec: modules/gateway/specs/langwatch-models-playground.feature
 */
import type { PlaygroundRunInput, PlaygroundRunResult } from "@langwatch/gateway-contract";
import { z } from "zod";

import { readJson } from "./gateway-internal-door.rules.ts";

/** The Judge mode's answer (ADR-276 Constants): chat requires a JSON schema. */
export const PLAYGROUND_VERDICT_SCHEMA = {
  type: "object",
  properties: {
    passed: { type: "boolean" },
    score: { type: "number", minimum: 0, maximum: 1 },
    reasoning: { type: "string" },
  },
  required: ["passed", "score", "reasoning"],
  additionalProperties: false,
} as const;

/** The Decision mode's one question id on the System One wire. */
const DECISION_QUESTION_ID = "answer";

/**
 * Yes at even odds or above, as the judge's schema fill reads a boolean
 * (instant-eval-json-schema-fill.ts:47).
 */
const DECISION_YES_AT = 0.5;

const JUDGE_INSTRUCTIONS =
  "You are a careful judge. Check the text in the user message against the criteria below " +
  "and answer whether it passes, a score from 0 (fails completely) to 1 (passes completely) " +
  "and your reasoning in one or two sentences.\n\nCriteria:\n";

export type PlaygroundDoorCall = Readonly<{
  operation: "chat" | "systemone" | "pii-redact";
  payload: Readonly<Record<string, unknown>>;
}>;

/** The one door call a run becomes; the input schema already holds the mode to its model. */
export function playgroundDoorCallOf(input: PlaygroundRunInput): PlaygroundDoorCall {
  switch (input.mode) {
    case "judge":
      return {
        operation: "chat",
        payload: {
          model: input.model,
          messages: [
            { role: "system", content: `${JUDGE_INSTRUCTIONS}${input.criteria ?? ""}` },
            { role: "user", content: input.text },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "verdict", schema: PLAYGROUND_VERDICT_SCHEMA },
          },
        },
      };
    case "decision":
      return {
        operation: "systemone",
        payload: {
          model: input.model,
          text: input.text,
          questions: [{ id: DECISION_QUESTION_ID, kind: "yes_no", question: input.question ?? "" }],
        },
      };
    case "pii":
      return { operation: "pii-redact", payload: { text: input.text } };
  }
}

const costSchema = z.object({ usage: z.object({ cost_usd: z.number().nonnegative() }) });

const verdictSchema = z.object({
  passed: z.boolean(),
  score: z.number().min(0).max(1),
  reasoning: z.string(),
});

const chatAnswerSchema = z.object({
  ...costSchema.shape,
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

const systemOneAnswerSchema = z.object({
  ...costSchema.shape,
  verdicts: z.array(z.object({ id: z.string(), probability: z.number().optional() })),
});

const piiAnswerSchema = z.object({
  text: z.string(),
  entities: z.array(
    z.object({
      type: z.string(),
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    }),
  ),
  usage: z.object({
    characters: z.number().int().nonnegative(),
    cost_usd: z.number().nonnegative(),
  }),
});

/** A door 200 read as the page's answer, or unreadable with whatever cost it names. */
export type PlaygroundAnswer =
  | Readonly<{ outcome: "answered"; result: PlaygroundRunResult }>
  | Readonly<{ outcome: "unreadable"; costUsd?: number }>;

/** The page's answer from the door's 200; a 200 not in the mode's shape is unreadable. */
export function playgroundAnswerOf({
  input,
  body,
  latencyMs,
}: {
  input: PlaygroundRunInput;
  body: unknown;
  latencyMs: number;
}): PlaygroundAnswer {
  const result = resultOf({ input, body, facts: { model: input.model, latencyMs } });
  if (result) return { outcome: "answered", result };
  const charged = costSchema.safeParse(body);
  return charged.success
    ? { outcome: "unreadable", costUsd: charged.data.usage.cost_usd }
    : { outcome: "unreadable" };
}

function resultOf({
  input,
  body,
  facts,
}: {
  input: PlaygroundRunInput;
  body: unknown;
  facts: Readonly<{ model: string; latencyMs: number }>;
}): PlaygroundRunResult | false {
  switch (input.mode) {
    case "judge": {
      const chat = chatAnswerSchema.safeParse(body);
      if (!chat.success) return false;
      const content = chat.data.choices[0]?.message.content ?? "";
      const verdict = verdictSchema.safeParse(readJson(content));
      if (!verdict.success) return false;
      return { mode: "judge", ...facts, costUsd: chat.data.usage.cost_usd, ...verdict.data };
    }
    case "decision": {
      const answered = systemOneAnswerSchema.safeParse(body);
      if (!answered.success) return false;
      const verdict = answered.data.verdicts.find(({ id }) => id === DECISION_QUESTION_ID);
      if (verdict?.probability === undefined) return false;
      return {
        mode: "decision",
        ...facts,
        costUsd: answered.data.usage.cost_usd,
        question: input.question ?? "",
        answer: verdict.probability >= DECISION_YES_AT,
      };
    }
    case "pii": {
      const redacted = piiAnswerSchema.safeParse(body);
      if (!redacted.success) return false;
      const { text, entities, usage } = redacted.data;
      return {
        mode: "pii",
        ...facts,
        costUsd: usage.cost_usd,
        text,
        entities: entities.map(({ type, start, end }) => ({ type, start, end })),
        characters: usage.characters,
      };
    }
  }
}
