/**
 * States an error for a log line in fixed facts: names, codes, statuses and lengths. The text of
 * an AI SDK error, of a client's request, of a parser's refusal or of a refusal of an input can
 * hold what a customer said. @see specs/observability/ai-error-content.feature
 */
import { ERROR_SUMMARY } from "./constants.ts";
import { validationMeta } from "./validation/validationMeta.ts";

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
/** Set on an error of ours that shares a parser's name: its sentence quotes no input. */
const OWN_SENTENCE_MARKER = Symbol.for("langwatch.own-sentence");
const MAX_CHAIN_DEPTH = 8;
/** Redis commands whose arguments carry a password. */
export const CREDENTIAL_COMMANDS: ReadonlySet<string> = new Set(["auth", "hello"]);
/** Stands for a field whose getter throws. */
const UNREADABLE = "[unreadable]";
/** Stands for an argument of a command that can be a secret or a payload. */
const MASKED = "[redacted]";

/** The names parsers and schemas give their refusals, which quote what they refused. */
const PARSER_ERROR_NAME = /(?:Parse|Syntax|Validation|Zod)Error$/;
/** ClickHouse's types about the server or a limit; the sentence of any other can quote a value. */
const CLICKHOUSE_SERVER_TYPES: ReadonlySet<unknown> = new Set([
  "ALL_CONNECTION_TRIES_FAILED",
  "CANNOT_SCHEDULE_TASK",
  "KEEPER_EXCEPTION",
  "MEMORY_LIMIT_EXCEEDED",
  "NETWORK_ERROR",
  "NOT_ENOUGH_SPACE",
  "QUERY_WAS_CANCELLED",
  "SERVER_OVERLOADED",
  "SOCKET_TIMEOUT",
  "TABLE_IS_READ_ONLY",
  "TIMEOUT_EXCEEDED",
  "TOO_MANY_BYTES",
  "TOO_MANY_PARTS",
  "TOO_MANY_ROWS",
  "TOO_MANY_ROWS_OR_BYTES",
  "TOO_MANY_SIMULTANEOUS_QUERIES",
  "TOO_SLOW",
]);

/** Where a client's error keeps its request: axios, Slack, SendGrid, Google and AWS. */
const REQUEST_FIELDS = ["config", "options", "request", "response", "$response", "$metadata"];
/** Node's refusal of an address, which quotes it. */
const REFUSED_ADDRESS_CODE = "ERR_INVALID_URL";

/** The statuses of a refusal that can name what the caller sent. */
const REFUSED_INPUT_STATUS: ReadonlySet<unknown> = new Set([400, 404, 409, 422]);
/** Limits: the reason under them is ClickHouse's sentence on which one, and quotes no input. */
const LIMIT_CODES: ReadonlySet<unknown> = new Set([
  "query_memory_exceeded",
  "query_scan_limit_exceeded",
]);

/** The fields of a handled error's `meta` that hold an id, a code of ours or a bound. */
const META_FACT =
  /^(?:id|model|modelName|target|provider|field|filterField|featureKey|kind|role|reason|resource|capability|action|position|limit|status|(?:max|min)[A-Z]\w*|\w+(?:Ids?|_id|Count|Ms|Seconds|Status|Type))$/;

/** Our own fields that hold a code or an id, kept when they look like one. */
const NAMED_FIELDS = ["fault", "featureKey", "field", "role", "traceId", "spanId"] as const;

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

/** A schema's refusal; what `safeParse` answers is one without being an `Error`. */
function isSchemaRefusal(value: object): boolean {
  try {
    const { name, issues } = value as { name?: unknown; issues?: unknown };
    return Array.isArray(issues) && typeof name === "string" && name.endsWith("ZodError");
  } catch {
    return false;
  }
}

export function isErrorValue(value: unknown): value is Error {
  if (value instanceof Error) return true;
  return value !== null && typeof value === "object" && isSchemaRefusal(value);
}

/** A handled refusal of an input it could not read, or of what a provider answered. */
function refusesWhatWasSent({ code, httpStatus, fault }: ForeignError): boolean {
  if (LIMIT_CODES.has(code)) return false;
  return REFUSED_INPUT_STATUS.has(httpStatus) || fault === "provider";
}

/** An error of a client that holds the request it sent, or the address it could not use. */
function carriesRequest(error: ForeignError): boolean {
  if (error.code === REFUSED_ADDRESS_CODE) return true;
  return REQUEST_FIELDS.some((field) => {
    const value = error[field];
    return value !== null && typeof value === "object";
  });
}

function isClickHouseError({ code, type }: ForeignError): boolean {
  return /^\d+$/.test(String(code)) && typeof type === "string" && /^[A-Z][A-Z\d_]+$/.test(type);
}

function isParserError(error: ForeignError): boolean {
  if (error instanceof SyntaxError || PARSER_ERROR_NAME.test(error.name)) return true;
  if (PARSER_ERROR_NAME.test(error.constructor.name)) return true;
  return isClickHouseError(error) && !CLICKHOUSE_SERVER_TYPES.has(error.type);
}

function isForeign(value: unknown): boolean {
  if (!isErrorValue(value)) return false;
  if (isAiSdkError(value) || RELAYED_MARKER in value) return true;
  const error = value as ForeignError;
  if (carriesRequest(error)) return true;
  return error.isHandled === true ? refusesWhatWasSent(error) : isParserError(error);
}

/** Whether a value is, wraps or lists an error whose text is not ours, or cannot be read. */
export function holdsForeignText(value: unknown): boolean {
  try {
    const seen = new Set<unknown>();
    const queue = [value];
    while (queue.length > 0) {
      const next = queue.pop();
      if (next === UNREADABLE) return true;
      if (next === null || typeof next !== "object" || seen.has(next)) continue;
      if (isForeign(next)) return true;
      seen.add(next);
      for (const link of linksOf(next)) queue.push(link);
    }
    return false;
  } catch {
    return true;
  }
}

/** What a value leads to; an error's cause and an aggregate's list are not enumerable. */
function linksOf(value: object): unknown[] {
  if (Array.isArray(value)) return value;
  if (value instanceof Error) return Object.values(ownFieldsOf(value));
  if (ArrayBuffer.isView(value) || "toJSON" in value) return [];
  return Object.values(readableFieldsOf(value));
}

/** A value's own fields, with a mark in place of one that cannot be read. */
export function readableFieldsOf(value: object): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    try {
      fields[key] = (value as Fields)[key];
    } catch {
      fields[key] = UNREADABLE;
    }
  }
  return fields;
}

function ownFieldsOf(error: Error): Record<string, unknown> {
  const errors = "errors" in error ? { errors: error.errors } : {};
  return { cause: error.cause, ...errors, ...readableFieldsOf(error) };
}

/** The value with every error in it replaced by its facts; the fields around them stay. */
export function withoutForeignText(value: unknown, seen = new Set<unknown>()): unknown {
  try {
    return replaceErrors({ value, seen });
  } catch {
    return UNREADABLE;
  }
}

function replaceErrors({ value, seen }: { value: unknown; seen: Set<unknown> }): unknown {
  if (isErrorValue(value)) return errorFacts(value);
  if (typeof value === "bigint") return value.toString();
  if (value === null || typeof value !== "object" || "toJSON" in value) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((entry) => withoutForeignText(entry, seen));
  return Object.fromEntries(
    Object.entries(readableFieldsOf(value)).map(([key, entry]) => [
      key,
      withoutForeignText(entry, seen),
    ]),
  );
}

/** What is logged of an error whose own fields throw. */
export const UNREADABLE_ERROR: ErrorFacts = Object.defineProperty(
  { type: "Error", message: "The error could not be read" },
  ERROR_SUMMARY,
  { value: true },
);

/** The facts that diagnose an error and the errors under it, and none of their text. */
export function errorFacts(error: Error): ErrorFacts {
  try {
    return factsOf({ error: error as ForeignError, seen: new Set(), depth: 0 });
  } catch {
    return UNREADABLE_ERROR;
  }
}

type Walk = { seen: Set<unknown>; depth: number };

function factsOf({ error, seen, depth }: { error: ForeignError } & Walk): ErrorFacts {
  seen.add(error);
  const message = String(error.message);
  const facts = {
    type: nameOf(error),
    message: OWN_SENTENCE_MARKER in error ? message : withheld(message),
    ...withoutUndefined({
      stack: stackFramesOf(error),
      code: codeOf(error.code),
      ...Object.fromEntries(NAMED_FIELDS.map((field) => [field, codeOf(error[field])])),
      model: identifierOf(error.model),
      ...(isAiSdkError(error) ? aiCallFactsOf(error) : {}),
      ...(carriesRequest(error) ? requestFactsOf(error) : {}),
      ...parserFactsOf(error),
      ...(error.isHandled === true ? { meta: metaFactsOf(error.meta) } : {}),
      ...nestedFactsOf({ error, seen, depth }),
    }),
  };
  return Object.defineProperty(facts, ERROR_SUMMARY, { value: true });
}

/** Where a parser or a schema stopped: positions, paths and rules, never the refused value. */
function parserFactsOf(error: ForeignError): Record<string, unknown> {
  if (isSchemaRefusal(error)) {
    const { issueCount, issues } =
      validationMeta(error, { privacy: "schema-only", schemaPath: wordsOfPath }) ?? {};
    return { issueCount, issues };
  }
  const isClickHouse = isClickHouseError(error);
  return {
    clickhouseType: isClickHouse ? error.type : undefined,
    position: positionOf({ error, isClickHouse }),
  };
}

function positionOf(input: { error: ForeignError; isClickHouse: boolean }): number | undefined {
  const { error, isClickHouse } = input;
  if (!isClickHouse && !(error instanceof SyntaxError)) return undefined;
  const pattern = isClickHouse
    ? /failed at position (\d+)/
    : / at position (\d+)(?: \(line \d+ column \d+\))?$/;
  const position = pattern.exec(String(error.message));
  return position ? Number(position[1]) : undefined;
}

/** A schema's path by its numbers and single short words: a record's key is the sender's text. */
export function wordsOfPath(path: readonly unknown[]): string {
  if (path.length === 0) return "<root>";
  return path.map(pathPartOf).join("").replace(/^\./, "");
}

function pathPartOf(part: unknown): string {
  if (typeof part === "number") return `[${part}]`;
  const text = String(part);
  return /^[A-Za-z_$][\w$-]{0,39}$/.test(text) ? `.${text}` : `.${withheld(text)}`;
}

/** The ids, codes and bounds of a handled error's `meta`; its other fields can quote a caller. */
function metaFactsOf(meta: unknown): Record<string, unknown> | undefined {
  const facts = withoutUndefined(
    Object.fromEntries(
      Object.entries(recordOf(meta))
        .filter(([field]) => META_FACT.test(field))
        .map(([field, value]) => [field, metaFactOf({ field, value })]),
    ),
  );
  return Object.keys(facts).length > 0 ? facts : undefined;
}

function metaFactOf({ field, value }: { field: string; value: unknown }): unknown {
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    const codes = value.slice(0, 20).map(codeOf);
    return codes.every((code) => code !== undefined) ? codes : undefined;
  }
  return field === "model" ? identifierOf(value) : codeOf(value);
}

/** What a client's error tells of its request: the answer's status and the host. */
function requestFactsOf(error: ForeignError): Record<string, unknown> {
  const { status, statusCode } = recordOf(error.response);
  return {
    httpStatus: codeOf(status ?? statusCode ?? recordOf(error.$metadata).httpStatusCode),
    urlHost: hostOf(recordOf(error.config).url),
  };
}

/** An error's numbers and flags, and the facts of every error its fields lead to. */
function nestedFactsOf({ error, seen, depth }: { error: Error } & Walk): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(ownFieldsOf(error))) {
    if (!isWalkedField({ error, field })) continue;
    if (typeof value === "number" || typeof value === "boolean") {
      if (isFactField({ error, field })) kept[field] = value;
      continue;
    }
    const facts = factsUnder({ value, seen, depth });
    if (facts.length > 0) kept[field] = isErrorValue(value) ? facts[0] : facts;
  }
  return kept;
}

/**
 * The fields of an error whose sentence is ours, as a log line keeps them: numbers, dates, codes
 * and the errors among them. A free sentence or an object can be what a customer sent.
 */
export function ownFieldFacts({
  error,
  state,
  seen = new Set(),
}: {
  error: Error;
  state: (input: { error: Error; seen: Set<unknown> }) => unknown;
  seen?: Set<unknown>;
}): Record<string, unknown> {
  seen.add(error);
  const stateUnseen = (value: unknown): unknown =>
    value instanceof Error && !seen.has(value) ? state({ error: value, seen }) : undefined;
  const listed = "errors" in error ? { errors: error.errors } : {};
  const { command, ...fields }: Fields = { ...listed, ...readableFieldsOf(error) };
  const facts = Object.entries(fields).map(([field, value]) => {
    if (field === "meta" || field === "context") return [field, metaFactsOf(value)];
    if (!Array.isArray(value)) return [field, stateUnseen(value) ?? plainFactOf(value)];
    const errors = value.map(stateUnseen).filter((entry) => entry !== undefined);
    return [field, errors.length > 0 ? errors : undefined];
  });
  return withoutUndefined({ ...Object.fromEntries(facts), command: commandFactsOf(command) });
}

function plainFactOf(value: unknown): unknown {
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toJSON();
  return codeOf(value);
}

/** A failed Redis command by its name and its key: what follows can be the payload it wrote. */
function commandFactsOf(command: unknown): Record<string, unknown> | undefined {
  const { name, args } = recordOf(command);
  if (typeof name !== "string") return undefined;
  const isSecret = CREDENTIAL_COMMANDS.has(name.toLowerCase());
  const shown = (arg: unknown, at: number) => (at === 0 && !isSecret ? keyOf(arg) : MASKED);
  return { name, args: Array.isArray(args) ? args.map(shown) : [] };
}

/** A script sent whole is a first argument too, so a long one is not a key. */
function keyOf(argument: unknown): unknown {
  return typeof argument === "string" && argument.length <= 200 && !/\s/.test(argument)
    ? argument
    : MASKED;
}

function factsUnder({ value, seen, depth }: { value: unknown } & Walk): ErrorFacts[] {
  if (value === null || typeof value !== "object" || depth >= MAX_CHAIN_DEPTH) return [];
  return errorsUnder(value)
    .filter((error) => !seen.has(error))
    .map((error) => factsOf({ error: error as ForeignError, seen, depth: depth + 1 }));
}

/** A retry's list ends in its last error, and that error and the count say what happened. */
function isWalkedField({ error, field }: { error: Error; field: string }): boolean {
  if (field === "errors") return !("lastError" in error);
  return !REQUEST_FIELDS.includes(field);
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
  // The queue grows while it is read, and a missing entry in it is not its end.
  for (const next of queue) {
    if (next === null || typeof next !== "object" || seen.has(next)) continue;
    seen.add(next);
    if (isErrorValue(next)) found.push(next);
    else for (const link of linksOf(next)) queue.push(link);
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
