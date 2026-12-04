import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";

const logger = createLogger("langwatch:staff-access:refusal-trail");

/** A refused call of a known session, with the answer it got. */
export type StaffAccessRefusedCall = Readonly<{
  method: string;
  path: string;
  operation: string;
  permissions: readonly string[];
  projectId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  status: number;
  errorCode: string | null;
}>;

/**
 * The one writer of a refusal's trail row (ADR-202: every refusal of a staff key with a known
 * session leaves one). It also remembers the errors a service already wrote to its own row, so
 * the door, told of every refusal, writes none of those a second time.
 */
export class StaffAccessRefusalTrailService {
  readonly #written = new WeakSet<object>();

  private constructor(
    private readonly deps: Readonly<{
      events: Pick<StaffAccessEventRepository, "create">;
      now: () => Instant;
    }>,
  ) {}

  static create(deps: {
    events: Pick<StaffAccessEventRepository, "create">;
    now: () => Instant;
  }): StaffAccessRefusalTrailService {
    return new StaffAccessRefusalTrailService(deps);
  }

  /** A service finished its own trail row with this error: the door leaves it be. */
  markWritten(error: unknown): void {
    if (typeof error === "object" && error !== null) this.#written.add(error);
  }

  wasWritten(error: unknown): boolean {
    return typeof error === "object" && error !== null && this.#written.has(error);
  }

  /** One finished row for the refusal. A failed write is logged and never changes the answer. */
  async record({
    session,
    call,
  }: {
    session: StaffAccessRequestRow;
    call: StaffAccessRefusedCall;
  }): Promise<void> {
    try {
      await this.deps.events.create({
        id: generate("staffevent").toString(),
        requestId: session.id,
        at: this.deps.now(),
        method: call.method,
        path: call.path,
        operation: call.operation,
        functionName: null,
        functionInput: null,
        rowCount: null,
        permissions: [...call.permissions],
        organizationId: session.organizationId,
        projectId: call.projectId,
        status: call.status,
        errorCode: call.errorCode,
        durationMs: 0,
        ipAddress: call.ipAddress,
        userAgent: call.userAgent,
      });
    } catch (error) {
      logger.error({ error, requestId: session.id }, "a refused staff request was not trailed");
    }
  }
}
