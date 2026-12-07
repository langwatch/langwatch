import {
  STAFF_ACCESS_TRACE_FUNCTIONS,
  STAFF_ACCESS_TRACE_LIMITS,
  StaffTraceBusyError,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type { StaffAccessEventRepository } from "../../../repositories/staff-access.repository.ts";
import type { StaffAccessFunctionCall } from "../../../rules/staff-access-function.rules.ts";

const TRACE_FUNCTIONS = Object.keys(STAFF_ACCESS_TRACE_FUNCTIONS);
/** Past the longest call, two reads and its lookups, so a row never finished lets go in time. */
const UNFINISHED_MS = STAFF_ACCESS_TRACE_LIMITS.timeoutMs * 3;

/**
 * How many trace queries run at once. Tempo serves ingestion too, so a read past a limit is
 * refused, never queued. A session's limit holds across processes: it is read from the trail,
 * where every call writes its row before it runs.
 */
export class StaffAccessTraceSlotsService {
  #running = 0;

  private constructor(
    private readonly events: Pick<StaffAccessEventRepository, "findUnfinished">,
    private readonly now: () => Instant,
  ) {}

  static create(deps: {
    events: Pick<StaffAccessEventRepository, "findUnfinished">;
    now: () => Instant;
  }): StaffAccessTraceSlotsService {
    return new StaffAccessTraceSlotsService(deps.events, deps.now);
  }

  /** @throws {StaffTraceBusyError} when the session or this process is at its limit */
  async run<Answer>({
    call,
    read,
  }: {
    call: StaffAccessFunctionCall;
    read: () => Promise<Answer>;
  }): Promise<Answer> {
    if (this.#running >= STAFF_ACCESS_TRACE_LIMITS.maxQueriesPerProcess) {
      throw new StaffTraceBusyError({ limit: "process" });
    }
    this.#running += 1;
    try {
      const unfinished = await this.events.findUnfinished({
        requestId: call.requestId,
        functionNames: TRACE_FUNCTIONS,
        since: this.now().subtract(Temporal.Duration.from({ milliseconds: UNFINISHED_MS })),
      });
      const others = unfinished.filter((row) => row.id !== call.eventId);
      if (others.length >= STAFF_ACCESS_TRACE_LIMITS.maxQueriesPerSession) {
        throw new StaffTraceBusyError({ limit: "session" });
      }
      return await read();
    } finally {
      this.#running -= 1;
    }
  }
}
