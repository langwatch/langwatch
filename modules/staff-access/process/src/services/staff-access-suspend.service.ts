/**
 * An approved agent suspends the one person its operator's passkey signed (ADR-209): the trail
 * row first, then the session ends, then the suspension runs through its owner's API.
 * Spec: modules/staff-access/specs/staff-access-suspend.feature
 */
import type {
  AccountSuspensionApi,
  AccountSuspensionResult,
} from "@langwatch/account-suspension-contract";
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { STAFF_ACCESS_SUSPEND_SCOPE } from "@langwatch/authz-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  StaffAccessNotFoundError,
  StaffSuspendSubjectMismatchError,
  type StaffAccessDoorSession,
  type StaffAccessSuspendBody,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
} from "../repositories/staff-access.repository.ts";
import type { StaffAccessRequesterService } from "./staff-access-requester.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:suspend");

const SUSPEND_OPERATION = "staffAccess.suspendAccount";
const SUSPEND_PATH = "/api/staff-access/ops/suspensions";

type SuspendDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create">;
  requesters: Pick<StaffAccessRequesterService, "findByIds">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  accountSuspensions: Pick<AccountSuspensionApi, "suspend">;
  now: () => Instant;
}>;

export class StaffAccessSuspendService {
  private constructor(private readonly deps: SuspendDeps) {}

  static create(deps: SuspendDeps): StaffAccessSuspendService {
    return new StaffAccessSuspendService(deps);
  }

  /**
   * @throws {StaffAccessNotFoundError} for a requester key, or a session with no suspend scope
   * @throws {StaffSuspendSubjectMismatchError} when the body names anyone but the signed person
   * @throws {StaffAccessRevokedError} once the session already ran its suspension
   */
  async suspendAccount({
    session,
    body,
  }: {
    session: StaffAccessDoorSession;
    body: StaffAccessSuspendBody;
  }): Promise<AccountSuspensionResult> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    if (!row || !row.scopes.includes(STAFF_ACCESS_SUSPEND_SCOPE) || !row.subjectUserId) {
      throw new StaffAccessNotFoundError();
    }
    if (row.subjectUserId !== body.userId) throw new StaffSuspendSubjectMismatchError();

    try {
      await this.deps.events.create({
        id: generate("staffevent").toString(),
        requestId: row.id,
        at: this.deps.now(),
        method: "POST",
        path: SUSPEND_PATH,
        operation: SUSPEND_OPERATION,
        functionName: null,
        functionInput: null,
        rowCount: null,
        permissions: ["opsSuspend:create"],
        organizationId: null,
        projectId: null,
        status: null,
        errorCode: null,
        durationMs: null,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      });
    } catch (error) {
      logger.error({ error, approval: row.id }, "a staff access suspend trail row was not written");
      throw new StaffAccessAuditUnavailableError();
    }
    if (!(await this.deps.sessions.endSession({ row, byUserId: null, cause: "suspension_ran" }))) {
      throw new StaffAccessRevokedError();
    }
    const [requester] = await this.deps.requesters.findByIds({ ids: [row.requesterId] });
    return this.deps.accountSuspensions.suspend({
      userId: row.subjectUserId,
      reason: row.reason,
      actor: {
        kind: "agent",
        operatorUserId: row.ownerUserId,
        requesterId: row.requesterId,
        requesterName: requester?.name ?? "",
        requestId: row.id,
      },
    });
  }
}
