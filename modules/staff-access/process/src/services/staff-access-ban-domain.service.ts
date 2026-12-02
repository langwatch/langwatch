/**
 * An approved agent bans exactly the sign-up email domains its operator's passkey signed (ADR-210):
 * the trail row first, then the session ends, then the ban runs through organization's API.
 * Spec: modules/staff-access/specs/staff-access-ban-domain.feature
 */
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { STAFF_ACCESS_BAN_DOMAIN_SCOPE } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  StaffAccessNotFoundError,
  StaffBanDomainMismatchError,
  type StaffAccessBanDomainAnswer,
  type StaffAccessBanDomainBody,
  type StaffAccessDoorSession,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
} from "../repositories/staff-access.repository.ts";
import { canonicalDomain } from "../rules/staff-access.rules.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:ban-domain");

const BAN_OPERATION = "staffAccess.banEmailDomains";
const BAN_PATH = "/api/staff-access/ops/banned-email-domains";

type BanDomainDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create" | "finish">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  organizations: Pick<OrganizationApi, "banEmailDomains">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  now: () => Instant;
}>;

export class StaffAccessBanDomainService {
  private constructor(private readonly deps: BanDomainDeps) {}

  static create(deps: BanDomainDeps): StaffAccessBanDomainService {
    return new StaffAccessBanDomainService(deps);
  }

  /**
   * @throws {StaffAccessNotFoundError} for a requester key, or a session with no ban-domain scope
   * @throws {StaffBanDomainMismatchError} when the body names other domains than were signed
   * @throws {StaffAccessRevokedError} once the session already ran its ban
   */
  async banEmailDomains({
    session,
    body,
  }: {
    session: StaffAccessDoorSession;
    body: StaffAccessBanDomainBody;
  }): Promise<StaffAccessBanDomainAnswer> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    if (
      !row ||
      !row.scopes.includes(STAFF_ACCESS_BAN_DOMAIN_SCOPE) ||
      row.bannedDomains.length === 0
    ) {
      throw new StaffAccessNotFoundError();
    }
    if (!sameSet({ signed: row.bannedDomains, asked: body.domains.map(canonicalDomain) })) {
      throw new StaffBanDomainMismatchError();
    }

    const eventId = generate("staffevent").toString();
    try {
      await this.deps.events.create({
        id: eventId,
        requestId: row.id,
        at: this.deps.now(),
        method: "POST",
        path: BAN_PATH,
        operation: BAN_OPERATION,
        functionName: null,
        functionInput: null,
        rowCount: null,
        permissions: ["opsBanDomain:create"],
        organizationId: null,
        projectId: null,
        status: null,
        errorCode: null,
        durationMs: null,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      });
    } catch (error) {
      logger.error({ error, approval: row.id }, "a staff access ban trail row was not written");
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
      if (!(await this.deps.sessions.endSession({ row, byUserId: null, cause: "ban_ran" }))) {
        throw new StaffAccessRevokedError();
      }
      const banned = await this.deps.organizations.banEmailDomains({
        domains: row.bannedDomains,
        reason: row.reason,
        by: { kind: "agent", operatorUserId: row.ownerUserId, requestId: row.id },
      });
      await finish(200, null);
      return { banned };
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish(handled?.httpStatus ?? 500, handled?.code ?? null);
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }
}

/** The body names exactly the signed domains, in any order. */
function sameSet({
  signed,
  asked,
}: {
  signed: readonly string[];
  asked: readonly string[];
}): boolean {
  const wanted = new Set(signed);
  const given = new Set(asked);
  return given.size === wanted.size && [...wanted].every((domain) => given.has(domain));
}
