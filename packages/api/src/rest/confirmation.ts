/**
 * A route that removes something, or starts something that spends, runs for a key Langy works with
 * only after a Yes on its card. The route declares the mark; the module that shows cards binds the
 * gate. Other credentials pass. Specs: specs/langy/langy-{delete,spending}-confirmation.feature
 */
import type { AuthzDeclaredScopeId } from "@langwatch/authorization";

import { ConfirmationRequiredError } from "../errors.ts";
import type { MiddlewareBinding, TransportPeers } from "../hosting/transport-hosts.ts";
import { recordedKeyCredentialOf } from "./credential.ts";
import { isKeyDoor, keyCredentialOf } from "./key-credential.ts";
import { fingerprintJson, sha256 } from "./request.ts";

/** The most records one request may ask clicks for: each one is a card the person reads. */
export const MAX_CONFIRMED_IDS = 10;

/** What a route that removes or disables something declares about the record it acts on. */
export type RestConfirmation<Api = unknown> = Readonly<{
  /** The kind of record, as the card names it: `evaluator`, `dataset row`. */
  resource: string;
  /** What the route does to it. A click covers one action, so a delete never covers a disable. */
  action: string;
  /** The input field holding the one record's id. Exactly one of this and `idsField`. */
  idParam?: string;
  /** The input field holding a list of ids: every one needs its own click. */
  idsField?: string;
  /** Asks only when this holds, as for a toggle that only sometimes disables. */
  when?: (input: Readonly<Record<string, unknown>>) => boolean;
  /**
   * The record as the handler reads it, for the key's owner and through the route's own `input`
   * (a parent in the path included): its name, null when it has none, undefined when there is no
   * such record, so the handler answers for it and no card is shown. A method, for any app.
   */
  name(args: {
    app: Api;
    projectId: string;
    id: string;
    ownerUserId: string | null;
    input: Readonly<Record<string, unknown>>;
  }): Promise<string | null | undefined>;
}>;

/** What a request would switch on, as its card shows it. */
export type RestSpendingStart = Readonly<{
  /** The kind of record, where this request's differs from the route's: one of several is one. */
  resource?: string;
  /** What this request does, where it differs from the route's: `change` for one already on. */
  action?: string;
  /** Its name, null when it has none. */
  name: string | null;
  /** The id of the record it switches on; left out when the request makes a new one. */
  recordId?: string;
  /** What a change does, in words that read before "for" and the record: `raise the limit`. */
  change?: string;
  /** One short sentence on what it can cost. */
  cost?: string;
  /**
   * One short sentence on what it is expected to cost, shown before `cost`. A click is not kept
   * under it, so a Yes still counts once the estimate is out of date.
   */
  estimate?: string;
  /**
   * What it would run on beyond what the card says. The click is kept under it and no card shows
   * it, so a Yes covers nothing once any of it has changed.
   */
  runsOn?: unknown;
}>;

/** What a route that starts something that spends declares about it. */
export type RestSpendingConfirmation<Api = unknown> = Readonly<{
  /** The kind of record, as the card names it: `online evaluation`. */
  resource: string;
  /** What the route does to it: `create`, `enable`. */
  action: string;
  /**
   * What this request would start, or null when it starts nothing, and then no click is asked.
   * It may throw the handler's own refusal, so a request that cannot run shows no card.
   */
  starts(args: {
    app: Api;
    projectId: string;
    input: Readonly<Record<string, unknown>>;
    /** The person the key acts for, or the key itself where no person owns it. */
    askerId: string | null;
  }): Promise<RestSpendingStart | null>;
}>;

/**
 * Refuses what a handler is about to start unless its key was asked about exactly that, or it
 * starts nothing: a saved record can change after the card step read it. A key that is never asked
 * passes. The refused request is sent again, and then shows its card.
 */
export type AssertSpendingCovered = (start: RestSpendingStart | null) => void;

/** One request the gate is asked about: which key, which project, which records. */
export type RestConfirmationRequest = Readonly<{
  apiKeyId: string;
  ownerUserId: string | null;
  projectId: string;
  resource: string;
  action: string;
  targets: readonly RestConfirmationTarget[];
}>;

/** One thing a click covers. */
export type RestConfirmationTarget = Readonly<{
  /** What the click is kept under: a record's id, or the fingerprint of a request that spends. */
  id: string;
  /**
   * Read only when a card has to show it: null for a record with no name, undefined for one that
   * does not exist.
   */
  name: () => Promise<string | null | undefined>;
  /** Present exactly when the request starts something that spends. */
  starts?: Omit<RestSpendingStart, "name" | "resource" | "action" | "runsOn">;
}>;

/** Where the clicks are kept. */
export type RestConfirmationGate = Readonly<{
  /**
   * Spends one click per target, all of them or none of them.
   * @throws {ConfirmationRequiredError} when any target has no unspent click
   */
  confirm(request: RestConfirmationRequest): Promise<RestConfirmationReceipt | void>;
}>;

/** The clicks one request spent, to give back if the route then fails on our side. */
export type RestConfirmationReceipt = Readonly<{ refund(): Promise<void> }>;

type ConfirmationGateBinding = Readonly<{ confirmationGate: RestConfirmationGate }>;

/** The owner's one binding of the gate, among the middleware bindings it provides. */
export function bindConfirmationGate(gate: RestConfirmationGate): ConfirmationGateBinding {
  return { confirmationGate: gate };
}

/**
 * The gate an installed module bound, or none. A process without one still refuses every marked
 * route for a Langy key, so leaving the module out never opens the routes.
 */
export function openConfirmationGate(
  peers: Pick<TransportPeers, "middlewareBindings">,
): RestConfirmationGate | undefined {
  const bound = peers.middlewareBindings.flatMap(({ feature, middlewareBindings }) =>
    middlewareBindings.filter(isConfirmationGateBinding).map(({ confirmationGate }) => ({
      feature,
      confirmationGate,
    })),
  );
  if (bound.length > 1) {
    throw new Error(
      `The confirmation gate is bound by: ${bound.map(({ feature }) => feature).join(", ")}. Exactly one module binds it.`,
    );
  }

  return bound[0]?.confirmationGate;
}

function isConfirmationGateBinding(binding: MiddlewareBinding): binding is ConfirmationGateBinding {
  return "confirmationGate" in binding;
}

/**
 * The name a mark's card shows, or `undefined` when the record is gone: then no card is raised
 * and the route answers its own not-found. Only the module's own not-found error means gone;
 * every other failure is thrown, so a broken lookup never skips the click.
 */
export function nameUnlessMissing<Found>({
  read,
  missing,
  nameOf,
}: {
  read: Promise<Found>;
  missing: abstract new (...args: never[]) => Error;
  nameOf: (found: Found) => string | null;
}): Promise<string | null | undefined> {
  return read.then(nameOf, (error: unknown) => {
    if (error instanceof missing) return undefined;
    throw error;
  });
}

/** Refuses a mark that could never name the record it guards. */
export function assertConfirmationMark({
  address,
  mark,
}: {
  address: string;
  mark: RestConfirmation<never>;
}): void {
  assertCardWords({ address, mark });
  if ((mark.idParam === undefined) === (mark.idsField === undefined)) {
    throw new Error(`${address} confirmation names exactly one of idParam and idsField`);
  }
}

/** Refuses words a card could not read as one short question. */
export function assertCardWords({
  address,
  mark,
}: {
  address: string;
  mark: Readonly<{ resource: string; action: string }>;
}): void {
  if (!/^[a-z][a-z ]*$/.test(mark.resource)) {
    throw new Error(`${address} confirmation resource "${mark.resource}" must be lowercase words`);
  }
  if (!/^[a-z]+$/.test(mark.action)) {
    throw new Error(`${address} confirmation action "${mark.action}" must be one lowercase word`);
  }
}

/** The question one mark asks: what the card names, and what a click on it covers. */
type ConfirmationQuestion = Pick<RestConfirmationRequest, "resource" | "action" | "targets">;

/**
 * The gate's question for one request, or nothing to ask: only a key Langy works with, a person's
 * or a team conversation's, is asked, and a mark that does not hold for the request asks nothing.
 * @throws {ConfirmationRequiredError} when the request cannot be confirmed at all
 */
export async function confirmMarkedRequest<Api>({
  mark,
  spending,
  gate,
  servedDoors,
  credential,
  request,
  input,
  scope,
  app,
}: {
  mark: RestConfirmation<Api> | undefined;
  spending: RestSpendingConfirmation<Api> | undefined;
  gate: RestConfirmationGate | undefined;
  /** True where every key door records its key, so a missing one is a fault, not a test. */
  servedDoors: boolean;
  credential: string;
  request: Request;
  input: unknown;
  scope: AuthzDeclaredScopeId | null;
  app: () => Api;
}): Promise<RestConfirmationReceipt | void> {
  if ((!mark && !spending) || !isKeyDoor(credential)) return;
  const recorded = recordedKeyCredentialOf({ door: credential, request });
  // Every served key door records the key it let in; one that did not is never trusted to be no
  // Langy key. Only a test's runtime, which fakes its identity, records none and goes on.
  if (!recorded) {
    if (!servedDoors) return;
    throw new Error(`The ${credential} door recorded no key for a route that asks for a click`);
  }
  const key = keyCredentialOf(recorded);
  if (key.kind !== "langy_session_key" && !key.isLangyTeamKey) return;

  const fields = (input ?? {}) as Readonly<Record<string, unknown>>;
  const projectId = scope?.tier === "project" ? scope.id : keyProjectOf(recorded);
  const { ownerUserId } = key;
  const askerId = ownerUserId ?? key.apiKeyId;
  const removal = removalQuestion({ mark, fields, projectId, ownerUserId, app });
  const question =
    removal ?? (await spendingQuestion({ spending, request, fields, projectId, askerId, app }));
  if (!question) return;

  const { resource, action, targets } = question;
  if (!gate || !key.apiKeyId || !projectId || targets.length === 0) {
    throw new ConfirmationRequiredError({
      message:
        `${gerund(action)} needs a confirmation click, and no confirmation card can be ` +
        "shown for this request.",
      resource,
      action,
    });
  }

  const receipt = await gate.confirm({
    apiKeyId: key.apiKeyId,
    ownerUserId,
    projectId,
    resource,
    action,
    targets,
  });
  // A request that spends and then fails may leave something on, so its click is never given back.
  return removal ? receipt : undefined;
}

/** The records this request removes or disables, or null when it removes none. */
function removalQuestion<Api>({
  mark,
  fields,
  projectId,
  ownerUserId,
  app,
}: {
  mark: RestConfirmation<Api> | undefined;
  fields: Readonly<Record<string, unknown>>;
  projectId: string | null;
  ownerUserId: string | null;
  app: () => Api;
}): ConfirmationQuestion | null {
  if (!mark || (mark.when && !mark.when(fields))) return null;

  const ids = idsOf({ mark, fields });
  if (ids.length > MAX_CONFIRMED_IDS) {
    throw new ConfirmationRequiredError({
      message:
        `This request names ${ids.length} records, and one request can ask for at most ` +
        `${MAX_CONFIRMED_IDS} confirmation clicks. Do it in batches of ${MAX_CONFIRMED_IDS} or fewer.`,
      resource: mark.resource,
      action: mark.action,
    });
  }

  return {
    resource: mark.resource,
    action: mark.action,
    // With no project to read in, the request is refused before any name is asked.
    targets:
      projectId === null
        ? []
        : ids.map((id) => ({
            id,
            name: () => mark.name({ app: app(), projectId, id, ownerUserId, input: fields }),
          })),
  };
}

/** What each request's key was asked about, by fingerprint; null when it was to start nothing. */
const askedStarts = new WeakMap<Request, string | null>();

/** What a click covers of a start: all of it but the estimate. */
function coveredFingerprint(start: RestSpendingStart): string {
  const { estimate: _, ...covered } = start;
  return sha256(fingerprintJson(covered));
}

/** The check a route's handler makes on what it starts, against what its key was asked about. */
export function spendingCoverageOf<Api>({
  spending,
  request,
}: {
  spending: RestSpendingConfirmation<Api> | undefined;
  request: Request;
}): AssertSpendingCovered {
  return (start) => {
    const asked = askedStarts.get(request);
    if (!start || !spending || asked === undefined) return;
    if (asked === coveredFingerprint(start)) return;
    throw new ConfirmationRequiredError({
      message:
        "What this request starts changed while it was being read, so nothing was started. " +
        "Send it again to ask for a confirmation click.",
      resource: start.resource ?? spending.resource,
      action: start.action ?? spending.action,
    });
  };
}

/**
 * What this request would start, or null when it starts nothing. The click is kept under the whole
 * request, what its card says but the estimate, and what it would run on, saved values included.
 */
async function spendingQuestion<Api>({
  spending,
  request,
  fields,
  projectId,
  askerId,
  app,
}: {
  spending: RestSpendingConfirmation<Api> | undefined;
  request: Request;
  fields: Readonly<Record<string, unknown>>;
  projectId: string | null;
  askerId: string | null;
  app: () => Api;
}): Promise<ConfirmationQuestion | null> {
  if (!spending) return null;
  if (projectId === null) {
    return { resource: spending.resource, action: spending.action, targets: [] };
  }

  const start = await spending.starts({ app: app(), projectId, input: fields, askerId });
  askedStarts.set(request, start ? coveredFingerprint(start) : null);
  if (!start) return null;
  const { estimate, ...covered } = start;
  const {
    name,
    resource = spending.resource,
    action = spending.action,
    runsOn: _,
    ...said
  } = covered;
  const starts = { ...said, ...(estimate === undefined ? {} : { estimate }) };

  return {
    resource,
    action,
    targets: [
      { id: sha256(fingerprintJson({ fields, start: covered })), name: async () => name, starts },
    ],
  };
}

/** The project the key itself acts in, where the door's scope names none (the key door). */
function keyProjectOf(
  recorded: NonNullable<ReturnType<typeof recordedKeyCredentialOf>>,
): string | null {
  if ("type" in recorded) return recorded.type === "apiKey-org" ? null : recorded.project.id;
  if (recorded.kind === "apiKey") return recorded.resolvedProject?.id ?? null;

  return recorded.projectId;
}

/** The ids the request names, each once, in the order it named them. */
function idsOf<Api>({
  mark,
  fields,
}: {
  mark: RestConfirmation<Api>;
  fields: Readonly<Record<string, unknown>>;
}): string[] {
  const named = mark.idParam !== undefined ? [fields[mark.idParam]] : fields[mark.idsField ?? ""];
  if (!Array.isArray(named)) return [];

  return [...new Set(named.filter((id): id is string => typeof id === "string" && id !== ""))];
}

/**
 * "delete" → "Deleting", "disable" → "Disabling". Mirrors `gerund` in the langy rules, which this
 * package cannot import.
 */
export function gerund(action: string): string {
  const stem = action.replace(/e$/, "");
  return `${stem.charAt(0).toUpperCase()}${stem.slice(1)}ing`;
}
