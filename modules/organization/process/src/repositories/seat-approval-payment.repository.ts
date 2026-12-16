import type { SeatPayment } from "@langwatch/enterprise-billing-contract";
import type { SeatRequestResolved } from "@langwatch/organization-contract";

import type { SeatPaymentRef } from "../rules/seat-role-change.rules.ts";

/** One opening of one seat request: a request answered and asked again is a new opening. */
export type SeatApprovalOpening = Readonly<{
  organizationId: string;
  seatRequestId: string;
  /** Epoch milliseconds the request opened at. */
  openedAt: number;
}>;

/** The administrator who approved with a seat; the paid approval is made in their name. */
export type SeatApprover = Readonly<{ id: string; name: string | null; email: string | null }>;

/** The payment an opening's approval waits on, and the outcome once the approval landed. */
export type SeatApprovalPaymentRecord = SeatApprovalOpening &
  Readonly<{
    payment: SeatPayment;
    approvedBy: SeatApprover;
    approved: SeatRequestResolved["outcome"] | null;
  }>;

/**
 * The seat payment an approval with a seat waits on, kept by the opening it was bought for so
 * completing the approval settles that payment and no other, and found by the payment when
 * billing announces it paid (seat-requests.feature).
 */
export interface SeatApprovalPaymentRepository {
  /** Keeps the payment for the opening, replacing one an earlier approval of it kept. */
  save(
    input: SeatApprovalOpening & { payment: SeatPayment; approvedBy: SeatApprover },
  ): Promise<void>;
  /** The payment kept for the opening, or none once it expired or was never kept. */
  find(input: SeatApprovalOpening): Promise<SeatApprovalPaymentRecord[]>;
  /** The latest approval waiting on this payment, or none. */
  findByPayment(input: {
    organizationId: string;
    payment: SeatPaymentRef;
  }): Promise<SeatApprovalPaymentRecord[]>;
  /** Records that the opening's approval landed, so a later completion answers it as it is. */
  markApproved(
    input: SeatApprovalOpening & { outcome: SeatRequestResolved["outcome"] },
  ): Promise<void>;
}
