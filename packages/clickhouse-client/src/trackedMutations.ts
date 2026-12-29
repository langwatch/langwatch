/**
 * Sends each mutation once and waits for it across requests, retries and restarts: the statement
 * carries a mark that `system.mutations` keeps, and is looked up by it before it is sent again.
 * Spec: packages/clickhouse-client/specs/tracked-mutations.feature
 */
import { setTimeout as sleep } from "node:timers/promises";

import {
  coversRowsOf,
  MARK_PREFIX,
  markOf,
  type MutationRow,
  type MutationState,
  type RequestedMutation,
  spentKey,
  stateOf,
  type TrackedMutation,
} from "./mutationStatement.ts";
import type { QueryRequest, QueryResult } from "./query.ts";
import { isServerTimeout } from "./resilience.ts";

/** How long one call waits for its mutations before it says they still run. */
export const MUTATION_WAIT_MS = 10_000;
/** A mutation the server has not finished after this long is reported as a failure. */
export const MUTATION_STUCK_AFTER_MS = 24 * 60 * 60_000;

const FIRST_POLL_MS = 100;
const LONGEST_POLL_MS = 1_000;
/** A mutation another replica accepted is listed by the one asked within this long. */
const LISTED_WITHIN_MS = 1_000;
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

export interface TrackedMutationServer {
  query<Row>(request: QueryRequest): Promise<QueryResult<Row>>;
  /** Sends a statement once: a repeated ALTER would run twice. */
  sendOnce(request: QueryRequest): Promise<void>;
  /** The cluster the tenant's server names its replicas by; none on a server of its own. */
  clusterOf(tenantId: string): Promise<string | undefined>;
  /** Told once per name when a server of several replicas does not know its cluster's name. */
  clusterUnknown?(input: { cluster: string; replicas: number }): void;
}

/** One look at the server: the mutations asked about, and the listed ones that do not count. */
interface Look {
  replicated: ReplicatedServer | undefined;
  /** Finished before their rows were found again, so a new one was sent. */
  spent: Set<string>;
  waitsUntil: number | undefined;
}

/** By `performance.now()`: no wait of one call, for a slot or a mutation, goes past it. */
interface CallLimit {
  waitsUntil?: number | undefined;
}

/** Runs mutations as {@link TrackedMutation} describes; built once per client. */
export class TrackedMutations {
  readonly #unknownClusters = new Set<string>();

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
  async run({
    mutations,
    waitsUntil,
  }: { mutations: readonly TrackedMutation[] } & CallLimit): Promise<void> {
    const [first] = mutations;
    if (first === undefined) return;
    const look = await this.lookAt({ mutation: first, waitsUntil });
    const states = await this.statesOf({ mutations, look });
    const open = new Map<TrackedMutation, MutationState>();
    // Sent by an earlier call: a row can be stored while one runs, which its end does not tell.
    const found = new Set<TrackedMutation>();
    for (const [mutation, state] of states) {
      if (state.kind === "running") {
        open.set(mutation, state);
        found.add(mutation);
        continue;
      }
      if (state.kind === "done" && !(await this.sentAgain({ mutation, state, look }))) continue;
      if (state.kind === "absent") await this.send({ mutation, waitsUntil });
      open.set(mutation, { kind: "absent" });
    }
    if (open.size > 0) await this.waitFor({ open, found, look });
  }

  /** As {@link run}, but one the request sent before is not sent again for rows stored since. */
  async runOnce({
    mutations,
    waitsUntil,
  }: { mutations: readonly RequestedMutation[] } & CallLimit): Promise<void> {
    const [first] = mutations;
    if (first === undefined) return;
    const look = await this.lookAt({ mutation: first, waitsUntil });
    const open = await this.statesOf({ mutations, look });
    for (const [mutation, { kind }] of open) {
      if (kind === "absent") await this.send({ mutation, waitsUntil });
      if (kind === "done") open.delete(mutation);
    }
    if (open.size > 0) await this.waitFor({ open, found: new Set(), look });
  }

  /**
   * Sends each without looking for an earlier one, and does not wait: for rows the caller has just
   * stored, which no mutation sent before names and the replica asked may not hold yet.
   */
  async sendAll({
    mutations,
    waitsUntil,
  }: { mutations: readonly TrackedMutation[] } & CallLimit): Promise<void> {
    for (const mutation of mutations) await this.send({ mutation, waitsUntil });
  }

  /**
   * Sends nothing, and resolves once none of the mutations {@link runOnce} sent still runs. One
   * that is not listed was never sent or finished long ago.
   */
  async settle({
    mutations,
    waitsUntil,
  }: { mutations: readonly RequestedMutation[] } & CallLimit): Promise<void> {
    const [first] = mutations;
    if (first === undefined) return;
    const look = await this.lookAt({ mutation: first, waitsUntil });
    const open = await this.statesOf({ mutations, look });
    if ([...open.values()].some(({ kind }) => kind === "absent")) {
      const endsAt = performance.now() + LISTED_WITHIN_MS;
      if (endsAt > (waitsUntil ?? Infinity)) throw stillOpen(open);
      await pauseWithin({ ms: LISTED_WITHIN_MS, waitsUntil, open });
      for (const [mutation, state] of await this.statesOf({ mutations, look })) {
        open.set(mutation, state);
      }
    }
    for (const [mutation, { kind }] of open) if (kind !== "running") open.delete(mutation);
    if (open.size > 0) await this.waitFor({ open, found: new Set(), look, isListed: true });
  }

  /** Whether a finished mutation left rows, in which case it was sent once more. */
  private async sentAgain({
    mutation,
    state,
    look,
  }: {
    mutation: TrackedMutation;
    state: Extract<MutationState, { kind: "done" }>;
    look: Look;
  }): Promise<boolean> {
    const { waitsUntil } = look;
    if (!(await this.leftRows({ mutation, doneAgeMs: state.ageMs, waitsUntil }))) return false;
    for (const id of state.ids) look.spent.add(spentKey({ mark: markOf(mutation), id }));
    await this.send({ mutation, waitsUntil });
    return true;
  }

  /** Whether a mutation found running left a row stored since, in which case it was sent again. */
  private async isRunAgain({
    mutation,
    state,
    found,
    look,
  }: {
    mutation: TrackedMutation;
    state: MutationState;
    found: Set<TrackedMutation>;
    look: Look;
  }): Promise<boolean> {
    if (state.kind !== "done" || !found.delete(mutation)) return false;
    return this.sentAgain({ mutation, state, look });
  }

  private async waitFor({
    open,
    found,
    look,
    isListed = false,
  }: {
    open: Map<TrackedMutation, MutationState>;
    found: Set<TrackedMutation>;
    look: Look;
    /** Every open mutation was listed, so one no longer listed is done. */
    isListed?: boolean;
  }): Promise<void> {
    const deadline = Math.min(performance.now() + this.waitMs, look.waitsUntil ?? Infinity);
    for (let pollMs = FIRST_POLL_MS; ; pollMs = Math.min(LONGEST_POLL_MS, pollMs * 2)) {
      for (const [mutation, state] of await this.statesOf({ mutations: [...open.keys()], look })) {
        const isEnded = state.kind === "done" || (state.kind === "absent" && isListed);
        if (!isEnded) open.set(mutation, state);
        else if (await this.isRunAgain({ mutation, state, found, look })) {
          open.set(mutation, { kind: "absent" });
        } else open.delete(mutation);
      }
      if (open.size === 0) return;
      if (performance.now() + pollMs > deadline) throw stillOpen(open);
      await pauseWithin({ ms: pollMs, waitsUntil: look.waitsUntil, open });
    }
  }

  private async send({
    mutation,
    waitsUntil,
  }: { mutation: TrackedMutation } & CallLimit): Promise<void> {
    const { tenantId, table, change, where, params } = mutation;
    await this.server.sendOnce({
      tenantId,
      table,
      kind: "write",
      sql: `ALTER TABLE ${table} ${change} WHERE (${where}) AND '${markOf(mutation)}' != ''`,
      params: { ...params },
      settings: { mutations_sync: 0 },
      ...(waitsUntil === undefined ? {} : { waitsUntil }),
    });
  }

  /** What became of each mutation: those sent for it before, or for more rows of its kind. */
  private async statesOf<Mutation extends TrackedMutation>({
    mutations,
    look: { replicated, spent, waitsUntil },
  }: {
    mutations: readonly Mutation[];
    look: Look;
  }): Promise<Map<Mutation, MutationState>> {
    const marks = new Map(mutations.map((mutation) => [mutation, markOf(mutation)]));
    const { rows } = await this.server.query<MutationRow>({
      tenantId: mutations[0]?.tenantId ?? "",
      table: "system.mutations",
      kind: "read",
      sql: `
        SELECT mutation_id AS id,
          command,
          -- The mark ends the statement: the ids before it can hold text that looks like one.
          extractAll(command, '${MARK_PREFIX}[0-9a-f]{32}')[-1] AS mark,
          toUInt8(min(is_done)) AS isDone,
          -- A cluster can list one server twice, so servers are counted and not rows.
          toUInt32(uniqExact(hostName(), tcpPort())) AS replicas,
          max(latest_fail_reason) AS failReason,
          dateDiff('second', min(create_time), now()) AS ageSeconds
        FROM ${replicated === undefined ? "system.mutations" : "clusterAllReplicas({cluster:String}, system.mutations)"}
        WHERE database = (SELECT currentDatabase())
          AND table IN {tables:Array(String)}
          AND mark IN {marks:Array(String)}
          AND NOT is_killed
        GROUP BY table, id, command
      `,
      params: {
        tables: [...new Set(mutations.map(({ table }) => table))],
        marks: [...new Set(marks.values())],
        ...(replicated !== undefined && { cluster: replicated.cluster }),
      },
      // System.mutations carries no tenant column: the mark is a hash over the tenant's id.
      SKIP_TENANT_CHECK: true,
      ...(waitsUntil === undefined ? {} : { waitsUntil }),
    });
    const listed = rows.filter((row) => !spent.has(spentKey(row)));
    return new Map(
      mutations.map((mutation) => {
        const named = listed.filter(({ mark }) => mark === marks.get(mutation));
        const covering = named.filter(coversRowsOf(mutation));
        return [mutation, stateOf({ covering, replicas: replicated?.replicas ?? 1 })];
      }),
    );
  }

  /**
   * Whether a row was stored since the mutation finished. A server too slow to tell counts as none
   * while the mutation is recent: asking it to run again would end in the same question.
   */
  private async leftRows({
    mutation: { tenantId, table, where, params },
    doneAgeMs,
    waitsUntil,
  }: { mutation: TrackedMutation; doneAgeMs: number } & CallLimit): Promise<boolean> {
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
        ...(waitsUntil === undefined ? {} : { waitsUntil }),
      });
      return rows.length > 0;
    } catch (error) {
      if (!isServerTimeout(error)) throw error;
      return doneAgeMs >= MUTATION_STUCK_AFTER_MS;
    }
  }

  private async lookAt({
    mutation: { tenantId },
    waitsUntil,
  }: { mutation: TrackedMutation } & CallLimit): Promise<Look> {
    const replicated = await this.replicatedServerOf({ tenantId, waitsUntil });
    return { replicated, spent: new Set(), waitsUntil };
  }

  /** The tenant's server when it has more than one replica and a name to ask them all by. */
  private async replicatedServerOf({
    tenantId,
    waitsUntil,
  }: { tenantId: string } & CallLimit): Promise<ReplicatedServer | undefined> {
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
      ...(waitsUntil === undefined ? {} : { waitsUntil }),
    });
    const replicas = Number(rows[0]?.replicas ?? 0);
    if (replicas <= 1) return undefined;
    if (Number(rows[0]?.named ?? 0) > 0) return { cluster, replicas };
    // Asked alone: its own list has every mutation sent, and says when this replica is done.
    if (!this.#unknownClusters.has(cluster)) {
      this.#unknownClusters.add(cluster);
      this.server.clusterUnknown?.({ cluster, replicas });
    }
    return undefined;
  }
}

interface ReplicatedServer {
  cluster: string;
  replicas: number;
}

/** Waits between two looks. A busy process wakes late, and then the call has no time for one. */
async function pauseWithin({
  ms,
  waitsUntil,
  open,
}: {
  ms: number;
  waitsUntil: number | undefined;
  open: ReadonlyMap<TrackedMutation, MutationState>;
}): Promise<void> {
  await sleep(ms);
  if (performance.now() > (waitsUntil ?? Infinity)) throw stillOpen(open);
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
