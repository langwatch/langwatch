import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { AutomationApi } from "@langwatch/automation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { LangyApi } from "@langwatch/langy-contract";
import { PLATFORM_HEALTH_DEFAULT_PROBE_MODEL } from "@langwatch/platform-health-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import type { ScopedSecrets } from "@langwatch/secrets";
import type { SuiteApi } from "@langwatch/suite-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { PlatformHealthModule } from "../app/platform-health.app.ts";
import { MemoryPlatformHealthChannels } from "../channels/memory/memory.platform-health.channels.ts";

/** The module's setup for a test that reads only its secrets: each peer throws by name if used. */
export function platformHealthTestSetup({
  secrets,
}: {
  secrets: ScopedSecrets;
}): Parameters<typeof PlatformHealthModule.create>[0] {
  return {
    dependencies: {
      automation: createApiFixture<AutomationApi>(),
      workflow: createApiFixture<WorkflowApi>(),
      projects: createApiFixture<ProjectApi>(),
      apiKeys: createApiFixture<ApiKeyApi>(),
      scenarios: createApiFixture<ScenarioApi>(),
      suites: createApiFixture<SuiteApi>(),
      langy: createApiFixture<LangyApi>(),
      featureFlags: createApiFixture<FeatureFlagApi>(),
      authorization: createApiFixture<AuthzApi>(),
    },
    config: { publicBaseUrl: undefined, probeModel: PLATFORM_HEALTH_DEFAULT_PROBE_MODEL },
    resources: { own: () => void 0, ownService: () => void 0 },
    channels: MemoryPlatformHealthChannels.create(),
    secrets,
  };
}
