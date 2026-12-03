// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { type ErasedRollupDay, RollupErasureRepository } from "../rollup-erasure.repository.ts";

/** One rollup or restatement-index row, as far as erasure can see it. */
type MemoryRollupActorRow = { tenantId: string; day: string; rawActorId: string };

export class MemoryRollupErasureRepository extends RollupErasureRepository {
  readonly rollupRows: MemoryRollupActorRow[] = [];
  readonly restatementRows: MemoryRollupActorRow[] = [];
  readonly chargeRows: MemoryRollupActorRow[] = [];
  /** The OCSF and KPI rows a trace holds, as far as erasure can see them. */
  readonly traceRows: { tenantId: string; traceId: string }[] = [];

  private constructor() {
    super();
  }

  static create(): MemoryRollupErasureRepository {
    return new MemoryRollupErasureRepository();
  }

  async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }): Promise<void> {
    const kept = this.traceRows.filter(
      (row) => row.tenantId !== input.tenantId || !input.traceIds.includes(row.traceId),
    );
    this.traceRows.splice(0, this.traceRows.length, ...kept);
  }

  async findDaysCarryingActor(input: {
    tenantIds: string[];
    rawActorId: string;
  }): Promise<ErasedRollupDay[]> {
    return input.tenantIds.flatMap((tenantId) =>
      [
        ...new Set(
          this.rollupRows
            .filter((row) => row.tenantId === tenantId && row.rawActorId === input.rawActorId)
            .map((row) => row.day),
        ),
      ]
        .toSorted()
        .map((day) => ({ tenantId, day })),
    );
  }

  async deleteRowsCarryingActor(input: { tenantIds: string[]; rawActorId: string }): Promise<void> {
    const kept = this.rollupRows.filter(
      (row) => !(input.tenantIds.includes(row.tenantId) && row.rawActorId === input.rawActorId),
    );
    this.rollupRows.splice(0, this.rollupRows.length, ...kept);
  }

  async renameActorInRestatementIndex(input: {
    tenantIds: string[];
    rawActorId: string;
    pseudonymousActorId: string;
  }): Promise<void> {
    for (const row of this.restatementRows) {
      if (input.tenantIds.includes(row.tenantId) && row.rawActorId === input.rawActorId) {
        row.rawActorId = input.pseudonymousActorId;
      }
    }
  }

  async renameActorInCharges(input: {
    tenantIds: string[];
    rawActorId: string;
    pseudonymousActorId: string;
  }): Promise<void> {
    for (const row of this.chargeRows) {
      if (input.tenantIds.includes(row.tenantId) && row.rawActorId === input.rawActorId) {
        row.rawActorId = input.pseudonymousActorId;
      }
    }
  }
}
