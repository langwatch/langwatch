/**
 * The Gemini generateContent wire of an LLM leg: the request body with its forced function call,
 * and the reading of the call and the tokens billed. The model rides in the path, not the body.
 * @see modules/instant-eval-judge/specs/instant-eval-scenario-judge.feature
 */

import {
  instantEvalTokenCountSchema,
  type InstantEvalScenarioJudgeTool,
} from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

/** JSON-schema keys the API refuses in a function's parameters. */
const REFUSED_SCHEMA_KEYS: readonly string[] = ["$schema", "additionalProperties", "strict"];

/** Keywords whose keys are names (a criterion may be called `strict`), each naming a schema. */
const SCHEMAS_BY_NAME_KEYS: readonly string[] = ["properties", "$defs", "definitions"];

/** `value` without the refused keywords at any depth; arrays and plain values pass through. */
export function instantEvalGeminiSchemaOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(instantEvalGeminiSchemaOf);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !REFUSED_SCHEMA_KEYS.includes(key))
      .map(([key, inner]) => [
        key,
        SCHEMAS_BY_NAME_KEYS.includes(key) && isRecord(inner)
          ? schemasByNameOf(inner)
          : instantEvalGeminiSchemaOf(inner),
      ]),
  );
}

function schemasByNameOf(schemas: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(schemas).map(([name, schema]) => [name, instantEvalGeminiSchemaOf(schema)]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One user turn and the tools, with a call of `allowed` (one name, or any offered) required. */
export function instantEvalGeminiBodyOf({
  system,
  user,
  tools,
  allowed,
  maxOutputTokens,
}: {
  system: string;
  user: string;
  tools: readonly InstantEvalScenarioJudgeTool[];
  allowed: readonly string[];
  maxOutputTokens: number;
}): Record<string, unknown> {
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    tools: [
      {
        functionDeclarations: tools.map(({ name, description, parameters }) => ({
          name,
          description,
          parameters: instantEvalGeminiSchemaOf(parameters),
        })),
      },
    ],
    toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [...allowed] } },
    generationConfig: { maxOutputTokens },
  };
}

/** The ends Gemini gives an answer its own filters blocked. */
const BLOCKED_FINISHES: ReadonlySet<string> = new Set([
  "SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
]);

const responseSchema = z.object({
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional().catch(undefined),
  candidates: z
    .array(
      z.object({
        finishReason: z.string().optional().catch(undefined),
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  functionCall: z
                    .object({ name: z.string(), args: z.unknown().optional() })
                    .optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

/** Read apart from the answer: a paid call of an unreadable shape still bills what it reports. */
const usageEnvelopeSchema = z.object({
  usageMetadata: z
    .object({
      promptTokenCount: instantEvalTokenCountSchema,
      candidatesTokenCount: instantEvalTokenCountSchema,
      thoughtsTokenCount: instantEvalTokenCountSchema,
    })
    .optional()
    .catch(undefined),
});

type GeminiReading = Readonly<{
  /** The first candidate's function calls, in order; none when the body is unreadable. */
  calls: readonly Readonly<{ name: string; args: unknown }>[];
  /** Its filters blocked the text or the answer. */
  isRefused?: true;
  inputTokens: number;
  /** Thinking tokens are billed as output, so they count here. */
  outputTokens: number;
}>;

export function readInstantEvalGeminiAnswer(body: unknown): GeminiReading {
  const usage = usageEnvelopeSchema.safeParse(body).data?.usageMetadata;
  const tokens = {
    inputTokens: usage?.promptTokenCount ?? 0,
    outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
  };
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) return { calls: [], ...tokens };
  const { promptFeedback, candidates } = parsed.data;
  const [first] = candidates ?? [];
  const parts = first?.content?.parts ?? [];
  const isRefused =
    promptFeedback?.blockReason !== undefined || BLOCKED_FINISHES.has(first?.finishReason ?? "");
  return {
    ...(isRefused ? { isRefused } : {}),
    calls: parts.flatMap(({ functionCall }) =>
      functionCall ? [{ name: functionCall.name, args: functionCall.args ?? {} }] : [],
    ),
    ...tokens,
  };
}
