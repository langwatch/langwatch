/**
 * What a log or a span may keep of an AI SDK error. The SDK attaches the request body, the
 * response, the headers and the prompt to its errors, and quotes them in some messages.
 * Recognised by the SDK's global marker, so this browser-safe package needs no dependency on it.
 * @see specs/observability/ai-error-content.feature
 */

type AiSdkError = Error & Readonly<Record<string, unknown>>;

const AI_SDK_MARKER = Symbol.for("vercel.ai.error");
const MAX_MESSAGE_LENGTH = 300;
const MAX_CHAIN_DEPTH = 8;
export const WITHHELD_MESSAGE = "[withheld: it can quote the request]";

/** Provider refusals that speak of the account or the model, never of the content. */
const ACCOUNT_STATUSES: ReadonlySet<unknown> = new Set([402, 403, 404, 429]);

/** SDK errors whose message the SDK writes itself, from settings and counts. */
const SDK_WORDED: ReadonlySet<string> = new Set([
  "AI_EmptyResponseBodyError",
  "AI_LoadAPIKeyError",
  "AI_LoadSettingError",
  "AI_NoContentGeneratedError",
  "AI_NoObjectGeneratedError",
  "AI_NoOutputGeneratedError",
  "AI_NoSuchModelError",
  "AI_TooManyEmbeddingValuesForCallError",
]);

/** The fields that hold what was asked or answered, on any SDK error. */
const CONTENT_FIELDS = [
  "requestBodyValues",
  "responseBody",
  "data",
  "prompt",
  "text",
  "value",
  "values",
  "toolInput",
  "originalMessage",
] as const;

export function isAiSdkError(value: unknown): value is AiSdkError {
  return value instanceof Error && (AI_SDK_MARKER in value || "requestBodyValues" in value);
}

/** Every AI SDK error an error wraps, through causes, retries and reasons. */
export function aiSdkErrorsIn(error: unknown): AiSdkError[] {
  const found = new Set<AiSdkError>();
  collectAiSdkErrors({ value: error, found, seen: new Set(), depth: 0 });
  return [...found];
}

function collectAiSdkErrors({
  value,
  found,
  seen,
  depth,
}: {
  value: unknown;
  found: Set<AiSdkError>;
  seen: Set<unknown>;
  depth: number;
}): void {
  if (value === null || typeof value !== "object") return;
  if (seen.has(value) || depth > MAX_CHAIN_DEPTH) return;
  seen.add(value);
  if (isAiSdkError(value)) found.add(value);
  for (const entry of linksOf(value)) {
    collectAiSdkErrors({ value: entry, found, seen, depth: depth + 1 });
  }
}

/** What an error leads to; an AggregateError's list is not enumerable, so it is named. */
function linksOf(value: object): unknown[] {
  if (Array.isArray(value)) return value;
  if (!(value instanceof Error)) return [];
  return [value.cause, "errors" in value ? value.errors : undefined, ...Object.values(value)];
}

/** The facts that diagnose a failed model call, and none of its content. */
export function summarizeAiSdkError(error: AiSdkError, depth = 0): Record<string, unknown> {
  const provider = providerErrorOf(error);
  const request = recordOf(error.requestBodyValues);
  const attempts = Array.isArray(error.errors) ? error.errors.length : undefined;
  const last = error.lastError ?? error.cause;

  return withoutUndefined({
    type: error.name,
    message: readableMessageOf(error),
    stack: stackFramesOf(error),
    statusCode: typeof error.statusCode === "number" ? error.statusCode : undefined,
    providerErrorCode: provider.code,
    providerErrorType: provider.type,
    // Only a field we sent ourselves: any other value comes from the provider's text.
    param: Object.hasOwn(request, String(provider.param)) ? provider.param : undefined,
    urlHost: hostOf(error.url),
    isRetryable: typeof error.isRetryable === "boolean" ? error.isRetryable : undefined,
    model: identifierOf(request.model ?? error.modelId),
    reason: identifierOf(error.reason),
    finishReason: identifierOf(error.finishReason),
    attempts,
    ...(last instanceof Error && depth < MAX_CHAIN_DEPTH
      ? { [error.lastError === undefined ? "cause" : "lastError"]: causeOf(last, depth + 1) }
      : {}),
  });
}

/** Below an SDK error any message can quote the answer (a JSON parse error does): facts only. */
function causeOf(error: Error, depth: number): Record<string, unknown> {
  if (isAiSdkError(error)) return summarizeAiSdkError(error, depth);
  return withoutUndefined({
    type: error.name,
    code: identifierOf((error as { code?: unknown }).code),
    stack: stackFramesOf(error),
    ...(error.cause instanceof Error && depth < MAX_CHAIN_DEPTH
      ? { cause: causeOf(error.cause, depth + 1) }
      : {}),
  });
}

function readableMessageOf(error: AiSdkError): string {
  const isOurs = SDK_WORDED.has(error.name) || ACCOUNT_STATUSES.has(error.statusCode);
  if (!isOurs) return WITHHELD_MESSAGE;
  const message = error.message.slice(0, MAX_MESSAGE_LENGTH);
  return quotes({ text: message, contents: contentsOf(error) }) ? WITHHELD_MESSAGE : message;
}

/** Replaces a wrapper's text when it repeats the content or the message of an error it wraps. */
export function withholderFor(errors: readonly AiSdkError[]): (text: string) => string {
  const contents = errors.flatMap((error) => [
    ...contentsOf(error),
    ...(readableMessageOf(error) === WITHHELD_MESSAGE ? [error.message] : []),
  ]);
  return (text) => (quotes({ text, contents }) ? WITHHELD_MESSAGE : text);
}

/** The stack's call sites, without the message V8 writes above them. */
export function stackFramesOf(error: Error): string | undefined {
  return typeof error.stack === "string"
    ? framesBelow({ stack: error.stack, message: error.message })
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

const RUN_LENGTH = 12;
const RUN_STEP = 6;
/** Bounds the search over a long request; every text kept in a log is cut near this length. */
const MAX_SEARCHED = 2_000;

/** Whether a text repeats a run of the content: about 17 characters, or a short text whole. */
function quotes({ text, contents }: { text: string; contents: readonly string[] }): boolean {
  if (text.length < RUN_LENGTH) return text !== "" && contents.includes(text);
  const end = Math.min(text.length, MAX_SEARCHED) - RUN_LENGTH;
  for (let at = 0; at <= end; at += RUN_STEP) {
    const run = text.slice(at, at + RUN_LENGTH);
    if (contents.some((content) => content.includes(run))) return true;
  }
  return false;
}

function contentsOf(error: AiSdkError): string[] {
  const contents: string[] = [];
  const ownMessage = SDK_WORDED.has(error.name) || ACCOUNT_STATUSES.has(error.statusCode);
  for (const field of CONTENT_FIELDS) {
    // A provider's answer always holds its own message, so it cannot say what the message quotes.
    if (ownMessage && (field === "responseBody" || field === "data")) continue;
    collectStrings({ value: error[field], into: contents, depth: 0 });
  }
  return contents;
}

function collectStrings({
  value,
  into,
  depth,
}: {
  value: unknown;
  into: string[];
  depth: number;
}): void {
  if (typeof value === "string") into.push(value);
  if (value === null || typeof value !== "object" || depth > 12) return;
  for (const [key, entry] of Object.entries(value)) {
    // The model's id is a fact we log, and a provider names it in its refusals.
    if (depth === 0 && key === "model") continue;
    collectStrings({ value: entry, into, depth: depth + 1 });
  }
}

/** The provider's own code and type, in the OpenAI, Anthropic, Google, Bedrock and Go shapes. */
function providerErrorOf(error: AiSdkError): { code?: string; type?: string; param?: string } {
  const body = recordOf(error.data ?? parsedOf(error.responseBody));
  const nested = recordOf(body.error);
  const headers = recordOf(error.responseHeaders);
  return {
    code: identifierOf(nested.code) ?? identifierOf(body.code),
    type:
      identifierOf(nested.type) ??
      identifierOf(nested.status) ??
      identifierOf(body.type) ??
      identifierOf(body.__type) ??
      identifierOf(headers["x-amzn-errortype"]),
    param: identifierOf(nested.param),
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

/** A code or an id: one word, so a sentence put in its place is dropped. */
function identifierOf(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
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
