import {
  STAFF_ACCESS_LOG_FUNCTIONS,
  STAFF_ACCESS_LOG_LIMITS,
  STAFF_ACCESS_TRACE_FUNCTIONS,
  STAFF_ACCESS_TRACE_LIMITS,
  StaffObservabilityBusyError,
  StaffTraceBusyError,
} from "@langwatch/staff-access-contract";
import { type Instant, Temporal } from "@langwatch/time";

import type { StaffAccessEventRepository } from "../repositories/staff-access.repository.ts";
import type { StaffAccessFunctionCall } from "../rules/staff-access-function.rules.ts";

type SlotDeps = Readonly<{
  events: Pick<StaffAccessEventRepository, "findUnfinished">;
  now: () => Instant;
}>;

type SlotSettings = Readonly<{
  functionNames: string[];
  maxPerSession: number;
  maxPerProcess: number;
  /** Past the longest call, so a row never finished lets go in time. */
  unfinishedMs: number;
  busy: (limit: "session" | "process") => Error;
}>;

const SETTINGS = {
  traces: {
    functionNames: Object.keys(STAFF_ACCESS_TRACE_FUNCTIONS),
    maxPerSession: STAFF_ACCESS_TRACE_LIMITS.maxQueriesPerSession,
    maxPerProcess: STAFF_ACCESS_TRACE_LIMITS.maxQueriesPerProcess,
    unfinishedMs: STAFF_ACCESS_TRACE_LIMITS.timeoutMs * 3,
    busy: (limit) => new StaffTraceBusyError({ limit }),
  },
  logs: {
    functionNames: Object.keys(STAFF_ACCESS_LOG_FUNCTIONS),
    maxPerSession: STAFF_ACCESS_LOG_LIMITS.maxReadsPerSession,
    maxPerProcess: STAFF_ACCESS_LOG_LIMITS.maxReadsPerProcess,
    unfinishedMs: STAFF_ACCESS_LOG_LIMITS.timeoutMs * 2,
    busy: (limit) => new StaffObservabilityBusyError({ store: "logs", limit }),
  },
} as const satisfies Record<string, SlotSettings>;

/**
 * How many reads of one store run at once. The store serves ingestion too, so a read past a
 * limit is refused, never queued. A session's limit holds across processes: it is read from the
 * trail, where every call writes its row before it runs.
 */
export class StaffAccessReadSlotsService {
  #running = 0;

  private constructor(
    private readonly deps: SlotDeps,
    private readonly settings: SlotSettings,
  ) {}

  static create({
    store,
    ...deps
  }: SlotDeps & { store: keyof typeof SETTINGS }): StaffAccessReadSlotsService {
    return new StaffAccessReadSlotsService(deps, SETTINGS[store]);
  }

  /** @throws the store's busy refusal when the session or this process is at its limit */
  async run<Answer>({
    call,
    read,
  }: {
    call: StaffAccessFunctionCall;
    read: () => Promise<Answer>;
  }): Promise<Answer> {
    if (this.#running >= this.settings.maxPerProcess) throw this.settings.busy("process");
    this.#running += 1;
    try {
      const unfinished = await this.deps.events.findUnfinished({
        requestId: call.requestId,
        functionNames: this.settings.functionNames,
        since: this.deps
          .now()
          .subtract(Temporal.Duration.from({ milliseconds: this.settings.unfinishedMs })),
      });
      const others = unfinished.filter((row) => row.id !== call.eventId);
      if (others.length >= this.settings.maxPerSession) throw this.settings.busy("session");
      return await read();
    } finally {
      this.#running -= 1;
    }
  }
}
