/**
 * An approved agent bans exactly the sign-up email domains its operator's passkey signed (ADR-218):
 * the trail row first, then the session ends, then the ban runs through organization's API.
 * Spec: modules/staff-access/specs/staff-access-ban-domain.feature
 */
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { STAFF_ACCESS_BAN_DOMAIN_SCOPE, STAFF_ACCESS_LEASE_SCOPE } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  BannedEmailDomainDuplicateError,
  canonicalBannedDomain,
  normaliseBannedDomain,
  type OrganizationApi,
} from "@langwatch/organization-contract";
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
import type { StaffAccessLeaseService } from "./staff-access-lease.service.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:ban-domain");

const BAN_OPERATION = "staffAccess.banEmailDomains";
const BAN_PATH = "/api/staff-access/ops/banned-email-domains";

type BanDomainDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create" | "finish">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  organizations: Pick<OrganizationApi, "banEmailDomains" | "findListedBannedEmailDomains">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  /** A lease's bans, many on one approval (ADR-219). */
  lease: Pick<StaffAccessLeaseService, "banDomains">;
  now: () => Instant;
}>;

export class StaffAccessBanDomainService {
  private constructor(private readonly deps: BanDomainDeps) {}

  static create(deps: BanDomainDeps): StaffAccessBanDomainService {
    return new StaffAccessBanDomainService(deps);
  }

  /**
   * The domains an approval signs, as the ban will store them, checked before anyone is asked:
   * an approval is never spent on a domain the ban would refuse.
   * @throws {BannedEmailDomainInvalidError} for a name that is not a domain
   * @throws {BannedEmailDomainBareSuffixError} for a bare or common public suffix
   * @throws {BannedEmailDomainMailProviderError} for a consumer mail provider
   * @throws {BannedEmailDomainDuplicateError} for a domain already banned
   */
  async signableDomains({ domains }: { domains: readonly string[] }): Promise<string[]> {
    const named = [...new Set(domains.map((raw) => normaliseBannedDomain({ raw })))];
    if (named.length === 0) return named;
    const [duplicate] = await this.deps.organizations.findListedBannedEmailDomains({
      domains: named,
    });
    if (duplicate) throw new BannedEmailDomainDuplicateError({ domain: duplicate });
    return named;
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
    if (row?.scopes.includes(STAFF_ACCESS_LEASE_SCOPE)) {
      return this.deps.lease.banDomains({ session, row, domains: body.domains });
    }
    if (
      !row ||
      !row.scopes.includes(STAFF_ACCESS_BAN_DOMAIN_SCOPE) ||
      row.bannedDomains.length === 0
    ) {
      throw new StaffAccessNotFoundError();
    }
    const asked = body.domains.map((raw) => canonicalBannedDomain({ raw }));
    if (!sameSet({ signed: row.bannedDomains, asked })) {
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
    const finish = ({ status, errorCode }: { status: number; errorCode: string | null }) =>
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
      const banned = await this.banUnlisted({ row });
      await finish({ status: 200, errorCode: null });
      const written = new Set(banned.map(({ domain }) => domain));
      return {
        banned,
        alreadyBanned: row.bannedDomains.filter((domain) => !written.has(domain)),
        refused: [],
      };
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish({ status: handled?.httpStatus ?? 500, errorCode: handled?.code ?? null });
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }

  /**
   * A signed domain banned since the approval is already the result the operator signed, so the
   * write skips it in the same statement: an Ops ban landing mid-write never spends the approval.
   */
  private async banUnlisted({
    row,
  }: {
    row: Readonly<{ id: string; ownerUserId: string; reason: string; bannedDomains: string[] }>;
  }) {
    return this.deps.organizations.banEmailDomains({
      domains: row.bannedDomains,
      reason: row.reason,
      by: { kind: "agent", operatorUserId: row.ownerUserId, requestId: row.id },
      onListed: "skip",
    });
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
