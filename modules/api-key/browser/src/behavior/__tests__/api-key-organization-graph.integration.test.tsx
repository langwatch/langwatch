/**
 * @vitest-environment jsdom
 *
 * The organization graph the CLI auth page hands its first-trace watch.
 * Spec: specs/ai-governance/cli-onboarding/post-login-first-trace-redirect.feature
 */

import { UiHostServicesContextProvider, UiSession } from "@langwatch/browser-host/capabilities";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { describe, expect, it } from "vitest";

import { findPersonalProject } from "../../model/personal-project.ts";
import { apiKeyApi } from "../api-key-api.ts";
import { useApiKeyOrganizationGraph } from "../api-key-organization-graph.ts";

class SignedInSession extends UiSession {
  currentUser() {
    return { id: "user-1", name: "Jane", email: "jane@acme.test", image: null };
  }
  hasPermission() {
    return true;
  }
  isSettled() {
    return true;
  }
}

const HOST = createUiHostServicesFromHost(
  { route: () => ({ params: {}, query: {} }), navigate: () => void 0 },
  new SignedInSession(),
);

const ORGANIZATIONS = [
  {
    id: "org-1",
    name: "ACME",
    teams: [
      {
        id: "team-personal",
        name: "Jane's Workspace",
        isPersonal: true,
        ownerUserId: "user-1",
        projects: [{ id: "proj-personal", name: "Personal", slug: "jane-personal" }],
      },
    ],
  },
];

/** The server's answers to the hook's own reads; any other read fails the test. */
async function answer({ path, input }: UiProcedureCall): Promise<unknown> {
  if (path === "organization.getAll") return ORGANIZATIONS;
  if (path === "featureFlag.isEnabledForEachOrganization") {
    expect(input).toEqual({
      flag: "release_ui_ai_governance_enabled",
      organizationIds: ["org-1"],
    });
    return { enabledByOrganizationId: { "org-1": false } };
  }
  throw new Error(`unexpected read: ${path}`);
}

function renderGraph() {
  const client = answeringUiTransport(answer);
  const queryClient = createUiQueryClient();
  return renderHook(
    () => useApiKeyOrganizationGraph({ organizationId: "org-1", projectId: void 0 }),
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <UiHostServicesContextProvider value={HOST}>
          <apiKeyApi.Provider client={client} queryClient={queryClient}>
            {children}
          </apiKeyApi.Provider>
        </UiHostServicesContextProvider>
      ),
    },
  );
}

describe("given a user who owns a personal workspace", () => {
  describe("when the page reads the organizations the user belongs to", () => {
    /** @scenario "The page's organization list names who owns each personal workspace" */
    it("keeps the owner on the workspace's team, so the watch finds the personal project", async () => {
      const { result } = renderGraph();

      await waitFor(() =>
        expect(result.current.hostOrganizations?.[0]?.teams?.[0]?.ownerUserId).toBe("user-1"),
      );
      expect(
        findPersonalProject({
          organizations: result.current.hostOrganizations,
          userId: "user-1",
          organizationId: "org-1",
        }),
      ).toEqual({ id: "proj-personal", slug: "jane-personal" });
    });

    /** @scenario "A login reaches only organizations with governance" */
    it("marks an organization where AI governance is off", async () => {
      const { result } = renderGraph();

      await waitFor(() =>
        expect(result.current.hostOrganizations?.[0]?.governanceEnabled).toBe(false),
      );
    });
  });
});
