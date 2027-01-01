/**
 * A tracked mutation as the server lists it: the mark its statement carries, the lists of ids it
 * was sent with, and what became of it.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { createHash } from "node:crypto";

/**
 * One `ALTER TABLE <table> <change> WHERE <where>`. `where` must match no row once the change ran,
 * and every array in `params` must be a list its rows are IN, so more ids always match more rows.
 */
export interface TrackedMutation {
  tenantId: string;
  table: string;
  /** `DELETE`, or `UPDATE column = value`. */
  change: string;
  where: string;
  params: Readonly<Record<string, string | readonly string[]>>;
}

/**
 * A mutation one request asks for once: rows stored after it was sent are meant to stay, as when an
 * erasure deletes a folded state and stores it again from the events left.
 */
export interface RequestedMutation extends TrackedMutation {
  requestId: string;
}

/** What the server says of the mutations that cover one asked for. */
export interface MutationRow {
  id: string;
  command: string;
  mark: string;
  isDone: number;
  replicas: number;
  failReason: string;
  ageSeconds: string | number;
}

export type MutationState =
  | { kind: "absent" }
  | { kind: "done"; ageMs: number; ids: readonly string[] }
  | { kind: "running"; ageMs: number; failReason: string };

export const MARK_PREFIX = "langwatch-mutation-";

/**
 * Why a listed mutation cannot finish, or "" while the server will still finish it by itself: a
 * part it cancelled (code 236) runs again. Read inside `max` over servers, so it hides no other.
 */
export const FAIL_REASON_SQL =
  "if(startsWith(latest_fail_reason, 'Code: 236.'), '', latest_fail_reason)";

/** What ClickHouse says of the cancelled part `FAIL_REASON_SQL` leaves out, or "" without one. */
export const CANCELLED_PART_SQL =
  "if(startsWith(latest_fail_reason, 'Code: 236.'), latest_fail_reason, '')";

export const spentKey = ({ mark, id }: { mark: string; id: string }): string => `${mark}/${id}`;

/** One mark per table, change, rows' kind and tenant; the lists it names are compared apart. */
export function markOf(mutation: TrackedMutation | RequestedMutation): string {
  const { tenantId, table, change, where, params } = mutation;
  const requestId = "requestId" in mutation ? mutation.requestId : "";
  const single = Object.entries(params).filter(([, value]) => typeof value === "string");
  const digest = createHash("sha256")
    .update(JSON.stringify([tenantId, table, change, where, single, requestId]))
    .digest("hex");
  return `${MARK_PREFIX}${digest.slice(0, 32)}`;
}

/** Running while any replica still applies one of these, and done once none does. */
export function stateOf({
  covering,
  replicas,
}: {
  covering: readonly MutationRow[];
  replicas: number;
}): MutationState {
  const running = covering.filter(
    (row) => Number(row.isDone) === 0 || Number(row.replicas) < replicas,
  );
  const ages = (running.length > 0 ? running : covering).map((row) => Number(row.ageSeconds));
  const ageMs = Math.max(0, Math.min(...ages)) * 1_000;
  if (running.length > 0) {
    const failReason = running.find((row) => row.failReason !== "")?.failReason ?? "";
    return { kind: "running", ageMs, failReason };
  }
  if (covering.length === 0) return { kind: "absent" };
  return { kind: "done", ageMs, ids: covering.map(({ id }) => id) };
}

/**
 * Whether a stored statement names every id this one does, list by list: an aggregate's id is not
 * covered by the same text among the trace ids.
 */
export function coversRowsOf({ where, params }: TrackedMutation): (row: MutationRow) => boolean {
  const wanted = [...where.matchAll(LIST_PARAMETERS)].map(([, name = ""]) =>
    literalsOf(params[name] ?? []),
  );
  return ({ command }) => {
    const lists = listsNamedBy(command);
    // The change stands before the condition, so the condition's lists are the last ones.
    const named = lists.slice(lists.length - wanted.length);
    return (
      named.length === wanted.length &&
      wanted.every((ids, at) => ids.every((id) => named[at]?.has(id)))
    );
  };
}

const LIST_PARAMETERS = /\{(\w+):Array\(String\)\}/g;

const literalsOf = (ids: string | readonly string[]): string[] =>
  [...new Set(typeof ids === "string" ? [ids] : ids)].map(storedLiteral);

/** The lists a stored statement was sent with, each as the literals ClickHouse wrote for it. */
function listsNamedBy(command: string): Set<string>[] {
  const lists: Set<string>[] = [];
  let open: Set<string> | undefined;
  for (const [token] of command.matchAll(LITERALS_AND_BRACKETS)) {
    if (token === "[") open = new Set();
    else if (token !== "]") open?.add(token);
    else if (open !== undefined) {
      lists.push(open);
      open = undefined;
    }
  }
  return lists;
}

/** Whole literals, read from the start: one inside another's text is not named by the statement. */
const LITERALS_AND_BRACKETS = /'(?:[^'\\]|\\.)*'|[[\]]/gs;

const ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  "'": "\\'",
  "\n": "\\n",
  "\t": "\\t",
  "\r": "\\r",
  "\b": "\\b",
  "\f": "\\f",
  "\0": "\\0",
};

function storedLiteral(value: string): string {
  return `'${Array.from(value, (character) => ESCAPES[character] ?? character).join("")}'`;
}
