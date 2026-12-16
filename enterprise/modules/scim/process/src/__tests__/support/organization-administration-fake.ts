// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { DirectorySeat, OrganizationSettings } from "@langwatch/organization-contract";
// Authz's active-administrator read, as a double: it answers nobody by
// default, so a test that says nothing about administration removes someone
// who is not the last administrator.
import { vi } from "vitest";

import type { ScimMembers } from "../../channels/scim-channels.registry.ts";
import type { ScimOrganizationAdministration } from "../../services/scim-deprovision.service.ts";

export class OrganizationAdministrationFake implements ScimOrganizationAdministration {
  readonly findActiveOrganizationAdministrators = vi.fn(async (): Promise<string[]> => []);
}

/** Organization's member removal and seat holds, which a SCIM delete and create ask for. */
export class MembersFake implements ScimMembers {
  readonly deleteMember = vi.fn(async (): Promise<void> => undefined);
  readonly holdSeatOfDepartingMember = vi.fn(async (): Promise<void> => undefined);
  readonly takeBackHeldSeat = vi.fn(async (): Promise<void> => undefined);
  readonly openSeatRequestForAdmission = vi.fn(async (): Promise<void> => undefined);
  readonly getSettings = vi.fn(
    async ({ organizationId }: { organizationId: string }): Promise<OrganizationSettings> =>
      organizationSettingsFixture({ organizationId, directorySeat: this.directorySeat }),
  );

  constructor(private readonly directorySeat: DirectorySeat = "FULL") {}
}

/** An organization's stored settings, as organization answers them to SCIM. */
export function organizationSettingsFixture({
  organizationId,
  directorySeat = "FULL",
}: {
  organizationId: string;
  directorySeat?: DirectorySeat;
}): OrganizationSettings {
  return {
    id: organizationId,
    name: "ACME",
    slug: "acme",
    supportContact: null,
    presenceEnabled: true,
    traceSharingEnabled: true,
    primaryIntent: null,
    directorySeat,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3Bucket: null,
    createdAt: new Date("2024-01-01T00:00:00Z"),
    updatedAt: new Date("2024-01-01T00:00:00Z"),
  };
}
