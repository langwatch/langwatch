import type { ApiKeyApi } from "@langwatch/api-key-contract";
/**
 * A real `OpsModule` over memory repositories, fixture peers and a literal
 * members record. Every collaborator a test wants to watch is passed in
 * rather than reached for.
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthApi } from "@langwatch/auth-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { IdentityApi } from "@langwatch/identity-contract";
import type { InsightApi } from "@langwatch/insight-contract";
import type { OpsOperatorPermission } from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { ShareApi } from "@langwatch/share-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";

import type { OpsCheckupService } from "../../features/checkup/services/ops-checkup.service.ts";
import type { UpgradeDiagnosticsService } from "../../features/upgrades/services/upgrade-diagnostics.service.ts";
import { MemoryOpsRepositories } from "../../repositories/memory/memory.ops.repositories.ts";
import type { OpsRepositories } from "../../repositories/ops.repositories.ts";
import { AdminAccessService } from "../../services/admin-access.service.ts";
import type { ModelShutdownMailService } from "../../services/model-shutdown-mail.service.ts";
import type { SeatSharingCheckService } from "../../services/seat-sharing-check.service.ts";
import {
  OpsModule,
  type OpsAppInfrastructure,
  type OpsCapability,
  type OpsEventingIntrospection,
  type OpsSystemMigrationRunner,
} from "../ops.app.ts";

/** The staff address every fixture operator is measured against. */
export const OPS_STAFF_ADDRESS = "staff@langwatch.ai";

/** The account the fixture's authz grants the platform-operator role. */
export const OPS_STAFF_ID = "user_staff";

/**
 * An `AuthzApi` that answers platform-tier questions from a table of holders
 * (user id to the permissions held there) and says no to every other user.
 */
export function platformOperatorAuthz({
  holders = { [OPS_STAFF_ID]: ["ops:view", "ops:manage"] },
  overrides = {},
}: {
  holders?: Readonly<Record<string, readonly OpsOperatorPermission[]>>;
  overrides?: Partial<AuthzApi>;
} = {}): AuthzApi {
  return createApiFixture<AuthzApi>({
    can: async ({ principal, permission, scope }) =>
      scope.type === "platform" &&
      principal.type === "user" &&
      (holders[principal.id] ?? []).some((held) => held === permission),
    ...overrides,
  });
}

/** Nothing registered: the graph a test does not care about. */
class EmptyOpsIntrospection implements OpsEventingIntrospection {
  projections() {
    return [];
  }
  processManagers() {
    return [];
  }
  dejaViewProjections() {
    return [];
  }
}

export type OpsTestAppOptions = Readonly<{
  capability?: Partial<OpsCapability>;
  members?: Partial<OpsAppInfrastructure>;
  auditLog?: AuditLogApi;
  apiKeys?: ApiKeyApi;
  projects?: ProjectApi;
  featureFlags?: FeatureFlagApi;
  authz?: AuthzApi;
  repositories?: OpsRepositories;
  checkup?: OpsCheckupService;
  seatSharing?: SeatSharingCheckService;
  modelShutdownMail?: ModelShutdownMailService;
  upgradeDiagnostics?: UpgradeDiagnosticsService;
}>;

export type OpsTestApp = Readonly<{ app: OpsModule; repositories: OpsRepositories }>;

/** The members record a process supplies, with nothing configured. */
export function createOpsTestInfrastructure(
  overrides: Partial<OpsAppInfrastructure> = {},
  capability: Partial<OpsCapability> = {},
): OpsAppInfrastructure {
  return {
    createCapability: (dependencies) => {
      const access = AdminAccessService.create({
        authz: dependencies.authz,
        users: dependencies.users,
      });

      return createApiFixture<OpsCapability>({
        snapshots: null,
        isAdmin: (identity) => access.isAdmin(identity),
        holds: (input) => access.holds(input),
        ...capability,
      });
    },
    eventingIntrospection: new EmptyOpsIntrospection(),
    pipelines: { listRegistrations: () => ({ projections: [], eventSubscribers: [] }) },
    eventLogWindow: {
      read: () => ({ searchLookbackDays: 365, hotTierDays: null, hotTierEnvVar: null }),
    },
    grafana: { findLinkConfig: () => null },
    createSystemMigrations: () =>
      createApiFixture<OpsSystemMigrationRunner>({
        requiresOperatorConfirmation: () => false,
        enroll: async () => {},
        withdraw: async () => {},
        startPass: async () => {},
      }),
    bugReportNotifier: { notify: async () => {}, notifyAlertCapReached: async () => {} },
    explainClients: { findClient: () => null },
    findOpsApiKey: () => null,
    findProductAnalyticsTargets: () => [],
    isProduction: false,
    cloudOps: true,
    ...overrides,
  };
}

export function createOpsTestApp(options: OpsTestAppOptions = {}): OpsTestApp {
  const repositories =
    options.repositories ??
    MemoryOpsRepositories.create({
      eventing: { definitions: [] },
      processStore: InMemoryProcessStore.createForTesting(),
    });

  const app = OpsModule.fromInfrastructure({
    infrastructure: createOpsTestInfrastructure(options.members, options.capability),
    dependencies: {
      users: createApiFixture<UserApi>(),
      auth: createApiFixture<AuthApi>(),
      identity: createApiFixture<IdentityApi>(),
      authz: options.authz ?? platformOperatorAuthz(),
      retention: createApiFixture<DataRetentionApi>(),
      projects: options.projects ?? createApiFixture<ProjectApi>({ searchByQuery: async () => [] }),
      auditLog:
        options.auditLog ??
        createApiFixture<AuditLogApi>({ record: async () => ({ id: "audit", occurredAt: 0 }) }),
      apiKeys:
        options.apiKeys ?? createApiFixture<ApiKeyApi>({ findResolvedToken: async () => null }),
      featureFlags: options.featureFlags ?? createApiFixture<FeatureFlagApi>(),
      shares: createApiFixture<ShareApi>(),
      automations: createApiFixture<AutomationApi>(),
      insights: createApiFixture<InsightApi>(),
      organizations: createApiFixture<OrganizationApi>(),
      billing: createApiFixture<BillingApi>(),
    },
    repositories,
    ...(options.checkup === undefined ? {} : { checkup: options.checkup }),
    ...(options.seatSharing === undefined ? {} : { seatSharing: options.seatSharing }),
    ...(options.modelShutdownMail === undefined
      ? {}
      : { modelShutdownMail: options.modelShutdownMail }),
    ...(options.upgradeDiagnostics === undefined
      ? {}
      : { upgradeDiagnostics: options.upgradeDiagnostics }),
  });

  return { app, repositories };
}
