import { type SeatPurchase } from "@langwatch/enterprise-billing-contract";
import { HandledError, ValidationError } from "@langwatch/handled-error";
import type { Logger } from "@langwatch/observability";
import {
  type SeatApprovalCompletion,
  type SeatApprovalWithSeat,
  SeatRequestNotFoundError,
  type SeatRequestResolved,
} from "@langwatch/organization-contract";

import type {
  SeatApprovalPaymentRecord,
  SeatApprovalPaymentRepository,
} from "../repositories/seat-approval-payment.repository.ts";
import type { SeatRequestRepository } from "../repositories/seat-request.repository.ts";
import type { SeatPaymentRef } from "../rules/seat-role-change.rules.ts";
import type { OrganizationPlanUser } from "./organization-seat-license.service.ts";
import type { SeatRequestPeers } from "./seat-request.service.ts";

/** Thrown to the paid fact while its payment still reads open, so eventing delivers it again. */
export class SeatApprovalNotSettledYetError extends Error {
  constructor(seatRequestId: string) {
    super(`The approval of seat request ${seatRequestId} waits on a payment not settled yet`);
    this.name = "SeatApprovalNotSettledYetError";
  }
}

type Approve = (input: {
  organizationId: string;
  seatRequestId: string;
  by: OrganizationPlanUser;
  buySeat?: () => Promise<boolean>;
  openedAt: number;
}) => Promise<SeatRequestResolved>;

type Dependencies = Readonly<{
  requests: Pick<SeatRequestRepository, "getOpen">;
  payments: SeatApprovalPaymentRepository;
  peers: Pick<SeatRequestPeers, "addFullSeat" | "settleSeatPayment">;
  /** Whether the organization buys its seats through its live Stripe seat subscription. */
  paysPerSeat: (input: { organizationId: string }) => Promise<boolean>;
  approve: Approve;
  logger: Pick<Logger, "warn">;
}>;

/**
 * Approve that buys its seat (modules/organization/specs/seat-requests.feature). An approval
 * waiting on a Stripe page completes from whichever comes first: the administrator's return or
 * billing's paid fact. The request's claim lets only one of them approve.
 */
export class SeatApprovalPaymentService {
  static create(dependencies: Dependencies): SeatApprovalPaymentService {
    return new SeatApprovalPaymentService(dependencies);
  }

  private constructor(private readonly dependencies: Dependencies) {}

  /**
   * The purchase runs under the approval's claim, so one request buys at most one seat; a seat
   * bought for an approval that then fails stays free for the next one.
   */
  async approveWithSeat(input: {
    organizationId: string;
    seatRequestId: string;
    by: OrganizationPlanUser;
  }): Promise<SeatApprovalWithSeat> {
    const { organizationId, by } = input;
    const { openedAt } = await this.dependencies.requests.getOpen({
      organizationId,
      id: input.seatRequestId,
    });
    const bought: { purchase?: SeatPurchase } = {};
    const buySeat = async () => {
      if (!(await this.dependencies.paysPerSeat({ organizationId }))) return false;
      bought.purchase = await this.dependencies.peers.addFullSeat({
        organizationId,
        customerEmail: by.email ?? null,
      });
      return bought.purchase.status === "added";
    };
    try {
      // The opening the payment reference names, so a replaced one is never approved for it.
      const { outcome } = await this.dependencies.approve({ ...input, buySeat, openedAt });
      return { status: "approved", outcome, seatAdded: bought.purchase !== undefined };
    } catch (error) {
      const { purchase } = bought;
      const refused = HandledError.isHandled(error) && error.code === "member_seat_limit_reached";
      if (refused && purchase?.status === "payment_required") {
        await this.dependencies.payments.save({
          organizationId,
          seatRequestId: input.seatRequestId,
          openedAt,
          payment: purchase.payment,
          approvedBy: { id: by.id, name: by.name ?? null, email: by.email ?? null },
        });
        return {
          status: "payment_required",
          url: purchase.url,
          paymentRef: JSON.stringify({ openedAt }),
        };
      }
      throw error;
    }
  }

  /** After the Stripe page: approves once the seat is paid; waiting while the page is open. */
  async complete(input: {
    organizationId: string;
    seatRequestId: string;
    paymentRef: string;
    by: OrganizationPlanUser;
  }): Promise<SeatApprovalCompletion> {
    const { organizationId, seatRequestId, by } = input;
    const { openedAt } = parsePaymentRef(input.paymentRef);
    const opening = { organizationId, seatRequestId, openedAt };
    // Only the payment this opening's approval kept is settled, whatever the reference names.
    const [record] = await this.dependencies.payments.find(opening);
    // Billing's paid fact approved it first: answered as it landed, never approved twice.
    if (record?.approved) return { status: "approved", outcome: record.approved };
    const request = await this.dependencies.requests.getOpen({ organizationId, id: seatRequestId });
    // A payment opened before a decline and a new ask never approves the new opening.
    if (request.openedAt !== openedAt) throw new SeatRequestNotFoundError(seatRequestId);
    if (!record) throw new ValidationError(UNKNOWN_PAYMENT_REF);
    try {
      return await this.settleAndApprove({ record, by, proven: false });
    } catch (error) {
      // The paid fact claimed the request meanwhile: its approval is this one's answer.
      if (!HandledError.isHandled(error) || error.code !== "seat_request_not_found") throw error;
      const [settled] = await this.dependencies.payments.find(opening);
      if (settled?.approved) return { status: "approved", outcome: settled.approved };
      throw error;
    }
  }

  /**
   * Billing's paid fact for a seat payment: the approval waiting on it completes in its
   * approver's name, with no browser tab open. A request answered meanwhile, or whose seat
   * another change took, keeps the seat bought and approves nothing.
   */
  async paymentPaid({
    organizationId,
    payment,
  }: {
    organizationId: string;
    payment: SeatPaymentRef;
  }): Promise<void> {
    const [record] = await this.dependencies.payments.findByPayment({ organizationId, payment });
    if (!record || record.approved) return;
    try {
      const request = await this.dependencies.requests.getOpen({
        organizationId,
        id: record.seatRequestId,
      });
      if (request.openedAt !== record.openedAt) return;
      // The checkout's own paid fact proves it paid; an invoice is settled by billing first.
      const proven = payment.kind === "checkout";
      const done = await this.settleAndApprove({ record, by: record.approvedBy, proven });
      if (done.status === "waiting") throw new SeatApprovalNotSettledYetError(record.seatRequestId);
    } catch (error) {
      if (!HandledError.isHandled(error)) throw error;
      this.dependencies.logger.warn(
        { organizationId, seatRequestId: record.seatRequestId, code: error.code },
        "paid seat approval not applied; the seat stays bought",
      );
    }
  }

  /** Approves once the payment is paid; the claim names the opening, so it approves once. */
  private async settleAndApprove({
    record,
    by,
    proven,
  }: {
    record: SeatApprovalPaymentRecord;
    by: OrganizationPlanUser;
    proven: boolean;
  }): Promise<SeatApprovalCompletion> {
    const { organizationId, seatRequestId, openedAt } = record;
    if (!proven) {
      const { status } = await this.dependencies.peers.settleSeatPayment({
        organizationId,
        payment: record.payment,
      });
      if (status === "open") return { status: "waiting" };
      if (status === "failed") return { status: "failed" };
    }
    const { outcome } = await this.dependencies.approve({
      organizationId,
      seatRequestId,
      by,
      openedAt,
    });
    // The approval stands either way; a lost mark only makes a later completion read not found.
    await this.dependencies.payments
      .markApproved({ organizationId, seatRequestId, openedAt, outcome })
      .catch((error: unknown) => {
        this.dependencies.logger.warn(
          { error, organizationId, seatRequestId },
          "could not record a paid seat approval as approved",
        );
      });
    return { status: "approved", outcome };
  }
}

const UNKNOWN_PAYMENT_REF = "The seat payment reference is not one this approval handed out";

/** The opening the reference `approveWithSeat` handed out names; anything else is refused. */
function parsePaymentRef(paymentRef: string): { openedAt: number } {
  let candidate: { openedAt?: unknown } | null;
  try {
    candidate = JSON.parse(paymentRef);
  } catch {
    throw new ValidationError(UNKNOWN_PAYMENT_REF);
  }
  const openedAt = candidate?.openedAt;
  if (typeof openedAt !== "number") throw new ValidationError(UNKNOWN_PAYMENT_REF);
  return { openedAt };
}
