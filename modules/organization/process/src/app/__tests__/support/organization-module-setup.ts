import type { AuthzApi } from "@langwatch/authz-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { ResourceScope } from "@langwatch/process";
import type { RoleApi } from "@langwatch/role-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, type Instant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import { MemoryOrganizationChannels } from "../../../channels/memory/memory.organization.channels.ts";
import { MemoryOrganizationDatabase } from "../../../repositories/memory/memory.organization.database.ts";
import { memoryOrganizationRepositories } from "../../../repositories/memory/memory.organization.repositories.ts";
import type { OrganizationModule } from "../../organization.app.ts";

export type OrganizationModuleSetup = Parameters<typeof OrganizationModule.create>[0];

type Peers = OrganizationModuleSetup["dependencies"];

/** No secret resolves: the sign-up cards compose with no channel. */
const noSecrets = new ScopedSecrets(async (_handle, build) => build(undefined));

/**
 * What `OrganizationModule.create` receives at boot, over the memory tier of the module's own
 * registry. Every peer a suite does not name is a fixture that throws by name when touched.
 */
export function organizationModuleSetup(
  peers: Partial<Peers> & { memory?: MemoryOrganizationDatabase } = {},
): OrganizationModuleSetup {
  const { memory = MemoryOrganizationDatabase.create() } = peers;
  return {
    dependencies: {
      permissions: peers.permissions ?? createApiFixture<AuthzApi>({}, "AuthzApi"),
      identity: peers.identity ?? createApiFixture<IdentityApi>({}, "IdentityApi"),
      entitlement: peers.entitlement ?? createApiFixture<EntitlementApi>({}, "EntitlementApi"),
      roles: peers.roles ?? createApiFixture<RoleApi>({}, "RoleApi"),
      notifications:
        peers.notifications ?? createApiFixture<NotificationService>({}, "NotificationService"),
      billing: peers.billing ?? createApiFixture<BillingApi>({}, "BillingApi"),
      users: peers.users ?? createApiFixture<UserApi>({}, "UserApi"),
      licensing: peers.licensing ?? createApiFixture<LicensingApi>({}, "LicensingApi"),
    },
    config: {
      slackApiBase: "https://slack.com/api",
      signUp: {
        mode: "open",
        allowedDomains: [],
        adminEmails: [],
        disposableEmails: undefined,
        screening: undefined,
        screeningModel: undefined,
        screeningPromptProject: undefined,
        companySeriesWindowHours: 48,
        companySeriesMinMatches: 2,
        runnerGate: true,
        slackChannelId: undefined,
        restrictEmailAliases: false,
      },
      publicBaseUrl: "https://app.langwatch.test",
      gateway: { internalUrl: undefined, publicUrl: undefined, legacyUrl: undefined },
      isSaas: false,
    },
    resources: new ResourceScope(),
    secrets: noSecrets,
    repositories: memoryOrganizationRepositories({ memory }),
    channels: MemoryOrganizationChannels.create(),
  };
}

/** One live project row in the memory store, as the `Project` share reads it. */
export function seedMemoryProject({
  memory,
  id,
  name,
  slug = id,
  teamId,
  organizationId,
  at = nowInstant(),
}: {
  memory: MemoryOrganizationDatabase;
  id: string;
  name: string;
  slug?: string;
  teamId: string;
  organizationId: string;
  at?: Instant;
}): void {
  memory.projects.set(id, {
    id,
    name,
    slug,
    apiKey: `sk-lw-${id}`,
    teamId,
    isPersonal: false,
    ownerUserId: null,
    organizationId,
    archivedAt: null,
    createdAt: at,
    updatedAt: at,
    personalFeatures: null,
  });
}
