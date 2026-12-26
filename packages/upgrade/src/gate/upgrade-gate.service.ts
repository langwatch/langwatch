import type { InferredStep, UpgradeStep } from "../ledger.ts";
import type { ServingRoster } from "../serving-roster/index.ts";
import {
  detectRollbacks,
  type RollbackLedgerRun,
  type RollbackLedgerStep,
  rollbackReason,
} from "../serving-roster/rollback.ts";
import {
  apiPhaseVerdict,
  assertCurrent,
  firstInstallVerdict,
  servingImageSchema,
  servingRoleSchema,
  type ServingImage,
  type ServingRole,
  type ServingVerdict,
} from "./serving-gate.ts";

/** What the gate reads; `UpgradeLedgerRepository` answers it as it stands. */
export interface ServingGateLedger {
  findSteps(): Promise<readonly (Pick<UpgradeStep, "id" | "status"> & RollbackLedgerStep)[]>;
  findRuns(): Promise<readonly RollbackLedgerRun[]>;
  /** The steps the ledger seed would infer from the stores' own history (T0-F5). */
  findSeedSteps?(): Promise<readonly Pick<InferredStep, "id" | "status">[]>;
}

/** Reopens done steps and answers the ids it reopened; `onError` hears a reopen that failed. */
export interface ServingGateRollback {
  reopen(input: { ids: readonly string[]; reason: string }): Promise<string[]>;
  onReopened?: (input: { ids: readonly string[]; reason: string }) => void;
  onError?: (error: unknown) => void;
}

export type ServingGateImage = ServingImage & {
  /** What the serving roster names the build by: its release, or `git-<sha>` on cloud. */
  name: string;
  /** The background and tenant step ids the serving roster declares (plan 3.1, D2). */
  declaredSteps: readonly string[];
};

export interface UpgradeGate {
  admit(): Promise<ServingVerdict>;
  release(): Promise<void>;
  /** For a process about to exit with writes under way; see `ServingRoster.leaveSoon`. */
  releaseSoon(): Promise<void>;
  /** Admitted and not released; a failing roster write never changes it (Alex, 2026-10-09). */
  serving(): boolean;
}

/**
 * One serving process's gate (plan D5): `admit` reads the ledger, refuses by name when behind,
 * and records its roster entry only once admitted; `release` removes it at a
 * graceful stop. Spec: specs/upgrade/serving-gate.feature.
 */
export function createUpgradeGate({
  role,
  processId,
  image,
  ledger,
  roster,
  schemaIsEmpty,
  rollback,
  credentialKeys = [],
}: {
  role: ServingRole;
  processId: string;
  image: ServingGateImage;
  ledger: ServingGateLedger;
  roster: ServingRoster;
  /** Fingerprints of the credential keys this process opens values with (a re-seal reads them). */
  credentialKeys?: readonly string[];
  /** True when the application schema holds nothing yet (Q10's first install, the worker's). */
  schemaIsEmpty: () => Promise<boolean>;
  /** Round 9 (S3-ROLLBACK): absent, an admitted process reopens nothing. */
  rollback?: ServingGateRollback;
}): UpgradeGate {
  const gatedRole = servingRoleSchema.parse(role);
  const { release, blockingSteps } = servingImageSchema.parse(image);
  let admitted = false;
  return {
    async admit() {
      const [steps, runs] = await Promise.all([ledger.findSteps(), ledger.findRuns()]);
      const unregistered = unregisteredFor({ role: gatedRole, image, steps });
      const verdict = assertCurrent({
        ledger: { steps },
        image: { release, blockingSteps: [...blockingSteps, ...unregistered] },
      });
      if (verdict.outcome === "behind") {
        if (gatedRole === "api") {
          const outstanding = await pastTheSeed({
            ledger,
            steps,
            outstanding: verdict.outstanding,
          });
          return apiPhaseVerdict({ outstanding });
        }
        const empty = steps.length === 0 && runs.length === 0;
        return empty && (await schemaIsEmpty()) ? firstInstallVerdict() : verdict;
      }
      if (!verdict.admitted) return verdict;
      await roster.record({
        processId,
        role: gatedRole,
        image: image.name,
        release,
        steps: [...image.declaredSteps],
        credentialKeys: [...credentialKeys],
      });
      admitted = true;
      if (rollback) await reopenAfterRollback({ ledger, roster, rollback });
      return verdict;
    },
    async release() {
      admitted = false;
      await roster.stop();
    },
    async releaseSoon() {
      admitted = false;
      await roster.leaveSoon();
    },
    serving: () => admitted,
  };
}

/** Before the seed the ledger is empty; a step the seed would record done is not outstanding. */
async function pastTheSeed({
  ledger,
  steps,
  outstanding,
}: {
  ledger: ServingGateLedger;
  steps: readonly unknown[];
  outstanding: readonly string[];
}): Promise<readonly string[]> {
  if (steps.length > 0 || !ledger.findSeedSteps) return outstanding;
  const seeded = (await ledger.findSeedSteps()).filter(({ status }) => status === "done");
  const done = new Set(seeded.map(({ id }) => id));
  return outstanding.filter((id) => !done.has(id));
}

/** Only an upgrade run registers a declared step, so the worker runs one for any not there yet. */
function unregisteredFor({
  role,
  image,
  steps,
}: {
  role: ServingRole;
  image: ServingGateImage;
  steps: readonly Pick<UpgradeStep, "id">[];
}): string[] {
  if (role !== "worker") return [];
  const recorded = new Set(steps.map(({ id }) => id));
  return image.declaredSteps.filter((id) => !recorded.has(id));
}

/** A reopen never refuses a start: the failure is reported; the next admitted process retries. */
async function reopenAfterRollback({
  ledger,
  roster,
  rollback,
}: {
  ledger: ServingGateLedger;
  roster: ServingRoster;
  rollback: ServingGateRollback;
}): Promise<void> {
  try {
    const [steps, runs, live] = await Promise.all([
      ledger.findSteps(),
      ledger.findRuns(),
      roster.live(),
    ]);
    for (const sighting of detectRollbacks({ runs, steps, live })) {
      const reason = rollbackReason({ sighting });
      const ids = await rollback.reopen({ ids: sighting.stepIds, reason });
      if (ids.length > 0) rollback.onReopened?.({ ids, reason });
    }
  } catch (error) {
    rollback.onError?.(error);
  }
}
