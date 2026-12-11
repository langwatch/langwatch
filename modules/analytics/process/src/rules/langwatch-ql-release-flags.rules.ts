import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ProjectApi } from "@langwatch/project-contract";

import type { LangWatchQLFlagLookup } from "../services/langwatch-ql-release-flags.service.ts";

/**
 * The lookup over the feature-flag store, targeting the project inside its organisation so an
 * organisation-wide rollout of the flag reaches it as a project's own rule does.
 */
export function lookupOver({
  featureFlags,
  projects,
}: {
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  projects: Pick<ProjectApi, "getOrganizationId">;
}): LangWatchQLFlagLookup {
  return async ({ flag, projectId }) => {
    const organizationId = await projects.getOrganizationId(projectId);
    return featureFlags.isEnabled(flag, { kind: "project", projectId, organizationId });
  };
}
