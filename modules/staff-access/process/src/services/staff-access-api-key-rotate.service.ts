/**
 * An approved agent rotates or revokes exactly the one API key its operator's passkey signed:
 * trail row, session end, then the write through api-key's API and the customer's audit row.
 * ADR-220; spec modules/staff-access/specs/staff-access-api-key-rotate.feature
 */
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { isSystemApiKey, type ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { STAFF_ACCESS_API_KEY_ROTATE_SCOPE } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  STAFF_ACCESS_PRINCIPAL,
  StaffAccessNotFoundError,
  StaffApiKeyActionMismatchError,
  StaffApiKeyAlreadyRevokedError,
  StaffApiKeyExpiredError,
  StaffApiKeyNotFoundError,
  type StaffAccessApiKeyRotationAnswer,
  type StaffAccessApiKeyRotationBody,
  type StaffAccessDoorSession,
  type StaffApiKeyAction,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
  StaffAccessRequestRow,
} from "../repositories/staff-access.repository.ts";
import { parseApiKeyRotation, type ApiKeyRotationTarget } from "../rules/staff-access.rules.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:api-key-rotate");

const ROTATE_OPERATION = "staffAccess.rotateApiKey";
const ROTATE_PATH = "/api/staff-access/ops/api-key-rotations";
const AUDIT_ATTEMPTS = 3;
const AUDIT_ACTION = {
  rotate: "staffAccess.apiKeyRotated",
  revoke: "staffAccess.apiKeyRevoked",
} as const;

type ApiKeyRotateDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create" | "finish">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  apiKeys: Pick<ApiKeyApi, "findById" | "rotate" | "revoke">;
  auditLog: Pick<AuditLogApi, "record">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  now: () => Instant;
}>;

export class StaffAccessApiKeyRotateService {
  private constructor(private readonly deps: ApiKeyRotateDeps) {}

  static create(deps: ApiKeyRotateDeps): StaffAccessApiKeyRotateService {
    return new StaffAccessApiKeyRotateService(deps);
  }

  /**
   * The key an approval signs, read in the named organization before anyone is asked: an
   * approval is never spent on a key the write would refuse.
   * @throws {StaffApiKeyNotFoundError} for an unknown key, another organization's, or a system key
   * @throws {StaffApiKeyAlreadyRevokedError} for a revoked key
   * @throws {StaffApiKeyExpiredError} for an expired key on `rotate`
   */
  async getSignableRotation({
    organizationId,
    apiKeyAction,
  }: {
    organizationId: string | null;
    apiKeyAction: StaffApiKeyAction;
  }): Promise<ApiKeyRotationTarget> {
    const key = await this.deps.apiKeys.findById({ id: apiKeyAction.apiKeyId });
    if (!key || key.organizationId !== organizationId || isSystemApiKey(key)) {
      throw new StaffApiKeyNotFoundError();
    }
    if (key.revokedAt) throw new StaffApiKeyAlreadyRevokedError();
    const expired =
      key.expiresAt !== null && key.expiresAt.getTime() <= this.deps.now().epochMilliseconds;
    if (expired && apiKeyAction.action === "rotate") throw new StaffApiKeyExpiredError();
    return { apiKeyId: key.id, apiKeyName: key.name, action: apiKeyAction.action };
  }

  /**
   * @throws {StaffAccessNotFoundError} for a requester key, or a session with no api-key scope
   * @throws {StaffApiKeyActionMismatchError} when the body names another key or action
   * @throws {StaffAccessRevokedError} once the session already ran its write
   */
  async rotateApiKey({
    session,
    body,
  }: {
    session: StaffAccessDoorSession;
    body: StaffAccessApiKeyRotationBody;
  }): Promise<StaffAccessApiKeyRotationAnswer> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    const signed = row ? parseApiKeyRotation(row) : undefined;
    if (
      !row ||
      !row.scopes.includes(STAFF_ACCESS_API_KEY_ROTATE_SCOPE) ||
      !row.organizationId ||
      !signed
    ) {
      throw new StaffAccessNotFoundError();
    }
    if (body.apiKeyId !== signed.apiKeyId || body.action !== signed.action) {
      throw new StaffApiKeyActionMismatchError();
    }

    const eventId = await this.writeTrail({ row, session });
    const startedAt = this.deps.now();
    const finish = ({ status, errorCode }: { status: number; errorCode: string | null }) =>
      this.deps.events
        .finish({
          id: eventId,
          status,
          errorCode,
          durationMs: this.deps.now().epochMilliseconds - startedAt.epochMilliseconds,
        })
        .catch((error: unknown) =>
          logger.error(
            { error, eventId, approval: row.id },
            "a staff access api key trail outcome was not written",
          ),
        );
    try {
      if (!(await this.deps.sessions.endSession({ row, byUserId: null, cause: "api_key_ran" }))) {
        throw new StaffAccessRevokedError();
      }
      const token = await this.write({ organizationId: row.organizationId, signed });
      await finish({ status: 200, errorCode: null });
      await this.recordAudit({ row, session, signed });
      return {
        apiKeyId: signed.apiKeyId,
        apiKeyName: signed.apiKeyName,
        action: signed.action,
        token,
      };
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish({ status: handled?.httpStatus ?? 500, errorCode: handled?.code ?? null });
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }

  /** The trail row before the write; no row, no write. */
  private async writeTrail({
    row,
    session,
  }: {
    row: StaffAccessRequestRow;
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
  }): Promise<string> {
    const eventId = generate("staffevent").toString();
    try {
      await this.deps.events.create({
        id: eventId,
        requestId: row.id,
        at: this.deps.now(),
        method: "POST",
        path: ROTATE_PATH,
        operation: ROTATE_OPERATION,
        functionName: null,
        functionInput: null,
        rowCount: null,
        permissions: ["opsApiKeyRotate:create"],
        organizationId: row.organizationId,
        projectId: null,
        status: null,
        errorCode: null,
        durationMs: null,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      });
    } catch (error) {
      logger.error({ error, approval: row.id }, "a staff access api key trail row was not written");
      throw new StaffAccessAuditUnavailableError();
    }
    return eventId;
  }

  /** The new secret after a rotation, null after a revoke; the caller rule is an admin's. */
  private async write({
    organizationId,
    signed,
  }: {
    organizationId: string;
    signed: ApiKeyRotationTarget;
  }): Promise<string | null> {
    const caller = { organizationId, callerUserId: null, callerIsAdmin: true };
    if (signed.action === "revoke") {
      await this.deps.apiKeys.revoke({ ...caller, id: signed.apiKeyId, cause: "user" });
      return null;
    }
    const rotated = await this.deps.apiKeys.rotate({ ...caller, id: signed.apiKeyId });
    return rotated.token;
  }

  /**
   * The customer's record of the write, tried three times under one key so a retry never doubles
   * it. The key already changed, so a row that never lands is logged and the answer still carries
   * the secret: withholding it would leave the key with no usable secret.
   */
  private async recordAudit({
    row,
    session,
    signed,
  }: {
    row: StaffAccessRequestRow;
    session: Extract<StaffAccessDoorSession, { kind: "ops" }>;
    signed: ApiKeyRotationTarget;
  }): Promise<void> {
    const idempotencyKey = generate("audit").toString();
    const record = () =>
      this.deps.auditLog.record({
        idempotencyKey,
        organizationId: row.organizationId ?? "",
        userId: row.ownerUserId,
        actorUserId: row.ownerUserId,
        action: AUDIT_ACTION[signed.action],
        targetKind: "apiKey",
        targetId: signed.apiKeyId,
        ...(session.ipAddress ? { ipAddress: session.ipAddress } : {}),
        ...(session.userAgent ? { userAgent: session.userAgent } : {}),
        metadata: {
          principal: STAFF_ACCESS_PRINCIPAL,
          approvedBy: { id: row.ownerUserId },
          approval: row.id,
          reason: row.reason,
          apiKeyName: signed.apiKeyName,
        },
      });
    for (let attempt = 1; attempt <= AUDIT_ATTEMPTS; attempt++) {
      try {
        await record();
        return;
      } catch (error) {
        if (attempt === AUDIT_ATTEMPTS) {
          logger.error(
            { error, approval: row.id, apiKeyId: signed.apiKeyId },
            "a staff access api key audit row was not written",
          );
        }
      }
    }
  }
}
