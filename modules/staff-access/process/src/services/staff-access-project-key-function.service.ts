/**
 * The write ops function `project.temporary_api_key` (ADR-202, amendment 2026-12-19): a key bound
 * to one project of the approved organization, minted through the api-key module's `*Api`.
 * Spec: modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import {
  StaffAccessExpiredError,
  StaffAccessRevokedError,
  StaffContentNotApprovedError,
  StaffSpendNotApprovedError,
} from "@langwatch/api";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { STAFF_PROJECT_KEY_PERMISSIONS } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_PROJECT_KEY_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { type Instant, nowInstant, toDate } from "@langwatch/time";

import type { StaffAccessRequestRepository } from "../repositories/staff-access.repository.ts";
import type {
  StaffAccessCalledFunctionRuns,
  StaffAccessFunctionCall,
} from "../rules/staff-access-function.rules.ts";
import { hasPassed, isoText } from "../rules/staff-access.rules.ts";

type Input = StaffAccessFunctionInput<"project.temporary_api_key">;
type Output = StaffAccessFunctionOutput<"project.temporary_api_key">;
type ProjectKeyDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization" | "findIdentity">;
  apiKeys: Pick<ApiKeyApi, "mintStaffProjectKey" | "revokeSystemManagedKey">;
  requests: Pick<StaffAccessRequestRepository, "attachProjectApiKey">;
  now?: () => Instant;
}>;

/** Mints only in the approved organization, only when approved to spend, never past the session. */
export class StaffAccessProjectKeyFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_PROJECT_KEY_FUNCTIONS>;

  private constructor(private readonly deps: ProjectKeyDeps) {
    this.reads = { "project.temporary_api_key": (call) => this.mint(call) };
  }

  static create(deps: ProjectKeyDeps): StaffAccessProjectKeyFunctionService {
    return new StaffAccessProjectKeyFunctionService(deps);
  }

  /**
   * @throws {StaffContentNotApprovedError} / {StaffSpendNotApprovedError} lacking content / spend
   * @throws {StaffAccessExpiredError} / {StaffAccessRevokedError} once the session ended
   * @throws {StaffFunctionNotFoundError} for a project outside the organization, or personal
   */
  private async mint({
    input,
    organizationId,
    at,
    call,
  }: {
    input: Input;
    organizationId: string;
    at: Instant;
    call: StaffAccessFunctionCall;
  }): Promise<Output> {
    // The key reads prompts and datasets, and no gate refuses its content routes.
    if (!call.scopes?.includes("org:content")) throw new StaffContentNotApprovedError();
    if (call.spendApproved !== true) throw new StaffSpendNotApprovedError();
    const expiresAt = call.accessExpiresAt ?? null;
    if (expiresAt === null || hasPassed({ moment: expiresAt, at })) {
      throw new StaffAccessExpiredError();
    }
    // A personal workspace is its owner's alone: an organization approval never reaches it.
    const identity = await this.deps.projects.findIdentity(input.projectId);
    if (!identity || identity.organizationId !== organizationId || identity.isPersonal) {
      throw new StaffFunctionNotFoundError();
    }
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (!projectIds.includes(input.projectId)) throw new StaffFunctionNotFoundError();
    await this.refuseEndedSession({ call, expiresAt });

    const minted = await this.deps.apiKeys.mintStaffProjectKey({
      organizationId,
      projectId: input.projectId,
      expiresAt: toDate(expiresAt),
      staffCallId: `${call.requestId}/${call.eventId}`,
    });
    try {
      await this.deps.requests.attachProjectApiKey({
        id: call.requestId,
        apiKeyId: minted.apiKeyId,
      });
      // A revoke that landed during the mint already ran its cleanup: this call retires the key.
      await this.refuseEndedSession({ call, expiresAt });
    } catch (error) {
      await this.deps.apiKeys.revokeSystemManagedKey({ apiKeyId: minted.apiKeyId, organizationId });
      throw error;
    }
    return {
      token: minted.token,
      apiKeyId: minted.apiKeyId,
      projectId: input.projectId,
      expiresAt: isoText(expiresAt),
      permissions: [...STAFF_PROJECT_KEY_PERMISSIONS],
    };
  }

  /** Reads the session again after the audit write and the lookups, then the clock. */
  private async refuseEndedSession({
    call,
    expiresAt,
  }: {
    call: StaffAccessFunctionCall;
    expiresAt: Instant;
  }): Promise<void> {
    if (!(await call.isSessionLive?.())) throw new StaffAccessRevokedError();
    if (hasPassed({ moment: expiresAt, at: (this.deps.now ?? nowInstant)() })) {
      throw new StaffAccessExpiredError();
    }
  }
}
