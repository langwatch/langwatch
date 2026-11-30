import type { SeatPayment } from "@langwatch/enterprise-billing-contract";
import type { SeatRequestResolved } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import { paymentKey, type SeatPaymentRef } from "../../rules/seat-role-change.rules.ts";
import type {
  SeatApprovalOpening,
  SeatApprovalPaymentRecord,
  SeatApprovalPaymentRepository,
  SeatApprover,
} from "../seat-approval-payment.repository.ts";

/** A week, as long as the Redis twin keeps a payment. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

type Kept = { record: SeatApprovalPaymentRecord; expiresAt: number };

/** The seat payments approvals wait on, held in the process for a week. */
export class MemorySeatApprovalPaymentRepository implements SeatApprovalPaymentRepository {
  private readonly payments = new Map<string, Kept>();
  private readonly byPayment = new Map<
    string,
    { opening: SeatApprovalOpening; expiresAt: number }
  >();

  static create({
    now = () => nowInstant().epochMilliseconds,
  }: { now?: () => number } = {}): MemorySeatApprovalPaymentRepository {
    return new MemorySeatApprovalPaymentRepository(now);
  }

  private constructor(private readonly now: () => number) {}

  async save({
    payment,
    approvedBy,
    ...opening
  }: SeatApprovalOpening & { payment: SeatPayment; approvedBy: SeatApprover }): Promise<void> {
    const expiresAt = this.now() + KEEP_MS;
    const record = { ...opening, payment, approvedBy, approved: null };
    this.payments.set(keyOf(opening), { record, expiresAt });
    this.byPayment.set(byPaymentKeyOf({ organizationId: opening.organizationId, payment }), {
      opening,
      expiresAt,
    });
  }

  async find(opening: SeatApprovalOpening): Promise<SeatApprovalPaymentRecord[]> {
    const kept = this.payments.get(keyOf(opening));
    return kept && kept.expiresAt > this.now() ? [kept.record] : [];
  }

  async findByPayment(input: {
    organizationId: string;
    payment: SeatPaymentRef;
  }): Promise<SeatApprovalPaymentRecord[]> {
    const pointer = this.byPayment.get(byPaymentKeyOf(input));
    if (!pointer || pointer.expiresAt <= this.now()) return [];
    const records = await this.find(pointer.opening);
    return records.filter((record) => paymentKey(record.payment) === paymentKey(input.payment));
  }

  async markApproved({
    outcome,
    ...opening
  }: SeatApprovalOpening & { outcome: SeatRequestResolved["outcome"] }): Promise<void> {
    const kept = this.payments.get(keyOf(opening));
    if (!kept || kept.expiresAt <= this.now()) return;
    this.payments.set(keyOf(opening), { ...kept, record: { ...kept.record, approved: outcome } });
  }
}

function keyOf({ organizationId, seatRequestId, openedAt }: SeatApprovalOpening): string {
  return `${organizationId}:${seatRequestId}:${openedAt}`;
}

function byPaymentKeyOf({
  organizationId,
  payment,
}: {
  organizationId: string;
  payment: SeatPaymentRef;
}): string {
  return `${organizationId}:${paymentKey(payment)}`;
}
