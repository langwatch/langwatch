// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

import { creditPurchaseStateOf, disputeWonAt } from "../../rules/credit-dispute.rules.ts";
import {
  CreditPurchaseRepository,
  type CreditDisputesMark,
  type CreditPurchasePaid,
  type CreditPurchaseRecord,
} from "../credit-purchase.repository.ts";
import type { MemoryBillingStore } from "./memory.billing.store.ts";

type StoredPurchase = MemoryBillingStore["creditPurchases"][number];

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
    if (existing) return { purchase: this.recordOf(existing), recorded: false };
    const purchase: StoredPurchase = {
      id: generate("credit").toString(),
      ...input,
      state: standing?.state ?? "paid",
      disputedAt: standing?.disputedAt ?? null,
      keptAt: standing?.keptAt ?? null,
      refundedAt: standing?.refundedAt ?? null,
      depletionNoticeSentAt: null,
    };
    this.store.creditPurchases.push(purchase);
    for (const dispute of standing?.disputes ?? []) {
      this.store.creditPurchaseDisputes.push({ ...dispute, creditPurchaseId: purchase.id });
    }
    return { purchase: this.recordOf(purchase), recorded: true };
  }

  async findByOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<CreditPurchaseRecord[]> {
    return this.listed((row) => row.organizationId === organizationId);
  }

  async findByPaymentIntent({
    stripePaymentIntentId,
  }: {
    stripePaymentIntentId: string;
  }): Promise<CreditPurchaseRecord[]> {
    return this.listed((row) => row.stripePaymentIntentId === stripePaymentIntentId);
  }

  async markDisputes({
    stripePaymentIntentId,
    disputes,
    at,
  }: CreditDisputesMark): Promise<CreditPurchaseRecord[]> {
    return this.eachOf(stripePaymentIntentId, (row) => {
      let next: StoredPurchase | null = null;
      for (const { stripeDisputeId, won } of disputes) {
        const current: StoredPurchase = next ?? row;
        const stamped: StoredPurchase | null = won
          ? this.wonOn({ row: current, stripeDisputeId, at })
          : this.openedOn({ row: current, stripeDisputeId, at });
        next = stamped ?? next;
      }
      return next;
    });
  }

  private openedOn({
    row,
    stripeDisputeId,
    at,
  }: {
    row: StoredPurchase;
    stripeDisputeId: string;
    at: Instant;
  }): StoredPurchase | null {
    if (this.disputeOf(row.id, stripeDisputeId)) return null;
    this.store.creditPurchaseDisputes.push({
      creditPurchaseId: row.id,
      stripeDisputeId,
      disputedAt: at,
      keptAt: null,
    });
    return {
      ...row,
      ...(row.disputedAt ? {} : { disputedAt: at }),
      ...(row.refundedAt ? {} : { state: "disputed" as const }),
    };
  }

  private wonOn({
    row,
    stripeDisputeId,
    at,
  }: {
    row: StoredPurchase;
    stripeDisputeId: string;
    at: Instant;
  }): StoredPurchase | null {
    if (row.refundedAt) return null;
    const dispute = this.disputeOf(row.id, stripeDisputeId);
    if (dispute?.keptAt) return null;
    if (dispute) {
      const index = this.store.creditPurchaseDisputes.indexOf(dispute);
      const keptAt = disputeWonAt({
        disputedAt: dispute.disputedAt,
        purchaseKeptAt: row.keptAt,
        at,
      });
      this.store.creditPurchaseDisputes[index] = { ...dispute, keptAt };
    } else {
      // A win seen before its dispute opened: a dispute of no length, so the later opening is inert.
      this.store.creditPurchaseDisputes.push({
        creditPurchaseId: row.id,
        stripeDisputeId,
        disputedAt: at,
        keptAt: at,
      });
    }
    const open = this.disputesOf(row.id).some(({ keptAt }) => keptAt === null);
    if (open) return row;
    return {
      ...row,
      disputedAt: row.disputedAt ?? at,
      keptAt: row.keptAt ?? at,
      state: "kept" as const,
    };
  }

  async markRefunded({
    stripePaymentIntentId,
    at,
  }: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]> {
    return this.eachOf(stripePaymentIntentId, (row) =>
      row.refundedAt ? null : { ...row, refundedAt: at, state: "refunded_by_stripe" as const },
    );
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

  /** Applies `change` to each purchase of the payment; null leaves it, unstamped. */
  private eachOf(
    stripePaymentIntentId: string,
    change: (row: StoredPurchase) => StoredPurchase | null,
  ): CreditPurchaseRecord[] {
    const stamped: CreditPurchaseRecord[] = [];
    this.store.creditPurchases.forEach((row, index) => {
      if (row.stripePaymentIntentId !== stripePaymentIntentId) return;
      const next = change(row);
      if (!next) return;
      this.store.creditPurchases[index] = next;
      stamped.push(this.recordOf(next));
    });
    return stamped;
  }

  private listed(matches: (row: StoredPurchase) => boolean): CreditPurchaseRecord[] {
    return this.store.creditPurchases
      .filter(matches)
      .toSorted(
        (a, b) =>
          a.purchasedAt.epochMilliseconds - b.purchasedAt.epochMilliseconds ||
          a.id.localeCompare(b.id),
      )
      .map((row) => this.recordOf(row));
  }

  private disputeOf(creditPurchaseId: string, stripeDisputeId: string) {
    return this.store.creditPurchaseDisputes.find(
      (each) =>
        each.creditPurchaseId === creditPurchaseId && each.stripeDisputeId === stripeDisputeId,
    );
  }

  private disputesOf(creditPurchaseId: string) {
    return this.store.creditPurchaseDisputes.filter(
      (each) => each.creditPurchaseId === creditPurchaseId,
    );
  }

  private recordOf(row: StoredPurchase): CreditPurchaseRecord {
    const disputes = this.disputesOf(row.id)
      .toSorted(
        (a, b) =>
          a.disputedAt.epochMilliseconds - b.disputedAt.epochMilliseconds ||
          a.stripeDisputeId.localeCompare(b.stripeDisputeId),
      )
      .map(({ stripeDisputeId, disputedAt, keptAt }) => ({ stripeDisputeId, disputedAt, keptAt }));
    return { ...row, state: creditPurchaseStateOf({ ...row, disputes }), disputes };
  }
}
