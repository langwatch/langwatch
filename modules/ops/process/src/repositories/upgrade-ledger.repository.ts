import type { ServingRosterEntry } from "@langwatch/upgrade";
import type { Deprecation } from "@langwatch/upgrade/manifest";
import type {
  ListRunsInput,
  ListStepsFilter,
  UpgradeReleasePage,
  UpgradeRunDetail,
  UpgradeRunPage,
  UpgradeImageVersion,
  UpgradeStatus,
  UpgradeStepDetail,
  UpgradeStepPage,
  UpgradeTargetSummary,
} from "@langwatch/upgrade/reader";
import type { PreRosterHistory } from "@langwatch/upgrade/serving-roster";

/**
 * The upgrade ledger as the checkup and the Upgrades page read it: the runner's own tables,
 * read only, through the framework's reader (Q-U8, default taken). Specs:
 * modules/ops/specs/upgrades-checkup.feature, modules/ops/specs/upgrades.feature
 */
export interface UpgradeLedgerRepository {
  findStatus(): Promise<UpgradeStatus>;
  /** The deprecation register this image ships (ruling D8). */
  findDeprecations(): Deprecation[];
  /** What this image is: its release, or the newest release it contains and its commit. */
  findImageVersion(): UpgradeImageVersion;
  findSteps(filter?: ListStepsFilter): Promise<UpgradeStepPage>;
  findReleases(): Promise<UpgradeReleasePage>;
  findRuns(input?: ListRunsInput): Promise<UpgradeRunPage>;
  /** Refuses with `upgrade_not_found` when neither the ledger nor the image holds the step. */
  getStep(input: { id: string }): Promise<UpgradeStepDetail>;
  /** Refuses with `upgrade_not_found` when the ledger holds no such run. */
  getRun(input: { id: string }): Promise<UpgradeRunDetail>;
  findTargets(): Promise<UpgradeTargetSummary[]>;
  /** Sets a failed step pending in one conditional write; false when it was not failed. */
  reopenFailedStep(input: { id: string }): Promise<boolean>;
  /** The processes that heartbeat within `staleAfterMs`, with the credential keys each holds. */
  findLiveRoster(input: { staleAfterMs: number }): Promise<ServingRosterEntry[]>;
  /** What tells whether a release older than the roster may still be serving (ADR-173). */
  findPreRosterHistory(): Promise<PreRosterHistory>;
}
