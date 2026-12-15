// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

import {
  CreditPurchaseRepository,
  type CreditPurchasePaid,
  type CreditPurchaseRecord,
} from "../credit-purchase.repository.ts";
import type { MemoryBillingStore } from "./memory.billing.store.ts";

type Stamp = "disputedAt" | "keptAt" | "refundedAt";

/** The credits purchases on the memory store; `store.creditPurchases` is the test's view. */
export class MemoryCreditPurchaseRepository extends CreditPurchaseRepository {
  private constructor(private readonly store: MemoryBillingStore) {
    super();
  }

  static create(store: MemoryBillingStore): MemoryCreditPurchaseRepository {
    return new MemoryCreditPurchaseRepository(store);
  }

  async recordPaid({
    standing,
    ...input
  }: CreditPurchasePaid): Promise<{ purchase: CreditPurchaseRecord; recorded: boolean }> {
    const existing = this.store.creditPurchases.find(
      (row) => row.stripeCheckoutSessionId === input.stripeCheckoutSessionId,
    );
    if (existing) return { purchase: existing, recorded: false };
    const purchase: CreditPurchaseRecord = {
      id: generate("credit").toString(),
      ...input,
      state: standing?.state ?? "paid",
      disputedAt: standing?.disputedAt ?? null,
      keptAt: standing?.keptAt ?? null,
      refundedAt: standing?.refundedAt ?? null,
      depletionNoticeSentAt: null,
    };
    this.store.creditPurchases.push(purchase);
    return { purchase, recorded: true };
  }

  async findByOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<CreditPurchaseRecord[]> {
    return this.store.creditPurchases
      .filter((row) => row.organizationId === organizationId)
      .toSorted(
        (a, b) =>
          a.purchasedAt.epochMilliseconds - b.purchasedAt.epochMilliseconds ||
          a.id.localeCompare(b.id),
      );
  }

  async findByPaymentIntent({
    stripePaymentIntentId,
  }: {
    stripePaymentIntentId: string;
  }): Promise<CreditPurchaseRecord[]> {
    return this.store.creditPurchases
      .filter((row) => row.stripePaymentIntentId === stripePaymentIntentId)
      .toSorted(
        (a, b) =>
          a.purchasedAt.epochMilliseconds - b.purchasedAt.epochMilliseconds ||
          a.id.localeCompare(b.id),
      );
  }

  async markDisputed(input: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    return this.stamp({
      ...input,
      stamp: "disputedAt",
      state: "disputed",
      when: (row) => row.disputedAt === null,
    });
  }

  async markKept(input: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    // A win seen before its dispute opened: a dispute of no length, so the later opening is inert.
    const unseen = this.stamp({
      ...input,
      stamp: "keptAt",
      state: "kept",
      when: (row) => row.disputedAt === null && row.keptAt === null && row.refundedAt === null,
      alsoDisputed: true,
    });
    const kept = this.stamp({
      ...input,
      stamp: "keptAt",
      state: "kept",
      when: (row) => row.disputedAt !== null && row.keptAt === null && row.refundedAt === null,
    });
    return [...kept, ...unseen];
  }

  async markRefunded(input: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    return this.stamp({
      ...input,
      stamp: "refundedAt",
      state: "refunded_by_stripe",
      when: (row) => row.refundedAt === null,
    });
  }

  async markDepletionNoticeSent({
    organizationId,
    id,
    at,
  }: {
    organizationId: string;
    id: string;
    at: Instant;
  }): Promise<boolean> {
    const index = this.store.creditPurchases.findIndex(
      (row) => row.id === id && row.organizationId === organizationId && !row.depletionNoticeSentAt,
    );
    if (index < 0) return false;
    this.store.creditPurchases[index] = {
      ...this.store.creditPurchases[index]!,
      depletionNoticeSentAt: at,
    };
    return true;
  }

  private stamp({
    stripePaymentIntentId,
    at,
    stamp,
    state,
    when,
    alsoDisputed = false,
  }: {
    stripePaymentIntentId: string;
    at: Instant;
    stamp: Stamp;
    state: CreditPurchaseRecord["state"];
    when: (row: CreditPurchaseRecord) => boolean;
    alsoDisputed?: boolean;
  }): CreditPurchaseRecord[] {
    const stamped: CreditPurchaseRecord[] = [];
    this.store.creditPurchases.forEach((row, index) => {
      if (row.stripePaymentIntentId !== stripePaymentIntentId || !when(row)) return;
      const next = { ...row, ...(alsoDisputed ? { disputedAt: at } : {}), [stamp]: at, state };
      this.store.creditPurchases[index] = next;
      stamped.push(next);
    });
    return stamped;
  }
}
