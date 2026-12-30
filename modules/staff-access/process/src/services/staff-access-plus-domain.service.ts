/**
 * An approved agent allows or removes exactly the plus-address domains its operator's passkey
 * signed with that change (ADR-221): trail row, then the session ends, then organization writes.
 * Spec: modules/staff-access/specs/staff-access-plus-address-domain.feature
 */
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { STAFF_ACCESS_PLUS_DOMAIN_SCOPE } from "@langwatch/authz-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import {
  canonicalPlusAddressDomain,
  normalisePlusAddressDomain,
  PlusAddressDomainDuplicateError,
  PlusAddressDomainNotFoundError,
  type OrganizationApi,
  type PlusAddressChange,
  type PlusAddressDomainsChanged,
} from "@langwatch/organization-contract";
import {
  StaffAccessNotFoundError,
  StaffPlusDomainMismatchError,
  type StaffAccessDoorSession,
  type StaffAccessPlusDomainBody,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
} from "../repositories/staff-access.repository.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:plus-domain");

const PLUS_DOMAIN_OPERATION = "staffAccess.changePlusAddressDomains";
const PLUS_DOMAIN_PATH = "/api/staff-access/ops/plus-address-domains";

type PlusDomainDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create" | "finish">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  organizations: Pick<OrganizationApi, "changePlusAddressDomains" | "findListedPlusAddressDomains">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  now: () => Instant;
}>;

export class StaffAccessPlusDomainService {
  private constructor(private readonly deps: PlusDomainDeps) {}

  static create(deps: PlusDomainDeps): StaffAccessPlusDomainService {
    return new StaffAccessPlusDomainService(deps);
  }

  /**
   * The domains an approval signs, as the change will store them, checked before anyone is
   * asked: an approval is never spent on a domain the change would refuse. A removal takes any
   * listed name, even one the name checks came to refuse after it was listed.
   * @throws {PlusAddressDomainInvalidError} for a name that is not a domain, on an allow
   * @throws {PlusAddressDomainBareSuffixError} for a bare or common public suffix
   * @throws {PlusAddressDomainMailProviderError} for a consumer mail provider
   * @throws {PlusAddressDomainDuplicateError} to allow a domain already allowed
   * @throws {PlusAddressDomainNotFoundError} to remove a domain that is not on the list
   */
  async signableDomains({
    change,
    domains,
  }: {
    change: PlusAddressChange | undefined;
    domains: readonly string[];
  }): Promise<string[]> {
    const named = [
      ...new Set(
        domains.map((raw) =>
          change === "remove"
            ? canonicalPlusAddressDomain({ raw })
            : normalisePlusAddressDomain({ raw }),
        ),
      ),
    ];
    if (named.length === 0 || change === undefined) return named;
    const listed = new Set(
      await this.deps.organizations.findListedPlusAddressDomains({ domains: named }),
    );
    if (change === "allow") {
      const duplicate = named.find((domain) => listed.has(domain));
      if (duplicate) throw new PlusAddressDomainDuplicateError({ domain: duplicate });
    } else {
      const missing = named.find((domain) => !listed.has(domain));
      if (missing) throw new PlusAddressDomainNotFoundError({ domain: missing });
    }
    return named;
  }

  /**
   * @throws {StaffAccessNotFoundError} for a requester key, or a session with no plus-address scope
   * @throws {StaffPlusDomainMismatchError} when the body or the method differs from what was signed
   * @throws {StaffAccessRevokedError} once the session already ran its change
   */
  async changePlusAddressDomains({
    session,
    change,
    body,
  }: {
    session: StaffAccessDoorSession;
    change: PlusAddressChange;
    body: StaffAccessPlusDomainBody;
  }): Promise<PlusAddressDomainsChanged> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    if (
      !row ||
      !row.scopes.includes(STAFF_ACCESS_PLUS_DOMAIN_SCOPE) ||
      row.plusAddressDomains.length === 0
    ) {
      throw new StaffAccessNotFoundError();
    }
    const asked = body.domains.map((raw) => canonicalPlusAddressDomain({ raw }));
    if (row.plusAddressChange !== change || !sameSet({ signed: row.plusAddressDomains, asked })) {
      throw new StaffPlusDomainMismatchError();
    }

    const eventId = generate("staffevent").toString();
    try {
      await this.deps.events.create({
        id: eventId,
        requestId: row.id,
        at: this.deps.now(),
        method: change === "allow" ? "POST" : "DELETE",
        path: PLUS_DOMAIN_PATH,
        operation: PLUS_DOMAIN_OPERATION,
        functionName: null,
        functionInput: null,
        rowCount: null,
        permissions: ["opsPlusDomain:manage"],
        organizationId: null,
        projectId: null,
        status: null,
        errorCode: null,
        durationMs: null,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      });
    } catch (error) {
      logger.error({ error, approval: row.id }, "a plus-address change trail row was not written");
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
      if (
        !(await this.deps.sessions.endSession({ row, byUserId: null, cause: "plus_domain_ran" }))
      ) {
        throw new StaffAccessRevokedError();
      }
      // The signed domains as stored on the request, never the body: they are what was approved.
      const answer = await this.deps.organizations.changePlusAddressDomains({
        change,
        domains: row.plusAddressDomains,
        reason: row.reason,
        by: { kind: "agent", operatorUserId: row.ownerUserId, requestId: row.id },
      });
      await finish({ status: 200, errorCode: null });
      return answer;
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish({ status: handled?.httpStatus ?? 500, errorCode: handled?.code ?? null });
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
