/**
 * The real monitor module over its memory repository, reading its evaluators through the
 * `EvaluatorApi` a peer's suite hands it. Every other peer permits or throws by name.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { Evaluator, EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import { MonitorModule } from "../../app/monitor.app.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";

type MonitorSetup = Parameters<typeof MonitorModule.create>[0];

/** `MonitorApi` as the monitor module answers it, and its move of retired evaluators, over rows. */
export function monitorsOverMemory({
  evaluators,
  seed,
  joined = [],
  isEditorOn = false,
  analytics = createApiFixture<AnalyticsApi>(realStatementDescriber()),
}: {
  evaluators: EvaluatorApi;
  seed: MonitorWithEvaluator[];
  /** The evaluator rows a monitor written here is read back with. */
  joined?: Evaluator[];
  /** release_online_evaluations_editor, which a write naming a query needs. */
  isEditorOn?: boolean;
  /** Reads the statement of a write that names a query, and of the upgrade's. */
  analytics?: AnalyticsApi;
}): MonitorApi & Pick<MonitorModule, "moveTenantRetiredEvaluators"> {
  return MonitorModule.create({
    repositories: { monitors: MemoryMonitorRepository.create({ seed, evaluators: joined }) },
    channels: { estimates: { findCachedOnlineEvaluationCosts: async () => [] } },
    config: { publicBaseUrl: "https://app.langwatch.test", isSaas: false },
    dependencies: {
      permissions: createApiFixture<AuthzApi>({ hasProjectPermission: async () => true }),
      evaluators,
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key: string) => isEditorOn && key === "release_online_evaluations_editor",
        resolveEnabledState: async (key) =>
          isEditorOn && key === "release_online_evaluations_editor" ? "on" : "off",
      }),
      workflows: createApiFixture<WorkflowApi>(),
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: async () => "organization-1",
        findLiveNonGovernanceIdsByOrganization: async () => [
          ...new Set(seed.map(({ projectId }) => projectId)),
        ],
      }),
      users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
      notifications: createApiFixture<NotificationService>(),
      analytics,
      modelProviders: createApiFixture<ModelProviderApi>(),
      privacy: createApiFixture<DataPrivacyApi>({
        getPiiEvaluationAccess: async () => ({ kind: "available" }),
        getPiiCheckTerms: async () => ({
          terms: { kind: "charged", by: "checks_price", since: 0 },
          monthlyMaximumNanoUsd: null,
          usedNanoUsd: 0,
          pausedUntil: null,
        }),
      }),
    },
    resources: new ResourceScope(),
    secrets: createApiFixture<MonitorSetup["secrets"]>(),
  });
}
