import type { ServingRosterEntry } from "../ledger.ts";
import { preRosterWriters } from "./pre-roster.ts";
import {
  type ServingRosterDeclaration,
  type ServingRosterLedger,
  servingRosterDeclarationSchema,
} from "./serving-roster-ledger.ts";

export interface ServingRoster {
  record(declaration: ServingRosterDeclaration): Promise<void>;
  refresh(): Promise<void>;
  stop(): Promise<void>;
  /** Stops refreshing and leaves the entry live for `LEAVING_LIVE_FOR_MS` more. */
  leaveSoon(): Promise<void>;
  live(): Promise<ServingRosterEntry[]>;
  oldWritersGoneFor(input: { stepId: string }): Promise<boolean>;
}

/**
 * A process that exits with writes under way stays listed this long: it exits within seconds, but
 * a statement it already sent can still finish in the store beside a step that must run alone.
 */
export const LEAVING_LIVE_FOR_MS = 2 * 60_000;

/** The refresh must beat the stale bound, and the prune bound must exceed it. */
function assertTimings({
  staleAfterMs,
  refreshEveryMs,
  pruneDeadAfterMs,
  preRosterGraceMs,
  readsPreRoster,
}: {
  staleAfterMs: number;
  refreshEveryMs: number;
  pruneDeadAfterMs: number | undefined;
  preRosterGraceMs: number | undefined;
  readsPreRoster: boolean;
}): void {
  if (readsPreRoster && !(preRosterGraceMs !== undefined && preRosterGraceMs >= 0)) {
    throw new RangeError(
      `a roster that reads writers before the roster needs a grace of 0 ms or more (got ${preRosterGraceMs})`,
    );
  }
  if (!(refreshEveryMs > 0 && refreshEveryMs < staleAfterMs)) {
    throw new RangeError(
      `roster refresh interval (${refreshEveryMs} ms) must be positive and below the stale bound (${staleAfterMs} ms)`,
    );
  }
  if (pruneDeadAfterMs !== undefined && !(pruneDeadAfterMs > staleAfterMs)) {
    throw new RangeError(
      `roster prune bound (${pruneDeadAfterMs} ms) must be above the stale bound (${staleAfterMs} ms)`,
    );
  }
}

/** Plan 2026-10-08 F-10: deletes long-dead entries; a failure is reported, never thrown. */
async function pruneDead({
  ledger,
  pruneDeadAfterMs,
  onPruneError,
}: {
  ledger: ServingRosterLedger;
  pruneDeadAfterMs: number | undefined;
  onPruneError?: (error: unknown) => void;
}): Promise<void> {
  if (pruneDeadAfterMs === undefined || !ledger.pruneRoster) return;
  await ledger.pruneRoster({ deadForMs: pruneDeadAfterMs }).catch((error: unknown) => {
    onPruneError?.(error);
  });
}

/**
 * Which builds are serving, and whether every one declares a step (plan 3.1, D2; ADR-173); an
 * unseen writer before the roster counts while `preRosterWriters` says so (Round 47 E2). `record`
 * writes, prunes and refreshes every `refreshEveryMs` until `stop`; failures are reported.
 */
export function createServingRoster({
  ledger,
  staleAfterMs,
  refreshEveryMs,
  pruneDeadAfterMs,
  onRefreshError,
  onPruneError,
  preRosterGraceMs,
}: {
  ledger: ServingRosterLedger;
  staleAfterMs: number;
  refreshEveryMs: number;
  /** Absent, nothing is pruned; never below the stale bound, so a live entry is never deleted. */
  pruneDeadAfterMs?: number;
  onRefreshError?: (error: unknown) => void;
  onPruneError?: (error: unknown) => void;
  /** Required when the ledger reads writers before the roster (Round 47 E2). */
  preRosterGraceMs?: number;
}): ServingRoster {
  const readsPreRoster = ledger.findPreRosterHistory !== undefined;
  assertTimings({
    staleAfterMs,
    refreshEveryMs,
    pruneDeadAfterMs,
    preRosterGraceMs,
    readsPreRoster,
  });

  let current: ServingRosterDeclaration | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<unknown> = Promise.resolve();

  const clearTimer = (): void => {
    if (timer) clearInterval(timer);
    timer = null;
  };

  const refresh = async (): Promise<void> => {
    if (!current) return;
    const write = ledger.writeRosterEntry(current);
    inFlight = write.catch(() => undefined);
    await write;
  };

  /** Ends the refresh and answers what was declared; nothing writes the entry again after it. */
  const endRefresh = async (): Promise<ServingRosterDeclaration | null> => {
    const declared = current;
    current = null;
    clearTimer();
    await inFlight;
    return declared;
  };

  const live = (): Promise<ServingRosterEntry[]> => ledger.findLiveRoster({ staleAfterMs });

  return {
    async record(declaration) {
      const parsed = servingRosterDeclarationSchema.parse(declaration);
      clearTimer();
      await ledger.writeRosterEntry(parsed);
      current = parsed;
      timer = setInterval(() => {
        refresh().catch((error: unknown) => onRefreshError?.(error));
      }, refreshEveryMs);
      timer.unref?.();
      await pruneDead({ ledger, pruneDeadAfterMs, onPruneError });
    },
    refresh,
    async stop() {
      const declared = await endRefresh();
      if (!declared) return;
      await ledger.removeRosterEntry({ processId: declared.processId }).catch(() => undefined);
    },
    async leaveSoon() {
      const declared = await endRefresh();
      if (!declared) return;
      const { processId } = declared;
      await ledger
        .lapseRosterEntry({ processId, liveForMs: LEAVING_LIVE_FOR_MS, staleAfterMs })
        .catch(() => undefined);
    },
    live,
    async oldWritersGoneFor({ stepId }) {
      const history = await ledger.findPreRosterHistory?.();
      const graceMs = preRosterGraceMs ?? 0;
      if (history && preRosterWriters({ history, graceMs }).present) return false;
      const rows = await live();
      return rows.every((row) => row.steps.includes(stepId));
    },
  };
}
