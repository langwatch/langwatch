/**
 * Moves one organization to its staged ClickHouse server, or back, while the platform runs: at
 * any time at most one server accepts its writes, and a driver that dies leaves it on the old one.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { type Instant, Temporal } from "@langwatch/time";

import { CopyBeginning } from "./organization-copy.began.ts";
import { CopyCutShortError, OrganizationCopyRefusedError } from "./organization-copy.errors.ts";
import type {
  AddedRows,
  LackingRows,
  MissingRows,
  ReturnedRows,
} from "./organization-copy.lacking.ts";
import type { LaterRows } from "./organization-copy.later.ts";
import type { ServerMemoryGate } from "./organization-copy.memory.ts";
import type { ReplacedRows } from "./organization-copy.plan.ts";
import { endsWithin, messageOf, pause } from "./organization-copy.replicas.ts";
import type { CopyWindow, OrganizationCopyReport } from "./organization-copy.report.ts";
import { isOwnMutation } from "./organization-copy.sql.ts";
import { endStoppedInserts } from "./organization-copy.stop.ts";
import type { CopyLimit } from "./organization-copy.ts";
import {
  type Choice,
  chooseRows,
  type Compared,
  deletesSince,
  insertsSince,
  withoutTables,
} from "./organization-move.choice.ts";
import {
  type ContentDifference,
  isToldByTime,
  lateRowsOf,
  partitionsHeldOf,
  type OrganizationMoveContents,
  type RecentRows,
  type SourceContents,
} from "./organization-move.contents.ts";
import type { MoveFence, MoveWay } from "./organization-move.fence.ts";
import { bringLateRows, type LateRows, missingRowsOf } from "./organization-move.late.ts";
import { type MoveMutation, type OrganizationMoveServer } from "./organization-move.server.ts";
import {
  laterInsertsOf,
  type PartitionsByTable,
  partsSeenBy,
  type SeenParts,
  together,
} from "./organization-move.touched.ts";
import { type AtSwitch, type Unseen, unseenByTheHold } from "./organization-move.unseen.ts";
import { MOST_KEYS } from "./organization-move.updated.ts";

export type MoveDirection = "out" | "back";

/** What the driver needs of the move's record in Postgres. */
export interface MoveLedger {
  read(): Promise<MoveRecord>;
  now(): Promise<Instant>;
  prepare(input: { from: MoveRecord; direction: MoveDirection; way: MoveWay }): Promise<number>;
  recordCopied(input: { direction: MoveDirection; since: Instant }): Promise<void>;
  hold(input: { number: number; forMs: number }): Promise<number>;
  renew(input: { number: number; forMs: number; maxMs: number }): Promise<void>;
  flip(input: {
    number: number;
    preparedNumber: number;
    label: string | null;
    goneAfterMs: number;
  }): Promise<{ heldForMs: number; notFollowing: readonly Follower[] }>;
  undo(input: { note: string }): Promise<boolean>;
  followers(input: { number: number; goneAfterMs: number }): Promise<readonly Follower[]>;
}

export interface MoveRecord {
  readonly number: number;
  readonly phase: "open" | "held";
  readonly writeDatabase: string | null;
  readonly writeRole: string | null;
  readonly direction: MoveDirection | null;
  readonly recordedLabel: string | null;
  readonly copiedSince: Instant | null;
  /** When it last switched between the same two servers, until a move the other way copies. */
  readonly switchedAt: Instant | null;
  /** Of a group: its organizations switched at different times, and `switchedAt` is the first. */
  readonly switchedApart?: boolean;
  readonly note: string | null;
}

export interface Follower {
  readonly processId: string;
  readonly role: string;
  readonly image: string;
  readonly state: "follows" | "behind" | "silent";
  readonly silentForMs: number;
}

/** Which copy a step asks for; the task builds it over the two servers' own access. */
export interface MoveCopyRequest {
  readonly kind: "full" | "delta" | "last" | "late";
  readonly tenantIds: readonly string[];
  readonly window: CopyWindow;
  readonly only?: readonly string[];
  /** The partitions written since the window began: the copy reads no other of these tables. */
  readonly written?: PartitionsByTable;
  /** The rows to copy of these tables, whatever the window says. */
  readonly later?: ReadonlyMap<string, LaterRows>;
  readonly replaced?: ReplacedRows;
  /** Of a full copy: the only partitions it copies, as the target holds the others already. */
  readonly again?: PartitionsByTable;
  /** Set where writes wait for the copy. */
  readonly limit?: CopyLimit;
  /** Ends the copy once the move may not write any more. */
  readonly signal?: AbortSignal | undefined;
}

export interface MoveCopy {
  plan(): Promise<OrganizationCopyReport>;
  /** `beforeRows` runs once what the copy replaces is deleted, before the first row is copied. */
  copy(hooks?: { beforeRows?: () => Promise<void> }): Promise<OrganizationCopyReport>;
  addLacking(input: { wanted: readonly LackingRows[] }): Promise<readonly AddedRows[]>;
  countLacking(input: { wanted: readonly LackingRows[] }): Promise<readonly MissingRows[]>;
  dropReturned(input: { returned: readonly ReturnedRows[] }): Promise<void>;
  dropHelperTables(): Promise<void>;
}

export interface MoveTiming {
  /** A process silent for longer has died: past its liveness kill and its longest statement. */
  readonly goneAfterMs: number;
  /** How long a live process may take to follow a prepared move before the driver names it. */
  readonly followWithinMs: number;
  /** How far ahead of now each renewal of the hold reaches, and how often it is renewed. */
  readonly holdForMs: number;
  readonly renewEveryMs: number;
  /**
   * The longest hold. An API request waits a little longer than this, and the shortest client of
   * the API that is ours gives up after 20 s.
   */
  readonly maxHoldMs: number;
  /**
   * The longest the hold waits for one insert of the last copy, or for a delete that still runs.
   * An insert takes 1 to 2 s on a busy server; one that waits for Keeper would outlast the hold.
   */
  readonly statementWithinMs: number;
  /** How long writes run on the old server between two holds. */
  readonly holdAgainAfterMs: number;
  /** How long what a try left on the servers may take to drop, while the lease is still held. */
  readonly leftoversWithinMs: number;
  /** How long after the switch the old server is watched for rows that came late. */
  readonly watchLateMs: number;
}

export const MOVE_TIMING: MoveTiming = {
  goneAfterMs: 20 * 60_000,
  followWithinMs: 90_000,
  holdForMs: 10_000,
  renewEveryMs: 2_000,
  maxHoldMs: 15_000,
  statementWithinMs: 5_000,
  holdAgainAfterMs: 60_000,
  leftoversWithinMs: 60_000,
  watchLateMs: 11 * 60_000,
};

/** How far back writes are looked for: their stamps come from another clock, or an earlier try. */
const DELTA_MARGIN_MS = 10 * 60_000;
/** Before any statement of any server. */
const EVER = Temporal.Instant.fromEpochMilliseconds(0);
/** Deltas before the hold: each is shorter than the one before, until one is short enough. */
const MOST_DELTAS = 6;
const SHORT_DELTA_MS = 60_000;
/** The last deltas are compared however long they took, so what differs can still be replaced. */
const ROUNDS_TO_REPLACE = 2;
/** A hold expected to take more than this part of its limit is never begun. */
const HOLD_SHARE = 0.7;
/** What closing is expected to take where it cannot be tried. */
const CLOSE_EXPECTED_MS = 5_000;
/** The close of a hold also waits for an insert that runs, which takes 1 to 2 s when busy. */
const INSERT_ENDS_WITHIN_MS = 2_000;
const CLOSE_MARGIN = 1.5;
/** The way that is made only to time its close; no opening of a move has this number. */
const TRIED_NUMBER = 0;
const MOST_HOLDS = 3;
/** How often one try compares both servers again after an estimate: that takes long. */
const MOST_COMPARED_AGAIN = 3;
/** Estimates before one hold: a delete in a table that the last one did not count makes another. */
const MOST_ESTIMATES = 12;
/** A row may bear a time from before the look at the parts that it came after. */
const ON_ITS_WAY_MS = 10_000;
const MUTATIONS_END_WITHIN_MS = 10 * 60_000;
/** A process reports each 15 s. */
const HEARD_OF_WITHIN_MS = 60_000;
/** How long the replicas may take to agree on a new database, role or right. */
const AGREE_WITHIN_MS = 60_000;

/** The move stopped before the switch; the organization is served and written where it was. */
export class OrganizationMoveStoppedError extends Error {
  readonly code = "organization_move_stopped";

  constructor(reason: string, options?: ErrorOptions) {
    super(`The move stopped and nothing was switched: ${reason}`, options);
    this.name = "OrganizationMoveStoppedError";
  }
}

/** The organization is served by its new server; the work that follows the switch did not end. */
export class OrganizationMoveUnfinishedError extends Error {
  readonly code = "organization_move_unfinished";

  constructor(reason: string, options?: ErrorOptions) {
    super(
      `The organization is switched, and the work after the switch did not end: ${reason}. Run the move again for the same organizations to bring late rows over`,
      options,
    );
    this.name = "OrganizationMoveUnfinishedError";
  }
}

/** Something changed during the hold that a new delta takes in, so the hold may be tried again. */
class HoldAgainError extends Error {
  constructor(
    message: string,
    /** What the next delta copies again whatever its time. */
    readonly replaced: ReplacedRows = new Map(),
  ) {
    super(message);
  }
}

export interface MoveEstimate {
  readonly expectedHoldMs: number;
  readonly allowedHoldMs: number;
  readonly parts: Readonly<Record<string, number>>;
  /** Whether a delete since the last comparison makes the hold compare whole partitions. */
  readonly isAfterDelete: boolean;
  /** What the estimate does not count. */
  readonly leavesOut?: string;
}

/** What reached the old server after the switch and is not on the new one. */
export interface LateChanges {
  /** Partitions that changed there and could not be brought over. */
  readonly late: readonly ContentDifference[];
  /** Tables with a late change that may not be on the new server, or where that is not known. */
  readonly unchecked: readonly string[];
  /** False where the time of the switch is not known, so late rows were not looked for. */
  readonly isLateWatched: boolean;
}

/** What is known of the rows at the end of a move. */
export interface FinishedChanges extends LateChanges {
  /** Rows of the old server that the new one lacks after every step, by table. */
  readonly missing: readonly MissingRows[];
}

/** What a server that was left has and the new one lacks, some time after the move ended. */
export interface LeftBehind {
  readonly switchedAt: Instant;
  readonly missing: readonly MissingRows[];
  /** Tables that a delete changed on the server that was left, or where that is not known. */
  readonly unchecked: readonly string[];
}

export interface MoveOutcome extends FinishedChanges {
  readonly heldForMs: number;
}

export interface OrganizationMoveOptions {
  readonly ledger: MoveLedger;
  readonly direction: MoveDirection;
  readonly label: string;
  /** The organization's id and those of its projects now: one can be made while the move runs. */
  readonly tenantIds: () => Promise<readonly string[]>;
  readonly source: OrganizationMoveServer;
  readonly target: OrganizationMoveServer;
  readonly fences: { readonly source: MoveFence; readonly target: MoveFence };
  readonly contents: OrganizationMoveContents;
  readonly copyOf: (request: MoveCopyRequest) => MoveCopy;
  /** Holds the work before the hold back while a server has little memory left. */
  readonly memory?: Pick<ServerMemoryGate, "assertReadable" | "untilRoom">;
  readonly say: (line: string) => void;
  readonly timing?: Partial<MoveTiming>;
  /** Aborted once the move no longer holds the upgrade lease: an upgrade may run from then on. */
  readonly signal?: AbortSignal | undefined;
  /** Called as each step ends, so a test can stop the driver there. */
  readonly afterStep?: (step: MoveStep) => Promise<void>;
  /**
   * When a full copy began that did not end. The rows it brought over stay where both servers hold
   * the same, and the first delta takes what was written since.
   */
  readonly copyBeganAt?: Instant | undefined;
}

export type MoveStep = "copied" | "prepared" | "held" | "closed" | "last copy" | "switched";

/** The organization's writes go through `way` since the move's `number`. */
interface Opened {
  readonly number: number;
  readonly way: MoveWay;
}

/** What the deltas before the hold leave for it. */
interface CaughtUp {
  /** Rows written before this are on the target already. */
  readonly since: Instant;
  readonly compared: Compared;
}

type Prepared = Opened & CaughtUp;

export class OrganizationMove {
  private readonly timing: MoveTiming;
  private readonly goneAfterMs: number;
  private readonly say: (line: string) => void;
  /** What the source held at the last comparison of each partition; its writes stop there. */
  private readonly held = new Map<string, { rows: number; hash: string }>();
  /** Deletes and updates the target has: they ended on the source before its rows were copied. */
  private readonly repeated = new Set<string>();
  /** Every tenant of the organization this run has seen, one deleted meanwhile included. */
  private readonly tenants = new Set<string>();
  private targetTables: ReadonlySet<string> = new Set();
  /** How long closing the old server is expected to take. */
  private closeMs = CLOSE_EXPECTED_MS;
  /** Set as the hold ends. */
  private atSwitch: AtSwitch | undefined;
  private hasSwitched = false;

  private constructor(private readonly options: OrganizationMoveOptions) {
    this.timing = { ...MOVE_TIMING, ...options.timing };
    // A server that stays closed needs no wait for a process that only fell silent.
    this.goneAfterMs = options.fences.source.staysClosed
      ? Math.min(this.timing.goneAfterMs, HEARD_OF_WITHIN_MS)
      : this.timing.goneAfterMs;
    this.say = options.say;
  }

  static create(options: OrganizationMoveOptions): OrganizationMove {
    return new OrganizationMove(options);
  }

  /**
   * Runs the move from wherever an earlier run left it. Until the switch every failure opens the
   * organization again on the server it was on; after it, running again only brings late rows over.
   */
  async run(): Promise<MoveOutcome> {
    const { ledger } = this.options;
    const record = await ledger.read();
    this.assertServedHere(record);
    if (this.isSwitched(record)) {
      this.assertOneSwitch(record);
      this.hasSwitched = true;
      this.say(
        "Already switched by an earlier run: this one brings late rows over and drops leftovers",
      );
      const { switchedAt } = record;
      return { heldForMs: 0, ...(await this.finish({ switchedAt, isWatched: false })) };
    }
    await this.assertReadable();
    await this.options.fences.source.assertReady();
    await this.options.fences.target.assertReady();
    await this.undo({ note: "Opened again by a new run of the move" });
    await this.copyInFull({ record });
    const preparedAt = await this.prepare();
    try {
      const outcome = await this.switchWithin({ preparedAt });
      // The step may take minutes, and a row written meanwhile is late as well.
      const switchedAt = await ledger.now();
      await this.options.afterStep?.("switched");
      return { ...outcome, ...(await this.finish({ switchedAt, isWatched: true })) };
    } catch (error) {
      if (!this.isSwitched(await ledger.read())) {
        await this.openAgain({ note: messageOf(error) });
        this.say("Opened again on the server it was on");
        await this.dropLeftovers().catch((left: unknown) => {
          this.say(`Leftovers of this try may stay until the next run: ${messageOf(left)}`);
        });
      }
      throw error;
    }
  }

  /** Opens the organization on the server that serves it, and drops what earlier runs left. */
  async undo({ note }: { note: string }): Promise<void> {
    await this.openAgain({ note });
    // A process that has not read this yet is refused, holds its write, and reads it within 1 s.
    await this.dropLeftovers();
  }

  private async openAgain({ note }: { note: string }): Promise<void> {
    const { ledger, fences } = this.options;
    const serving = this.isSwitched(await ledger.read()) ? fences.target : fences.source;
    await OrganizationMove.reopen({ ledger, serving, note });
  }

  /** A replica that is away never answers, and an upgrade waits for the lease all that time. */
  private dropLeftovers(): Promise<void> {
    const { source, target } = this.options.fences;
    return endsWithin({
      what: "the servers to drop what the move made",
      withinMs: this.timing.leftoversWithinMs,
      work: async () => {
        await source.dropAll();
        await target.dropAll();
      },
    });
  }

  /**
   * Opens the organization with the server that serves it alone: the other one may be down. Once
   * `signal` is aborted it changes nothing more: the record may be another run's by then.
   */
  static async reopen({
    ledger,
    serving,
    note,
    signal,
  }: {
    ledger: Pick<MoveLedger, "undo">;
    serving: Pick<MoveFence, "openDirect">;
    note: string;
    signal?: AbortSignal | undefined;
  }): Promise<void> {
    signal?.throwIfAborted();
    await endsWithin({
      what: "the server to give the app its writes back",
      withinMs: 2 * AGREE_WITHIN_MS,
      work: () => serving.openDirect({ timeoutMs: AGREE_WITHIN_MS }),
    });
    signal?.throwIfAborted();
    await ledger.undo({ note });
  }

  /** Drops what moves made on one server, which keeps no lease where it does not answer. */
  static dropWays({ fence }: { fence: MoveFence }): Promise<void> {
    return endsWithin({
      what: "the server to drop what the move made",
      withinMs: MOVE_TIMING.leftoversWithinMs,
      work: () => fence.dropAll(),
    });
  }

  /** The rows of an organization that a third server serves are on neither of these two. */
  private assertServedHere({ recordedLabel }: MoveRecord): void {
    if (recordedLabel === null || recordedLabel === this.options.label) return;
    throw new OrganizationMoveStoppedError(
      `the organization is served by the server labelled ${recordedLabel}, not ${this.options.label}`,
    );
  }

  /**
   * Deletes of the app on the server in use are repeated and told apart by the time of the switch.
   * By that of another organization, one from an earlier stay would delete rows stored since.
   */
  private assertOneSwitch({ switchedApart = false }: MoveRecord): void {
    if (!switchedApart) return;
    throw new OrganizationMoveStoppedError(
      "these organizations switched at different times, so each switch needs a run of its own",
    );
  }

  private async readTenants(): Promise<void> {
    for (const id of await this.options.tenantIds()) this.tenants.add(id);
  }

  private assertLeased(): void {
    if (this.options.signal?.aborted === true) throw this.leaseLost();
  }

  /** Work that the loss of the lease ends, and that then fails by that name. */
  private async whileLeased<Result>(
    work: (signal: AbortSignal | undefined) => Promise<Result>,
  ): Promise<Result> {
    this.assertLeased();
    try {
      const result = await work(this.options.signal);
      this.options.signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (this.options.signal?.aborted !== true) throw error;
      throw this.leaseLost(`: ${messageOf(error)}`);
    }
  }

  private leaseLost(how = ""): Error {
    const reason = `the upgrade lease was lost, so an upgrade may run${how}`;
    const Stopped = this.hasSwitched
      ? OrganizationMoveUnfinishedError
      : OrganizationMoveStoppedError;
    return new Stopped(reason, { cause: this.options.signal?.reason });
  }

  /** How long the hold would take now, measured with reads only: nothing is written. */
  async estimate(): Promise<MoveEstimate> {
    const { ledger } = this.options;
    await this.assertReadable();
    await this.readTenants();
    const record = await ledger.read();
    this.assertServedHere(record);
    // As a hold would find it a minute after the last comparison; no server is written to.
    const { source, target, contents, copyOf } = this.options;
    const since = (await ledger.now()).subtract({ milliseconds: SHORT_DELTA_MS });
    const from = earlier(since);
    const [seen, older, there] = await Promise.all([
      partsSeenBy({ server: source, until: since }),
      partsSeenBy({ server: source, until: earlier(from) }),
      partsSeenBy({ server: target }),
    ]);
    const [tenantIds, none] = [[...this.tenants], new Map()];
    const compared = {
      seen: { source: seen, target: there },
      older: { source: older, target: there },
      since: textOf(from),
      tenantIds,
      differing: none,
      onlyLately: none,
    };
    const began = performance.now();
    const choice = await this.choose({ since, compared });
    const findMs = performance.now() - began;
    const { written, later, recent, full, now } = choice;
    const inserts = await insertsSince({ compared, now, target });
    const only = [...written.keys()];
    const request = { kind: "last", tenantIds, window: windowFrom(since), only } as const;
    const copyMs = await timed(() => copyOf({ ...request, written, later }).plan());
    const rows = { since: compared.since, inserts };
    const compareMs = await timed(async () => {
      const most = await contents.readSource({ tenantIds, recent, full, rows });
      this.say(describeRecent({ most, since: compared.since }));
    });
    const times = { closeMs: this.closeMs, findMs, copyMs, compareMs };
    const leavesOut = "it reads the old server alone, and the time to write is not in it";
    return { ...this.estimateOf({ choice, ...times }), leavesOut };
  }

  /**
   * The last look of a move once more, any time after it: a process that followed no move can have
   * written to the server that was left since. It reads both servers and writes nothing.
   */
  async check(): Promise<LeftBehind> {
    await this.assertReadable();
    await this.readTenants();
    const record = await this.options.ledger.read();
    const { switchedAt } = record;
    if (switchedAt === null || !this.isSwitched(record)) {
      throw new OrganizationMoveStoppedError(
        "no switch to that server is recorded that this could check",
      );
    }
    this.assertOneSwitch(record);
    const { missing, unsure } = await this.missingRows({ switchedAt });
    const changed = await this.changedLate({ switchedAt });
    return { switchedAt, missing, unchecked: [...new Set([...unsure, ...changed])] };
  }

  /** Whatever a server does not let the move read stops it here, before anything is changed. */
  private async assertReadable(): Promise<void> {
    const { source, target } = this.options;
    for (const [side, server] of Object.entries({ old: source, new: target })) {
      await server.assertReadable().catch((error: unknown) => {
        const reason = `the ${side} server: ${messageOf(error)}`;
        throw new OrganizationMoveStoppedError(reason, { cause: error });
      });
    }
    this.targetTables = new Set(await target.movedTables());
    await this.options.memory?.assertReadable().catch((error: unknown) => {
      throw new OrganizationMoveStoppedError(messageOf(error), { cause: error });
    });
  }

  private isSwitched({ recordedLabel }: MoveRecord): boolean {
    return recordedLabel === this.destinationLabel();
  }

  private destinationLabel(): string | null {
    return this.options.direction === "out" ? this.options.label : null;
  }

  /** The first copy, which takes the longest and holds nothing up; a later run builds on it. */
  private async copyInFull({ record }: { record: MoveRecord }): Promise<void> {
    const { ledger, direction, copyOf, source, target } = this.options;
    await this.readTenants();
    const [organizationId = ""] = this.tenants;
    // A delta that ran is no better: its rows would land beside those of the next one.
    await endStoppedInserts({ source, target, database: target.database, organizationId });
    if (record.copiedSince !== null && record.direction === direction) return;
    if (record.switchedAt !== null) {
      // The server it left has its rows of then: the first delta starts there, and what is not
      // there any more differs and is copied again.
      await ledger.recordCopied({ direction, since: record.switchedAt });
      this.say("The server it left still has its old rows: only what changed since is copied");
      return;
    }
    // One that began before the copy and ends in the middle of it is in no delta.
    const { mutations } = await source.mutationsSince({
      since: EVER,
      tenantIds: [...this.tenants],
    });
    await this.waitForMutations({ mutations, withinMs: MUTATIONS_END_WITHIN_MS });
    await this.readTenants();
    const now = await ledger.now();
    const beginning = this.beginningOf();
    const since = (await this.copyBeganBefore({ now, beginning })) ?? now;
    await source.settle({ tables: await source.movedTables() });
    const again = since === now ? undefined : await this.notCopiedYet({ since });
    const full = { kind: "full", window: {}, ...(again === undefined ? {} : { again }) } as const;
    const report = await this.whileLeased((signal) =>
      copyOf({ ...full, tenantIds: [...this.tenants], signal }).copy({
        // Rows from before this copy are gone by then, so a later run may trust what it finds.
        beforeRows: async () => beginning?.save({ at: since }),
      }),
    );
    this.say(`Full copy ended; ${report.shortfalls.length} tables still behind`);
    await ledger.recordCopied({ direction, since });
    await beginning?.drop();
    await this.options.afterStep?.("copied");
  }

  /** Where the time a first copy began is kept; the way back deletes what is there, always. */
  private beginningOf(): CopyBeginning | undefined {
    const { direction, target } = this.options;
    const [organizationId = ""] = this.tenants;
    if (direction !== "out") return undefined;
    return new CopyBeginning({ client: target.client, database: target.database, organizationId });
  }

  /** When an earlier full copy began that was not recorded; the earliest time that is known. */
  private async copyBeganBefore({
    now,
    beginning,
  }: {
    now: Instant;
    beginning: CopyBeginning | undefined;
  }): Promise<Instant | undefined> {
    const { copyBeganAt: told } = this.options;
    if (told !== undefined && beginning === undefined) {
      throw new OrganizationMoveStoppedError("only the first copy to the staged server goes on");
    }
    if (told !== undefined && told.epochMilliseconds > now.epochMilliseconds) {
      throw new OrganizationMoveStoppedError(`the copy cannot have begun at ${textOf(told)}`);
    }
    const kept = await beginning?.read();
    if (told === undefined || kept === undefined) return kept ?? told;
    return kept.epochMilliseconds < told.epochMilliseconds ? kept : told;
  }

  /**
   * The partitions an earlier full copy did not bring over: both servers are compared as a whole.
   * One that differs only in rows the first delta copies counts as there.
   */
  private async notCopiedYet({ since }: { since: Instant }): Promise<PartitionsByTable> {
    const { contents } = this.options;
    this.say(`A copy began at ${textOf(since)}: both servers are compared, to copy only the rest`);
    const { differences, onlyLately } = await this.whileLeased(() =>
      contents.differences({
        tenantIds: [...this.tenants],
        withLimits: true,
        since: textOf(earlier(since)),
      }),
    );
    const late = namedIn(onlyLately);
    const again = namedIn(
      differences.filter(({ table, partition }) => late.get(table)?.includes(partition) !== true),
    );
    this.say(`To be copied: ${again.size === 0 ? "nothing" : describeNamed(again)}`);
    // One that was not compared is not named, and is copied as a whole.
    const same = contents.tables.map(({ table }): [string, string[]] => [table, []]);
    return together(new Map(same), again);
  }

  /**
   * Closes a second way that has the same tables and no writer, to learn how long a close takes
   * on this server. A managed server's close drops a role, which a trial would tell little about.
   */
  private async timeClose(): Promise<void> {
    const { source } = this.options.fences;
    if (source.refusesDirectWrites) return;
    const timeoutMs = AGREE_WITHIN_MS;
    try {
      const way = await source.open({ number: TRIED_NUMBER, timeoutMs });
      const tookMs = await timed(() => source.close({ way, timeoutMs }));
      this.closeMs = tookMs * CLOSE_MARGIN + INSERT_ENDS_WITHIN_MS;
      this.say(`Closing the old server took ${seconds(tookMs)} in a trial`);
    } catch (error) {
      await this.dropLeftovers().catch(() => undefined);
      throw error;
    }
  }

  /** Sends the organization's writes through the move's own way and waits until all follow. */
  private async prepare(): Promise<Opened> {
    const { ledger, fences, direction } = this.options;
    await this.timeClose();
    const from = await ledger.read();
    const timeoutMs = AGREE_WITHIN_MS;
    const way = await fences.source.open({ number: from.number + 1, timeoutMs });
    const number = await ledger.prepare({ from, direction, way });
    try {
      await this.waitForFollowers({ number });
      await fences.source.closeDirect({ timeoutMs });
      // Closed for as long as the organization was not served there.
      await fences.target.openDirect({ timeoutMs });
    } catch (error) {
      await this.undo({ note: messageOf(error) });
      throw error;
    }
    this.say(`Prepared: every process writes through ${way.writeDatabase ?? way.writeRole}`);
    await this.options.afterStep?.("prepared");
    return { number, way };
  }

  /**
   * Waits for every process that may still write. One that fell silent is waited for until it
   * must have died, since it can wake with a write no database refuses; one that is alive and
   * does not follow never will, so the move stops and names it.
   */
  private async waitForFollowers({ number }: { number: number }): Promise<void> {
    const { goneAfterMs } = this;
    const { ledger } = this.options;
    const behindSince = new Map<string, number>();
    let saidSilent = "";
    for (;;) {
      this.assertLeased();
      const serving = await ledger.followers({ number, goneAfterMs });
      const waiting = serving.filter(({ state }) => state !== "follows");
      if (waiting.length === 0) {
        this.say(`Processes that follow the move: ${countedByRole(serving)}`);
        return;
      }
      saidSilent = this.saySilent({ waiting, said: saidSilent });
      const never = this.behindTooLong({ waiting, behindSince });
      if (never.length > 0) throw notFollowed(never);
      await pause(500);
    }
  }

  /** Names the silent processes once for each change of them; answers the names it said last. */
  private saySilent({ waiting, said }: { waiting: readonly Follower[]; said: string }): string {
    const silent = waiting.filter(({ state }) => state === "silent");
    const names = silent.map(({ processId }) => processId).join(", ");
    if (names === said || names === "") return names;
    const left = silent.map(({ silentForMs }) => this.goneAfterMs - silentForMs);
    const longest = seconds(Math.max(0, ...left));
    this.say(`Waiting up to ${longest} until silent processes have died: ${names}`);
    return names;
  }

  /** The live processes that did not follow for longer than one may take. */
  private behindTooLong({
    waiting,
    behindSince,
  }: {
    waiting: readonly Follower[];
    behindSince: Map<string, number>;
  }): Follower[] {
    const now = performance.now();
    const behind = waiting.filter(({ state }) => state === "behind");
    const ids = new Set(behind.map(({ processId }) => processId));
    for (const id of behindSince.keys()) if (!ids.has(id)) behindSince.delete(id);
    for (const id of ids) behindSince.set(id, behindSince.get(id) ?? now);
    return behind.filter(
      ({ processId }) => now - (behindSince.get(processId) ?? now) > this.timing.followWithinMs,
    );
  }

  /** Deltas until the rest is small, then the hold; a change it cannot take in repeats both. */
  private async switchWithin({
    preparedAt,
  }: {
    preparedAt: Opened;
  }): Promise<{ heldForMs: number }> {
    let prepared = preparedAt;
    let replaced: ReplacedRows = new Map();
    for (let attempt = 1; ; attempt += 1) {
      try {
        const caughtUp = await this.catchUpWithin({ replaced });
        return await this.hold({ prepared: { ...prepared, ...caughtUp } });
      } catch (error) {
        if (!(error instanceof HoldAgainError) || attempt >= MOST_HOLDS) throw error;
        this.say(`Writes run again on the old server, and the move tries again: ${error.message}`);
        await this.undo({ note: error.message });
        await pause(this.timing.holdAgainAfterMs);
        replaced = error.replaced;
        prepared = await this.prepare();
      }
    }
  }

  /**
   * What the deltas leave for a hold that is short enough. A delete that came since makes the
   * comparison longer: a long one is caught up with, and each one is in the last estimate.
   */
  private async catchUpWithin({ replaced }: { replaced: ReplacedRows }): Promise<CaughtUp> {
    let caughtUp = await this.catchUp({ replaced });
    let comparedAgain = 0;
    for (let round = 1; ; round += 1) {
      const estimate = await this.rehearse(caughtUp);
      const isTooLong = estimate.expectedHoldMs > estimate.allowedHoldMs;
      const mayCompare = comparedAgain < MOST_COMPARED_AGAIN;
      if (estimate.differing.size > 0 && mayCompare) {
        comparedAgain += 1;
        const names = describeNamed(estimate.differing);
        this.say(`Older rows still differ after the trial, copied again before the hold: ${names}`);
        caughtUp = await this.catchUp({ replaced: estimate.differing });
        continue;
      }
      if (isTooLong && estimate.isAfterDelete && mayCompare) {
        comparedAgain += 1;
        this.say(`${describeEstimate(estimate)}, after a delete: both servers are compared again`);
        caughtUp = await this.catchUp({ replaced: new Map() });
        continue;
      }
      this.say(describeEstimate(estimate));
      if (isTooLong) {
        throw new OrganizationMoveStoppedError(
          `the hold would take about ${seconds(estimate.expectedHoldMs)}, over the ${seconds(estimate.allowedHoldMs)} it may`,
        );
      }
      const isOutdated = await this.isOutdated({ caughtUp, estimate });
      if (!isOutdated) return caughtUp;
      if (round >= MOST_ESTIMATES) {
        throw new OrganizationMoveStoppedError(
          `deletes or updates came after each of ${MOST_ESTIMATES} estimates of the hold`,
        );
      }
      this.say("Deletes or updates came after the estimate: it is made again");
    }
  }

  /**
   * Whether a delete or an update came that the estimate does not count. It counts one of anybody
   * by the partitions it changed, as the hold compares those as a whole. One of the organization is
   * repeated now, not while writes wait, and what that takes has to fit into the hold as well.
   */
  private async isOutdated({
    caughtUp: { since, compared },
    estimate: { broken: counted, expectedHoldMs, allowedHoldMs },
  }: {
    caughtUp: CaughtUp;
    estimate: MoveEstimate & { readonly broken: PartitionsByTable };
  }): Promise<boolean> {
    const { source, target, contents } = this.options;
    const began = performance.now();
    await this.repeatMutations({ since, withinMs: AGREE_WITHIN_MS });
    const look = () => deletesSince({ source, target, tables: contents.tables, compared });
    const deadline = performance.now() + MUTATIONS_END_WITHIN_MS;
    let { broken, running } = await look();
    if (running.length > 0) this.say(`Waiting for deletes or updates of ${running.join(", ")}`);
    while (running.length > 0 && performance.now() < deadline) {
      this.assertLeased();
      await pause(500);
      ({ broken, running } = await look());
    }
    const isCounted = [...broken].every(([table, partitions]) =>
      partitions.every((partition) => counted.get(table)?.includes(partition) === true),
    );
    return !isCounted || expectedHoldMs + (performance.now() - began) > allowedHoldMs;
  }

  /**
   * Brings the target up to date while writes run, and compares every partition: rows deleted or
   * changed on the source are repeated there, and a partition that still differs is copied again.
   */
  private async catchUp(asked: { replaced: ReplacedRows }): Promise<CaughtUp> {
    const { ledger, source, direction, copyOf } = this.options;
    let { replaced } = asked;
    for (let round = 1; round <= MOST_DELTAS; round += 1) {
      this.assertLeased();
      await this.readTenants();
      const { copiedSince } = await ledger.read();
      if (copiedSince === null) throw new OrganizationMoveStoppedError("no full copy is recorded");
      await this.whileLeased(async (signal) => this.options.memory?.untilRoom(signal));
      const began = performance.now();
      const since = await ledger.now();
      await source.settle({ tables: await source.movedTables() });
      const settledAt = performance.now();
      const seen = await partsSeenBy({ server: source });
      const { incomplete } = await this.repeatMutations({
        since: copiedSince,
        signal: this.options.signal,
      });
      const repeatedAt = performance.now();
      const replacedNow = new Map([...replaced, ...inFull(incomplete)]);
      const changed = await source.changedSince({ since: earlier(copiedSince) });
      await this.whileLeased((signal) =>
        copyOf({
          kind: "delta",
          tenantIds: [...this.tenants],
          window: windowFrom(copiedSince),
          only: [...new Set([...changed.keys(), ...replacedNow.keys()])],
          replaced: replacedNow,
          signal,
        }).copy(),
      );
      replaced = new Map();
      await ledger.recordCopied({ direction, since });
      const ended = performance.now();
      const tookMs = ended - began;
      const parts = [
        `waiting for the replicas ${seconds(settledAt - began)}`,
        `deletes and updates ${seconds(repeatedAt - settledAt)}`,
        `copying ${seconds(ended - repeatedAt)}`,
      ];
      this.say(`Delta ${round} took ${seconds(tookMs)} (${parts.join(", ")})`);
      if (tookMs > SHORT_DELTA_MS && round < MOST_DELTAS - ROUNDS_TO_REPLACE) continue;

      const { compared, settled } = await this.compareSince({ since, seen });
      if (settled.length === 0) return { since, compared };
      replaced = namedIn(settled);
      this.say(`Different after a delta, copied again: ${describeDifferences(settled)}`);
    }
    throw new OrganizationMoveStoppedError(
      `the servers still differ after ${MOST_DELTAS} deltas, in ${[...replaced.keys()].join(", ") || "tables that are written faster than they are copied"}`,
    );
  }

  /** Compares every partition after a delta; `settled` differ though no write explains it. */
  private async compareSince({ since, seen }: { since: Instant; seen: SeenParts }): Promise<{
    compared: Compared;
    settled: readonly ContentDifference[];
  }> {
    const { source, target, contents } = this.options;
    const from = earlier(since);
    const older = await this.partsFromBefore(earlier(from));
    const there = await partsSeenBy({ server: target });
    const tenantIds = [...this.tenants];
    const found = await contents.differences({ tenantIds, withLimits: true, since: textOf(from) });
    this.held.clear();
    this.remember(found.source);
    const recent = await source.changedSince({ since: from });
    const lately = namedIn(found.onlyLately);
    const isIn = (named: PartitionsByTable) => (each: ContentDifference) =>
      named.get(each.table)?.includes(each.partition) === true;
    const compared = {
      seen: { source: seen, target: there },
      older,
      since: textOf(from),
      tenantIds,
      differing: namedIn(found.differences.filter((each) => !isIn(lately)(each))),
      onlyLately: lately,
    };
    return { compared, settled: found.differences.filter((each) => !isIn(recent)(each)) };
  }

  /** Both servers' parts of then. */
  private async partsFromBefore(until: Instant): Promise<Record<"source" | "target", SeenParts>> {
    const { source, target } = this.options;
    const [old, there] = await Promise.all([
      partsSeenBy({ server: source, until }),
      partsSeenBy({ server: target, until }),
    ]);
    return { source: old, target: there };
  }

  private remember(contents: SourceContents): void {
    for (const [key, content] of contents) this.held.set(key, content);
  }

  /**
   * Repeats on the target what the app deleted or changed on the source. The full copy waited for
   * every one that began before it, so what is repeated from before it changes nothing there, and
   * rows written again since are in the window of the copy that follows.
   */
  private async repeatMutations({
    since,
    withinMs = MUTATIONS_END_WITHIN_MS,
    signal,
  }: {
    since: Instant;
    withinMs?: number;
    /** Set where writes wait: what was given up on repeats no statement afterwards. */
    signal?: AbortSignal | undefined;
  }) {
    const { source, target } = this.options;
    const tenantIds = [...this.tenants];
    const { mutations: all, incomplete } = await source.mutationsSince({
      since: earlier(since),
      tenantIds,
    });
    const keyOf = ({ table, id }: MoveMutation) => `${table} ${id}`;
    const mutations = all.filter(
      (mutation) => !isOwnMutation(mutation) && !this.repeated.has(keyOf(mutation)),
    );
    await this.waitForMutations({ mutations, withinMs });
    await target.repeat({ mutations, tenantIds, signal });
    for (const mutation of mutations) this.repeated.add(keyOf(mutation));
    if (mutations.length > 0) {
      this.say(`Repeated ${mutations.length} deletes and updates on the target`);
    }
    return { incomplete, repeated: mutations.length };
  }

  private async waitForMutations({
    mutations,
    withinMs,
  }: {
    mutations: readonly MoveMutation[];
    withinMs: number;
  }): Promise<void> {
    const deadline = performance.now() + withinMs;
    for (;;) {
      this.assertLeased();
      const left = await this.options.source.pendingOf({ mutations });
      if (left.length === 0) return;
      if (performance.now() > deadline) {
        throw new HoldAgainError(`deletes or updates still run on ${left.join(", ")}`);
      }
      await pause(250);
    }
  }

  /** What is copied and compared of the rows since the last comparison, as of now. */
  private async choose({ since, compared }: CaughtUp): Promise<Choice> {
    const { source, target, contents } = this.options;
    const changed = await source.changedSince({ since: earlier(since) });
    const tenantIds = [...this.tenants];
    return chooseRows({ source, target, tables: contents.tables, changed, compared, tenantIds });
  }

  /**
   * Does what the hold will do while writes still run, and times it: the rows it copies are copied
   * again in the hold, and what it finds different proves nothing yet.
   */
  private async rehearse(
    caughtUp: CaughtUp,
  ): Promise<MoveEstimate & { differing: PartitionsByTable; broken: PartitionsByTable }> {
    const { source, target, contents, copyOf } = this.options;
    const signal = this.options.signal ?? new AbortController().signal;
    this.assertLeased();
    let choice: Choice | undefined;
    const lookedAt = await this.options.ledger.now();
    const findMs = await timed(async () => {
      const changed = await source.changedSince({ since: earlier(caughtUp.since) });
      await source.settle({ tables: [...changed.keys()] });
      choice = await this.choose(caughtUp);
    });
    if (choice === undefined) throw new Error("The rows of the last copy were not chosen");
    const { written, later, recent, full, now } = choice;
    // What counts twice where it arrives twice is not copied here: its plan reads the same rows.
    const once = new Set([...written.keys()].filter((table) => !later.has(table)));
    const [tenantIds, window] = [[...this.tenants], windowFrom(caughtUp.since)];
    const request = { kind: "last", tenantIds, window, written, later } as const;
    const copyMs = await timed(async () => {
      await this.copyLast({
        caughtUp,
        choice: { written: withoutTables({ partitions: written, tables: once }), later },
        signal,
      });
      await target.settle({ tables: this.onTarget([...later.keys()]) });
    });
    const planMs =
      once.size === 0 ? 0 : await timed(() => copyOf({ ...request, only: [...once] }).plan());
    const { compared } = caughtUp;
    let unlike: readonly ContentDifference[] = [];
    let inserts: RecentRows["inserts"] = { source: new Map(), target: new Map() };
    const recentMs = await timed(async () => {
      inserts = await insertsSince({ compared, now, target });
      const rows = { since: compared.since, inserts };
      unlike = await contents.recentDifferences({ tenantIds, partitions: recent, recent: rows });
    });
    const left = await this.differingBefore({
      unlike: namedIn(unlike),
      recent: { since: compared.since, inserts },
      look: { now, lookedAt },
    });
    const inFullNow = together(full, left);
    let differences: readonly ContentDifference[] = [];
    const fullMs = await timed(async () => {
      const partitions = inFullNow;
      const found = await contents.differences({ tenantIds, partitions, withLimits: false });
      ({ differences } = found);
    });
    const estimate = this.estimateOf({
      choice: { ...choice, full: inFullNow },
      closeMs: this.closeMs,
      findMs,
      // There a table is counted; in the hold it is read, written and settled.
      copyMs: copyMs + planMs * 3,
      compareMs: recentMs + fullMs,
    });
    const differing = await this.olderDiffering({ differences, compared });
    return { ...estimate, differing, broken: choice.broken };
  }

  /**
   * Partitions whose older rows differed after the delta and differ after the trial as well. The
   * hold copies recent rows alone, so it would find the same. It never looks for older rows, so
   * this look is no part of the estimate.
   */
  private async olderDiffering({
    differences,
    compared,
  }: {
    differences: readonly ContentDifference[];
    compared: Compared;
  }): Promise<PartitionsByTable> {
    const { contents } = this.options;
    const told = new Set(contents.tables.filter(isToldByTime).map(({ table }) => table));
    const isIn = (named: PartitionsByTable, { table, partition }: ContentDifference) =>
      named.get(table)?.includes(partition) === true;
    const partitions = namedIn(
      differences.filter((each) => told.has(each.table) && isIn(compared.differing, each)),
    );
    if (partitions.size === 0) return partitions;
    const { tenantIds, since } = compared;
    const again = await contents.differences({ tenantIds, partitions, withLimits: true, since });
    const lately = namedIn(again.onlyLately);
    return namedIn(again.differences.filter((each) => !isIn(lately, each)));
  }

  /**
   * Of the partitions whose recent rows differed in the trial, those the hold would read in full.
   * Writes ran meanwhile, so a key with a row from after the look says nothing about the hold.
   */
  private async differingBefore({
    unlike,
    recent,
    look: { now, lookedAt },
  }: {
    unlike: PartitionsByTable;
    recent: RecentRows;
    look: { now: SeenParts; lookedAt: Instant };
  }): Promise<PartitionsByTable> {
    if (unlike.size === 0) return unlike;
    const { source, contents } = this.options;
    const inserts = laterInsertsOf({ before: now, after: await partsSeenBy({ server: source }) });
    const since = textOf(lookedAt.subtract({ milliseconds: ON_ITS_WAY_MS }));
    const differing = namedIn(
      await contents.recentDifferencesBefore({
        tenantIds: [...this.tenants],
        partitions: unlike,
        recent,
        later: { inserts, since },
      }),
    );
    const others = new Map(
      [...unlike]
        .map(([table, named]): [string, readonly string[]] => [
          table,
          named.filter((partition) => differing.get(table)?.includes(partition) !== true),
        ])
        .filter(([, named]) => named.length > 0),
    );
    if (others.size > 0) {
      this.say(`Written during the trial, so not counted in full: ${describeNamed(others)}`);
    }
    return differing;
  }

  private estimateOf({
    choice: { written, recent, full, broken },
    closeMs,
    findMs,
    copyMs,
    compareMs,
  }: { choice: Choice } & Record<
    "closeMs" | "findMs" | "copyMs" | "compareMs",
    number
  >): MoveEstimate {
    const [ofRecent, ofFull] = [recent, full].map(countOf);
    const parts = {
      "closing the old server": Math.round(closeMs),
      "finding what changed": Math.round(findMs),
      [`copying ${written.size} tables`]: Math.round(copyMs),
      [`comparing every replica in ${ofRecent} partitions by their latest rows and ${ofFull} in full`]:
        Math.round(compareMs),
    };
    return {
      expectedHoldMs: Object.values(parts).reduce((sum, ms) => sum + ms, 0),
      allowedHoldMs: this.timing.maxHoldMs * HOLD_SHARE,
      parts,
      isAfterDelete: broken.size > 0,
    };
  }

  private onTarget(tables: readonly string[]): string[] {
    // One the target lacks is never copied: the first copy refuses any other. None answers for it.
    return tables.filter((table) => this.targetTables.has(table));
  }

  /**
   * The hold: closes the old server, takes the rest over, compares it on every replica and
   * switches. A renewal that fails ends it, and any process then opens the organization again.
   */
  private async hold({ prepared }: { prepared: Prepared }): Promise<{ heldForMs: number }> {
    const { ledger, fences } = this.options;
    const { holdForMs, maxHoldMs } = this.timing;
    await fences.source.assertStores({ way: prepared.way });
    this.assertLeased();
    const number = await ledger.hold({ number: prepared.number, forMs: holdForMs });
    const renewal = this.renewHold({ number });
    try {
      await this.options.afterStep?.("held");
      await renewal.whileHeld(() =>
        fences.source.close({ way: prepared.way, timeoutMs: holdForMs }),
      );
      await this.options.afterStep?.("closed");
      renewal.assertHeld();
      await renewal.whileHeld((signal) => this.takeOver({ prepared, withinMs: maxHoldMs, signal }));
      await this.options.afterStep?.("last copy");
      renewal.assertHeld();
      const { heldForMs, notFollowing } = await ledger.flip({
        number,
        preparedNumber: prepared.number,
        label: this.destinationLabel(),
        goneAfterMs: this.goneAfterMs,
      });
      // One that began to serve since: the next preparation waits for it, or stops and names it.
      if (notFollowing.length > 0) throw new HoldAgainError(notFollowed(notFollowing).message);
      this.hasSwitched = true;
      this.say(`Switched. Writes waited ${seconds(heldForMs)}`);
      return { heldForMs };
    } finally {
      renewal.stop();
    }
  }

  /** Copies what was written since the last delta, and proves each replica of the target has it. */
  private async takeOver({
    prepared,
    withinMs,
    signal,
  }: {
    prepared: Prepared;
    withinMs: number;
    signal: AbortSignal;
  }): Promise<void> {
    const { source, target, contents } = this.options;
    const { since, compared } = prepared;
    // A project made since the last delta: its rows are later than that, so the last copy has them.
    await this.readTenants();
    const changed = await source.changedSince({ since: earlier(since) });
    await source.settle({ tables: [...changed.keys()], withinMs });
    signal.throwIfAborted();
    const { incomplete } = await this.repeatMutations({
      since,
      signal,
      withinMs: this.timing.statementWithinMs,
    });
    if (incomplete.length > 0) {
      throw new HoldAgainError(
        `too many deletes to name them all on ${incomplete.join(", ")}`,
        inFull(incomplete),
      );
    }
    const choice = await this.choose(prepared);
    const { written, recent, full, now } = choice;
    signal.throwIfAborted();
    await this.copyLast({ caughtUp: prepared, choice, signal });
    await target.settle({ tables: this.onTarget([...written.keys()]), withinMs });
    const tenantIds = [...this.tenants];
    const inserts = await insertsSince({ compared, now, target });
    const unlike = await contents.recentDifferences({
      tenantIds,
      partitions: recent,
      recent: { since: compared.since, inserts },
    });
    signal.throwIfAborted();
    // Whatever the recent rows say of a partition that differs, all of its rows decide.
    const whole = together(full, namedIn(unlike));
    this.say(
      `Compared by their latest rows: ${countOf(recent)} partitions, ${countOf(whole)} in full`,
    );
    const { differences, source: held } = await contents.differences({
      tenantIds,
      partitions: whole,
      withLimits: false,
    });
    if (differences.length > 0) {
      throw new HoldAgainError(
        `the servers differ in ${describeDifferences(differences)}`,
        namedIn(differences),
      );
    }
    // A partition whose last row went since the delta before is not in `held`.
    for (const [table, named] of together(recent, full)) {
      for (const partition of named) this.held.delete(`${table} ${partition}`);
    }
    this.remember(held);
    this.atSwitch = { compared, choice };
  }

  private async copyLast({
    caughtUp: { since },
    choice: { written, later },
    signal,
  }: {
    caughtUp: CaughtUp;
    choice: Pick<Choice, "written" | "later">;
    signal: AbortSignal;
  }): Promise<void> {
    if (written.size === 0) return;
    const limit = { signal, statementMs: this.timing.statementWithinMs };
    try {
      const tenantIds = [...this.tenants];
      const window = windowFrom(since);
      const only = [...written.keys()];
      const request = { kind: "last", tenantIds, window, only, written, later, limit } as const;
      await this.options.copyOf(request).copy();
    } catch (error) {
      if (error instanceof CopyCutShortError) throw new HoldAgainError(error.message);
      // A sum with no kept base takes no row twice: the next delta replaces it and keeps one.
      if (error instanceof OrganizationCopyRefusedError) {
        const refused = error.report.tables.filter(({ plan }) => plan.action === "blocked");
        throw new HoldAgainError(error.message, inFull(refused.map(({ plan }) => plan.table)));
      }
      throw error;
    }
  }

  private renewHold({ number }: { number: number }) {
    const { holdForMs, maxHoldMs, renewEveryMs } = this.timing;
    let failure: unknown;
    const began = performance.now();
    const timer = setInterval(() => {
      this.options.ledger
        .renew({ number, forMs: holdForMs, maxMs: maxHoldMs })
        .catch((error: unknown) => {
          failure ??= error;
        });
    }, renewEveryMs);
    const limit = new AbortController();
    const reachedLimit = () =>
      new HoldAgainError(`the hold reached its limit of ${seconds(maxHoldMs)}`);
    const end = setTimeout(() => limit.abort(reachedLimit()), maxHoldMs);
    const { signal } = this.options;
    const onLeaseLost = () => limit.abort(this.leaseLost());
    signal?.addEventListener("abort", onLeaseLost, { once: true });
    return {
      stop: () => {
        signal?.removeEventListener("abort", onLeaseLost);
        clearInterval(timer);
        clearTimeout(end);
      },
      /** Waits for work no longer than the hold may last, whatever the work waits for. */
      whileHeld: (work: (signal: AbortSignal) => Promise<void>): Promise<void> => {
        limit.signal.throwIfAborted();
        const over = new Promise<never>((_resolve, reject) => {
          limit.signal.addEventListener("abort", () => reject(limit.signal.reason));
        });
        return Promise.race([work(limit.signal), over]);
      },
      assertHeld: () => {
        this.assertLeased();
        if (performance.now() - began >= maxHoldMs) {
          throw reachedLimit();
        }
        if (failure !== undefined) {
          throw new OrganizationMoveStoppedError(messageOf(failure), { cause: failure });
        }
      },
    };
  }

  /** Brings late rows over, then drops the helper tables and what closed the old server. */
  private async finish(switched: {
    /** Null where an earlier run switched and its record does not say when. */
    switchedAt: Instant | null;
    /** Whether this run switched, and knows what the old server held then. */
    isWatched: boolean;
  }): Promise<FinishedChanges> {
    const { fences, copyOf } = this.options;
    await this.readTenants();
    const changes = await this.lateChanges(switched);
    const { switchedAt } = switched;
    const { missing, unsure } =
      switchedAt === null ? { missing: [], unsure: [] } : await this.missingRows({ switchedAt });
    await endsWithin({
      what: "the servers to drop what the move made",
      withinMs: this.timing.leftoversWithinMs,
      work: async () => {
        const tenantIds = [...this.tenants];
        await copyOf({ kind: "delta", tenantIds, window: {} }).dropHelperTables();
        await fences.source.dropAll();
      },
    }).catch((left: unknown) => {
      this.say(`Leftovers of the move may stay until it runs again: ${messageOf(left)}`);
    });
    const unchecked = [...new Set([...changes.unchecked, ...unsure])];
    return { ...changes, unchecked, missing };
  }

  /** The last look at both servers: the rows the old one has and the new one lacks. */
  private async missingRows({ switchedAt }: { switchedAt: Instant }) {
    const { contents, target, copyOf } = this.options;
    const tenantIds = [...this.tenants];
    this.say("Both servers are compared, for rows the new one lacks");
    const { missing, deleted, unsure } = await this.whileLeased(async (signal) =>
      missingRowsOf({
        target,
        tables: contents.tables,
        partitions: await this.differingNow(),
        tenantIds,
        since: await this.switchedByTheTargetsClock({ switchedAt }),
        countLacking: async (wanted) => {
          if (wanted.length === 0) return [];
          const only = wanted.map(({ table }) => table);
          const copy = copyOf({ kind: "late", tenantIds, window: {}, only, signal });
          return copy.countLacking({ wanted });
        },
      }),
    );
    if (deleted.length > 0) {
      this.say(`Deleted on the new server since the switch: ${describeRows(deleted)}`);
    }
    if (missing.length > 0) this.say(`Missing on the new server: ${describeRows(missing)}`);
    return { missing, unsure };
  }

  private async lateChanges({
    switchedAt,
    isWatched,
  }: {
    switchedAt: Instant | null;
    isWatched: boolean;
  }): Promise<LateChanges> {
    if (switchedAt === null) return { late: [], unchecked: [], isLateWatched: false };
    if (isWatched) {
      return { ...(await this.watchLateRows({ switchedAt })), isLateWatched: true };
    }
    // A row a process still writes there is late until the watch of the first run would have ended.
    const now = await this.options.ledger.now();
    const watchedMs = now.epochMilliseconds - switchedAt.epochMilliseconds;
    await this.watchFor({ ms: this.timing.watchLateMs - watchedMs });
    // What the old server held at the switch is not known here, and a merge looks like a change.
    const changed = await this.options.source.changedSince({ since: earlier(switchedAt) });
    const partitions = together(changed, await this.unprovenAnew());
    const { refused } = await this.bringOver({ partitions, switchedAt });
    const unchecked = new Set([...refused.keys(), ...(await this.changedLate({ switchedAt }))]);
    return { late: [], unchecked: [...unchecked], isLateWatched: true };
  }

  /**
   * Every partition that differs now. What the hold could not tell is known to the run that
   * switched alone, so another one compares both servers as a whole. The new server is in use, so
   * most of what differs is newer there, and looking it up adds nothing.
   */
  private async unprovenAnew(): Promise<PartitionsByTable> {
    this.say("Both servers are compared again: only the run that switched knows what is left");
    const unproven = await this.whileLeased(() => this.differingNow());
    if (unproven.size > 0) this.say(`Every row is looked up again in ${describeNamed(unproven)}`);
    return unproven;
  }

  /** Every partition that differs now, of the tables whose rows can be told apart. */
  private async differingNow(): Promise<PartitionsByTable> {
    const { contents } = this.options;
    const tenantIds = [...this.tenants];
    const { differences } = await contents.differences({ tenantIds, withLimits: true });
    // A table without a version was compared as a whole in the hold, and takes no row in use.
    const told = new Set(
      contents.tables.filter(({ version }) => version !== null).map(({ table }) => table),
    );
    return namedIn(differences.filter(({ table }) => told.has(table)));
  }

  /** Waits, then stores what the old server still buffers, so that a look finds it. */
  private async watchFor({ ms }: { ms: number }): Promise<void> {
    if (ms > 0) {
      this.say(`Watching the old server for ${seconds(ms)} for late rows`);
      await pause(ms);
    }
    const { source } = this.options;
    await source.settle({ tables: await source.movedTables() });
  }

  /**
   * Watches the old server for rows a process still wrote there, longer than any statement may
   * run, and brings them over. Whatever else changed there is named, never dropped.
   */
  private async watchLateRows({
    switchedAt,
  }: {
    switchedAt: Instant;
  }): Promise<Pick<LateChanges, "late" | "unchecked">> {
    const { contents, source } = this.options;
    const since = earlier(switchedAt);
    // The hold read the recent rows of these alone. What it could not tell is looked at below.
    const recent = this.atSwitch?.choice.recent ?? new Map();
    this.remember(
      await contents.sourceContents({ tenantIds: [...this.tenants], partitions: recent }),
    );
    await this.watchFor({ ms: this.timing.watchLateMs });
    const changed = await source.changedSince({ since });
    const changedLate = await this.changedLate({ switchedAt });
    // A delete that empties a partition leaves no part there to name it.
    const emptied = new Map(
      [...changedLate].map((table) => [table, partitionsHeldOf({ table, contents: this.held })]),
    );
    const asked = together(changed, emptied);
    const tenantIds = [...this.tenants];
    const after = await contents.sourceContents({ tenantIds, partitions: asked });
    const late = lateRowsOf({ before: this.held, after, asked });
    const names = new Set(late.map(({ table }) => table));
    if (late.length > 0) {
      this.say(`Changed on the old server after the switch: ${describeDifferences(late)}`);
    }
    const { arrived, unproven, among } = await this.unseen();
    const partitions = together(namedIn(late), arrived, unproven);
    const { added, refused } = await this.bringOver({ partitions, switchedAt, among });
    const unknown = [...together(arrived, unproven).keys()].filter((table) => refused.has(table));
    const unchecked = [...new Set([...changedLate, ...unknown])].filter(
      (table) => !names.has(table),
    );
    const brought = new Set(added.filter((each) => each.added > 0).map(({ table }) => table));
    const isBrought = (table: string) =>
      brought.has(table) && !refused.has(table) && !changedLate.has(table);
    // Fewer rows than it held are a late delete, which no added row makes up for.
    const isLeft = (each: ContentDifference) =>
      !isBrought(each.table) || each.sourceRows < each.targetRows;
    return { late: late.filter(isLeft), unchecked };
  }

  private async unseen(): Promise<Unseen> {
    const { source, target, contents } = this.options;
    const { atSwitch } = this;
    if (atSwitch === undefined) throw new Error("This run did not switch the organization");
    const tenantIds = [...this.tenants];
    const unseen = await unseenByTheHold({ source, target, contents, atSwitch, tenantIds });
    const { unproven } = unseen;
    if (unproven.size > 0) this.say(`Every row is looked up again in ${describeNamed(unproven)}`);
    return unseen;
  }

  /**
   * Tables of the old server that a delete or an update of the app changed after the switch, and
   * those where the server no longer remembers every one since.
   */
  private async changedLate({ switchedAt }: { switchedAt: Instant }): Promise<Set<string>> {
    const { mutations, incomplete } = await this.options.source.mutationsSince({
      since: switchedAt,
      tenantIds: [...this.tenants],
    });
    const own = mutations.filter((mutation) => !isOwnMutation(mutation));
    return new Set([...own.map(({ table }) => table), ...incomplete]);
  }

  /**
   * The switch by the clock that stamps the new server's deletes, or a little before. A margin of
   * minutes takes in deletes of an earlier stay there, whose rows may be stored again since.
   */
  private async switchedByTheTargetsClock({ switchedAt }: { switchedAt: Instant }) {
    const { ledger, target } = this.options;
    const recorded = await ledger.read();
    const clock = await target.clock();
    const now = await ledger.now();
    return (recorded.switchedAt ?? switchedAt).add({
      milliseconds: clock.epochMilliseconds - now.epochMilliseconds,
    });
  }

  /** Adds the late rows of these partitions, and names what it added and what it could not. */
  private async bringOver({
    partitions,
    switchedAt,
    among = new Map(),
  }: {
    partitions: ReadonlyMap<string, readonly string[]>;
    switchedAt: Instant;
    /** The rows that can be late, as a condition, by table. */
    among?: ReadonlyMap<string, string>;
  }): Promise<LateRows> {
    const { contents, target, copyOf } = this.options;
    const tenantIds = [...this.tenants];
    const since = await this.switchedByTheTargetsClock({ switchedAt });
    const { added, refused } = await this.whileLeased((signal) =>
      bringLateRows({
        target,
        tables: contents.tables,
        partitions,
        among,
        tenantIds,
        since,
        addLacking: async (wanted) => {
          const only = wanted.map(({ table }) => table);
          await target.settle({ tables: only });
          return copyOf({ kind: "late", tenantIds, window: {}, only, signal }).addLacking({
            wanted,
          });
        },
        dropReturned: async (returned) => {
          signal?.throwIfAborted();
          const only = returned.map(({ table }) => table);
          await copyOf({ kind: "late", tenantIds, window: {}, only, signal }).dropReturned({
            returned,
          });
        },
      }),
    );
    const rows = added.filter((each) => each.added > 0);
    if (rows.length > 0) {
      const each = rows.map((row) => `${row.table} ${row.added}`);
      this.say(`Late rows brought over: ${each.join(", ")}`);
    }
    for (const [table, reason] of refused) {
      this.say(`Late rows of ${table} are not brought over: ${reason}`);
    }
    return { added, refused };
  }
}

/** The partitions these differences name, by table; several replicas can name the same one. */
function namedIn(
  differences: readonly Pick<ContentDifference, "table" | "partition">[],
): ReadonlyMap<string, readonly string[]> {
  const byTable = new Map<string, Set<string>>();
  for (const { table, partition } of differences) {
    byTable.set(table, (byTable.get(table) ?? new Set()).add(partition));
  }
  return new Map([...byTable].map(([table, partitions]) => [table, [...partitions]]));
}

function countOf(partitions: PartitionsByTable): number {
  return [...partitions.values()].flat().length;
}

/** How near each table is to the most recent rows that a comparison by the latest rows takes. */
function describeRecent({
  most,
  since,
}: {
  most: ReadonlyMap<string, number>;
  since: string;
}): string {
  const each = [...most]
    .toSorted(([, left], [, right]) => right - left)
    .map(([table, rows]) => `${table} ${rows}`);
  return `Rows written since ${since} in the largest partition of each table, of at most ${MOST_KEYS}: ${each.join(", ") || "none"}`;
}

function describeNamed(partitions: PartitionsByTable): string {
  return [...partitions].map(([table, each]) => `${table} ${each.join(" and ")}`).join(", ");
}

function describeRows(found: readonly MissingRows[]): string {
  return found.map(({ table, rows }) => `${table} ${rows}`).join(", ");
}

/** Processes by role, to compare with the pods that run: `api 2, worker 3`. */
export function countedByRole(processes: readonly Pick<Follower, "role">[]): string {
  const counts = new Map<string, number>();
  for (const { role } of processes) counts.set(role, (counts.get(role) ?? 0) + 1);
  const each = [...counts].map(([role, count]) => `${role} ${count}`);
  return each.toSorted().join(", ") || "none";
}

function notFollowed(processes: readonly Follower[]): OrganizationMoveStoppedError {
  const names = processes.map(({ processId, image, state }) => `${processId} (${image}, ${state})`);
  return new OrganizationMoveStoppedError(
    `these processes serve and do not follow the move: ${names.join(", ")}`,
  );
}

/** A time some minutes earlier, so a row stamped by a clock that is behind is still in. */
function earlier(time: Instant): Instant {
  return time.subtract({ milliseconds: DELTA_MARGIN_MS });
}

function inFull(tables: readonly string[]): ReplacedRows {
  return new Map(tables.map((table) => [table, "whole"]));
}

function windowFrom(time: Instant): CopyWindow {
  return { since: textOf(earlier(time)) };
}

function textOf(time: Instant): string {
  return time.toString({ smallestUnit: "millisecond" });
}

async function timed(run: () => Promise<unknown>): Promise<number> {
  const began = performance.now();
  await run();
  return performance.now() - began;
}

function seconds(ms: number): string {
  return `${(ms / 1_000).toFixed(1)} s`;
}

export function describeEstimate({
  expectedHoldMs,
  allowedHoldMs,
  parts,
  leavesOut,
}: MoveEstimate): string {
  const each = Object.entries(parts).map(([name, ms]) => `${name} ${seconds(ms)}`);
  const but = leavesOut === undefined ? "" : `; ${leavesOut}`;
  return `Writes are expected to wait ${seconds(expectedHoldMs)} of the ${seconds(allowedHoldMs)} allowed (${each.join(", ")})${but}`;
}

function describeDifferences(differences: readonly ContentDifference[]): string {
  const named = differences
    .slice(0, 10)
    .map(
      ({ table, partition, sourceRows, targetRows, replica }) =>
        `${table} partition ${partition} on ${replica} (${sourceRows} rows, ${targetRows} there)`,
    );
  const more = differences.length - named.length;
  return more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
}
