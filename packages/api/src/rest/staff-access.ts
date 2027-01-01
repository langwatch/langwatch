/**
 * Every request an approved staff agent's key makes (ADR-202) passes one gate: after its
 * authorization and before its handler, the gate writes the trail row or refuses. The
 * `staff-access` module binds it; a process with none bound refuses every staff key.
 */
import type { AuthzDeclaredScopeId } from "@langwatch/authorization";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";

import { StaffAccessUnavailableError } from "../errors.ts";
import type { RestIdentity } from "../hosting/api-door.ts";
import type { MiddlewareBinding, TransportPeers } from "../hosting/transport-hosts.ts";
import { ClientAddress } from "../policy/client-address.ts";
import { recordAdmittedStaffSpend, recordedKeyCredentialOf } from "./credential.ts";
import { isKeyDoor, keyCredentialOf } from "./key-credential.ts";

const logger = createLogger("langwatch:api:staff-access");

/** One request a staff key makes, as the gate records it. */
export type RestStaffAccessRequest = Readonly<{
  apiKeyId: string;
  method: string;
  path: string;
  /** `${family}.${operation}`. */
  operation: string;
  permissions: readonly string[];
  scope: AuthzDeclaredScopeId | null;
  /** The route starts a run that spends the organization's money (`.spends()`). */
  spends: boolean;
  /** The route changes something, by its declared kind rather than its permissions. */
  writes: boolean;
  /** This request removes or disables a record (`.withConfirmation`, its `when` included). */
  confirms: boolean;
  /** The route answers content under a metadata permission (`.servesContent()`). */
  servesContent: boolean;
  /** This request points a delivery at a URL the caller names (`.sendsToUrl()`). */
  sendsToUrl: boolean;
  ipAddress: string | null;
  userAgent: string | null;
}>;

/** A staff key's request the runtime refused before the gate admitted it, with its answer. */
export type RestStaffAccessRefusal = RestStaffAccessRequest &
  Readonly<{ status: number; errorCode: string | null }>;

/** How the admitted request ended, told once after the route answered or failed. */
export type RestStaffAccessOutcome = Readonly<{
  status: number;
  errorCode: string | null;
  durationMs: number;
}>;

/** Who stands behind an admitted request, as the customer's audit rows name it. */
export type RestStaffAccessIdentity = Readonly<{
  principal: string;
  approverUserId: string;
  reason: string | null;
}>;

export type RestStaffAccessReceipt = Readonly<{
  staff: RestStaffAccessIdentity;
  /** Whether the session was approved to spend: a handler that may charge reads it. */
  spendApproved: boolean;
  finish(outcome: RestStaffAccessOutcome): Promise<void>;
}>;

const ADMITTED_STAFF = Symbol.for("langwatch.api.staffAccess");
/** Set once the gate was asked: from then on the gate trails the request, refused or admitted. */
const GATE_ASKED = Symbol.for("langwatch.api.staffAccess.gateAsked");

/** How an admitted request is told that its handler asked for a permission and was refused. */
const HANDLER_REFUSAL = Symbol.for("langwatch.api.staffAccess.handlerRefusal");

type HandlerRefusalReport = (refusal: HandledError) => Promise<void>;

/**
 * Records a permission refused inside an admitted staff request's handler, which may answer it as
 * a plain 200: the trail row keeps the refusal's status and code. Silent for any other caller.
 */
export async function recordHandlerRefusal({
  request,
  error,
}: {
  request: Request;
  error: unknown;
}): Promise<void> {
  if (!HandledError.isHandled(error)) return;
  await (request as { [HANDLER_REFUSAL]?: HandlerRefusalReport })[HANDLER_REFUSAL]?.(error);
}

/** The staff identity the gate admitted this request under, or none for any other caller. */
export function admittedStaffOf(request: Request): RestStaffAccessIdentity | undefined {
  return (request as { [ADMITTED_STAFF]?: RestStaffAccessIdentity })[ADMITTED_STAFF];
}

export type RestStaffAccessGate = Readonly<{
  /** Writes the trail row before the handler; throws a HandledError to refuse. */
  admit(request: RestStaffAccessRequest): Promise<RestStaffAccessReceipt>;
  /** Writes the trail row of a request refused before `admit`, such as by its permission. */
  refused(refusal: RestStaffAccessRefusal): Promise<void>;
}>;

export type StaffAccessGateBinding = Readonly<{ staffAccessGate: RestStaffAccessGate }>;

/** The owner's one binding of the gate, among the middleware bindings it provides. */
export function bindStaffAccessGate(gate: RestStaffAccessGate): StaffAccessGateBinding {
  return { staffAccessGate: gate };
}

/** The gate an installed module bound, or none: then every staff key is refused. */
export function openStaffAccessGate(
  peers: Pick<TransportPeers, "middlewareBindings">,
): RestStaffAccessGate | undefined {
  const bound = peers.middlewareBindings.flatMap(({ feature, middlewareBindings }) =>
    middlewareBindings
      .filter(isStaffAccessGateBinding)
      .map(({ staffAccessGate }) => ({ feature, staffAccessGate })),
  );
  if (bound.length > 1) {
    throw new Error(
      `The staff access gate is bound by: ${bound.map(({ feature }) => feature).join(", ")}. Exactly one module binds it.`,
    );
  }

  return bound[0]?.staffAccessGate;
}

function isStaffAccessGateBinding(binding: MiddlewareBinding): binding is StaffAccessGateBinding {
  return "staffAccessGate" in binding;
}

/**
 * The gate's receipt for a staff key's request, or nothing for any other caller. A key door that
 * recorded no key is a wiring fault where doors are served, so it never passes as no staff key.
 * @throws {StaffAccessUnavailableError} for a staff key when no gate is bound
 */
export async function admitStaffRequest({
  gate,
  servedDoors,
  credential,
  request,
  operation,
  permissions,
  scope,
  route,
}: StaffRequestInput & {
  gate: RestStaffAccessGate | undefined;
  servedDoors: boolean;
}): Promise<StaffReceipt | undefined> {
  if (!isKeyDoor(credential)) return undefined;
  const recorded = recordedKeyCredentialOf({ door: credential, request });
  if (!recorded) {
    // A host with a gate serves only doors that record their key; one that does not is a defect.
    if (!servedDoors || !gate) return undefined;
    throw new Error(`The ${credential} door recorded no key, so no staff key can be told apart`);
  }
  const key = keyCredentialOf(recorded);
  if (key.isStaffAccessKey !== true) return undefined;
  if (!gate || !key.apiKeyId) throw new StaffAccessUnavailableError();

  const startedAt = performance.now();
  Object.defineProperty(request, GATE_ASKED, { value: true, enumerable: false });
  const receipt = await gate.admit(
    staffRequestOf({ apiKeyId: key.apiKeyId, request, operation, permissions, scope, route }),
  );

  Object.defineProperty(request, ADMITTED_STAFF, { value: receipt.staff, enumerable: false });
  recordAdmittedStaffSpend({ request, spendApproved: receipt.spendApproved });

  return { receipt, startedAt };
}

/** What the runtime knows of a route a staff key called, before or at the gate. */
export type StaffRequestInput = Readonly<{
  credential: string;
  request: Request;
  operation: string;
  permissions: readonly string[];
  scope: AuthzDeclaredScopeId | null;
  route: Readonly<{
    spends: boolean;
    writes: boolean;
    confirms: boolean;
    servesContent: boolean;
    sendsToUrl: boolean;
  }>;
}>;

function staffRequestOf({
  apiKeyId,
  request,
  operation,
  permissions,
  scope,
  route,
}: Omit<StaffRequestInput, "credential"> & { apiKeyId: string }): RestStaffAccessRequest {
  return {
    apiKeyId,
    method: request.method,
    path: new URL(request.url).pathname,
    operation,
    permissions,
    scope,
    ...route,
    ipAddress: ClientAddress.resolvedFor(request) ?? null,
    userAgent: request.headers.get("user-agent"),
  };
}

/**
 * Tells the gate a staff key's request was refused before it was admitted (a permission, a
 * scope or a plan refusal), so the trail holds it too. Silent for any other caller; a failed
 * write is logged, never thrown, so the caller still gets the original refusal.
 */
export async function recordStaffRefusal({
  gate,
  error,
  sentStatus,
  ...input
}: StaffRequestInput & {
  gate: RestStaffAccessGate | undefined;
  error: unknown;
  /** The status the caller was answered with, when the error handler already answered. */
  sentStatus?: number | undefined;
}): Promise<void> {
  if (!gate || !isKeyDoor(input.credential) || GATE_ASKED in input.request) return;
  const recorded = recordedKeyCredentialOf({ door: input.credential, request: input.request });
  if (!recorded) return;
  const key = keyCredentialOf(recorded);
  if (key.isStaffAccessKey !== true || !key.apiKeyId) return;

  const handled = HandledError.isHandled(error) ? error : null;
  await gate
    .refused({
      ...staffRequestOf({ apiKeyId: key.apiKeyId, ...input }),
      status: sentStatus ?? handled?.httpStatus ?? 500,
      errorCode: handled?.code ?? null,
    })
    .catch((failure: unknown) => {
      logger.error({ error: failure }, "a refused staff access request could not be recorded");
    });
}

/**
 * Reports a refused request once, from the middleware around the door: a key door's staff key to
 * the gate unless the gate was already asked, any other door to its own `refused` (ADR-202).
 */
export async function reportRefusal({
  door,
  gate,
  error,
  sentStatus,
  ...input
}: StaffRequestInput & {
  door: RestIdentity;
  gate: RestStaffAccessGate | undefined;
  error: unknown;
  sentStatus: number | undefined;
}): Promise<void> {
  if (isKeyDoor(input.credential)) return recordStaffRefusal({ gate, error, sentStatus, ...input });
  if (!door.refused) return;
  const handled = HandledError.isHandled(error) ? error : null;
  await door
    .refused({
      request: input.request,
      error,
      status: sentStatus ?? handled?.httpStatus ?? 500,
      errorCode: handled?.code ?? null,
      operation: input.operation,
      permissions: input.permissions,
    })
    .catch((failure: unknown) => {
      logger.error({ error: failure }, "a door could not record a refused request");
    });
}

/** An admitted request: the gate's receipt and when the gate let it in. */
export type StaffReceipt = Readonly<{ receipt: RestStaffAccessReceipt; startedAt: number }>;

type StaffOutcome = Omit<RestStaffAccessOutcome, "durationMs">;

const failedOutcomeOf = (error: unknown): StaffOutcome => {
  const handled = HandledError.isHandled(error) ? error : null;

  return { status: handled?.httpStatus ?? 500, errorCode: handled?.code ?? null };
};

/**
 * Runs the rest of the request and tells the gate how it ended: a permission its handler was
 * refused comes first. The route's own answer or error always wins: a failed `finish` is logged,
 * never thrown.
 */
export async function finishingStaffRequest<Result extends Response | undefined>({
  admitted,
  request,
  run,
  statusOf,
}: {
  admitted: StaffReceipt | undefined;
  request: Request;
  run: () => Promise<Result>;
  /** The status sent when the route declined to answer itself. */
  statusOf: () => number;
}): Promise<Result> {
  if (!admitted) return run();

  const finish = async (outcome: StaffOutcome): Promise<void> => {
    const durationMs = Math.round(performance.now() - admitted.startedAt);
    await admitted.receipt.finish({ ...outcome, durationMs }).catch((error: unknown) => {
      logger.warn({ error }, "a staff access request could not record how it ended");
    });
  };
  let refused: StaffOutcome | undefined;
  let isFinished = false;
  const report: HandlerRefusalReport = async (refusal) => {
    refused = failedOutcomeOf(refusal);
    // A streamed answer asks after the row was finished, so the row is finished again.
    if (isFinished) await finish(refused);
  };
  Object.defineProperty(request, HANDLER_REFUSAL, { value: report, enumerable: false });
  try {
    const answer = await run();
    isFinished = true;
    await finish(refused ?? { status: answer?.status ?? statusOf(), errorCode: null });

    return answer;
  } catch (error) {
    isFinished = true;
    await finish(failedOutcomeOf(error));
    throw error;
  }
}
