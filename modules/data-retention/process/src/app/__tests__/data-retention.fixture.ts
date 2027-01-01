import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi, AuthzCanBatchByIdsInput } from "@langwatch/authz-contract";
import type { ScopeAssignment } from "@langwatch/data-retention-contract";
import type { ActiveSubscriptionFact, BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi, FeatureFlagState } from "@langwatch/feature-flag-contract";
import { ResourceScope } from "@langwatch/process";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { vi } from "vitest";

import type { DataRetentionProjectPlacement } from "../../repositories/data-retention-project-scope.repository.ts";
import type { DataRetentionRepositories } from "../../repositories/data-retention.repositories.ts";
import { MemoryDataRetentionProjectScopeRepository } from "../../repositories/memory/memory.data-retention-project-scope.repository.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import {
  DataRetentionModule,
  type DataRetentionDirectoryReader,
  type RetentionOrganizationDirectory,
  type RetentionProjectLineage,
} from "../data-retention.app.ts";

/** One organization with one team and one project, which is all a gate needs. */
export type RetentionTestDirectoryGraph = Readonly<{
  organizationId: string | null;
  organizationName: string;
  teamId: string;
  projectId: string;
  projectName: string;
}>;

export const retentionTestGraph: RetentionTestDirectoryGraph = {
  organizationId: "organization-1",
  organizationName: "Acme",
  teamId: "team-1",
  projectId: "project-1",
  projectName: "Checkout",
};

/** The lineage the gates read, over a single seeded graph. */
export class MemoryRetentionDirectory implements DataRetentionDirectoryReader {
  static create(graph: RetentionTestDirectoryGraph = retentionTestGraph): MemoryRetentionDirectory {
    return new MemoryRetentionDirectory(graph);
  }

  private constructor(private readonly graph: RetentionTestDirectoryGraph) {}

  async findProjectLineage({
    projectId,
  }: {
    projectId: string;
  }): Promise<RetentionProjectLineage | null> {
    if (projectId !== this.graph.projectId) return null;

    return {
      projectId,
      name: this.graph.projectName,
      teamId: this.graph.organizationId ? this.graph.teamId : null,
      organizationId: this.graph.organizationId,
      organizationName: this.graph.organizationId ? this.graph.organizationName : null,
    };
  }

  async findOrganizationDirectory(): Promise<RetentionOrganizationDirectory> {
    return {
      teams: [{ id: this.graph.teamId, name: "Payments" }],
      projects: [
        {
          id: this.graph.projectId,
          name: this.graph.projectName,
          teamId: this.graph.teamId,
          archived: false,
        },
      ],
    };
  }

  async findScopeOrganizationId({ scope }: { scope: ScopeAssignment }): Promise<string | null> {
    const { organizationId, teamId, projectId } = this.graph;
    if (scope.scopeType === "ORGANIZATION")
      return scope.scopeId === organizationId ? scope.scopeId : null;
    if (scope.scopeType === "TEAM") return scope.scopeId === teamId ? organizationId : null;

    return scope.scopeId === projectId ? organizationId : null;
  }

  async findScopeProjects(): Promise<readonly { id: string; teamId: string }[]> {
    return [{ id: this.graph.projectId, teamId: this.graph.teamId }];
  }

  async findOrganizationCreatedAt(): ReturnType<
    DataRetentionDirectoryReader["findOrganizationCreatedAt"]
  > {
    return [];
  }
}

const epoch = new Date(0);

/**
 * Project and team rows retention reads through its shares. `siblingProjectIds` are the other
 * projects the organization's team holds, which a cache invalidation on a wider scope has to reach.
 */
export function createDataRetentionTestProjectScopes(
  graph: RetentionTestDirectoryGraph = retentionTestGraph,
  siblingProjectIds: readonly string[] = [],
): MemoryDataRetentionProjectScopeRepository {
  return MemoryDataRetentionProjectScopeRepository.create({
    projects: [graph.projectId, ...siblingProjectIds].map((projectId) =>
      retentionTestScopeRow(projectId, graph),
    ),
  });
}

/** One project's placement, as its row sits under the graph's team. */
export function retentionTestScopeRow(
  projectId: string,
  graph: RetentionTestDirectoryGraph = retentionTestGraph,
): DataRetentionProjectPlacement {
  return { projectId, organizationId: graph.organizationId ?? "", teamId: graph.teamId };
}

/** Every permission answers `permitted`, so a gate test states one thing. */
export function createDataRetentionTestAuthz(permitted = true, platformOperator = false): AuthzApi {
  return createApiFixture<AuthzApi>({
    can: vi.fn(
      async ({ permission, scope }) =>
        platformOperator && permission === "ops:manage" && scope.type === "platform",
    ),
    hasPermission: vi.fn(async () => permitted),
    canBatchByIds: vi.fn(async (input: AuthzCanBatchByIdsInput) => ({
      teams: new Map(input.teams.map((team) => [team.teamId, permitted])),
      projects: new Map(input.projects.map((project) => [project.projectId, permitted])),
      organizationRole: null,
    })),
  });
}

export function createDataRetentionTestUsers(
  input: Readonly<{ email?: string | null }> = {},
): UserApi {
  const profile: UserProfile = {
    id: "user-1",
    name: null,
    email: input.email ?? null,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: epoch,
    updatedAt: epoch,
    lastLoginAt: null,
    deactivatedAt: null,
  };

  return createApiFixture<UserApi>({
    findById: vi.fn(async ({ id }: { id: string }) => ({ ...profile, id })),
  });
}

/** The plan entitlement answers: an enterprise plan unless a test states otherwise. */
export function createDataRetentionTestEntitlement(
  plan: Readonly<{ free: boolean; type: string }> = { free: false, type: "ENTERPRISE" },
): EntitlementApi {
  return createApiFixture<EntitlementApi>({
    getActivePlan: vi.fn(async () => testPlan(plan)),
  });
}

function testPlan(plan: Readonly<{ free: boolean; type: string }>): Plan {
  return {
    planSource: plan.free ? "free" : "license",
    type: plan.type,
    name: plan.type,
    free: plan.free,
    maxMembers: 0,
    maxMembersLite: 0,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 0,
    canPublish: true,
    prices: { USD: 0, EUR: 0 },
  };
}

/** Billing that holds no Growth subscription: every storage report is skipped. */
export function createDataRetentionTestBilling(
  input: Readonly<{ subscriptions?: readonly ActiveSubscriptionFact[] }> = {},
): BillingApi {
  return createApiFixture<BillingApi>({
    findActiveSubscriptions: async () => input.subscriptions ?? [],
    recordRetentionStorage: async () => ({ line: "skipped", reportedGbMonths: null }),
  });
}

/** The hold on stored rewrites, answered from `hold.state` each time it is asked. */
export function createDataRetentionTestFlags(
  hold: { state: FeatureFlagState } = { state: "off" },
): FeatureFlagApi {
  return createApiFixture<FeatureFlagApi>({
    resolveEnabledState: async () => hold.state,
  });
}

/** An audit log that holds nothing. */
export function createDataRetentionTestAuditLog(): AuditLogApi {
  return createApiFixture<AuditLogApi>({
    findForOrganization: async () => [],
    listEntityHistory: async () => [],
  });
}

export function createDataRetentionTestApp(
  input: Readonly<{
    repositories?: DataRetentionRepositories;
    directory?: DataRetentionDirectoryReader;
    dependencies?: Partial<{
      permissions: AuthzApi;
      users: UserApi;
      entitlement: EntitlementApi;
      billing: BillingApi;
      featureFlags: FeatureFlagApi;
      auditLog: AuditLogApi;
    }>;
    platformDefaultRetentionDays?: number;
  }> = {},
): DataRetentionModule {
  const app = DataRetentionModule.create({
    repositories: input.repositories ?? {
      ...MemoryDataRetentionRepositories.create(),
      directory: input.directory ?? MemoryRetentionDirectory.create(),
      projectScopes: createDataRetentionTestProjectScopes(),
    },
    dependencies: {
      permissions: input.dependencies?.permissions ?? createDataRetentionTestAuthz(),
      users: input.dependencies?.users ?? createDataRetentionTestUsers(),
      entitlement: input.dependencies?.entitlement ?? createDataRetentionTestEntitlement(),
      billing: input.dependencies?.billing ?? createDataRetentionTestBilling(),
      featureFlags: input.dependencies?.featureFlags ?? createDataRetentionTestFlags(),
      auditLog: input.dependencies?.auditLog ?? createDataRetentionTestAuditLog(),
    },
    config: {
      platformDefaultDays: input.platformDefaultRetentionDays?.toString(),
      isSaas: true,
      nodeEnvironment: "test",
    },
    resources: new ResourceScope(),
    // No handle is ever resolved through it in these tests.
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });
  // A test that asserts on the facts connects its own recorder over this one.
  app.connectFacts({ recordRetentionAppliedToExistingData: { send: async () => {} } });
  return app;
}
