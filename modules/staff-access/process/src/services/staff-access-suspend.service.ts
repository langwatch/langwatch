/**
 * An approved agent suspends exactly the people its operator's passkey signed (ADR-209): the
 * trail row first, then the session ends, then the batch runs through its owner's API.
 * Spec: modules/staff-access/specs/staff-access-suspend.feature
 */
import {
  AccountSuspensionDecisionChangedError,
  type AccountSuspensionApi,
  type AccountSuspensionBatchResult,
} from "@langwatch/account-suspension-contract";
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { STAFF_ACCESS_LEASE_SCOPE, STAFF_ACCESS_SUSPEND_SCOPE } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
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
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";
import { approvalChallengeOf, approvalFieldsOf } from "../rules/staff-access.rules.ts";
import type { StaffAccessLeaseService } from "./staff-access-lease.service.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessRequesterService } from "./staff-access-requester.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:suspend");

const SUSPEND_OPERATION = "staffAccess.suspendAccount";
const SUSPEND_PATH = "/api/staff-access/ops/suspensions";

type SuspendDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create" | "finish">;
  requesters: Pick<StaffAccessRequesterService, "findByIds">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  accountSuspensions: Pick<AccountSuspensionApi, "suspend" | "findSuspensionBases">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  /** A lease's suspensions, many on one approval (ADR-219). */
  lease: Pick<StaffAccessLeaseService, "suspendAccounts">;
  now: () => Instant;
}>;

export class StaffAccessSuspendService {
  private constructor(private readonly deps: SuspendDeps) {}

  static create(deps: SuspendDeps): StaffAccessSuspendService {
    return new StaffAccessSuspendService(deps);
  }

  /**
   * @throws {StaffAccessNotFoundError} for a requester key, or a session with no suspend scope
   * @throws {StaffSuspendSubjectMismatchError} when the body names other people than were signed
   * @throws {StaffAccessRevokedError} once the session already ran its suspension
   */
  async suspendAccount({
    session,
    body,
  }: {
    session: StaffAccessDoorSession;
    body: StaffAccessSuspendBody;
  }): Promise<AccountSuspensionBatchResult> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    if (row?.scopes.includes(STAFF_ACCESS_LEASE_SCOPE)) {
      return this.deps.lease.suspendAccounts({ session, row, userIds: body.userIds });
    }
    return this.suspendOnce({ session, row, body });
  }

  /** The one-write approval's one suspension (ADR-209): its session ends before the write. */
  private async suspendOnce({
    session,
    row,
    body,
  }: {
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    row: StaffAccessRequestRow | undefined;
    body: StaffAccessSuspendBody;
  }): Promise<AccountSuspensionBatchResult> {
    if (
      !row ||
      !row.scopes.includes(STAFF_ACCESS_SUSPEND_SCOPE) ||
      row.subjectUserIds.length === 0
    ) {
      throw new StaffAccessNotFoundError();
    }
    if (!sameSet({ signed: row.subjectUserIds, asked: body.userIds })) {
      throw new StaffSuspendSubjectMismatchError();
    }

    const [requester] = await this.deps.requesters.findByIds({ ids: [row.requesterId] });
    const eventId = generate("staffevent").toString();
    try {
      await this.deps.events.create({
        id: eventId,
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
    const startedAt = this.deps.now();
    const finish = (status: number, errorCode: string | null) =>
      this.deps.events
        .finish({
          id: eventId,
          status,
          errorCode,
          durationMs: this.deps.now().epochMilliseconds - startedAt.epochMilliseconds,
        })
        .catch(() => undefined);
    try {
      if (
        !(await this.deps.sessions.endSession({ row, byUserId: null, cause: "suspension_ran" }))
      ) {
        throw new StaffAccessRevokedError();
      }
      const signedBases = await this.signedBasesOf({ row });
      const result = await this.deps.accountSuspensions.suspend({
        userIds: row.subjectUserIds,
        reason: row.reason,
        signedBases,
        actor: {
          kind: "agent",
          operatorUserId: row.ownerUserId,
          requesterId: row.requesterId,
          requesterName: requester?.name ?? "",
          requestId: row.id,
        },
      });
      await finish(200, null);
      return result;
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish(handled?.httpStatus ?? 500, handled?.code ?? null);
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }

  /**
   * Each person's basis now, which must be the one the passkey signed (ADR-209, decision 12).
   * @throws {AccountSuspensionDecisionChangedError} when anyone's suspension changed since, or
   * was signed with a lift under way, which may finish before the write and look unchanged
   */
  private async signedBasesOf({
    row,
  }: {
    row: StaffAccessRequestRow;
  }): Promise<{ userId: string; basis: string }[]> {
    const subjectBases = await this.deps.accountSuspensions.findSuspensionBases({
      userIds: row.subjectUserIds,
    });
    const fields = approvalFieldsOf({ row, spendApproved: row.spendApproved, subjectBases });
    if (
      subjectBases.length !== row.subjectUserIds.length ||
      approvalChallengeOf(fields) !== row.signedHash ||
      subjectBases.some(({ liftUnfinished }) => liftUnfinished)
    ) {
      throw new AccountSuspensionDecisionChangedError();
    }
    return subjectBases.map(({ userId, basis }) => ({ userId, basis }));
  }
}

/** The body names exactly the signed people, in any order. */
function sameSet({
  signed,
  asked,
}: {
  signed: readonly string[];
  asked: readonly string[];
}): boolean {
  const wanted = new Set(signed);
  const given = new Set(asked);
  return given.size === wanted.size && [...wanted].every((userId) => given.has(userId));
}
