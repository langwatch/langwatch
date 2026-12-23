import { Temporal } from "@langwatch/time";
import { preRosterWriters } from "@langwatch/upgrade/serving-roster";

import type { UpgradeLedgerRepository } from "../repositories/upgrade-ledger.repository.ts";

/** `until` (ISO) ends a wait for a release that never announces itself; null: one is seen. */
export type OldWritersState =
  | Readonly<{ status: "gone" }>
  | Readonly<{ status: "running"; until: string | null }>;

type OldWritersLedger = Pick<UpgradeLedgerRepository, "findLiveRoster" | "findPreRosterHistory">;

/**
 * Whether every process still serving ships a step, as the upgrade runner reads it (ADR-173). A
 * release older than the roster never heartbeats, so it counts as serving until its grace passes.
 */
export class OldWritersGoneService {
  private constructor(
    private readonly ledger: OldWritersLedger,
    private readonly staleAfterMs: number,
    private readonly graceMs: number,
  ) {}

  /** `graceMs`: how long a release older than the roster counts as serving after an upgrade. */
  static create({
    ledger,
    staleAfterMs,
    graceMs,
  }: {
    ledger: OldWritersLedger;
    staleAfterMs: number;
    graceMs: number;
  }): OldWritersGoneService {
    return new OldWritersGoneService(ledger, staleAfterMs, graceMs);
  }

  async isGoneFor({ stepId }: { stepId: string }): Promise<boolean> {
    return (await this.stateFor({ stepId })).status === "gone";
  }

  /** Gone once every live process ships the step, else until when the step waits. */
  async stateFor({ stepId }: { stepId: string }): Promise<OldWritersState> {
    const roster = await this.ledger.findLiveRoster({ staleAfterMs: this.staleAfterMs });
    if (roster.some((process) => !process.steps.includes(stepId))) {
      return { status: "running", until: null };
    }
    const history = await this.ledger.findPreRosterHistory();
    const verdict = preRosterWriters({ history, graceMs: this.graceMs });
    if (!verdict.present) return { status: "gone" };
    const until = Temporal.Instant.fromEpochMilliseconds(verdict.graceEndsAtMs).toString();
    return { status: "running", until };
  }
}
