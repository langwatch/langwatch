import { HandledError } from "@langwatch/handled-error";
import {
  LangyLocalRecordNotFoundError,
  LangyLocalRecordUnreadableError,
} from "@langwatch/langy-contract";
import { createLogger } from "@langwatch/observability";

import type { LangyLocalUserWaitRepository } from "../../../repositories/langy-local-user-wait.repository.ts";
import type { StoredUserWait } from "../../../rules/langy-local-user-wait-record.rules.ts";

const logger = createLogger("langwatch:langy:local-control:waits");

/** Reads stored user waits: one by id, or every card still waiting on a turn. */
export class UserWaitReadsService {
  private readonly waits: LangyLocalUserWaitRepository;

  static create(options: { waits: LangyLocalUserWaitRepository }): UserWaitReadsService {
    return new UserWaitReadsService(options);
  }

  private constructor(options: { waits: LangyLocalUserWaitRepository }) {
    this.waits = options.waits;
  }

  /** Every card still waiting on one turn. */
  async listPending({
    conversationId,
    turnId,
  }: {
    conversationId: string;
    turnId: string;
  }): Promise<StoredUserWait[]> {
    const ids = await this.waits.findPendingIds({ conversationId, turnId });
    const pending: StoredUserWait[] = [];
    for (const id of ids) {
      let wait: StoredUserWait;
      try {
        wait = await this.getWait(id);
      } catch (error) {
        if (HandledError.isHandled(error) && error.code === "langy_local_record_not_found") {
          continue;
        }
        if (!(error instanceof LangyLocalRecordUnreadableError)) {
          throw error;
        }

        logger.warn({ waitId: id }, "skipping unreadable user wait");
        continue;
      }

      if (wait.state === "pending") {
        pending.push(wait);
      }
    }

    return pending;
  }

  /**
   * The stored wait; `langy_local_record_not_found` once its key has expired. A blob
   * we wrote that no longer decodes is corruption rather than absence, so it raises
   * under a code that tells the person at the command line to ask for the change again.
   */
  async getWait(waitId: string): Promise<StoredUserWait> {
    const lookup = await this.waits.find(waitId);
    if (lookup.kind === "miss") {
      throw new LangyLocalRecordNotFoundError();
    }
    if (lookup.kind === "unreadable") {
      throw new LangyLocalRecordUnreadableError({ reasons: lookup.reasons });
    }

    return lookup.value;
  }
}
