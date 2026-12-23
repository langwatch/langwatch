// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { generate } from "@langwatch/ksuid";
import type { Instant } from "@langwatch/time";

import {
  creditPurchaseStateOf,
  disputeWriteOf,
  type DisputeWritten,
} from "../../rules/credit-dispute.rules.ts";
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
      for (const mark of disputes) {
        const current: StoredPurchase = next ?? row;
        const write = disputeWriteOf({
          purchase: current,
          disputes: this.disputesOf(row.id),
          mark,
          at,
        });
        if (write.outcome === "written") next = this.applied({ row: current, write });
      }
      return next;
    });
  }

  /** Writes one dispute mark's row and purchase patch, as `disputeWriteOf` decided them. */
  private applied({ row, write }: { row: StoredPurchase; write: DisputeWritten }): StoredPurchase {
    const stored = { ...write.dispute, creditPurchaseId: row.id };
    const seen = this.disputeOf(row.id, write.dispute.stripeDisputeId);
    const index = seen ? this.store.creditPurchaseDisputes.indexOf(seen) : -1;
    if (index < 0) this.store.creditPurchaseDisputes.push(stored);
    else this.store.creditPurchaseDisputes[index] = stored;
    return write.purchase ? { ...row, ...write.purchase } : row;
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
