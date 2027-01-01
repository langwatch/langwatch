import { performance } from "node:perf_hooks";

import type { Logger } from "@langwatch/observability";
import { nowEpochMs } from "@langwatch/time";
import type fastq from "fastq";

import type { LimitedGroup } from "./contracts.ts";
import { gqJobsDispatchedTotal } from "./metrics.ts";
import type {
  DispatchBatchClaim,
  DispatchedWork,
  DispatchResult,
  GroupStagingScripts,
} from "./scripts.ts";

/** Max jobs to dispatch per Lua call to bound script execution time. */
const MAX_BATCH_SIZE = 200;
/** The pause after a claim that found fewer jobs than free slots, so arrivals gather. */
const DRAINED_PAUSE_MS = 25;
/** A claim for this many free slots, or for all of them, goes at once: a backlog to drain. */
const FULL_CLAIM = 32;
/** The least time between claims for fewer free slots, so freed slots gather into one claim. */
const MIN_CLAIM_GAP_MS = 10;

/** The shortest BRPOP wait: a due-but-unclaimable group cannot spin the loop faster. */
const MIN_SIGNAL_WAIT_MS = 50;

/** A listed consumer's wait for a send, short so a close never waits long behind it. */
const LISTED_SIGNAL_WAIT_SEC = 1;

/**
 * One script reply's claims: those sharing a batch slot become one cross-group task, the rest run
 * alone, in claim order. Slots are numbered per call, so never pass claims of two calls together.
 */
export function dispatchedWorkOf(results: readonly DispatchResult[]): DispatchedWork[] {
  const work: DispatchedWork[] = [];
  const batches = new Map<number, DispatchResult[]>();
  for (const result of results) {
    const slot = result.batchSlot;
    if (slot === undefined || !Number.isSafeInteger(slot)) {
      work.push(result);
      continue;
    }
    const batch = batches.get(slot);
    if (batch) {
      batch.push(result);
      continue;
    }
    const groups = [result];
    batches.set(slot, groups);
    work.push({ groups });
  }
  return work.map((each) =>
    "groups" in each && each.groups.length === 1 ? each.groups[0]! : each,
  );
}

/** The dedicated connection the dispatcher blocks on; an IORedis or a Cluster. */
interface BlockingConnection {
  brpop(key: string, timeout: number): Promise<unknown>;
  del(key: string): Promise<number>;
}

/**
 * Dispatcher loop: waits for signals on the Redis signal list and dispatches
 * jobs from the staging layer into the fastq processing queue.
 */
export class GroupQueueDispatcher {
  private shutdownRequested = false;
  private running = false;
  private paused = false;
  /** Ends the loop's wait: for a resume, or a listed-group dispatcher's poll. */
  private wake: (() => void) | null = null;
  /** A listed-group dispatcher's own job finished since its last claim: it claims again at once. */
  private slotFreed = false;
  /** The last claim found a job for every slot it asked for: more work is waiting. */
  private backlogged = false;
  /** When the last claim was sent, for the gap between small claims. */
  private lastClaimAtMs = Number.NEGATIVE_INFINITY;
  /** The open list that claims first next time, so each list leads in turn. */
  private nextList = 0;
  /** Each candidates set the last listed claim scanned, and the clock it scanned below. */
  private scannedCandidates: readonly { key: string; scannedToMs: number }[] = [];
  /** The clock just before the last claim: a candidate due since then may have been missed. */
  private claimedAtMs = 0;
  /** The last claim's clock, and when the groups it passed over come due to this worker (#9148). */
  private passOver: { scannedToMs: number; untilMs: number } | null = null;
  /** The in-flight wait on the listed signal; one at a time on the blocking connection. */
  private listedSignalWait: Promise<void> | null = null;
  /** A send landed while no poll was waiting: the next poll claims at once. */
  private listedSignalled = false;

  constructor(
    private readonly params: {
      scripts: Pick<
        GroupStagingScripts,
        "getSignalKey" | "getEarliestReadyScore" | "getEarliestCandidateScore" | "claimBatch"
      >;
      processingQueue: fastq.queueAsPromised<DispatchedWork, void>;
      blockingConnection: BlockingConnection;
      queueName: string;
      /** Slots this consumer runs; a function when the count adapts at runtime. */
      globalConcurrency: number | (() => number);
      activeTtlSec: number;
      signalTimeoutSec: number;
      /** Staging's settling window; above 0, a group due within one BRPOP wait is met on time. */
      settleWindowMs?: number;
      logger: Logger;
      dispatchGroupAllowListKey?: string;
      /** The lists a listed-group dispatcher runs, read before each claim. */
      listedGroupsKeys?: () => Promise<readonly string[]>;
      /** Pushed when an open list gets work: a listed dispatcher claims before its poll. */
      listedSignalKey?: string;
      /** Cross-group batching, read before each claim; absent or one group claims each alone. */
      groupBatch?: () => { maxGroups: number; routes: readonly string[] } | undefined;
      /** The worker stamped on each claim's poison-guard marker, read before each claim. */
      claimGuardWorkerId?: () => string | undefined;
      /** This worker: the claim passes over a group whose job it handed back. */
      workerId?: string;
      /** The groups held to a share of their tenant's cap, read before each claim. */
      limitedGroups?: () => readonly LimitedGroup[];
      /** Monotonic milliseconds for the gap between claims; performance.now by default. */
      clockMs?: () => number;
    },
  ) {}

  /** Runs only listed groups, beside the queue's own dispatcher. */
  private get listed(): boolean {
    return (
      this.params.dispatchGroupAllowListKey !== undefined ||
      this.params.listedGroupsKeys !== undefined
    );
  }

  private async handleLoopError(error: unknown): Promise<void> {
    if (this.shutdownRequested) return;

    const errorMessage = error instanceof Error ? error.message : String(error);

    if (errorMessage.includes("Connection is closed")) {
      this.params.logger.debug(
        { queueName: this.params.queueName },
        "Redis connection closed, stopping dispatcher",
      );
      this.shutdownRequested = true;
      return;
    }

    this.params.logger.error(
      {
        queueName: this.params.queueName,
        error,
      },
      "Dispatcher loop error",
    );

    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  start(): void {
    this.running = true;
    void this.run();
  }

  private async run(): Promise<void> {
    // A resume dispatches at once: signals that arrived while paused were drained unclaimed.
    let dispatchNow = false;
    while (!this.shutdownRequested) {
      try {
        if (this.paused) {
          await this.untilWoken();
          dispatchNow = true;
          continue;
        }
        if (!dispatchNow) await this.waitForSignal();
        dispatchNow = false;
        await this.dispatchUntilEmpty();
      } catch (error) {
        await this.handleLoopError(error);
      }
    }

    this.running = false;
    this.params.logger.debug({ queueName: this.params.queueName }, "Dispatcher loop stopped");
  }

  private async dispatchUntilEmpty(): Promise<void> {
    let dispatched: number;
    do {
      const batch = await this.dispatchBatch();
      dispatched = batch.claimed;
      // Fewer jobs than asked means the queue is nearly drained: pause so arrivals gather. A claim
      // that filled every free slot means a backlog, so only yield the turn.
      if (dispatched > 0 && dispatched < batch.requested) {
        await new Promise((resolve) => setTimeout(resolve, DRAINED_PAUSE_MS));
      } else if (dispatched > 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    } while (dispatched > 0 && !this.shutdownRequested);

    // Drain signals that arrived during dispatch to prevent
    // immediate re-wake from stale notifications
    if (this.listed) return;
    const signalKey = this.params.scripts.getSignalKey();
    await this.params.blockingConnection.del(signalKey);
  }

  requestShutdown(): void {
    this.shutdownRequested = true;
    this.wake?.();
  }

  /** Claims no further batch; a claim already issued still hands its jobs over. Idempotent. */
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.params.logger.info({ queueName: this.params.queueName }, "Dispatcher paused");
  }

  /** Claims again from where the pause stopped. Idempotent. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.params.logger.info({ queueName: this.params.queueName }, "Dispatcher resumed");
    this.wake?.();
  }

  /** Work is waiting for each slot that frees, so a slot between claims is not idle. */
  hasBacklog(): boolean {
    return this.backlogged && !this.paused;
  }

  /** The consumer's slot count changed: a full consumer may now have room to claim. */
  slotsChanged(): void {
    this.wakeForFreedSlot();
  }

  private wakeForFreedSlot(): void {
    this.slotFreed = true;
    if (!this.paused) this.wake?.();
  }

  private async untilSlotFreed(): Promise<void> {
    if (this.slotFreed || this.shutdownRequested || this.paused) return;
    await this.untilWoken();
  }

  private untilWoken(): Promise<void> {
    return new Promise((resolve) => {
      this.wake = () => {
        this.wake = null;
        resolve();
      };
    });
  }

  async waitUntilStopped(): Promise<void> {
    while (this.running) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  private async waitForSignal(): Promise<void> {
    if (this.listed) return this.pollListedGroups();
    // Full, only a freed slot lets a claim through: a completion's signal can arrive before fastq
    // frees its slot, and the cycle then clears it, so wait for the slot itself.
    if (this.saturated()) return this.untilSlotFreed();
    const signalKey = this.params.scripts.getSignalKey();
    const untilDueMs = await this.untilEarliestDueMs();
    // A settling group comes due within one BRPOP floor; signals meanwhile stay listed.
    if (this.settlesBeforeFloor(untilDueMs)) {
      await new Promise((resolve) => setTimeout(resolve, untilDueMs + 1));
      return;
    }
    // Buffered signals stay until the cycle ends: dispatchUntilEmpty clears them in its one DEL,
    // which drops nothing a DEL here would have kept, so N signals still cost one cycle.
    await this.params.blockingConnection.brpop(signalKey, this.wakeTimeoutSec(untilDueMs));
  }

  private settlesBeforeFloor(untilDueMs: number | null): untilDueMs is number {
    return (
      (this.params.settleWindowMs ?? 0) > 0 &&
      untilDueMs !== null &&
      untilDueMs > 0 &&
      untilDueMs < MIN_SIGNAL_WAIT_MS
    );
  }

  /**
   * A listed-group dispatcher beside the queue's own polls instead: the signal list
   * is the whole queue's, and taking from it leaves the other dispatcher asleep.
   */
  private async pollListedGroups(): Promise<void> {
    const dueAtMs = await this.nextListedPollAtMs();
    if (this.slotFreed || this.shutdownRequested || this.paused) return;
    if (this.listedSignalled) {
      this.listedSignalled = false;
      return;
    }
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // The claim scans candidates strictly below its clock, and a timer can fire on the due
      // millisecond itself: re-arm until it has passed, or the candidate waits out the idle poll.
      const arm = () => {
        const nowMs = nowEpochMs();
        if (nowMs > dueAtMs) this.wake?.();
        else timer = setTimeout(arm, dueAtMs - nowMs + 1);
      };
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      arm();
      this.awaitListedSignal();
    });
  }

  /** Blocks on the listed signal beside the poll; a pop ends the poll or marks the next one due. */
  private awaitListedSignal(): void {
    const key = this.params.listedSignalKey;
    if (!key || this.listedSignalWait || this.shutdownRequested) return;
    this.listedSignalWait = this.params.blockingConnection
      .brpop(key, LISTED_SIGNAL_WAIT_SEC)
      .then(
        (popped) => {
          if (!popped) return "timedOut";
          if (this.wake) this.wake();
          else this.listedSignalled = true;
          return "popped";
        },
        // A closed connection or a failed wait leaves this poll to its timer; the next one retries.
        () => "failed",
      )
      .then((outcome) => {
        this.listedSignalWait = null;
        if (outcome !== "timedOut") return;
        // On a later turn, so a wait that returns at once cannot starve the poll's timer.
        setImmediate(() => {
          if (this.wake && !this.paused) this.awaitListedSignal();
        });
      });
  }

  /** A group passed over while running, or due soon, is claimed just after its candidate score. */
  private async nextListedPollAtMs(): Promise<number> {
    const nowMs = nowEpochMs();
    const idleAtMs = nowMs + this.params.signalTimeoutSec * 1000;
    if (this.saturated() || this.scannedCandidates.length === 0) return idleAtMs;
    try {
      const passOverUntilMs =
        this.passOver && this.passOver.untilMs > nowMs ? this.passOver.untilMs : null;
      // A passed-over group keeps its shared candidate score for a peer: past each list's own
      // claim only, so the poll wakes as the pass-over lapses rather than re-scanning it.
      const scores = await Promise.all(
        this.scannedCandidates.map(({ key, scannedToMs }) =>
          this.params.scripts.getEarliestCandidateScore({
            candidatesKeys: [key],
            afterMs: passOverUntilMs === null ? this.claimedAtMs - 1 : scannedToMs,
          }),
        ),
      );
      const due = [...scores, passOverUntilMs].filter((score) => score !== null);
      if (due.length === 0) return idleAtMs;
      return Math.min(idleAtMs, Math.max(Math.min(...due), nowMs + 50));
    } catch {
      // Peek is best-effort; fall back to the fixed interval.
      return idleAtMs;
    }
  }

  private slots(): number {
    const { globalConcurrency } = this.params;
    return typeof globalConcurrency === "number" ? globalConcurrency : globalConcurrency();
  }

  private saturated(): boolean {
    return (
      this.params.processingQueue.length() + this.params.processingQueue.running() >= this.slots()
    );
  }

  /** Milliseconds until the earliest ready group is due; null when saturated, empty or unknown. */
  private async untilEarliestDueMs(): Promise<number | null> {
    if (this.saturated()) return null;
    try {
      const passOver = this.passOver;
      if (passOver && passOver.untilMs > nowEpochMs()) {
        // A passed-over group waits for a peer: wake as it lapses, or for one due after the claim.
        const next = await this.params.scripts.getEarliestReadyScore({
          afterMs: passOver.scannedToMs,
        });
        return Math.min(passOver.untilMs, next ?? passOver.untilMs) - nowEpochMs();
      }
      const earliest = await this.params.scripts.getEarliestReadyScore();
      if (earliest === null) return null;
      return earliest - nowEpochMs();
    } catch {
      // Peek is best-effort; fall back to the fixed interval.
      return null;
    }
  }

  /**
   * Clamps BRPOP timeout to the earliest due group, handling delayed jobs
   * and signal-loss edge cases; falls back to fixed interval when saturated.
   */
  private wakeTimeoutSec(untilDueMs: number | null): number {
    if (untilDueMs === null) return this.params.signalTimeoutSec;
    return Math.min(this.params.signalTimeoutSec, Math.max(untilDueMs, MIN_SIGNAL_WAIT_MS) / 1000);
  }

  /** One claim over the allow-list, or over each open list in turn while slots remain. */
  private async claim(maxJobs: number): Promise<DispatchedWork[]> {
    this.claimedAtMs = nowEpochMs();
    this.passOver = null;
    if (!this.params.listedGroupsKeys) return this.claimUnlisted(maxJobs);
    const work: DispatchedWork[] = [];
    const lists = await this.params.listedGroupsKeys();
    this.scannedCandidates = this.scannedBeforeClaim(
      lists.map((listKey) => `${listKey}:candidates`),
    );
    const first = this.nextList++ % Math.max(lists.length, 1);
    for (const listKey of [...lists.slice(first), ...lists.slice(0, first)]) {
      if (work.length >= maxJobs) break;
      const jobs = maxJobs - work.length;
      // Each list's reply numbers its batch slots from one, so it is grouped on its own.
      const claims = await this.claimCandidates({
        allowedGroupsKey: `${listKey}:candidates`,
        jobs,
        listKey,
      });
      work.push(...dispatchedWorkOf(claims));
    }
    return work;
  }

  /** The queue's own claim, or one over its allow-list. */
  private async claimUnlisted(maxJobs: number): Promise<DispatchedWork[]> {
    const allowList = this.params.dispatchGroupAllowListKey;
    this.scannedCandidates = this.scannedBeforeClaim(allowList ? [allowList] : []);
    if (allowList) {
      return dispatchedWorkOf(
        await this.claimCandidates({ allowedGroupsKey: allowList, jobs: maxJobs }),
      );
    }
    const nowMs = nowEpochMs();
    const { claims, passedOverUntilMs } = await this.params.scripts.claimBatch({
      nowMs,
      activeTtlSec: this.params.activeTtlSec,
      maxJobs,
      ...this.groupBatchArgs(),
      ...this.claimer(),
    });
    this.passOver =
      passedOverUntilMs === null ? null : { scannedToMs: nowMs, untilMs: passedOverUntilMs };
    return dispatchedWorkOf(claims);
  }

  /** One candidates set's claim; it records the clock it scanned below and any pass-over. */
  private async claimCandidates({
    allowedGroupsKey,
    jobs,
    listKey,
  }: {
    allowedGroupsKey: string;
    jobs: number;
    listKey?: string;
  }): Promise<DispatchResult[]> {
    const nowMs = nowEpochMs();
    const { claims, passedOverUntilMs } = await this.params.scripts.claimBatch({
      nowMs,
      activeTtlSec: this.params.activeTtlSec,
      maxJobs: jobs,
      allowedGroupsKey,
      ...(listKey ? { listKey } : {}),
      ...this.claimer(),
    });
    const scannedList = this.scannedCandidates.find(({ key }) => key === allowedGroupsKey);
    if (scannedList) scannedList.scannedToMs = nowMs;
    if (passedOverUntilMs !== null) {
      const untilMs = Math.min(passedOverUntilMs, this.passOver?.untilMs ?? passedOverUntilMs);
      this.passOver = { scannedToMs: nowMs, untilMs };
    }
    return claims;
  }

  /** A list left unclaimed this time is peeked from just before the claim, as before it. */
  private scannedBeforeClaim(keys: readonly string[]): { key: string; scannedToMs: number }[] {
    return keys.map((key) => ({ key, scannedToMs: this.claimedAtMs - 1 }));
  }

  /** Who claims and what it limits: the poison-guard marker's worker is read before each claim. */
  private claimer(): Pick<DispatchBatchClaim, "claimGuardWorkerId" | "workerId" | "limitedGroups"> {
    const claimGuardWorkerId = this.params.claimGuardWorkerId?.();
    const { workerId } = this.params;
    const limitedGroups = this.params.limitedGroups?.() ?? [];
    return {
      ...(claimGuardWorkerId ? { claimGuardWorkerId } : {}),
      ...(workerId ? { workerId } : {}),
      ...(limitedGroups.length > 0 ? { limitedGroups } : {}),
    };
  }

  /** Batching for the queue's own claim; listed and allow-listed claims take groups alone. */
  private groupBatchArgs(): {
    groupBatch?: { maxGroups: number; routes: readonly string[]; maxClaims: number };
  } {
    const batching = this.params.groupBatch?.();
    if (!batching || batching.maxGroups <= 1 || batching.routes.length === 0) return {};
    return { groupBatch: { ...batching, maxClaims: MAX_BATCH_SIZE } };
  }

  private clockMs(): number {
    return this.params.clockMs ? this.params.clockMs() : performance.now();
  }

  private freeSlots(): number {
    const { processingQueue } = this.params;
    return this.slots() - processingQueue.length() - processingQueue.running();
  }

  /**
   * A few free slots wait out the gap since the last claim, so each finished job does not cost
   * its own claim: claims stay under 1000 / MIN_CLAIM_GAP_MS a second plus one per FULL_CLAIM jobs.
   */
  private async gatherFreedSlots(): Promise<void> {
    const free = this.freeSlots();
    if (free <= 0 || free >= Math.min(FULL_CLAIM, this.slots())) return;
    const waitMs = this.lastClaimAtMs + MIN_CLAIM_GAP_MS - this.clockMs();
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }

  /** One claim for every free slot: how many it asked for and how many it got. */
  private async dispatchBatch(): Promise<{ requested: number; claimed: number }> {
    await this.gatherFreedSlots();
    if (this.paused || this.shutdownRequested) return { requested: 0, claimed: 0 };
    this.slotFreed = false;
    const availableSlots = this.freeSlots();
    if (availableSlots <= 0) {
      return { requested: 0, claimed: 0 };
    }

    const maxJobs = Math.min(availableSlots, MAX_BATCH_SIZE);
    this.lastClaimAtMs = this.clockMs();
    let claimed = 0;

    for (const work of await this.claim(maxJobs)) {
      const claims = "groups" in work ? work.groups : [work];
      claimed += claims.length;
      const run = this.params.processingQueue.push(work).catch((err) => {
        this.params.logger.debug(
          {
            queueName: this.params.queueName,
            groupIds: claims.map((claim) => claim.groupId),
            stagedJobIds: claims.map((claim) => claim.stagedJobId),
            error: err,
          },
          "fastq push error (already handled in processWithRetries)",
        );
      });
      void run.finally(() => this.wakeForFreedSlot());

      gqJobsDispatchedTotal.inc({ queue_name: this.params.queueName }, claims.length);
    }

    if (claimed > 0) {
      this.params.logger.debug(
        {
          queueName: this.params.queueName,
          count: claimed,
        },
        "Batch dispatched jobs from staging to fastq",
      );
    }

    this.backlogged = claimed >= maxJobs;
    return { requested: maxJobs, claimed };
  }
}
