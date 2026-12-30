import type { AuthzPermission } from "@langwatch/authorization";
import {
  HandledError,
  isZodLikeError,
  remediation,
  remediationFor,
  serializedHandledErrorSchema,
  ValidationError,
  type ZodLikeError,
} from "@langwatch/handled-error";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

// ---------------------------------------------------------------------------
// Zod error mapping
// ---------------------------------------------------------------------------

/**
 * One Zod issue as a reason on the surrounding `ValidationError`. Flattening loses the per-issue
 * `type`, so we build reasons ourselves to preserve the schema_failure shape in the wire contract.
 */
class SchemaFailure extends HandledError {
  constructor(meta: { field: string; type: string; message: string }) {
    super("schema_failure", meta.message, { meta, httpStatus: 422 });
    this.name = "SchemaFailure";
  }
}

export class ProjectInputMismatchError extends HandledError {
  constructor() {
    super(
      "project_input_mismatch",
      "The requested project is not the project authorized for this request",
      { httpStatus: 403 },
    );

    this.name = "ProjectInputMismatchError";
  }
}

/**
 * The request named a scope its credential did not resolve to. `meta` carries the field name
 * so a client can mark the offending input; which organization or team the credential covers
 * is the question the refusal exists to withhold.
 */
export class ScopeInputMismatchError extends HandledError {
  constructor(scope: string) {
    super(
      "scope_input_mismatch",
      "The requested scope is not the scope authorized for this request",
      { httpStatus: 403, meta: { field: scope } },
    );

    this.name = "ScopeInputMismatchError";
  }
}

export class AuthenticatedActorRequiredError extends HandledError {
  constructor() {
    super("authenticated_actor_required", "This operation requires a credential bound to a user", {
      httpStatus: 403,
    });

    this.name = "AuthenticatedActorRequiredError";
  }
}

export class ApiVersionConflictError extends HandledError {
  constructor() {
    super("api_version_conflict", "The API version in the URL and header must match", {
      httpStatus: 400,
    });

    this.name = "ApiVersionConflictError";
  }
}

export class InvalidApiVersionError extends HandledError {
  constructor(expected = "latest or a real date in YYYY-MM-DD form") {
    super("invalid_api_version", `The API version must be ${expected}`, { httpStatus: 400 });
    this.name = "InvalidApiVersionError";
  }
}

export class ApiVersionUnavailableError extends HandledError {
  constructor() {
    super("api_version_unavailable", "The requested API version is not available", {
      httpStatus: 404,
    });

    this.name = "ApiVersionUnavailableError";
  }
}

export class EndpointWithdrawnError extends HandledError {
  constructor() {
    super("endpoint_withdrawn", "This endpoint has been removed", { httpStatus: 410 });
    this.name = "EndpointWithdrawnError";
  }
}

/** The tRPC door answers one call per request; the browser sends no batch. */
export class BatchingNotSupportedError extends HandledError {
  constructor() {
    super("batching_not_supported", "Send one tRPC call per request", { httpStatus: 400 });
    this.name = "BatchingNotSupportedError";
  }
}

/**
 * The body passed the cap the route declared. The caller can act on it — send
 * less — and the cap itself is documented on the operation, so nothing about
 * the limit belongs on the wire.
 */
export class PayloadTooLargeError extends HandledError {
  constructor() {
    super("payload_too_large", "The request body is larger than this endpoint accepts", {
      httpStatus: 413,
    });

    this.name = "PayloadTooLargeError";
  }
}

/** What a raw-body route that declared its media type was sent under, against what it reads. */
type MediaTypeRefusal = Readonly<{ received: string | null; expected: string }>;

function mediaTypeMeta({ received, expected }: MediaTypeRefusal): Record<string, string> {
  return received === null ? { expected } : { received, expected };
}

/** A raw body sent under a media type its route does not read (Alex, 2026-10-05, E9). */
export class UnsupportedMediaTypeError extends HandledError {
  constructor(refusal: MediaTypeRefusal) {
    super(
      "unsupported_media_type",
      `This endpoint reads ${refusal.expected}, and the body was sent as ${refusal.received ?? "no media type"}`,
      {
        httpStatus: 415,
        fault: "customer",
        meta: mediaTypeMeta(refusal),
        ...remediationFor("unsupported_media_type"),
      },
    );

    this.name = "UnsupportedMediaTypeError";
  }
}

/** The same refusal where the route keeps main's 400: the legacy family and the collector. */
export class MediaTypeMalformedRequestError extends HandledError {
  constructor(refusal: MediaTypeRefusal) {
    super("malformed_request", `The request body could not be read as ${refusal.expected}`, {
      httpStatus: 400,
      fault: "customer",
      meta: mediaTypeMeta(refusal),
      ...remediation("malformed_request"),
    });

    this.name = "MediaTypeMalformedRequestError";
  }
}

/** A caller lacking a platform-tier permission a route asks at the platform (E4). */
export class PlatformPermissionDeniedError extends HandledError {
  constructor(permission: AuthzPermission) {
    super("permission_denied", "This is an operator-only surface.", {
      httpStatus: 403,
      fault: "customer",
      meta: { permission },
    });
    this.name = "PlatformPermissionDeniedError";
  }
}

/** The hidden family's answer to every caller a platform route refuses (record §8, E4). */
export class PlatformSurfaceHiddenError extends HandledError {
  constructor() {
    super("not_found", "Not found", { httpStatus: 404, fault: "customer" });
    this.name = "PlatformSurfaceHiddenError";
  }
}

/** A key of a kind the route does not admit (E7); `kind` names the kind, never the key. */
export class KeyKindRefusedError extends HandledError {
  constructor(kind: string) {
    super("key_type_not_allowed", `This endpoint does not accept a key of kind ${kind}`, {
      httpStatus: 403,
      fault: "customer",
      meta: { kind },
    });
    this.name = "KeyKindRefusedError";
  }
}

/**
 * A Langy session key asked to remove or disable something the person has not confirmed on a
 * card. The message is written for Langy to read and act on, so the confirmation gate composes it.
 */
export class ConfirmationRequiredError extends HandledError {
  constructor({
    message,
    resource,
    action,
  }: {
    message: string;
    resource: string;
    action: string;
  }) {
    super("langy_confirmation_required", message, {
      httpStatus: 409,
      fault: "customer",
      meta: { resource, action },
      ...remediation("langy_confirmation_required"),
    });
    this.name = "ConfirmationRequiredError";
  }
}

/**
 * A staff agent's key (ADR-202) on a process with no staff access gate bound: nothing can record
 * the request, so it is refused rather than run unrecorded.
 */
export class StaffAccessUnavailableError extends HandledError {
  constructor() {
    super("staff_access_unavailable", "Staff access is not available on this server", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_access_unavailable"),
    });
    this.name = "StaffAccessUnavailableError";
  }
}

/** An operator revoked the staff access this key belongs to. */
export class StaffAccessRevokedError extends HandledError {
  constructor() {
    super("staff_access_revoked", "This staff access was revoked", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_access_revoked"),
    });
    this.name = "StaffAccessRevokedError";
  }
}

/** The staff access this key belongs to has passed its hour. */
export class StaffAccessExpiredError extends HandledError {
  constructor() {
    super("staff_access_expired", "This staff access has expired", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_access_expired"),
    });
    this.name = "StaffAccessExpiredError";
  }
}

/** The staff key came from an address other than the one that redeemed it. */
export class StaffAccessIpMismatchError extends HandledError {
  constructor() {
    super("staff_access_ip_mismatch", "This staff key is pinned to another address", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_access_ip_mismatch"),
    });
    this.name = "StaffAccessIpMismatchError";
  }
}

/** The operator who approved this staff access no longer holds the platform operator grant. */
export class StaffAccessOperatorLostError extends HandledError {
  constructor() {
    super("staff_access_operator_lost", "The approving operator no longer holds the grant", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_access_operator_lost"),
    });
    this.name = "StaffAccessOperatorLostError";
  }
}

/** A route that starts a spending run, asked by staff access approved without spend. */
export class StaffSpendNotApprovedError extends HandledError {
  constructor() {
    super("staff_spend_not_approved", "This staff access was not approved to start runs", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_spend_not_approved"),
    });
    this.name = "StaffSpendNotApprovedError";
  }
}

/** A staff key approved without `org:content` asked a route that serves content. */
export class StaffContentNotApprovedError extends HandledError {
  constructor() {
    super("staff_content_not_approved", "This staff access was not approved to read content", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_content_not_approved"),
    });
    this.name = "StaffContentNotApprovedError";
  }
}

/** A staff key asked a write no staff access may make: a removal, or one no bag allows. */
export class StaffWriteNotAllowedError extends HandledError {
  constructor() {
    super("staff_write_not_allowed", "Staff access cannot make this change", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_write_not_allowed"),
    });
    this.name = "StaffWriteNotAllowedError";
  }
}

/** A staff key asked a route to send the organization's data to a URL it names, a webhook. */
export class StaffWebhookNotAllowedError extends HandledError {
  constructor() {
    super("staff_webhook_not_allowed", "Staff access cannot send data to a webhook", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_webhook_not_allowed"),
    });
    this.name = "StaffWebhookNotAllowedError";
  }
}

/** The staff trail row could not be written before the handler, so the request is refused. */
export class StaffAccessAuditUnavailableError extends HandledError {
  constructor() {
    super("staff_access_audit_unavailable", "The staff access trail could not be written", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
      ...remediation("staff_access_audit_unavailable"),
    });
    this.name = "StaffAccessAuditUnavailableError";
  }
}

export class RateLimitedError extends HandledError {
  constructor() {
    super("rate_limited", "Too many requests", { httpStatus: 429, retryable: true });
    this.name = "RateLimitedError";
  }
}

export class EnterprisePlanRequiredError extends HandledError {
  /** `feature` is the capability main names on `meta.feature`. */
  constructor(feature?: string) {
    super("enterprise_plan_required", "This operation requires an Enterprise plan", {
      httpStatus: 402,
      ...(feature ? { meta: { feature } } : {}),
      fault: "customer",
      ...remediation("enterprise_plan_required"),
    });

    this.name = "EnterprisePlanRequiredError";
  }
}

/**
 * Converts a `ZodError` into a `ValidationError` (a `HandledError` with `httpStatus: 422`
 * and `fault: "customer"`). Needed for logging: a bare `ZodError` was logged as 500 error
 * while the response went out 422, landing validation noise in the 5xx error budget.
 */
function validationErrorFromZod(err: ZodLikeError): ValidationError {
  return new ValidationError("Validation error", {
    reasons: err.issues.map(
      (issue) =>
        new SchemaFailure({
          field: issue.path.join(".") || "(root)",
          type: issue.code,
          message: issue.message,
        }),
    ),
  });
}

// ---------------------------------------------------------------------------
// Error response formatting
// ---------------------------------------------------------------------------

interface ErrorResponseBody {
  code: string;
  /** Always equal to `code`; retained for the OpenAI-compatible Go envelope. */
  type?: string;
  /**
   * @deprecated Back-compat alias of `code`, emitted during the
   * DomainError → HandledError transition; read `code` in new code.
   */
  kind?: string;
  message: string;
  retryable: boolean;
  meta?: Record<string, unknown>;
  reasons?: unknown[];
  traceId?: string;
  spanId?: string;
  traceUrl?: string;
  fault?: string;
  tips?: readonly string[];
  docsUrl?: string;
}

function finalizeErrorResponse({
  status,
  body,
}: {
  status: ContentfulStatusCode;
  body: ErrorResponseBody;
}): { status: ContentfulStatusCode; body: ErrorResponseBody } {
  // Emit the deprecated `kind` alias alongside `code` so clients still reading
  // the old discriminant keep working through the transition. See
  // ErrorResponseBody.kind. `type` mirrors the Go envelope's name for the same
  // value — see ErrorResponseBody.type.
  body.kind = body.code;
  body.type = body.code;

  return { status, body };
}

function handledErrorToResponse({ err }: { err: HandledError }): {
  status: ContentfulStatusCode;
  body: ErrorResponseBody;
} {
  let serialized: ReturnType<typeof HandledError.serializeTrusted>;

  try {
    const candidate = HandledError.serializeTrusted(err);
    const json = JSON.stringify(candidate);

    if (json === void 0) {
      return internalErrorResponse();
    }

    const wire: unknown = JSON.parse(json);
    const parsed = serializedHandledErrorSchema.safeParse(wire);

    if (!parsed.success) {
      return internalErrorResponse();
    }

    serialized = parsed.data;
  } catch {
    return internalErrorResponse();
  }

  const status = serialized.httpStatus;

  if (!validHttpStatus(status)) {
    return internalErrorResponse();
  }

  return finalizeErrorResponse({
    status,
    body: {
      code: serialized.code,
      // The code, never `err.message`. A HandledError's message is server copy
      // and the body is externally visible. Trusted handled metadata remains
      // lossless; untrusted exceptions never reach this branch.
      message: serialized.code,
      retryable: serialized.retryable,
      meta: serialized.meta,
      reasons: serialized.reasons,
      traceId: serialized.traceId,
      spanId: serialized.spanId,
      ...(serialized.traceUrl ? { traceUrl: serialized.traceUrl } : {}),
      ...(serialized.fault ? { fault: serialized.fault } : {}),
      ...(serialized.tips?.length ? { tips: serialized.tips } : {}),
      ...(serialized.docsUrl ? { docsUrl: serialized.docsUrl } : {}),
    },
  });
}

/** Formats an error using the single version-gated envelope (ADR 002 §5). */
function formatError({ err }: { err: unknown }): {
  status: ContentfulStatusCode;
  body: ErrorResponseBody;
} {
  // 1. Handled errors -- the domain's own vocabulary, safe to show a caller.
  if (isTrustedHandledError(err)) {
    return handledErrorToResponse({ err });
  }

  // 2. ZodError -- promoted to a ValidationError so it travels the same path.
  //    Matched by shape so portable contracts do not depend on the identity of
  //    the particular Zod runtime instance that created the error.
  if (isZodLikeError(err)) {
    return handledErrorToResponse({
      err: validationErrorFromZod(err),
    });
  }

  // 3. Error with `status` property (e.g. Hono HTTPException). Its message is
  // untrusted: an adapter may put a downstream response body in it.
  const errObj = err as Record<string, unknown>;

  if (err instanceof Error && typeof errObj.status === "number") {
    const status = validHttpStatus(errObj.status) ? errObj.status : 500;

    return finalizeErrorResponse({
      status,
      body: {
        code: status >= 500 ? "internal_error" : "http_error",
        message: status >= 500 ? "internal_error" : "http_error",
        retryable: false,
      },
    });
  }

  // 4. Unknown errors -- 500
  return internalErrorResponse();
}

function internalErrorResponse(): {
  status: ContentfulStatusCode;
  body: ErrorResponseBody;
} {
  const status: ContentfulStatusCode = 500;

  return finalizeErrorResponse({
    status,
    body: {
      code: "internal_error",
      message: "An unknown error occurred",
      retryable: false,
    },
  });
}

function isTrustedHandledError(error: unknown): error is HandledError {
  return HandledError.isHandled(error);
}

function validHttpStatus(value: number): value is ContentfulStatusCode {
  return Number.isInteger(value) && value >= 400 && value <= 599;
}

// ---------------------------------------------------------------------------
// Resolved-error handoff to the request logger
// ---------------------------------------------------------------------------

/**
 * The Hono context key holding what the error handler resolved: status and error.
 * The request logger must not re-derive the status from the raw value (both guesses
 * are wrong when the handler promoted the error). Writing the resolved pair removes guesswork.
 */
export const RESOLVED_ERROR = "resolvedError";

/**
 * What {@link createErrorHandler} publishes for the request logger to consume.
 * Request bodies are deliberately absent: automation `actionParams` carry encrypted secrets.
 */
export interface ResolvedError {
  status: ContentfulStatusCode;
  error: unknown;
  traceId?: string;
}

/** Prisma's codes for a pool with no connection to lend (P2024) or no transaction slot (P2028). */
const DATABASE_BUSY_CODES: readonly unknown[] = ["P2024", "P2028"];

/** Whether the failure is Prisma running out of Postgres connections. */
export function isDatabaseBusy(error: unknown): boolean {
  return error instanceof Error && "code" in error && DATABASE_BUSY_CODES.includes(error.code);
}

/** Postgres had no connection to give in time. The request did nothing wrong; retry shortly. */
export class DatabaseBusyError extends HandledError {
  declare readonly code: "database_busy";

  constructor() {
    super("database_busy", "The service is busy. Retry shortly.", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
      meta: { retryAfterMs: 1000 },
    });

    this.name = "DatabaseBusyError";
  }
}

/**
 * Prisma's codes for a table (P2021) or column (P2022) the schema doesn't have, and Postgres's
 * SQLSTATEs for the same (42P01, 42703) when `pg` raises them raw.
 */
const SCHEMA_BEHIND_CODES: readonly unknown[] = ["P2021", "P2022", "42P01", "42703"];

/** The driver adapter's kinds for 42P01 and 42703 (`@prisma/adapter-pg`). */
const SCHEMA_BEHIND_KINDS: readonly unknown[] = ["TableDoesNotExist", "ColumnNotFound"];

/** ClickHouse's UNKNOWN_TABLE (60) and NO_SUCH_COLUMN_IN_TABLE (16): its tables migrate too. */
const CLICKHOUSE_SCHEMA_BEHIND_TYPES: readonly unknown[] = [
  "UNKNOWN_TABLE",
  "NO_SUCH_COLUMN_IN_TABLE",
];
const CLICKHOUSE_SCHEMA_BEHIND_CODES: readonly unknown[] = ["60", "16"];

/** How many wrappers deep a schema-behind failure is still recognised; also stops a cycle. */
const CAUSE_DEPTH = 6;

/**
 * Whether the query named a table or column the schema lacks. Prisma 7 raises raw SQL failures
 * as P2010, the SQLSTATE only on `meta.driverAdapterError.cause`, so the chain is walked.
 * 22P02 and 42704 stay unmapped: bad input and unknown settings share them.
 */
export function isSchemaBehind(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  let node: unknown = error;
  for (let depth = 0; depth < CAUSE_DEPTH; depth++) {
    if (typeof node !== "object" || node === null) return false;
    if (namesMissingSchema(node)) return true;
    node = causeOf(node);
  }
  return false;
}

function namesMissingSchema(node: object): boolean {
  if ("code" in node && SCHEMA_BEHIND_CODES.includes(node.code)) return true;
  if ("originalCode" in node && SCHEMA_BEHIND_CODES.includes(node.originalCode)) return true;
  if ("type" in node && CLICKHOUSE_SCHEMA_BEHIND_TYPES.includes(node.type)) return true;
  if ("code" in node && CLICKHOUSE_SCHEMA_BEHIND_CODES.includes(node.code)) return true;
  return "kind" in node && SCHEMA_BEHIND_KINDS.includes(node.kind);
}

/** Prisma's driver error when the node carries one, otherwise the standard `cause`. */
function causeOf(node: object): unknown {
  const meta = "meta" in node ? node.meta : undefined;
  if (typeof meta === "object" && meta !== null && "driverAdapterError" in meta) {
    return meta.driverAdapterError;
  }
  return "cause" in node ? node.cause : undefined;
}

/** The code is ahead of the Postgres schema while the worker upgrades it (NO-HOLDS); retry soon. */
export class UpgradeInProgressError extends HandledError {
  declare readonly code: "upgrade_in_progress";

  constructor() {
    super("upgrade_in_progress", "LangWatch is upgrading. Retry shortly.", {
      httpStatus: 503,
      fault: "platform",
      retryable: true,
      meta: { retryAfterMs: 10_000 },
    });

    this.name = "UpgradeInProgressError";
  }
}

/** A tab still running the release before plain JSON; its page must reload onto this one. */
export class ClientOutdatedError extends HandledError {
  declare readonly code: "client_outdated";

  constructor() {
    super("client_outdated", "This page is from an earlier release; reload it.", {
      httpStatus: 400,
      fault: "customer",
    });

    this.name = "ClientOutdatedError";
  }
}

/** A handled refusal's `meta.retryAfterMs` as `Retry-After` seconds; none without a wait. */
export function retryAfterOf(error: unknown): string | undefined {
  const waitMs = HandledError.isHandled(error) ? error.meta.retryAfterMs : undefined;
  if (typeof waitMs !== "number" || !Number.isFinite(waitMs) || waitMs < 0) return undefined;

  return String(Math.ceil(waitMs / 1000));
}

/** Whether this process's upgrade gate admitted it: the ledger is current for its image. */
let ledgerCurrent = false;

/** Process-global, so only the upgrade gate of the process that owns it calls it (STUCK-STATES). */
export function setLedgerCurrent({ current }: { current: boolean }): void {
  ledgerCurrent = current;
}

/** Private ClickHouse targets still applying their migrations, by organisation (T7-F18). */
let organizationsCatchingUp: ReadonlySet<string> = new Set();

/** The worker's shared list, read from Redis by the upgrade gate; empty when it cannot be read. */
export function setOrganizationsCatchingUp({
  organizationIds,
}: {
  organizationIds: Iterable<string>;
}): void {
  organizationsCatchingUp = new Set(organizationIds);
}

/** Whether the failure came from a private target that is still catching up its migrations. */
function isFromTargetCatchingUp(error: unknown): boolean {
  let node: unknown = error;
  for (let depth = 0; depth < CAUSE_DEPTH; depth++) {
    if (typeof node !== "object" || node === null) return false;
    if ("privateTarget" in node && typeof node.privateTarget === "string") {
      return organizationsCatchingUp.has(node.privateTarget);
    }
    node = causeOf(node);
  }
  return false;
}

/**
 * A Postgres data exception (SQLSTATE class 22: a NUL byte, a bad JSON escape, an out-of-range
 * value) surfaces through Prisma as one code with the SQLSTATE in its message. The caller sent
 * a value the store cannot hold, so it is theirs to fix.
 */
const DATA_EXCEPTION = /Database error\. Code: `22[0-9A-Z]{3}`/;

function isDataException(error: unknown): boolean {
  return error instanceof Error && DATA_EXCEPTION.test(error.message);
}

/**
 * The one mapping of a store failure every boundary answers: busy, unstorable value, schema behind.
 * The last is `upgrade_in_progress` before the gate admits, or from a private ClickHouse target
 * still catching up; otherwise ledger and schema disagree, a 500 naming the table (STUCK-STATES).
 */
export function promoteStoreFailure<T>(raised: T): T | Error {
  if (isDatabaseBusy(raised)) return new DatabaseBusyError();
  if (isDataException(raised)) {
    return new ValidationError("The request holds a value that cannot be stored");
  }
  if (!isSchemaBehind(raised)) return raised;
  if (!ledgerCurrent || isFromTargetCatchingUp(raised)) return new UpgradeInProgressError();
  const detail = raised instanceof Error ? raised.message : String(raised);
  return new Error(`schema and ledger disagree: ${detail}`, { cause: raised });
}

/** A read ahead of the schema while the worker upgrades: expected, so logged below error. */
export function isUpgradeInProgress(raised: unknown): boolean {
  const promoted = promoteStoreFailure(raised);
  return HandledError.isHandled(promoted) && promoted.code === "upgrade_in_progress";
}

// ---------------------------------------------------------------------------
// Hono onError handler
// ---------------------------------------------------------------------------

/**
 * Creates the `app.onError(...)` handler for the service framework. Records the error and
 * status on the context so the request logger reports what the caller received. Does not log
 * itself; `loggerMiddleware` writes exactly one error record per failed request.
 */
export function createErrorHandler(): (err: Error, c: Context) => Response | Promise<Response> {
  return (err: Error, c: Context) => {
    // Promote first so the response and the log agree on one error. Reporting
    // the raw ZodError would log it as unhandled, at `error`, against the 500
    // it no longer is.
    const promoted = promoteStoreFailure(err);
    const effective = isZodLikeError(promoted) ? validationErrorFromZod(promoted) : promoted;
    const { status, body } = formatError({ err: effective });

    const resolved: ResolvedError = {
      status,
      error: effective,
      ...(isTrustedHandledError(effective) && effective.traceId
        ? { traceId: effective.traceId }
        : {}),
    };

    c.set(RESOLVED_ERROR, resolved);

    return c.json(body, status);
  };
}

export { formatError, isTrustedHandledError, SchemaFailure, validationErrorFromZod };

// What a surface answers a credential it will not accept: one class per code, and the sentences are
// wire (SDK error copy quotes them).

/**
 * The sentence an unauthenticated caller of a project family receives. It names all three accepted
 * credential shapes because that is what it has always named.
 */
export const MISSING_PROJECT_CREDENTIAL_MESSAGE =
  "Authentication token is required. Use X-Auth-Token header, Authorization: Bearer token, or Authorization: Basic base64(projectId:token).";

export const INVALID_PROJECT_CREDENTIAL_MESSAGE = "Invalid auth token.";

/** No credential at all reached a project surface. */
export class ProjectMissingCredentialsError extends HandledError {
  declare readonly code: "missing_credentials";

  constructor() {
    super("missing_credentials", MISSING_PROJECT_CREDENTIAL_MESSAGE, {
      httpStatus: 401,
      fault: "customer",
    });

    this.name = "ProjectMissingCredentialsError";
  }
}

/** The token reached a project surface and stands for nothing this deployment knows. */
export class ProjectInvalidCredentialsError extends HandledError {
  declare readonly code: "invalid_credentials";

  constructor() {
    super("invalid_credentials", INVALID_PROJECT_CREDENTIAL_MESSAGE, {
      httpStatus: 401,
      fault: "customer",
    });

    this.name = "ProjectInvalidCredentialsError";
  }
}

/**
 * A live key reached a project surface without saying which project. A key bound to exactly one
 * project names it by itself; one that reaches several, or the whole organization, has to say.
 */
export class ProjectRequiredError extends HandledError {
  declare readonly code: "project_required";

  /** `projects`: the ones the key reaches, so a caller can pick one (Q30). */
  constructor(input: { projects?: readonly { id: string; name: string }[] } = {}) {
    super(
      "project_required",
      "This API key is not bound to a single project, so the request has to name one. Send the project id in the X-Project-Id header, or pass --project <id|slug> to the CLI.",
      {
        httpStatus: 400,
        fault: "customer",
        ...(input.projects ? { meta: { projects: input.projects } } : {}),
      },
    );

    this.name = "ProjectRequiredError";
  }
}

/** No credential at all reached an organization surface. */
export class OrganizationMissingCredentialsError extends HandledError {
  declare readonly code: "missing_credentials";

  constructor() {
    super("missing_credentials", "Authentication required. Use Authorization: Bearer <api-key>.", {
      httpStatus: 401,
      fault: "customer",
    });

    this.name = "OrganizationMissingCredentialsError";
  }
}

/** A PROJECT key was presented at an organization surface: a different mistake. */
export class OrganizationCredentialClassMismatchError extends HandledError {
  declare readonly code: "credential_class_mismatch";

  constructor() {
    super(
      "credential_class_mismatch",
      "This endpoint requires an organization API key, and a project key was presented.",
      { httpStatus: 401, fault: "customer" },
    );

    this.name = "OrganizationCredentialClassMismatchError";
  }
}

/** The token reached the surface and stands for nothing this deployment knows. */
export class OrganizationInvalidCredentialsError extends HandledError {
  declare readonly code: "invalid_credentials";

  constructor() {
    super("invalid_credentials", "Invalid credentials.", { httpStatus: 401, fault: "customer" });
    this.name = "OrganizationInvalidCredentialsError";
  }
}

/**
 * The credential resolved, and the tenant behind it is gone. Answered as a 401
 * rather than a 404: which organizations exist is not something an unaccepted
 * credential gets to learn.
 */
export class OrganizationNotFoundForCredentialError extends HandledError {
  declare readonly code: "organization_not_found";

  constructor() {
    super("organization_not_found", "Organization not found", {
      httpStatus: 401,
      fault: "customer",
    });

    this.name = "OrganizationNotFoundForCredentialError";
  }
}

/** The lookup behind the surface broke. The caller learns nothing of the cause. */
export class OrganizationAuthenticationUnavailableError extends HandledError {
  declare readonly code: "internal_error";

  constructor() {
    super("internal_error", "Authentication service error", {
      httpStatus: 500,
      fault: "platform",
    });

    this.name = "OrganizationAuthenticationUnavailableError";
  }
}

/** The credential is accepted and does not hold what the route asked for. */
export class OrganizationPermissionError extends HandledError {
  constructor(permission: AuthzPermission) {
    super("insufficient_permissions", `Insufficient permissions. Required: ${permission}`, {
      httpStatus: 403,
      fault: "customer",
      // Read by the CLI, which names the re-login that grants it when the
      // refused credential is its own login key.
      meta: { permission },
    });

    this.name = "OrganizationPermissionError";
  }
}

/**
 * A surface this deployment opened with no verifier behind it, or a credential
 * it refused. It fails CLOSED: the request is refused, and the refusal names
 * the surface rather than letting an unverified caller through.
 */
export class SurfaceUnverifiedError extends HandledError {
  constructor(surface: string) {
    super("unauthorized", "Authentication required", {
      httpStatus: 401,
      fault: "customer",
      meta: { surface },
    });

    this.name = "SurfaceUnverifiedError";
  }
}

/** The route is served and this deployment composed nothing behind it. */
export class SurfaceCapabilityUnavailableError extends HandledError {
  declare readonly code: "service_unavailable";

  constructor(capability: string) {
    super("service_unavailable", `This deployment has no ${capability}.`, {
      httpStatus: 503,
      fault: "platform",
    });

    this.name = "SurfaceCapabilityUnavailableError";
  }
}

/**
 * A bearer whose secret this deployment did not configure. 404 rather than 401:
 * whether this deployment holds a given secret is not something a caller
 * presenting the wrong one gets to learn.
 */
export class SurfaceUnconfiguredError extends HandledError {
  constructor(surface: string) {
    super("not_found", "Not found", { httpStatus: 404, fault: "customer", meta: { surface } });
    this.name = "SurfaceUnconfiguredError";
  }
}

/**
 * A bearer whose secret this deployment named and left blank: not an absent
 * one, which the 404 above is for, but a mis-set key, said out loud.
 */
export class SurfaceBlankSecretError extends HandledError {
  declare readonly code: "internal_error";

  constructor(surface: string) {
    super("internal_error", "This deployment is misconfigured.", {
      httpStatus: 500,
      fault: "platform",
      meta: { surface },
    });

    this.name = "SurfaceBlankSecretError";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// The subscription lane's own refusals. All three are the same claim from three
// angles: the lane streams SUBSCRIPTIONS opened by this application's own
// pages, and nothing else.
// ─────────────────────────────────────────────────────────────────────────────

/** The composed router carries no procedure at the requested path. */
export class LiveStreamNotFoundError extends HandledError {
  declare readonly code: "live_stream_not_found";

  constructor() {
    super("live_stream_not_found", "No live update channel is served at that path.", {
      httpStatus: 404,
      fault: "customer",
    });

    this.name = "LiveStreamNotFoundError";
  }
}

/**
 * The path names a real procedure, but a query or a mutation.
 */
export class LiveStreamUnsupportedProcedureError extends HandledError {
  declare readonly code: "live_stream_unsupported_procedure";

  constructor() {
    super(
      "live_stream_unsupported_procedure",
      "Only subscriptions are served on the live update channel; call this procedure over the tRPC endpoint instead.",
      { httpStatus: 405, fault: "customer" },
    );

    this.name = "LiveStreamUnsupportedProcedureError";
  }
}

/** The request did not originate from this application's own origin. */
export class LiveStreamCrossSiteBlockedError extends HandledError {
  declare readonly code: "live_stream_cross_site_blocked";

  constructor() {
    super(
      "live_stream_cross_site_blocked",
      "A live update channel can only be opened from this application's own pages.",
      { httpStatus: 403, fault: "customer" },
    );

    this.name = "LiveStreamCrossSiteBlockedError";
  }
}

/** A caller the door turned away, as opposed to a door that could not answer. */
export function isHandledRefusal(failure: unknown): failure is HandledError {
  return failure instanceof HandledError && (failure.httpStatus ?? 500) < 500;
}
