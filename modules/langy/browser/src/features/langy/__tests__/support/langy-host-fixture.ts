/**
 * The Langy host a panel suite runs in: a team member of a team project, on its traces page.
 * Anything a suite does not configure here or in `overrides` throws by name when called.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import type { LangyHostApi } from "../../../../model/langy-host.ts";

export const HOST_PROJECT_ID = "project-demo";

export function langyHostFixture(overrides: Partial<LangyHostApi> = {}): LangyHostApi {
  return createApiFixture<LangyHostApi>(
    {
      project: () => ({ id: HOST_PROJECT_ID, slug: "demo", name: "demo" }),
      organization: () => ({ id: "org-1" }),
      team: () => ({ id: "team-1", isPersonal: false, members: [{ userId: "user-1" }] }),
      organizationRole: () => "MEMBER",
      currentUser: () => ({ id: "user-1", email: "ana@example.com" }),
      hasOrganizationPermission: () => false,
      hasPermission: () => true,
      isLoading: () => false,
      isDemoProject: () => false,
      route: () => ({ params: {}, query: {}, pathname: "/demo/traces" }),
      setQuery: () => undefined,
      navigate: () => undefined,
      planManagementUrl: () => undefined,
      succeeded: () => undefined,
      failed: () => undefined,
      ...overrides,
    },
    "LangyHostApi",
  );
}
