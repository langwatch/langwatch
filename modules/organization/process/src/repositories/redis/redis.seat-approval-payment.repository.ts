import type { SeatPayment } from "@langwatch/enterprise-billing-contract";
import type { SeatRequestResolved } from "@langwatch/organization-contract";
import type { RedisConnection } from "@langwatch/redis-client";

import { paymentKey, type SeatPaymentRef } from "../../rules/seat-role-change.rules.ts";
import type {
  SeatApprovalOpening,
  SeatApprovalPaymentRecord,
  SeatApprovalPaymentRepository,
  SeatApprover,
} from "../seat-approval-payment.repository.ts";

const PREFIX = "organization:seat-approval-payment";
const BY_PAYMENT_PREFIX = "organization:seat-approval-by-payment";
/** An unpaid seat invoice is void within a day and a checkout expires the same day. */
const KEEP_SECONDS = 7 * 24 * 60 * 60;

/** The seat payments approvals wait on, in process Redis with a week's expiry. */
export class RedisSeatApprovalPaymentRepository implements SeatApprovalPaymentRepository {
  static create(redis: RedisConnection): RedisSeatApprovalPaymentRepository {
    return new RedisSeatApprovalPaymentRepository(redis);
  }

  private constructor(private readonly redis: RedisConnection) {}

  async save({
    payment,
    approvedBy,
    ...opening
  }: SeatApprovalOpening & { payment: SeatPayment; approvedBy: SeatApprover }): Promise<void> {
    const record: SeatApprovalPaymentRecord = { ...opening, payment, approvedBy, approved: null };
    await this.redis.set(keyOf(opening), JSON.stringify(record), "EX", KEEP_SECONDS);
    await this.redis.set(
      byPaymentKeyOf({ organizationId: opening.organizationId, payment }),
      JSON.stringify(opening),
      "EX",
      KEEP_SECONDS,
    );
  }

  async find(opening: SeatApprovalOpening): Promise<SeatApprovalPaymentRecord[]> {
    const raw = await this.redis.get(keyOf(opening));
    return raw ? [JSON.parse(raw) as SeatApprovalPaymentRecord] : [];
  }

  async findByPayment(input: {
    organizationId: string;
    payment: SeatPaymentRef;
  }): Promise<SeatApprovalPaymentRecord[]> {
    const raw = await this.redis.get(byPaymentKeyOf(input));
    if (!raw) return [];
    const records = await this.find(JSON.parse(raw) as SeatApprovalOpening);
    return records.filter((record) => paymentKey(record.payment) === paymentKey(input.payment));
  }

  async markApproved({
    outcome,
    ...opening
  }: SeatApprovalOpening & { outcome: SeatRequestResolved["outcome"] }): Promise<void> {
    const [record] = await this.find(opening);
    if (!record) return;
    const approved = JSON.stringify({ ...record, approved: outcome });
    await this.redis.set(keyOf(opening), approved, "KEEPTTL");
  }
}

/** The organization in braces is the Cluster hash tag, as the other organization keys use. */
function keyOf({ organizationId, seatRequestId, openedAt }: SeatApprovalOpening): string {
  return `${PREFIX}:{${organizationId}}:${seatRequestId}:${openedAt}`;
}

function byPaymentKeyOf({
  organizationId,
  payment,
}: {
  organizationId: string;
  payment: SeatPaymentRef;
}): string {
  return `${BY_PAYMENT_PREFIX}:{${organizationId}}:${paymentKey(payment)}`;
}
