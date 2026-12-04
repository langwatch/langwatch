/**
 * What an access request names besides its scopes, read before anyone is asked: the
 * organization, the counterpart of a copy, and the API key of a rotation (ADR-202, ADR-220).
 */
import { namesOrganization } from "@langwatch/authz-contract";
import type {
  OrganizationApi,
  OrganizationProvisioningSummary,
} from "@langwatch/organization-contract";
import {
  StaffCopySameOrganizationError,
  type StaffAccessRequestBody,
} from "@langwatch/staff-access-contract";

import { organizationNamed } from "../rules/staff-access-organization.rules.ts";
import type { ApiKeyRotationTarget } from "../rules/staff-access.rules.ts";
import type { StaffAccessApiKeyRotateService } from "./staff-access-api-key-rotate.service.ts";

type TargetDeps = Readonly<{
  organizations: Pick<OrganizationApi, "findProvisioningSummary" | "listProvisioningSummaries">;
  rotations: Pick<StaffAccessApiKeyRotateService, "getSignableRotation">;
}>;

export type StaffAccessRequestTargets = Readonly<{
  organization: OrganizationProvisioningSummary | null;
  counterpart: OrganizationProvisioningSummary | null;
  apiKeyRotation: ApiKeyRotationTarget | null;
}>;

export class StaffAccessRequestTargetService {
  private constructor(private readonly deps: TargetDeps) {}

  static create(deps: TargetDeps): StaffAccessRequestTargetService {
    return new StaffAccessRequestTargetService(deps);
  }

  /**
   * @throws {StaffAccessNotFoundError} for an organization no id, slug or name names
   * @throws {StaffAccessOrganizationAmbiguousError} for a slug or name several organizations share
   * @throws {StaffCopySameOrganizationError} when a copy names one organization twice
   */
  async getTargets({ body }: { body: StaffAccessRequestBody }): Promise<StaffAccessRequestTargets> {
    const organization = namesOrganization(body.scopes)
      ? await this.getOrganization({ organization: body.organization ?? "" })
      : null;
    const counterpart = body.counterpartOrganization
      ? await this.getOrganization({ organization: body.counterpartOrganization })
      : null;
    if (counterpart && counterpart.id === organization?.id) {
      throw new StaffCopySameOrganizationError();
    }
    const apiKeyRotation = body.apiKeyAction
      ? await this.deps.rotations.getSignableRotation({
          organizationId: organization?.id ?? null,
          apiKeyAction: body.apiKeyAction,
        })
      : null;
    return { organization, counterpart, apiKeyRotation };
  }

  private async getOrganization({
    organization,
  }: {
    organization: string;
  }): Promise<OrganizationProvisioningSummary> {
    const byId = await this.deps.organizations.findProvisioningSummary(organization);
    if (byId) return byId;
    const summaries = await this.deps.organizations.listProvisioningSummaries();
    return organizationNamed({ query: organization, summaries });
  }
}
