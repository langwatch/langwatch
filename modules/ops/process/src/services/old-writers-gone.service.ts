import { preRosterWriters } from "@langwatch/upgrade/serving-roster";

import type { UpgradeLedgerRepository } from "../repositories/upgrade-ledger.repository.ts";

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
    const history = await this.ledger.findPreRosterHistory();
    if (preRosterWriters({ history, graceMs: this.graceMs }).present) return false;
    const roster = await this.ledger.findLiveRoster({ staleAfterMs: this.staleAfterMs });
    return roster.every((process) => process.steps.includes(stepId));
  }
}
