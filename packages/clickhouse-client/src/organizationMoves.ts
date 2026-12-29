import {
  ClickHouseWritesHeldError,
  OrganizationMoveUnknownError,
} from "./organizationMoveErrors.ts";
import { isMoveFenceRefusal, isWriteDenied, namesDatabase } from "./organizationMoveFence.ts";
import type { AbortSignalLike, InsertRequest, QueryRequest } from "./query.ts";
import { byStatementRoute, type StatementRouteKey } from "./routingDriver.ts";
import { PLATFORM_TENANT } from "./tenancy.ts";

/**
 * What each process knows of the organizations that can move between ClickHouse servers, and the
 * gate their writes pass. At most one server accepts an organization's writes at any time.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */

/** `open`: writes run. `held`: writes wait for the organization's other server. */
export type OrganizationMovePhase = "open" | "held";

/**
 * One organization with a staged route, or one placement, as Postgres last recorded it. A
 * placement's record is the move of a group of organizations to it or back from it (ADR-294).
 */
export interface OrganizationMoveState {
  /** The organization, or the placement by its reserved id. */
  readonly organizationId: string;
  /** Of a placement: the organizations of the group that moves now, or that moved last. */
  readonly members?: readonly string[];
  /** Grows with every recorded change, so a report names exactly the state it followed. */
  readonly number: number;
  readonly phase: OrganizationMovePhase;
  /** The database of aliases its writes go through; null writes to the server's own database. */
  readonly writeDatabase: string | null;
  /** The role its writes name on a managed server; null writes with the user's default role. */
  readonly writeRole: string | null;
  /** The role of writes that the hold does not close, while the default role has no rights. */
  readonly returnRole?: string | null;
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
  /** The placements this process holds a live route for: any organization may move to one. */
  readonly placements?: readonly string[];
  /** Forgets each organization's recorded placement this process keeps, as a group moves. */
  readonly forgetRecorded?: () => void;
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

/** One write that runs now, by its organization and the number of the state it started under. */
interface RunningWrite {
  readonly number: number;
  readonly organizationId: string;
}

interface Followed {
  readonly id: string;
  /** Null for a placement, whose route is live and which organizations join one by one. */
  readonly server: StagedServer | null;
  state: OrganizationMoveState | undefined;
  /** When the record was last read, by the clock that never steps. */
  readAt: number;
  /** The database or role the server itself refused, before Postgres told this process of it. */
  closedName: string | null;
  readonly running: Set<RunningWrite>;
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

/** What a write names to go through a move; both null where it goes to the server directly. */
type WriteWay = Pick<OrganizationMoveState, "writeDatabase" | "writeRole">;

const DIRECT: WriteWay = { writeDatabase: null, writeRole: null };

/** One write's admission: its way, the record that decides it, and the call that ends it. */
interface Admission {
  readonly way: WriteWay;
  readonly entry: Followed;
  /** The number of each record the write was admitted under. */
  readonly numbers: ReadonlyMap<Followed, number>;
  readonly end: () => void;
}

/** Which server serves an organization now, by the name its statements are counted under. */
type TargetOf = (organizationId: string) => Promise<string>;

/** The organization of one write, and the server it is on where a way depends on it. */
interface Writer {
  readonly organizationId: string;
  readonly target: string | undefined;
}

export class OrganizationMoves {
  private readonly followed = new Map<string, Followed>();
  private readonly placements = new Map<string, Followed>();
  private readonly forgetRecorded: () => void;
  private readonly routes: Map<string, string>;
  private readonly whileHeld: "wait" | "refuse";
  private readonly limits: HeldWriteLimits;
  private readonly now: () => number;

  private constructor(options: OrganizationMovesOptions) {
    this.routes = options.routes;
    this.whileHeld = options.whileHeld;
    this.forgetRecorded = options.forgetRecorded ?? (() => undefined);
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.now = options.monotonicNow ?? (() => globalThis.performance.now());
    for (const server of options.staged) {
      // An organization's live route wins over its staged one, whatever is recorded.
      if (this.routes.has(server.organizationId)) continue;
      this.followed.set(server.organizationId, followedOf({ id: server.organizationId, server }));
    }
    for (const id of options.placements ?? []) {
      this.placements.set(id, followedOf({ id, server: null }));
    }
  }

  static create(options: OrganizationMovesOptions): OrganizationMoves {
    return new OrganizationMoves(options);
  }

  /** The organizations and placements to read the record of; none, and nothing is ever read. */
  organizationIds(): readonly string[] {
    return [...this.followed.keys(), ...this.placements.keys()];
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
      const { organizationId, number } = state;
      const entry = this.followed.get(organizationId) ?? this.placements.get(organizationId);
      if (entry === undefined || number < (entry.state?.number ?? 0)) continue;
      const now = this.now();
      const isNew = entry.state?.number !== number;
      const changed = isNew || isStale({ entry, now });
      entry.state = state;
      entry.readAt = now;
      if (entry.server !== null) this.routeTo({ server: entry.server, state });
      else if (isNew) this.forgetRecorded();
      if (changed) for (const wake of Array.from(entry.waiting)) wake();
      for (const wake of Array.from(entry.readers)) wake();
    }
  }

  private routeTo({ server, state }: { server: StagedServer; state: OrganizationMoveState }): void {
    if (state.recordedLabel === server.label) this.routes.set(state.organizationId, server.url);
    else this.routes.delete(state.organizationId);
  }

  /** The records without which direct writes wait now: never read, or read too long ago. */
  unreadRecords(): readonly string[] {
    const now = this.now();
    return [...this.followed.values(), ...this.placements.values()]
      .filter((entry) => isUnreadAt({ entry, now }))
      .map(({ id }) => id);
  }

  /**
   * The same before and after a read that no switch fell into. Null while a move is prepared or
   * held, or its record is not known: every process follows a prepared move before its switch.
   */
  mark(): string | null {
    const entries = [...this.followed.values(), ...this.placements.values()];
    const now = this.now();
    const isQuiet = entries.every((entry) => isAtRest(entry) && !isStale({ entry, now }));
    return isQuiet ? entries.map(({ id, state }) => `${id}:${state?.number}`).join(" ") : null;
  }

  /** What this process now follows; a record that was never read is left out. */
  reports(): readonly OrganizationMoveReport[] {
    return [...this.followed.values(), ...this.placements.values()].flatMap((entry) => {
      const { id, state, running } = entry;
      if (state === undefined) return [];
      const { number } = state;
      const earlier = [...running].filter(
        (write) =>
          write.number !== number && isMoving({ entry, organizationId: write.organizationId }),
      );
      return [{ organizationId: id, number, earlierWrites: earlier.length }];
    });
  }

  /** Whether this process may not know yet that the organization moved: never where it cannot. */
  isUnread({ organizationId }: { organizationId: string }): boolean {
    const now = this.now();
    return this.entriesOf({ organizationId }).some((entry) => isUnreadAt({ entry, now }));
  }

  /**
   * Refuses a read whose organization can have moved since the record was last read: the server it
   * would go to can be the one that was left. A record on its first read is waited for.
   */
  async assertReadable({
    request,
    organizationOf,
  }: {
    request: StatementRouteKey & Pick<QueryRequest, "signal" | "waitsUntil">;
    organizationOf: (tenantId: string) => Promise<string>;
  }): Promise<void> {
    if (this.unreadRecords().length === 0) return;
    const organizationId = await routedOrganizationOf({ request, organizationOf });
    if (organizationId === undefined) return;
    const { signal } = request;
    const withinMs = this.waitEndOf(request) - this.now();
    const first = this.entriesOf({ organizationId }).filter(({ state }) => state === undefined);
    await Promise.all(first.map(({ readers }) => woken({ by: readers, withinMs, signal })));
    if (!this.isUnread({ organizationId })) return;
    if (this.whileHeld === "refuse") throw new ClickHouseWritesHeldError(organizationId);
    throw new OrganizationMoveUnknownError(organizationId);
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
    targetOf,
    run,
  }: {
    request: Request;
    organizationOf: (tenantId: string) => Promise<string>;
    /** Asked only while a group moves back from a placement. */
    targetOf?: TargetOf | undefined;
    run: (request: Request) => Promise<void>;
  }): Promise<void> {
    if (this.organizationIds().length === 0) return run(request);
    const organizationId = await routedOrganizationOf({ request, organizationOf });
    const entries = organizationId === undefined ? [] : this.entriesOf({ organizationId });
    if (organizationId === undefined || entries.length === 0) return run(request);

    const deadline = this.waitEndOf(request);
    const { signal } = request;
    for (;;) {
      const writer = await writerOf({ entries, organizationId, targetOf });
      const admission = admitted({ entries, writer, now: this.now() });
      if ("heldBy" in admission) {
        const rows = rowsOf(request);
        const entry = admission.heldBy;
        await this.waitForChange({ entry, organizationId, rows, deadline, signal });
        this.assertInTime({ request, organizationId });
        continue;
      }
      try {
        await run(throughMove({ request, admission, organizationId }));
        return;
      } catch (error) {
        const targetNow = async () => targetOf?.(organizationId);
        const asked = { admission, error, targetNow, deadline, signal };
        if (!(await this.isClosed(asked))) throw error;
        this.assertInTime({ request, organizationId });
      } finally {
        admission.end();
      }
    }
  }

  /** A busy process ends a wait late: the write is then refused, though it could run now. */
  private assertInTime({
    request: { waitsUntil = Infinity },
    organizationId,
  }: {
    request: Pick<QueryRequest, "waitsUntil">;
    organizationId: string;
  }): void {
    if (this.now() > waitsUntil) throw new ClickHouseWritesHeldError(organizationId);
  }

  /** When a statement that waits now stops waiting: its own limit, or this gate's if sooner. */
  private waitEndOf({ waitsUntil = Infinity }: Pick<QueryRequest, "waitsUntil">): number {
    return Math.min(this.now() + this.limits.waitMs, waitsUntil);
  }

  /**
   * The records an organization's writes follow: its own, or those of every placement, as any
   * group can name it. None for one with a server of its own that never moves.
   */
  private entriesOf({ organizationId }: { organizationId: string }): readonly Followed[] {
    const own = this.followed.get(organizationId);
    if (own !== undefined) return [own];
    const neverMoves = organizationId === PLATFORM_TENANT || this.routes.has(organizationId);
    return neverMoves ? [] : [...this.placements.values()];
  }

  /**
   * Whether a failed write was refused by a move. A dropped database or role is named in the
   * refusal. A denied right is not, so the record of the server that the write went to is read
   * once more and must have moved on: another placement's says nothing of it.
   */
  private async isClosed({
    admission: { way, entry, numbers },
    error,
    targetNow,
    deadline,
    signal,
  }: {
    admission: Admission;
    error: unknown;
    targetNow: () => Promise<string | undefined>;
    deadline: number;
    signal: AbortSignalLike | undefined;
  }): Promise<boolean> {
    const name = nameOf(way);
    if (name !== null && isMoveFenceRefusal({ error, name })) {
      entry.closedName = name;
      return true;
    }
    if (!isWriteDenied({ error })) return false;
    const target = await targetNow().catch(() => undefined);
    const all = [...numbers.keys()];
    const closed = all.find(({ id }) => id === target);
    await woken({ by: (closed ?? entry).readers, withinMs: deadline - this.now(), signal });
    // One that is on none of them now may have been moved off any of them meanwhile.
    return (closed === undefined ? all : [closed]).some(
      (each) => (each.state?.number ?? 0) > (numbers.get(each) ?? 0),
    );
  }

  private async waitForChange({
    entry,
    organizationId,
    rows,
    deadline,
    signal,
  }: {
    entry: Followed;
    organizationId: string;
    rows: number;
    deadline: number;
    signal: AbortSignalLike | undefined;
  }): Promise<void> {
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

function followedOf({ id, server }: Pick<Followed, "id" | "server">): Followed {
  return {
    id,
    server,
    state: undefined,
    readAt: 0,
    closedName: null,
    running: new Set(),
    waiting: new Set(),
    readers: new Set(),
    waitingRows: 0,
  };
}

function nameOf({ writeDatabase, writeRole }: WriteWay): string | null {
  return writeDatabase ?? writeRole;
}

function isStale({ entry, now }: { entry: Followed; now: number }): boolean {
  return now - entry.readAt > MOVE_RECORD_TRUSTED_MS;
}

/** Whether a move can have begun or ended that this process did not hear of. */
function isUnreadAt({ entry, now }: { entry: Followed; now: number }): boolean {
  return entry.state === undefined || isStale({ entry, now });
}

/** Whether no move is under way in a record: every write goes to its server directly. */
function isAtRest({ state }: Followed): boolean {
  if (state === undefined || state.phase !== "open") return false;
  return nameOf(state) === null && (state.returnRole ?? null) === null;
}

/** Whether a record is about the move of this organization, not of others on its placement. */
function isMoving({ entry, organizationId }: { entry: Followed; organizationId: string }): boolean {
  return entry.server !== null || entry.state?.members?.includes(organizationId) === true;
}

/** Whether a placement takes only writes that name a role: a group then moves back from it. */
function closesByRole({ server, state }: Followed): boolean {
  return server === null && (state?.writeRole ?? state?.returnRole ?? null) !== null;
}

/** The server an organization is on, looked up only where a way needs it, and of one moment. */
async function writerOf({
  entries,
  organizationId,
  targetOf,
}: {
  entries: readonly Followed[];
  organizationId: string;
  targetOf: TargetOf | undefined;
}): Promise<Writer> {
  for (;;) {
    if (targetOf === undefined || !entries.some(closesByRole)) {
      return { organizationId, target: undefined };
    }
    const numbers = entries.map(({ state }) => state?.number);
    const target = await targetOf(organizationId);
    if (entries.every(({ state }, index) => state?.number === numbers[index])) {
      return { organizationId, target };
    }
  }
}

/**
 * The way of one write under one record. While a group leaves a placement, its server takes no
 * write that names no role: the group names the one the move closes, the others the one it keeps.
 */
function wayOf({ entry, writer }: { entry: Followed; writer: Writer }): WriteWay {
  const { state, server, id } = entry;
  if (state === undefined) return DIRECT;
  const { writeDatabase, writeRole, returnRole = null } = state;
  if (server !== null) return { writeDatabase, writeRole };
  const isMember = isMoving({ entry, organizationId: writer.organizationId });
  if (!closesByRole(entry)) return isMember ? { writeDatabase, writeRole: null } : DIRECT;
  if (writer.target !== id) return DIRECT;
  return { writeDatabase: null, writeRole: isMember ? writeRole : (returnRole ?? writeRole) };
}

/** Whether a write must wait for this record to change, or to be read again. */
function mustWait({
  entry,
  way,
  organizationId,
  now,
}: {
  entry: Followed;
  way: WriteWay;
  organizationId: string;
  now: number;
}): boolean {
  const { state, closedName } = entry;
  if (state === undefined) return true;
  if (state.phase === "held" && isMoving({ entry, organizationId })) return true;
  const name = nameOf(way);
  return name === null ? isStale({ entry, now }) : name === closedName;
}

/** Admits a write under the current records, counted until it ends, or names one it waits for. */
function admitted({
  entries,
  writer,
  now,
}: {
  entries: readonly Followed[];
  writer: Writer;
  now: number;
}): Admission | { readonly heldBy: Followed } {
  const { organizationId } = writer;
  const ways = entries.map((entry) => ({ entry, way: wayOf({ entry, writer }) }));
  const held = ways.find(({ entry, way }) => mustWait({ entry, way, organizationId, now }));
  if (held !== undefined) return { heldBy: held.entry };
  const [first] = ways;
  const chosen = ways.find(({ way }) => nameOf(way) !== null) ?? first;
  if (chosen === undefined) throw new Error("A write is admitted under at least one record");
  const counted = entries.map((entry) => {
    const write = { number: entry.state?.number ?? 0, organizationId };
    entry.running.add(write);
    return () => entry.running.delete(write);
  });
  return {
    ...chosen,
    numbers: new Map(entries.map((entry) => [entry, entry.state?.number ?? 0])),
    end: () => {
      for (const end of counted) end();
    },
  };
}

/**
 * The organization a statement belongs to, in the order the driver routes by; undefined for one
 * that names no tenant, which only an installation-wide sweep sends.
 */
async function routedOrganizationOf({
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
  admission: { way, entry },
  organizationId,
}: {
  request: Request;
  admission: Admission;
  organizationId: string;
}): Request {
  const { writeDatabase, writeRole } = way;
  // An organization outside a group's move is written as if there were no placement.
  if (entry.server === null && nameOf(way) === null) return request;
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
