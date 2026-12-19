/**
 * The write ops function `project.temporary_api_key` (ADR-202, amendment 2026-12-19): a key bound
 * to one project of the approved organization, minted through the api-key module's `*Api`.
 * Spec: modules/staff-access/specs/staff-access-functions-project-key.feature
 */
import { StaffAccessExpiredError, StaffSpendNotApprovedError } from "@langwatch/api";
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { STAFF_PROJECT_KEY_PERMISSIONS } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_PROJECT_KEY_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { type Instant, toDate } from "@langwatch/time";

import type {
  StaffAccessCalledFunctionRuns,
  StaffAccessFunctionCall,
} from "../rules/staff-access-function.rules.ts";
import { hasPassed, isoText } from "../rules/staff-access.rules.ts";

type Input = StaffAccessFunctionInput<"project.temporary_api_key">;
type Output = StaffAccessFunctionOutput<"project.temporary_api_key">;
type ProjectKeyDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  apiKeys: Pick<ApiKeyApi, "mintStaffProjectKey">;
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
   * @throws {StaffFunctionNotFoundError} for a project outside the approved organization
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
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (!projectIds.includes(input.projectId)) throw new StaffFunctionNotFoundError();

    const minted = await this.deps.apiKeys.mintStaffProjectKey({
      organizationId,
      projectId: input.projectId,
      expiresAt: toDate(expiresAt),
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
