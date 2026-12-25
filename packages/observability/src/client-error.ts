/**
 * Recognises an error a client library threw. Its sentence can be the other side's answer, an
 * address or a value we sent, so a log line states it by its facts.
 * @see specs/observability/ai-error-content.feature
 */
export type Fields = Readonly<Record<string, unknown>>;
export type ForeignError = Error & Fields;

/** Where a client's error keeps its request and its answer. */
export const REQUEST_FIELDS = [
  "config",
  "options",
  "request",
  "response",
  "headers",
  "$response",
  "$metadata",
];
/** The numbers that say another service answered; `httpStatus` is our own and is not one. */
const STATUS_FIELDS = ["status", "statusCode"];
/** Node's refusal of an address, which it quotes. */
const INVALID_ADDRESS_CODE = "ERR_INVALID_URL";
/** Errors whose sentence always holds the address they called or the other side's words. */
const QUOTING_NAMES: ReadonlySet<string> = new Set([
  "FetchError",
  "McpError",
  "PrismaClientRustPanicError",
  "PrismaClientUnknownRequestError",
]);
/** Fetch's refusals of a header's value and of an address that holds a password. */
const FETCH_REFUSAL = /is an invalid header value|URL that includes credentials/;
/** Prisma's codes about the server or a constraint; the sentence of any other can hold a value. */
const PRISMA_OWN_CODE = /^P(?:1\d{3}|20(?:00|02|03|11|14|21|22|24|25|28|31|34|37))$/;
/** Postgres's classes on a value, a constraint and a statement, whose sentences quote them. */
const POSTGRES_INPUT_STATE = /^(?:22|23|42|P0)[A-Z\d]{3}$/;
/** The classes whose sentence quotes a value also where Prisma's driver gives them a kind. */
const POSTGRES_VALUE_STATE = /^(?:22|P0)[A-Z\d]{3}$/;

/** An error of a client that holds the request it sent or the answer it got, as nodemailer's text. */
export function carriesRequest(error: ForeignError): boolean {
  if (typeof error.response === "string" && error.response.length > 0) return true;
  return REQUEST_FIELDS.some((field) => isObject(error[field]));
}

/** An error of a client whose sentence can hold what was sent or answered. */
export function quotesExchange(error: ForeignError): boolean {
  return (
    STATUS_FIELDS.some((field) => typeof error[field] === "number") ||
    error.code === INVALID_ADDRESS_CODE ||
    QUOTING_NAMES.has(error.name) ||
    isRpcError(error) ||
    isDatabaseRefusal(error) ||
    (error instanceof TypeError && FETCH_REFUSAL.test(error.message))
  );
}

/** Google's clients: a numeric code beside the server's sentence. */
function isRpcError({ code, details }: ForeignError): boolean {
  return typeof code === "number" && typeof details === "string";
}

function isDatabaseRefusal(error: ForeignError): boolean {
  if (error.name === "PrismaClientKnownRequestError") {
    return !PRISMA_OWN_CODE.test(String(error.code));
  }
  if (error.name === "DriverAdapterError") {
    const { message, originalCode } = recordOf(error.cause);
    return typeof message === "string" || POSTGRES_VALUE_STATE.test(String(originalCode));
  }
  return typeof error.severity === "string" && POSTGRES_INPUT_STATE.test(String(error.code));
}

/** What a client's error tells of the exchange: the status, the host, the type and the id. */
export function exchangeFactsOf(error: ForeignError): Record<string, unknown> {
  const { status, statusCode } = recordOf(error.response);
  const { httpStatusCode, requestId } = recordOf(error.$metadata);
  return {
    httpStatus: codeOf(status ?? statusCode ?? httpStatusCode),
    urlHost: hostOf(recordOf(error.config).url),
    providerErrorType: codeOf(error.type),
    ...databaseFactsOf(error),
    requestId: codeOf(error.requestId ?? error.requestID ?? requestId),
  };
}

/** What Prisma's driver tells of a refusal: its own word for it and Postgres's code. */
export function databaseFactsOf(error: ForeignError): Record<string, unknown> {
  if (error.name !== "DriverAdapterError") return {};
  const { kind, originalCode, code } = recordOf(error.cause);
  return { kind: codeOf(kind), databaseCode: codeOf(originalCode ?? code) };
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

export function recordOf(value: unknown): Record<string, unknown> {
  return isObject(value) ? (value as Record<string, unknown>) : {};
}

/** A code, a type or an id: one word, so a sentence put in its place is dropped. */
export function codeOf(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && /^[\w.-]{1,64}$/.test(value) ? value : undefined;
}

export function hostOf(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).host;
  } catch {
    return undefined;
  }
}
