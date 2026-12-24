/**
 * States an error for a log line in fixed facts: names, codes, statuses and lengths. The text of
 * an AI SDK error, or of an error another service sent us, can hold what a provider, a customer's
 * code or a customer's data said. @see specs/observability/ai-error-content.feature
 */
import { ERROR_SUMMARY } from "./constants.ts";

type Fields = Readonly<Record<string, unknown>>;
type ForeignError = Error & Fields;

/** What an error logs as. The brand lets a serialiser recognise it and leave it alone. */
export type ErrorFacts = { type: string; message: string; stack?: string } & Record<
  string,
  unknown
>;

const AI_SDK_MARKER = Symbol.for("vercel.ai.error");
/** Set by `@langwatch/handled-error` on an error rebuilt from another service's answer. */
const RELAYED_MARKER = Symbol.for("langwatch.relayed-error");
const MAX_CHAIN_DEPTH = 8;

/** Our own fields that hold a code or an id, kept when they look like one. */
const NAMED_FIELDS = ["fault", "featureKey", "role", "traceId", "spanId"] as const;

/** The parameters a refusal is logged as naming: a provider can name anything we sent. */
const KNOWN_PARAMS: ReadonlySet<unknown> = new Set([
  "audio",
  "frequency_penalty",
  "input",
  "instructions",
  "logit_bias",
  "logprobs",
  "max_completion_tokens",
  "max_output_tokens",
  "max_tokens",
  "messages",
  "metadata",
  "modalities",
  "model",
  "parallel_tool_calls",
  "presence_penalty",
  "previous_response_id",
  "prompt_cache_key",
  "prompt_cache_retention",
  "reasoning",
  "reasoning_effort",
  "response_format",
  "safety_identifier",
  "seed",
  "service_tier",
  "stop",
  "store",
  "stream",
  "stream_options",
  "temperature",
  "thinking",
  "tool_choice",
  "tools",
  "top_k",
  "top_logprobs",
  "top_p",
  "truncation",
  "verbosity",
  "web_search_options",
]);

export function withheld(text: string): string {
  return `[withheld: ${text.length} characters]`;
}

function isAiSdkError(value: Error): value is ForeignError {
  return AI_SDK_MARKER in value || "requestBodyValues" in value;
}

function isForeign(value: unknown): boolean {
  return value instanceof Error && (isAiSdkError(value) || RELAYED_MARKER in value);
}

/** Whether a value is, wraps or lists an error whose text is not ours. */
export function holdsForeignText(value: unknown): boolean {
  const seen = new Set<unknown>();
  const queue = [value];
  while (queue.length > 0) {
    const next = queue.pop();
    if (next === null || typeof next !== "object" || seen.has(next)) continue;
    if (isForeign(next)) return true;
    seen.add(next);
    queue.push(...linksOf(next));
  }
  return false;
}

/** What a value leads to; an error's cause and an aggregate's list are not enumerable. */
function linksOf(value: object): unknown[] {
  if (Array.isArray(value)) return value;
  if (value instanceof Error) return Object.values(ownFieldsOf(value));
  if (ArrayBuffer.isView(value) || "toJSON" in value) return [];
  return Object.values(value);
}

function ownFieldsOf(error: Error): Record<string, unknown> {
  const errors = "errors" in error ? { errors: error.errors } : {};
  return { cause: error.cause, ...errors, ...Object.fromEntries(Object.entries(error)) };
}

/** The value with every error in it replaced by its facts; the fields around them stay. */
export function withoutForeignText(value: unknown, seen = new Set<unknown>()): unknown {
  if (value instanceof Error) return errorFacts(value);
  if (typeof value === "bigint") return value.toString();
  if (value === null || typeof value !== "object" || "toJSON" in value) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => withoutForeignText(entry, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, withoutForeignText(entry, seen)]),
  );
}

/** The facts that diagnose an error and the errors under it, and none of their text. */
export function errorFacts(error: Error): ErrorFacts {
  return factsOf({ error: error as ForeignError, seen: new Set(), depth: 0 });
}

type Walk = { seen: Set<unknown>; depth: number };

function factsOf({ error, seen, depth }: { error: ForeignError } & Walk): ErrorFacts {
  seen.add(error);
  const facts = {
    type: nameOf(error),
    message: withheld(String(error.message)),
    ...withoutUndefined({
      stack: stackFramesOf(error),
      code: codeOf(error.code),
      ...Object.fromEntries(NAMED_FIELDS.map((field) => [field, codeOf(error[field])])),
      model: identifierOf(error.model),
      ...(isAiSdkError(error) ? aiCallFactsOf(error) : {}),
      ...nestedFactsOf({ error, seen, depth }),
    }),
  };
  return Object.defineProperty(facts, ERROR_SUMMARY, { value: true });
}

/** An error's numbers and flags, and the facts of every error its fields lead to. */
function nestedFactsOf({ error, seen, depth }: { error: Error } & Walk): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(ownFieldsOf(error))) {
    if (typeof value === "number" || typeof value === "boolean") {
      if (isFactField({ error, field })) kept[field] = value;
      continue;
    }
    // A retry's list ends in its last error: the count and that error say what happened.
    if (field === "errors" && "lastError" in error) continue;
    const facts = factsUnder({ value, seen, depth });
    if (facts.length > 0) kept[field] = value instanceof Error ? facts[0] : facts;
  }
  return kept;
}

function factsUnder({ value, seen, depth }: { value: unknown } & Walk): ErrorFacts[] {
  if (value === null || typeof value !== "object" || depth >= MAX_CHAIN_DEPTH) return [];
  return errorsUnder(value)
    .filter((error) => !seen.has(error))
    .map((error) => factsOf({ error: error as ForeignError, seen, depth: depth + 1 }));
}

/** Any number of our own errors; of an SDK error two, since its `value` is the model's answer. */
function isFactField({ error, field }: { error: Error; field: string }): boolean {
  return !isAiSdkError(error) || field === "statusCode" || field === "isRetryable";
}

/** The errors a field leads to without going through another error. */
function errorsUnder(value: object): Error[] {
  const found: Error[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [value];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (next === null || typeof next !== "object" || seen.has(next)) continue;
    seen.add(next);
    if (next instanceof Error) found.push(next);
    else queue.push(...linksOf(next));
  }
  return found;
}

function aiCallFactsOf(error: ForeignError): Record<string, unknown> {
  const provider = providerErrorOf(error);
  return {
    providerErrorCode: provider.code,
    providerErrorType: provider.type,
    param: KNOWN_PARAMS.has(provider.param) ? provider.param : undefined,
    requestId: provider.requestId,
    urlHost: hostOf(error.url),
    model: identifierOf(recordOf(error.requestBodyValues).model ?? error.modelId),
    reason: codeOf(error.reason),
    finishReason: codeOf(error.finishReason),
    attempts: Array.isArray(error.errors) ? error.errors.length : undefined,
  };
}

function nameOf(error: Error): string {
  const own = error.name === "Error" ? undefined : codeOf(error.name);
  return own ?? codeOf(error.constructor.name) ?? "Error";
}

/** The stack's call sites, without the message V8 writes above them. */
function stackFramesOf(error: Error): string | undefined {
  return typeof error.stack === "string"
    ? framesBelow({ stack: error.stack, message: String(error.message) })
    : undefined;
}

/** Nothing when the stack does not hold the message, since its lines cannot be told apart. */
export function framesBelow({
  stack,
  message,
}: {
  stack: string;
  message: string;
}): string | undefined {
  const at = stack.indexOf(message);
  if (at < 0) return undefined;
  const frames = stack
    .slice(at + message.length)
    .split("\n")
    .filter((line) => /^\s+at /.test(line));
  return frames.length > 0 ? frames.join("\n") : undefined;
}

/** The provider's own code and type, in the OpenAI, Anthropic, Google, Bedrock and Go shapes. */
function providerErrorOf(error: ForeignError): {
  code?: string;
  type?: string;
  param?: unknown;
  requestId?: string;
} {
  const body = recordOf(error.data ?? parsedOf(error.responseBody));
  const nested = recordOf(body.error);
  const headers = recordOf(error.responseHeaders);
  return {
    code: codeOf(nested.code) ?? codeOf(body.code),
    type:
      codeOf(nested.type) ??
      codeOf(nested.status) ??
      codeOf(body.type) ??
      codeOf(body.__type) ??
      codeOf(headers["x-amzn-errortype"]),
    param: nested.param,
    requestId:
      codeOf(headers["x-request-id"]) ??
      codeOf(headers["request-id"]) ??
      codeOf(headers["x-amzn-requestid"]),
  };
}

function parsedOf(text: unknown): unknown {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** A code, a type or an id: one word, so a sentence put in its place is dropped. */
function codeOf(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && /^[\w.-]{1,64}$/.test(value) ? value : undefined;
}

/** A model's name, which can hold a path. */
function identifierOf(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w.:/@-]{1,120}$/.test(value) ? value : undefined;
}

function hostOf(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}

function withoutUndefined(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
