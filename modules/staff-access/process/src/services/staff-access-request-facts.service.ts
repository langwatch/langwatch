import type { EventingCommandSender } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { StaffAccessRequestChangedEventData } from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type { RecordStaffAccessRequestChangedCommandData } from "../eventing/staff-access-request.commands.ts";
import type { StaffAccessRequestRow } from "../repositories/staff-access.repository.ts";

const logger = createLogger("langwatch:staff-access:request-facts");

export type StaffAccessRequestSenders = Readonly<{
  recordRequestChanged: Pick<
    EventingCommandSender<RecordStaffAccessRequestChangedCommandData>,
    "send"
  >;
}>;

/**
 * Records each step of a request under its owner, so the owner's open agents page rereads. The
 * senders arrive once the pipeline registers. A record that fails never undoes the step.
 */
export class StaffAccessRequestFactsService {
  #senders: StaffAccessRequestSenders | undefined;

  private constructor(private readonly deps: { now: () => Instant }) {}

  static create(deps: { now: () => Instant }): StaffAccessRequestFactsService {
    return new StaffAccessRequestFactsService(deps);
  }

  connect(senders: StaffAccessRequestSenders): void {
    this.#senders = senders;
  }

  async changed({
    row,
    change,
  }: {
    row: Pick<StaffAccessRequestRow, "id" | "ownerUserId">;
    change: StaffAccessRequestChangedEventData["change"];
  }): Promise<void> {
    try {
      if (!this.#senders) throw new Error("staff_access_request is not registered in this process");
      await this.#senders.recordRequestChanged.send({
        tenantId: row.ownerUserId,
        requestId: row.id,
        change,
        occurredAt: this.deps.now().epochMilliseconds,
      });
    } catch (error) {
      logger.warn({ error, requestId: row.id, change }, "a staff access step was not recorded");
    }
  }
}
