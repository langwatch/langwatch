/**
 * The real monitor module over its memory repository, reading its evaluators through the
 * `EvaluatorApi` a peer's suite hands it. Every other peer permits or throws by name.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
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

/** `MonitorApi` as the monitor module answers it, over the seeded monitor rows. */
export function monitorsOverMemory({
  evaluators,
  seed,
}: {
  evaluators: EvaluatorApi;
  seed: MonitorWithEvaluator[];
}): MonitorApi {
  return MonitorModule.create({
    repositories: { monitors: MemoryMonitorRepository.create({ seed }) },
    config: { publicBaseUrl: "https://app.langwatch.test" },
    dependencies: {
      permissions: createApiFixture<AuthzApi>({ hasProjectPermission: async () => true }),
      evaluators,
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      workflows: createApiFixture<WorkflowApi>(),
      projects: createApiFixture<ProjectApi>(),
      users: createApiFixture<UserApi>({ getProfiles: async () => [] }),
      notifications: createApiFixture<NotificationService>(),
      analytics: createApiFixture<AnalyticsApi>(),
      modelProviders: createApiFixture<ModelProviderApi>(),
    },
    resources: new ResourceScope(),
    secrets: createApiFixture<MonitorSetup["secrets"]>(),
  });
}
