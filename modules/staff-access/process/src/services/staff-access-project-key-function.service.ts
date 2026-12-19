/**
 * The write ops function `project.temporary_api_key` (ADR-202, amendment 2026-12-19): a key bound
 * to one project of the approved organization, minted through the api-key module's `*Api`.
 * Spec: modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import {
  StaffAccessExpiredError,
  StaffAccessRevokedError,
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

import type {
  StaffAccessCalledFunctionRuns,
  StaffAccessFunctionCall,
} from "../rules/staff-access-function.rules.ts";
import { hasPassed, isoText } from "../rules/staff-access.rules.ts";

type Input = StaffAccessFunctionInput<"project.temporary_api_key">;
type Output = StaffAccessFunctionOutput<"project.temporary_api_key">;
type ProjectKeyDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization" | "findIdentity">;
  apiKeys: Pick<ApiKeyApi, "mintStaffProjectKey">;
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
   * @throws {StaffSpendNotApprovedError} when the session was not approved to spend
   * @throws {StaffAccessExpiredError} when the session's access has ended or has no end
   * @throws {StaffAccessRevokedError} when the session was revoked since the call began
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
    // The audit write and the lookups took time: the session may have ended since `at`.
    if (hasPassed({ moment: expiresAt, at: (this.deps.now ?? nowInstant)() })) {
      throw new StaffAccessExpiredError();
    }
    if (!call.isSessionLive || !(await call.isSessionLive())) throw new StaffAccessRevokedError();

    const minted = await this.deps.apiKeys.mintStaffProjectKey({
      organizationId,
      projectId: input.projectId,
      expiresAt: toDate(expiresAt),
      staffCallId: `${call.requestId}/${call.eventId}`,
    });
    return {
      apiKey: minted.token,
      apiKeyId: minted.apiKeyId,
      projectId: input.projectId,
      expiresAt: isoText(expiresAt),
      permissions: [...STAFF_PROJECT_KEY_PERMISSIONS],
    };
  }
}
