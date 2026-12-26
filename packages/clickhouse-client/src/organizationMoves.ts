import {
  ClickHouseWritesHeldError,
  OrganizationMoveUnknownError,
} from "./organizationMoveErrors.ts";
import { isMoveFenceRefusal, isWriteDenied, namesDatabase } from "./organizationMoveFence.ts";
import type { AbortSignalLike, InsertRequest, QueryRequest } from "./query.ts";
import { byStatementRoute, type StatementRouteKey } from "./routingDriver.ts";

/**
 * What each process knows of the organizations that can move between ClickHouse servers, and the
 * gate their writes pass. At most one server accepts an organization's writes at any time.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */

/** `open`: writes run. `held`: writes wait for the organization's other server. */
export type OrganizationMovePhase = "open" | "held";

/** One organization with a staged route, as Postgres last recorded it. */
export interface OrganizationMoveState {
  readonly organizationId: string;
  /** Grows with every recorded change, so a report names exactly the state it followed. */
  readonly number: number;
  readonly phase: OrganizationMovePhase;
  /** The database of aliases its writes go through; null writes to the server's own database. */
  readonly writeDatabase: string | null;
  /** The role its writes name on a managed server; null writes with the user's default role. */
  readonly writeRole: string | null;
  /** The label recorded on the organization; its staged server serves it when they are equal. */
  readonly recordedLabel: string | null;
}

/** A staged route this process holds and serves only once its label is recorded. */
export interface StagedServer {
  readonly organizationId: string;
  readonly label: string;
  readonly url: string;
}

/** What a process reports to the driver of a move, for the state it now follows. */
export interface OrganizationMoveReport {
  readonly organizationId: string;
  readonly number: number;
  /** Writes that started under an earlier state and still run. */
  readonly earlierWrites: number;
}

export interface OrganizationMovesOptions {
  readonly staged: readonly StagedServer[];
  /**
   * The routes the client and the connection read, changed in place as an organization moves. An
   * organization whose own live route is in it is never touched.
   */
  readonly routes: Map<string, string>;
  /** `refuse` in a worker, whose queue and outbox run the work again; `wait` in an API process. */
  readonly whileHeld: "wait" | "refuse";
  /** How long one write may wait, and how many writes and rows may wait at once. */
  readonly limits?: Partial<HeldWriteLimits>;
  /** A clock that never steps: elapsed time is never read from the time of day. */
  readonly monotonicNow?: () => number;
}

export interface HeldWriteLimits {
  readonly waitMs: number;
  readonly writes: number;
  readonly rows: number;
}

/** Longer than any hold (15 s), and shorter than our API's shortest client waits (20 s). */
const DEFAULT_LIMITS: HeldWriteLimits = { waitMs: 18_000, writes: 500, rows: 20_000 };

interface Followed {
  readonly server: StagedServer;
  state: OrganizationMoveState | undefined;
  /** When the record was last read, by the clock that never steps. */
  readAt: number;
  /** The database or role the server itself refused, before Postgres told this process of it. */
  closedName: string | null;
  /** Writes running now, by the number of the state each started under. */
  readonly running: Map<number, number>;
  readonly waiting: Set<() => void>;
  /** Woken by the next read of the record, whatever it says. */
  readonly readers: Set<() => void>;
  waitingRows: number;
}

/**
 * How long a write may still go to the server's own database after the record was last read. Only
 * a move's database can refuse a process that no longer hears of the move, so past this it holds
 * the organization's writes itself. A driver waits longer than this for a process that fell silent.
 */
export const MOVE_RECORD_TRUSTED_MS = 5 * 60_000;

/** One write's admission: where it runs, under which state, and the call that ends it. */
interface Admission {
  readonly state: OrganizationMoveState;
  readonly end: () => void;
}

export class OrganizationMoves {
  private readonly followed = new Map<string, Followed>();
  private readonly routes: Map<string, string>;
  private readonly whileHeld: "wait" | "refuse";
  private readonly limits: HeldWriteLimits;
  private readonly now: () => number;

  private constructor(options: OrganizationMovesOptions) {
    this.routes = options.routes;
    this.whileHeld = options.whileHeld;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.now = options.monotonicNow ?? (() => globalThis.performance.now());
    for (const server of options.staged) {
      // An organization's live route wins over its staged one, whatever is recorded.
      if (this.routes.has(server.organizationId)) continue;
      this.followed.set(server.organizationId, {
        server,
        state: undefined,
        readAt: 0,
        closedName: null,
        running: new Map(),
        waiting: new Set(),
        readers: new Set(),
        waitingRows: 0,
      });
    }
  }

  static create(options: OrganizationMovesOptions): OrganizationMoves {
    return new OrganizationMoves(options);
  }

  /** The organizations to read the record of; none, and nothing is ever read. */
  organizationIds(): readonly string[] {
    return [...this.followed.keys()];
  }

  follows({ organizationId }: { organizationId: string }): boolean {
    return this.followed.has(organizationId);
  }

  /** Whether a held write waits in this process for a caller, rather than going back to a queue. */
  waitsForCallers(): boolean {
    return this.whileHeld === "wait";
  }

  /** What Postgres last said of an organization's label, for the router in place of its cache. */
  recordedLabelOf({ organizationId }: { organizationId: string }): string | null {
    this.assertKnown({ organizationId });
    return this.followed.get(organizationId)?.state?.recordedLabel ?? null;
  }

  /** Follows what Postgres records now: the route first, then the writes that waited for it. */
  follow({ states }: { states: readonly OrganizationMoveState[] }): void {
    for (const state of states) {
      const entry = this.followed.get(state.organizationId);
      if (entry === undefined || state.number < (entry.state?.number ?? 0)) continue;
      const now = this.now();
      const changed = entry.state?.number !== state.number || isUntrusted({ entry, now });
      entry.state = state;
      entry.readAt = now;
      if (state.recordedLabel === entry.server.label) {
        this.routes.set(state.organizationId, entry.server.url);
      } else {
        this.routes.delete(state.organizationId);
      }
      if (changed) for (const wake of Array.from(entry.waiting)) wake();
      for (const wake of Array.from(entry.readers)) wake();
    }
  }

  /** What this process now follows; an organization whose record was never read is left out. */
  reports(): readonly OrganizationMoveReport[] {
    return [...this.followed.values()].flatMap(({ state, running, server }) =>
      state === undefined
        ? []
        : [
            {
              organizationId: server.organizationId,
              number: state.number,
              earlierWrites: [...running].reduce(
                (sum, [number, count]) => (number === state.number ? sum : sum + count),
                0,
              ),
            },
          ],
    );
  }

  /** Refuses an organization whose record this process never read: it cannot name its server. */
  assertKnown({ organizationId }: { organizationId: string }): void {
    const entry = this.followed.get(organizationId);
    if (entry !== undefined && entry.state === undefined) {
      throw new OrganizationMoveUnknownError(organizationId);
    }
  }

  /**
   * Runs one insert or command where the organization's writes may run now. One that is held, that
   * its closed server refuses or whose record was never read was not stored: it waits for the next
   * state and runs again, or is refused as held in a worker.
   */
  async write<Request extends InsertRequest | QueryRequest>({
    request,
    organizationOf,
    run,
  }: {
    request: Request;
    organizationOf: (tenantId: string) => Promise<string>;
    run: (request: Request) => Promise<void>;
  }): Promise<void> {
    if (this.followed.size === 0) return run(request);
    const organizationId = await writtenOrganizationOf({ request, organizationOf });
    const entry = organizationId === undefined ? undefined : this.followed.get(organizationId);
    if (organizationId === undefined || entry === undefined) return run(request);

    const deadline = this.now() + this.limits.waitMs;
    for (;;) {
      const admission = admitted({ entry, now: this.now() });
      if (admission === undefined) {
        await this.waitForChange({
          entry,
          rows: rowsOf(request),
          deadline,
          signal: request.signal,
        });
        continue;
      }
      try {
        await run(throughMove({ request, state: admission.state }));
        return;
      } catch (error) {
        const { state } = admission;
        const { signal } = request;
        if (!(await this.isClosed({ entry, state, error, deadline, signal }))) throw error;
      } finally {
        admission.end();
      }
    }
  }

  /**
   * Whether a failed write was refused by a move. A dropped database or role is named in the
   * refusal; a denied right is not, so the record is read once more and must have moved on.
   */
  private async isClosed({
    entry,
    state,
    error,
    deadline,
    signal,
  }: {
    entry: Followed;
    state: OrganizationMoveState;
    error: unknown;
    deadline: number;
    signal: AbortSignalLike | undefined;
  }): Promise<boolean> {
    const name = state.writeDatabase ?? state.writeRole;
    if (name !== null && isMoveFenceRefusal({ error, name })) {
      entry.closedName = name;
      return true;
    }
    if (!isWriteDenied({ error })) return false;
    await woken({ by: entry.readers, withinMs: deadline - this.now(), signal });
    return entry.state !== undefined && entry.state.number > state.number;
  }

  private async waitForChange({
    entry,
    rows,
    deadline,
    signal,
  }: {
    entry: Followed;
    rows: number;
    deadline: number;
    signal: AbortSignalLike | undefined;
  }): Promise<void> {
    const { organizationId } = entry.server;
    const left = deadline - this.now();
    const isFull =
      entry.waiting.size >= this.limits.writes || entry.waitingRows + rows > this.limits.rows;
    if (this.whileHeld === "refuse" || left <= 0 || isFull) {
      throw new ClickHouseWritesHeldError(organizationId);
    }
    entry.waitingRows += rows;
    try {
      await woken({ by: entry.waiting, withinMs: left, signal });
    } finally {
      entry.waitingRows -= rows;
    }
  }
}

/** Waits until a set's callers are woken, or for the given time; throws once the caller left. */
function woken({
  by,
  withinMs,
  signal,
}: {
  by: Set<() => void>;
  withinMs: number;
  signal: AbortSignalLike | undefined;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => settle(), Math.max(0, withinMs));
    const leave = () => {
      clearTimeout(timer);
      by.delete(settle);
      signal?.removeEventListener("abort", onAbort);
    };
    const settle = () => {
      leave();
      resolve();
    };
    const onAbort = () => {
      leave();
      reject(new DOMException("The caller left while its write waited.", "AbortError"));
    };
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    by.add(settle);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isUntrusted({ entry, now }: { entry: Followed; now: number }): boolean {
  const { state, readAt } = entry;
  const isDirect = state?.writeDatabase === null && state.writeRole === null;
  return isDirect && now - readAt > MOVE_RECORD_TRUSTED_MS;
}

/** Admits a write under the current state, counted until it ends; undefined while it must wait. */
function admitted({ entry, now }: { entry: Followed; now: number }): Admission | undefined {
  const { state, running } = entry;
  if (state === undefined || state.phase === "held" || isUntrusted({ entry, now })) {
    return undefined;
  }
  const name = state.writeDatabase ?? state.writeRole;
  if (name !== null && name === entry.closedName) return undefined;
  const { number } = state;
  running.set(number, (running.get(number) ?? 0) + 1);
  return {
    state,
    end: () => {
      const left = (running.get(number) ?? 1) - 1;
      if (left === 0) running.delete(number);
      else running.set(number, left);
    },
  };
}

/**
 * The organization a write belongs to, in the order the driver routes by; undefined for one that
 * names no tenant, which only an installation-wide sweep sends.
 */
async function writtenOrganizationOf({
  request,
  organizationOf,
}: {
  request: StatementRouteKey;
  organizationOf: (tenantId: string) => Promise<string>;
}): Promise<string | undefined> {
  return byStatementRoute<Promise<string | undefined>>({
    request,
    tenantSet: ({ tenantId, organizationId }) =>
      organizationId === undefined ? organizationOf(tenantId) : Promise.resolve(organizationId),
    organization: (organizationId) => Promise.resolve(organizationId),
    shared: () => Promise.resolve(undefined),
    tenant: (tenantId) => organizationOf(tenantId),
  });
}

function rowsOf(request: InsertRequest | QueryRequest): number {
  return "rows" in request ? request.rows.length : 0;
}

/** A row the server only buffered when it answered is lost if a move closes before its flush. */
const STORED_BEFORE_ANSWERED = { wait_for_async_insert: 1 } as const;

function throughMove<Request extends InsertRequest | QueryRequest>({
  request,
  state,
}: {
  request: Request;
  state: OrganizationMoveState;
}): Request {
  const { writeDatabase, writeRole, organizationId } = state;
  const text = "sql" in request ? request.sql : request.table;
  if (writeDatabase !== null && namesDatabase({ text })) {
    throw new Error(
      `A write of organisation "${organizationId}" names its database itself while the ` +
        "organisation moves between servers; it must use the connection's own database.",
    );
  }
  const sent = {
    ...request,
    ...(writeDatabase === null ? {} : { writeDatabase }),
    ...(writeRole === null ? {} : { writeRole }),
  };
  if ("sql" in request) return sent;
  return { ...sent, settings: { ...request.settings, ...STORED_BEFORE_ANSWERED } };
}
