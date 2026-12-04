// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { OrganizationIdPage, OrganizationIdPageInput } from "@langwatch/organization-contract";

import {
  type BillingCheckpoint,
  BillingCheckpointRepository,
  type BillingCheckpointRow,
} from "../billing-checkpoint.repository.ts";
import { MemoryBillingStore } from "./memory.billing.store.ts";

/** The state a month starts in, before the roll-up has reported anything. */
const UNREPORTED: BillingCheckpoint = {
  lastReportedTotal: 0,
  pendingReportedTotal: null,
  consecutiveFailures: 0,
  lastCountedEventId: null,
  pendingSinceMs: null,
};

/**
 * The two-phase meter checkpoint, held in a map keyed by organization month.
 * Absent means never reported, which is what the Prisma twin's null says.
 */
export class MemoryBillingCheckpointRepository extends BillingCheckpointRepository {
  private constructor(private readonly store: MemoryBillingStore) {
    super();
  }

  static create(store: MemoryBillingStore): MemoryBillingCheckpointRepository {
    return new MemoryBillingCheckpointRepository(store);
  }

  async findCheckpoint(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
  }): Promise<BillingCheckpoint | null> {
    return this.store.checkpoints.get(MemoryBillingStore.checkpointKey(params)) ?? null;
  }

  async listOrganizationIds({
    after,
    limit,
  }: OrganizationIdPageInput): Promise<OrganizationIdPage> {
    const ids = [...new Set(this.rows().map((row) => row.organizationId))]
      .toSorted()
      .filter((id) => after === undefined || id > after);
    if (limit === undefined || ids.length <= limit) return { ids, next: null };
    const page = ids.slice(0, limit);
    return { ids: page, next: page.at(-1) ?? null };
  }

  async findCheckpointsOfOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<BillingCheckpointRow[]> {
    return this.rows()
      .filter((row) => row.organizationId === organizationId)
      .toSorted(
        (a, b) => a.billingMonth.localeCompare(b.billingMonth) || a.meter.localeCompare(b.meter),
      );
  }

  async writeIntent(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
    pendingReportedTotal: number;
    pendingSinceMs: number;
    countedEventId?: string;
  }): Promise<void> {
    const current = await this.findCheckpoint(params);
    this.write(params, {
      lastReportedTotal: current?.lastReportedTotal ?? params.lastReportedTotal,
      pendingReportedTotal: params.pendingReportedTotal,
      pendingSinceMs: params.pendingSinceMs,
      consecutiveFailures: current?.consecutiveFailures ?? UNREPORTED.consecutiveFailures,
      lastCountedEventId: params.countedEventId,
    });
  }

  async recordCountedEvent(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    countedEventId: string;
  }): Promise<void> {
    const current = (await this.findCheckpoint(params)) ?? UNREPORTED;
    this.write(params, { ...current, lastCountedEventId: params.countedEventId });
  }

  async confirm(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
  }): Promise<void> {
    this.write(params, {
      lastReportedTotal: params.lastReportedTotal,
      pendingReportedTotal: null,
      pendingSinceMs: null,
      consecutiveFailures: 0,
    });
  }

  async clearPendingAndIncrementFailures(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    consecutiveFailures: number;
  }): Promise<void> {
    const current = await this.findCheckpoint(params);
    this.write(params, {
      lastReportedTotal: current?.lastReportedTotal ?? UNREPORTED.lastReportedTotal,
      pendingReportedTotal: null,
      pendingSinceMs: null,
      consecutiveFailures: params.consecutiveFailures,
    });
  }

  async incrementFailures(params: {
    organizationId: string;
    billingMonth: string;
    meter: string;
    lastReportedTotal: number;
    /** Null when the failure came before any total was chosen, as a failed price read does. */
    pendingReportedTotal: number | null;
    consecutiveFailures: number;
  }): Promise<void> {
    const current = await this.findCheckpoint(params);
    this.write(params, {
      lastReportedTotal: params.lastReportedTotal,
      pendingReportedTotal: params.pendingReportedTotal,
      pendingSinceMs:
        params.pendingReportedTotal === null ? null : (current?.pendingSinceMs ?? null),
      consecutiveFailures: params.consecutiveFailures,
    });
  }

  private rows(): BillingCheckpointRow[] {
    return [...this.store.checkpoints.entries()].map(([key, checkpoint]) => ({
      ...MemoryBillingStore.checkpointKeyParts(key),
      ...checkpoint,
    }));
  }

  /** Keeps the stored month_counted cursor unless the write names a new one. */
  private write(
    key: { organizationId: string; billingMonth: string; meter: string },
    checkpoint: Omit<BillingCheckpoint, "lastCountedEventId"> & {
      lastCountedEventId?: string | undefined;
    },
  ): void {
    const storeKey = MemoryBillingStore.checkpointKey(key);
    const lastCountedEventId =
      checkpoint.lastCountedEventId ??
      this.store.checkpoints.get(storeKey)?.lastCountedEventId ??
      null;
    this.store.checkpoints.set(storeKey, { ...checkpoint, lastCountedEventId });
  }
}
