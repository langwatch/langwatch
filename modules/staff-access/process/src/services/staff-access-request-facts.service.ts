import type { EventingCommandSender } from "@langwatch/eventing";
import { createLogger } from "@langwatch/observability";
import type { OpsApi } from "@langwatch/ops-contract";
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

type RequestFactsDeps = Readonly<{
  ops: Pick<OpsApi, "listPlatformOperators">;
  now: () => Instant;
}>;

/**
 * Records each step of a request under its owner and every operator, whose open agents pages list
 * it and reread. The senders arrive once the pipeline registers. A failure never undoes the step.
 */
export class StaffAccessRequestFactsService {
  #senders: StaffAccessRequestSenders | undefined;

  private constructor(private readonly deps: RequestFactsDeps) {}

  static create(deps: RequestFactsDeps): StaffAccessRequestFactsService {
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
    const occurredAt = this.deps.now().epochMilliseconds;
    const step = { requestId: row.id, change, occurredAt };
    const readers = await this.readersOf({ ownerUserId: row.ownerUserId, step });
    await Promise.all(readers.map((tenantId) => this.record({ tenantId, ...step })));
  }

  private async record(
    command: RecordStaffAccessRequestChangedCommandData & { tenantId: string },
  ): Promise<void> {
    try {
      if (!this.#senders) throw new Error("staff_access_request is not registered in this process");
      await this.#senders.recordRequestChanged.send(command);
    } catch (error) {
      const { requestId, change } = command;
      logger.warn({ error, requestId, change }, "a staff access step was not recorded");
    }
  }

  /** Every operator's page lists every request; the owner's alone when they cannot be listed. */
  private async readersOf({
    ownerUserId,
    step,
  }: {
    ownerUserId: string;
    step: StaffAccessRequestChangedEventData;
  }): Promise<string[]> {
    try {
      const operators = await this.deps.ops.listPlatformOperators();
      return [...new Set([ownerUserId, ...operators.map(({ userId }) => userId)])];
    } catch (error) {
      logger.warn({ error, ...step }, "a staff access step is recorded for its owner alone");
      return [ownerUserId];
    }
  }
}
