/**
 * The ops functions' pure decisions (ADR-202, amendment 2026-11-25): which functions fit which
 * scopes, the range limit, keyset pages over a sort key with an opaque cursor, and the evaluator
 * words and ids an answer may carry.
 */
import { createHash } from "node:crypto";

import {
  reachesOrganization,
  STAFF_ACCESS_LEASE_SCOPE,
  type StaffAccessScope,
} from "@langwatch/authz-contract";
import { AVAILABLE_EVALUATORS, isCodeEvaluatorCheckType } from "@langwatch/evaluator-contract";
import { ORGANIZATION_ID_PAGE_LIMIT } from "@langwatch/organization-contract";
import {
  isStaffAccessFunctionName,
  STAFF_ACCESS_FUNCTION_LIMITS,
  STAFF_ACCESS_FUNCTION_NAMES,
  STAFF_ACCESS_FUNCTIONS,
  StaffFunctionBadCursorError,
  StaffFunctionBadInputError,
  StaffFunctionScopeMismatchError,
  StaffFunctionUnknownError,
  type StaffAccessFunctionEntry,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionName,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";
import { z } from "zod";

import { isoText } from "./staff-access.rules.ts";

export const DAY_MS = 24 * 60 * 60 * 1000;

/** The call a read runs for: its session, its trail row, and when its caller goes away. */
export type StaffAccessFunctionCall = Readonly<{
  requestId: string;
  /** The operator who approved the session; a write function names them as its sender. */
  approverUserId: string;
  eventId: string;
  signal?: AbortSignal | undefined;
  /** The approved scopes; a function that needs one refuses when it is missing or unset. */
  scopes?: readonly StaffAccessScope[] | undefined;
  /** Whether the session was approved to spend; a function that needs it refuses when unset. */
  spendApproved?: boolean | undefined;
  /** When the session's access ends; a credential a function mints never outlives it. */
  accessExpiresAt?: Instant | null | undefined;
  /** Reads the session again: false once it was revoked or ended since the call began. */
  isSessionLive?: (() => Promise<boolean>) | undefined;
}>;

/** The most projects one function reads at once (a few reads each), so no call floods a store. */
export const PROJECT_READS_IN_FLIGHT = 8;

const WORKFLOW_CHECK_PREFIX = "custom/";

/** A stored evaluator type as one of the product's own words, else "other". */
export function plainEvaluatorType(stored: string): string {
  if (Object.hasOwn(AVAILABLE_EVALUATORS, stored)) return stored;
  if (stored === "custom" || stored === "workflow") return stored;
  if (isCodeEvaluatorCheckType(stored)) return "code";
  return stored.startsWith(WORKFLOW_CHECK_PREFIX) ? "workflow" : "other";
}

/** An evaluator id as it may leave: a monitor of the project as stored, else a stable digest. */
export function maskedEvaluatorId({
  evaluatorId,
  isMonitor,
}: {
  evaluatorId: string;
  isMonitor: boolean;
}): string {
  return isMonitor ? evaluatorId : otherKeyOf(evaluatorId);
}

/** A stable key for a value that may not leave as written: `other:` and 16 hex of its digest. */
export function otherKeyOf(value: string): string {
  return `other:${createHash("sha256").update(value).digest("hex").slice(0, 16)}`;
}

/** One function's read: `organizationId` is the approved organization, empty off `org` scope. */
type RunInput<Name extends StaffAccessFunctionName> = Readonly<{
  input: StaffAccessFunctionInput<Name>;
  organizationId: string;
  at: Instant;
}>;
type RunOutput<Name extends StaffAccessFunctionName> = Promise<StaffAccessFunctionOutput<Name>>;
export type StaffAccessFunctionRun<Name extends StaffAccessFunctionName> = (
  input: RunInput<Name>,
) => RunOutput<Name>;
/** A read that also takes the call it runs for. */
export type StaffAccessCalledFunctionRun<Name extends StaffAccessFunctionName> = (
  input: RunInput<Name> & Readonly<{ call: StaffAccessFunctionCall }>,
) => RunOutput<Name>;
export type StaffAccessCalledFunctionRuns<Names extends StaffAccessFunctionName> = {
  [Name in Names]: StaffAccessCalledFunctionRun<Name>;
};
export type StaffAccessFunctionRuns<Names extends StaffAccessFunctionName> = {
  [Name in Names]: StaffAccessFunctionRun<Name>;
};

const cursorShape = z.object({ f: z.string(), k: z.string() });

/**
 * `lookup` and `platform` need `ops:read`; `org` an organization scope (a copy side is none), and
 * a write function `org:support`. A lease reaches only the functions marked for it (ADR-219).
 */
export function functionFitsScopes({
  name,
  scopes,
}: {
  name: StaffAccessFunctionName;
  scopes: readonly StaffAccessScope[];
}): boolean {
  const entry: StaffAccessFunctionEntry = STAFF_ACCESS_FUNCTIONS[name];
  if (entry.lease === true && scopes.includes(STAFF_ACCESS_LEASE_SCOPE)) return true;
  const { scope } = entry;
  if (entry.writes === true) return scope === "org" && scopes.includes("org:support");
  if (scope === "org") return reachesOrganization(scopes);
  return scopes.includes("ops:read");
}

/**
 * The range a ranged input names, `until` defaulting to now.
 * @throws {StaffFunctionBadInputError} when it ends before it starts or spans over 31 days
 */
export function rangeOf({ since, until, at }: { since: string; until?: string; at: Instant }): {
  since: Instant;
  until: Instant;
} {
  const start = Temporal.Instant.from(since);
  const end = until === undefined ? at : Temporal.Instant.from(until);
  const spanMs = end.epochMilliseconds - start.epochMilliseconds;
  if (spanMs <= 0) throw new StaffFunctionBadInputError({ issues: ["until must be after since"] });
  if (spanMs > STAFF_ACCESS_FUNCTION_LIMITS.maxRangeDays * DAY_MS) {
    throw new StaffFunctionBadInputError({
      issues: [`the range spans at most ${STAFF_ACCESS_FUNCTION_LIMITS.maxRangeDays} days`],
    });
  }
  return { since: start, until: end };
}

export type StaffAccessPage<Item> = Readonly<{
  items: Item[];
  total: number;
  truncated: boolean;
  nextCursor: string | null;
}>;

/**
 * One page of `rows` in `keyOf` order, after the row the cursor names. The cursor is the last
 * key read, opaque to the caller; never an offset, so rows that arrive do not shift a page.
 * @throws {StaffFunctionBadCursorError} for a cursor this function did not hand out
 */
export function pageOf<Row>({
  rows,
  keyOf,
  limit,
  cursor,
  name,
}: {
  rows: readonly Row[];
  keyOf: (row: Row) => string;
  limit?: number;
  cursor?: string;
  name: string;
}): StaffAccessPage<Row> {
  const size = limit ?? STAFF_ACCESS_FUNCTION_LIMITS.defaultPageSize;
  const sorted = rows.toSorted((a, b) => compareKeys(keyOf(a), keyOf(b)));
  const after = cursor === undefined ? undefined : keyOfCursor({ cursor, name });
  const rest = after === undefined ? sorted : sorted.filter((row) => keyOf(row) > after);
  const items = rest.slice(0, size);
  const truncated = rest.length > items.length;
  const last = items.at(-1);
  return {
    items,
    total: sorted.length,
    truncated,
    nextCursor: truncated && last ? cursorOf({ key: keyOf(last), name }) : null,
  };
}

function compareKeys(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function cursorOf({ key, name }: { key: string; name: string }): string {
  return Buffer.from(JSON.stringify({ f: name, k: key })).toString("base64url");
}

/** @throws {StaffFunctionBadCursorError} for a cursor this function did not hand out */
export function keyOfCursor({ cursor, name }: { cursor: string; name: string }): string {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    const decoded = cursorShape.safeParse(parsed);
    if (decoded.success && decoded.data.f === name) return decoded.data.k;
  } catch {
    // An unreadable cursor is refused below like a foreign one.
  }
  throw new StaffFunctionBadCursorError();
}

/**
 * The functions a request names, sorted, each in the registry and within reach of its scopes.
 * @throws {StaffFunctionUnknownError} for a name the registry does not hold
 * @throws {StaffFunctionScopeMismatchError} for one the scopes cannot reach
 */
export function functionsFor({
  names,
  scopes,
}: {
  names: readonly string[];
  scopes: readonly StaffAccessScope[];
}): string[] {
  for (const name of names) {
    if (!isStaffAccessFunctionName(name)) {
      throw new StaffFunctionUnknownError({ names: STAFF_ACCESS_FUNCTION_NAMES, httpStatus: 422 });
    }
    if (!functionFitsScopes({ name, scopes })) throw new StaffFunctionScopeMismatchError({ name });
  }
  return names.toSorted();
}
export function isoOfMs(ms: number): string {
  return isoText(Temporal.Instant.fromEpochMilliseconds(ms));
}

/** A paged input's limit and cursor, each only when given. */
export function pageInputOf(input: { limit?: number; cursor?: string }): {
  limit?: number;
  cursor?: string;
} {
  return {
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
  };
}

/** Organizations checked at once by a fleet scan, so a platform read stays gentle. */
const SCAN_CONCURRENCY = 8;

type OrganizationIdPages = (input: {
  after?: string;
  limit: number;
}) => Promise<{ ids: string[]; next: string | null }>;

/**
 * One page of a fleet scan: one page of organization ids after the cursor, checked a few at a
 * time, in the store's order. `truncated` means the scan has not finished; `total` counts this
 * page (ADR-202, amendment 2026-12-02). Its cursor is tagged, so an older one is refused.
 * @throws {StaffFunctionBadCursorError} for a cursor this scan did not hand out
 */
export async function scanPageOf<Row>({
  listIds,
  check,
  limit,
  cursor,
  name,
}: {
  listIds: OrganizationIdPages;
  check: (organizationId: string) => Promise<Row | null>;
  limit?: number;
  cursor?: string;
  name: string;
}): Promise<StaffAccessPage<Row>> {
  const size = limit ?? STAFF_ACCESS_FUNCTION_LIMITS.defaultPageSize;
  const tag = `${name}:scan`;
  const after = cursor === undefined ? undefined : keyOfCursor({ cursor, name: tag });
  if (after?.includes("\u0000")) throw new StaffFunctionBadCursorError();
  const page = await listIds({
    ...(after === undefined ? {} : { after }),
    limit: ORGANIZATION_ID_PAGE_LIMIT,
  });
  const { items, lastChecked } = await checkUntilFull({ ids: page.ids, check, size });
  const done = lastChecked === page.ids.at(-1) && page.next === null;
  const nextCursor =
    done || lastChecked === undefined ? null : cursorOf({ key: lastChecked, name: tag });
  return { items, total: items.length, truncated: nextCursor !== null, nextCursor };
}

/** The rows of `ids` in order until `size` are found, and the id the last one counted came from. */
async function checkUntilFull<Row>({
  ids,
  check,
  size,
}: {
  ids: readonly string[];
  check: (organizationId: string) => Promise<Row | null>;
  size: number;
}): Promise<{ items: Row[]; lastChecked: string | undefined }> {
  const items: Row[] = [];
  for (let at = 0; at < ids.length; at += SCAN_CONCURRENCY) {
    const batch = ids.slice(at, at + SCAN_CONCURRENCY);
    const rows = await Promise.all(batch.map(check));
    for (const [index, row] of rows.entries()) {
      if (row !== null) items.push(row);
      if (items.length === size) return { items, lastChecked: batch[index] };
    }
  }
  return { items, lastChecked: ids.at(-1) };
}

/**
 * The range end a page's cursor was handed out for (its key starts `<end>|`), so a later page
 * reads the same range even when the caller left `until` out.
 * @throws {StaffFunctionBadCursorError} for a cursor this page did not hand out, or one sent with
 *   a different range end
 */
export function getWindowEndByCursor({
  cursor,
  until,
  name,
}: {
  cursor: string;
  until?: string | undefined;
  name: string;
}): string {
  const [windowEnd = "", rest] = keyOfCursor({ cursor, name }).split("|");
  let sameWindow = false;
  try {
    const pinned = Temporal.Instant.from(windowEnd);
    const asked =
      until === undefined
        ? pinned
        : Temporal.Instant.fromEpochMilliseconds(Temporal.Instant.from(until).epochMilliseconds);
    sameWindow = rest !== undefined && Temporal.Instant.compare(pinned, asked) === 0;
  } catch {
    // An unreadable window end is refused below like a foreign cursor.
  }
  if (!sameWindow) throw new StaffFunctionBadCursorError();
  return windowEnd;
}
