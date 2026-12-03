// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/** One (tenant, UTC day) the cost rollup holds rows for an erased actor on. */
export interface ErasedRollupDay {
  tenantId: string;
  /** `YYYY-MM-DD`, as ClickHouse renders a `Date`. */
  day: string;
}

/**
 * The erasure's reach into governance's ClickHouse rows: the daily cost rollup for an erased actor
 * (ADR-128 §9 steps 3 and 5), and the per-trace rows of traces deleted forever (ADR-217).
 */
export abstract class RollupErasureRepository {
  /** Deletes the OCSF events and KPI rows of these traces; rollups without a trace id stay. */
  abstract eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void>;

  /** Every day that carries the actor, read before deleting: afterwards nothing can say. */
  abstract findDaysCarryingActor(input: {
    tenantIds: string[];
    rawActorId: string;
  }): Promise<ErasedRollupDay[]>;
  /** Deletes the actor's rollup rows; the caller replays the days to rebuild them. */
  abstract deleteRowsCarryingActor(input: {
    tenantIds: string[];
    rawActorId: string;
  }): Promise<void>;
  /** Overwrites the actor id in the restatement index, so a replay folds under the pseudonym. */
  abstract renameActorInRestatementIndex(input: {
    tenantIds: string[];
    rawActorId: string;
    pseudonymousActorId: string;
  }): Promise<void>;
  /** Overwrites the actor id in the charge record, so the drift check files it under the pseudonym. */
  abstract renameActorInCharges(input: {
    tenantIds: string[];
    rawActorId: string;
    pseudonymousActorId: string;
  }): Promise<void>;
}
