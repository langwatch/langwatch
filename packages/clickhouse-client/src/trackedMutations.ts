/**
 * Sends each mutation once and waits for it across requests, retries and restarts: the statement
 * carries a mark that `system.mutations` keeps, and is looked up by it before it is sent again.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { QueryRequest, QueryResult } from "./query.ts";
import { isServerTimeout } from "./resilience.ts";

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

/** How long one call waits for its mutations before it says they still run. */
export const MUTATION_WAIT_MS = 10_000;
/** A mutation the server has not finished after this long is reported as a failure. */
export const MUTATION_STUCK_AFTER_MS = 24 * 60 * 60_000;

const FIRST_POLL_MS = 100;
const LONGEST_POLL_MS = 1_000;
const SHORTEST_RETRY_MS = 15_000;
const LONGEST_RETRY_MS = 120_000;
/** Below the client's own request timeout, so the server answers that the check took too long. */
const ROWS_LEFT_MAX_SECONDS = 20;

/** The mutation was sent and still runs: ask again after `retryAfterMs`, which is no failure. */
export class ClickHouseMutationRunningError extends Error {
  readonly waiting = true;
  readonly retryAfterMs: number;

  constructor({ tables, runningForMs }: { tables: readonly string[]; runningForMs: number }) {
    super(`ClickHouse still runs a mutation on ${tables.join(", ")}`);
    this.name = "ClickHouseMutationRunningError";
    const untilRetry = Math.min(LONGEST_RETRY_MS, Math.max(SHORTEST_RETRY_MS, runningForMs / 2));
    this.retryAfterMs = Math.floor(untilRetry * (1 + Math.random() / 4));
  }
}

/** The server keeps failing the mutation, or has run it for longer than any should take. */
export class ClickHouseMutationFailedError extends Error {
  constructor({ table, reason }: { table: string; reason: string }) {
    super(`ClickHouse has not finished a mutation on ${table}: ${reason}`);
    this.name = "ClickHouseMutationFailedError";
  }
}

/** What the server says of the mutations that cover one asked for. */
interface MutationRow {
  command: string;
  isDone: number;
  replicas: number;
  failReason: string;
  ageSeconds: string | number;
}

type MutationState =
  | { kind: "absent" }
  | { kind: "done"; ageMs: number }
  | { kind: "running"; ageMs: number; failReason: string };

export interface TrackedMutationServer {
  query<Row>(request: QueryRequest): Promise<QueryResult<Row>>;
  /** Sends a statement once: a repeated ALTER would run twice. */
  sendOnce(request: QueryRequest): Promise<void>;
  /** The cluster the tenant's server names its replicas by; none on a server of its own. */
  clusterOf(tenantId: string): Promise<string | undefined>;
}

/** Runs mutations as {@link TrackedMutation} describes; built once per client. */
export class TrackedMutations {
  static create({
    server,
    waitMs = MUTATION_WAIT_MS,
  }: {
    server: TrackedMutationServer;
    waitMs?: number | undefined;
  }): TrackedMutations {
    return new TrackedMutations(server, waitMs);
  }

  private constructor(
    private readonly server: TrackedMutationServer,
    private readonly waitMs: number,
  ) {}

  /**
   * Resolves once every mutation is done on every replica. Throws
   * {@link ClickHouseMutationRunningError} when one still runs after the wait.
   */
  async run({ mutations }: { mutations: readonly TrackedMutation[] }): Promise<void> {
    const [first] = mutations;
    if (first === undefined) return;
    const replicated = await this.replicatedServerOf(first.tenantId);
    const open = new Map<TrackedMutation, MutationState>();
    for (const mutation of mutations) {
      const state = await this.stateOf({ mutation, replicated });
      if (state.kind === "running") {
        open.set(mutation, state);
        continue;
      }
      if (state.kind === "done" && !(await this.leftRows({ mutation, doneAgeMs: state.ageMs }))) {
        continue;
      }
      await this.send(mutation);
      open.set(mutation, { kind: "absent" });
    }
    await this.waitFor({ open, replicated });
  }

  private async waitFor({
    open,
    replicated,
  }: {
    open: Map<TrackedMutation, MutationState>;
    replicated: ReplicatedServer | undefined;
  }): Promise<void> {
    const deadline = performance.now() + this.waitMs;
    for (let pollMs = FIRST_POLL_MS; ; pollMs = Math.min(LONGEST_POLL_MS, pollMs * 2)) {
      for (const mutation of open.keys()) {
        const state = await this.stateOf({ mutation, replicated });
        if (state.kind === "done") open.delete(mutation);
        else open.set(mutation, state);
      }
      if (open.size === 0) return;
      if (performance.now() + pollMs > deadline) throw stillOpen(open);
      await sleep(pollMs);
    }
  }

  private async send(mutation: TrackedMutation): Promise<void> {
    const { tenantId, table, change, where, params } = mutation;
    await this.server.sendOnce({
      tenantId,
      table,
      kind: "write",
      sql: `ALTER TABLE ${table} ${change} WHERE (${where}) AND '${markOf(mutation)}' != ''`,
      params: { ...params },
      settings: { mutations_sync: 0 },
    });
  }

  /** The mutations sent for this one before, or for more rows of the same kind. */
  private async stateOf({
    mutation,
    replicated,
  }: {
    mutation: TrackedMutation;
    replicated: ReplicatedServer | undefined;
  }): Promise<MutationState> {
    const { rows } = await this.server.query<MutationRow>({
      tenantId: mutation.tenantId,
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT command,
          toUInt8(min(is_done)) AS isDone,
          toUInt32(count()) AS replicas,
          max(latest_fail_reason) AS failReason,
          dateDiff('second', min(create_time), now()) AS ageSeconds
        FROM ${replicated === undefined ? "system.mutations" : "clusterAllReplicas({cluster:String}, system.mutations)"}
        WHERE database = (SELECT currentDatabase())
          AND table = {table:String}
          AND position(command, {mark:String}) > 0
          AND NOT is_killed
        GROUP BY mutation_id, command
      `,
      params: {
        table: mutation.table,
        mark: markOf(mutation),
        ...(replicated !== undefined && { cluster: replicated.cluster }),
      },
      // System.mutations carries no tenant column: the mark is a hash over the tenant's id.
      SKIP_TENANT_CHECK: true,
    });
    const covering = rows.filter(coversRowsOf(mutation));
    const isRunning = (row: MutationRow) =>
      Number(row.isDone) === 0 || Number(row.replicas) < (replicated?.replicas ?? 1);
    const running = covering.filter(isRunning);
    const ages = (running.length > 0 ? running : covering).map((row) => Number(row.ageSeconds));
    const ageMs = Math.max(0, Math.min(...ages)) * 1_000;
    if (running.length > 0) {
      const failReason = running.find((row) => row.failReason !== "")?.failReason ?? "";
      return { kind: "running", ageMs, failReason };
    }
    return covering.length > 0 ? { kind: "done", ageMs } : { kind: "absent" };
  }

  /**
   * Whether a row was stored since the mutation finished. A server too slow to tell counts as none
   * while the mutation is recent: asking it to run again would end in the same question.
   */
  private async leftRows({
    mutation: { tenantId, table, where, params },
    doneAgeMs,
  }: {
    mutation: TrackedMutation;
    doneAgeMs: number;
  }): Promise<boolean> {
    try {
      const { rows } = await this.server.query<{ isLeft: number }>({
        tenantId,
        table,
        kind: "read",
        // ID_BOUND_SKIP: a row left behind can be of any age.
        sql: `SELECT 1 AS isLeft FROM ${table} WHERE ${where} LIMIT 1`,
        params: { ...params },
        settings: { max_execution_time: ROWS_LEFT_MAX_SECONDS },
        retryOnTimeout: false,
        // The row can be in any partition, and the first one found ends the read.
        SKIP_COLD_SCAN_CHECK: true,
      });
      return rows.length > 0;
    } catch (error) {
      if (!isServerTimeout(error)) throw error;
      return doneAgeMs >= MUTATION_STUCK_AFTER_MS;
    }
  }

  /** The tenant's server when it has more than one replica and a name to ask them all by. */
  private async replicatedServerOf(tenantId: string): Promise<ReplicatedServer | undefined> {
    const cluster = await this.server.clusterOf(tenantId);
    if (cluster === undefined) return undefined;
    const { rows } = await this.server.query<{ replicas: number; named: number }>({
      tenantId,
      table: "system.replicas",
      kind: "read",
      sql: `
        SELECT toUInt32(max(total_replicas)) AS replicas,
          toUInt32((SELECT count() FROM system.clusters WHERE cluster = {cluster:String})) AS named
        FROM system.replicas
        WHERE database = currentDatabase()
      `,
      params: { cluster },
      // System.replicas describes the routed server's tables, and holds no tenant's rows.
      SKIP_TENANT_CHECK: true,
    });
    const replicas = Number(rows[0]?.replicas ?? 0);
    // A server that names no such cluster is asked alone: its own list has every mutation sent.
    return replicas > 1 && Number(rows[0]?.named ?? 0) > 0 ? { cluster, replicas } : undefined;
  }
}

interface ReplicatedServer {
  cluster: string;
  replicas: number;
}

/** One mark per table, change, rows' kind and tenant; the lists it names are compared apart. */
function markOf({ tenantId, table, change, where, params }: TrackedMutation): string {
  const single = Object.entries(params).filter(([, value]) => typeof value === "string");
  const digest = createHash("sha256")
    .update(JSON.stringify([tenantId, table, change, where, single]))
    .digest("hex");
  return `langwatch-mutation-${digest.slice(0, 32)}`;
}

/** Whether a stored statement names every id this one does, as ClickHouse writes them. */
function coversRowsOf({ params }: TrackedMutation): (row: MutationRow) => boolean {
  const ids = Object.values(params).flatMap((value) => (typeof value === "string" ? [] : value));
  const written = [...new Set(ids)].map(storedLiteral);
  return ({ command }) => {
    const named = new Set(command.match(STRING_LITERALS));
    return written.every((id) => named.has(id));
  };
}

/** Whole literals, read from the start: one inside another's text is not named by the statement. */
const STRING_LITERALS = /'(?:[^'\\]|\\.)*'/gs;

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

/** A failure when the server gives a reason or has run for too long, else the wait. */
function stillOpen(open: ReadonlyMap<TrackedMutation, MutationState>): Error {
  let runningForMs = 0;
  for (const [{ table }, state] of open) {
    if (state.kind !== "running") continue;
    if (state.failReason !== "") {
      return new ClickHouseMutationFailedError({ table, reason: state.failReason });
    }
    if (state.ageMs >= MUTATION_STUCK_AFTER_MS) {
      const hours = Math.floor(state.ageMs / 3_600_000);
      return new ClickHouseMutationFailedError({ table, reason: `it has run for ${hours} hours` });
    }
    runningForMs = Math.max(runningForMs, state.ageMs);
  }
  const tables = [...new Set([...open.keys()].map(({ table }) => table))];
  return new ClickHouseMutationRunningError({ tables, runningForMs });
}
