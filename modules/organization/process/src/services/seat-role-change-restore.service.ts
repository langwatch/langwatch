import type { SeatPurchasePurpose } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type {
  PendingSeatRoleChangeRecord,
  PendingSeatRoleChangeRepository,
} from "../repositories/pending-seat-role-change.repository.ts";
import {
  paidSeatPayment,
  readSeatRoleChangePurpose,
} from "../rules/seat-purchase-purpose.rules.ts";
import type { SeatPaymentRef } from "../rules/seat-role-change.rules.ts";

const logger = createLogger("langwatch:organization:seatRoleChangeRestore");

/**
 * A role change whose record expired before its seat was paid (role-change-seat.feature): the
 * purpose the payment kept makes it waiting again, so the one applier that claims it writes it,
 * still guarded by the role version it read.
 */
export class SeatRoleChangeRestoreService {
  static create(dependencies: {
    pending: PendingSeatRoleChangeRepository;
  }): SeatRoleChangeRestoreService {
    return new SeatRoleChangeRestoreService(dependencies.pending);
  }

  private constructor(private readonly pending: PendingSeatRoleChangeRepository) {}

  /** The change the paid fact's purpose names, kept again; none when it names no change. */
  async findRestored({
    organizationId,
    payment,
    seats,
    purpose,
  }: {
    organizationId: string;
    payment: SeatPaymentRef;
    seats: number | undefined;
    purpose: SeatPurchasePurpose | undefined;
  }): Promise<PendingSeatRoleChangeRecord[]> {
    const named = readSeatRoleChangePurpose(purpose);
    const paid = paidSeatPayment({ payment, seats });
    if (!named.named || !paid.named) return [];
    const change = named.value;
    const record: PendingSeatRoleChangeRecord = {
      id: change.changeId,
      organizationId,
      userId: change.userId,
      role: change.role,
      requestedBy: change.requestedBy,
      payment: paid.value,
      url: "",
      status: "waiting",
      reason: null,
      createdAt: nowInstant().epochMilliseconds,
      ...(change.roleVersion === undefined ? {} : { roleVersion: change.roleVersion }),
    };
    if (await this.pending.save(record)) {
      logger.info(
        { organizationId, changeId: record.id },
        "paid role change restored from billing",
      );
      return [record];
    }
    // Restored by a delivery at the same time: that record is the one to apply.
    return this.pending.findByPayment({ organizationId, payment });
  }
}
