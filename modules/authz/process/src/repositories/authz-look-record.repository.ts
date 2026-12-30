import type { Instant } from "@langwatch/time";

import type { AuthzAuditRow } from "./authz-audit-trail.repository.ts";

/** The audit rows looks inside personal projects leave: one per look and window (ADR-272). */
export abstract class AuthzLookRecordRepository {
  /**
   * Inserts the row unless one of `ids` was written after `since`: one step, whichever processes
   * ask at once under the same `key`. Answers when the row that stands was written.
   */
  abstract insertOnce(input: {
    key: string;
    row: AuthzAuditRow;
    ids: readonly string[];
    since: Instant;
  }): Promise<Instant>;
}
