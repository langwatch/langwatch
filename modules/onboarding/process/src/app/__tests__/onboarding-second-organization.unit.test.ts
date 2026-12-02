/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * ADR-210 decision 5: onboarding founds a person's first organization whatever their address;
 * another waits for a confirmed one, unless the installation sends no email at all.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DashboardApi } from "@langwatch/dashboard-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationInitialized } from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { ResourceScope } from "@langwatch/process";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { OnboardingModule } from "../onboarding.app.ts";

const CALLER = { id: "user_ana", name: "Ana", email: "ana@acme.test" };
const INITIALIZED: OrganizationInitialized = {
  success: true,
  teamSlug: "acme-team",
  teamName: "ACME",
  teamId: "team_1",
  organizationId: "organization_1",
  projectSlug: null,
  grantsConfirmed: true,
};
const INPUT = {
  orgName: "ACME",
  primaryIntent: "AGENT_GOVERNANCE" as const,
  language: "python",
  framework: "other",
};

/** Onboarding over peers that remember how many organizations the caller holds. */
function onboarding({
  emailVerified,
  mailProvider,
}: {
  emailVerified: boolean;
  mailProvider?: string;
}) {
  let memberships = 0;
  const initializeOrganization = vi.fn(async () => {
    memberships += 1;
    return INITIALIZED;
  });
  const profile = { id: CALLER.id, emailVerified } as UserProfile;

  const app = OnboardingModule.create({
    dependencies: {
      permissions: createApiFixture<AuthzApi>({}),
      organizations: createApiFixture<OrganizationApi>({
        initializeOrganization,
        countMembershipsForUser: async () => memberships,
      }),
      users: createApiFixture<UserApi>({
        findById: async ({ id }) => (id === CALLER.id ? profile : null),
      }),
      notifications: createApiFixture<NotificationService>({
        getMailDelivery: async () => ({
          provider: mailProvider,
          smtpConfigured: false,
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
      }),
      gateway: createApiFixture<GatewayApi>({}),
      projects: createApiFixture<ProjectApi>({ create: async () => ({}) as Project }),
      workflows: createApiFixture<WorkflowApi>({}),
      dashboards: createApiFixture<DashboardApi>({}),
      datasets: createApiFixture<DatasetApi>({}),
      monitors: createApiFixture<MonitorApi>({}),
      scenarios: createApiFixture<ScenarioApi>({}),
      modelProviders: createApiFixture<ModelProviderApi>({}),
      prompts: createApiFixture<PromptApi>({}),
    },
    config: void 0,
    resources: new ResourceScope(),
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
  });

  return { app, initializeOrganization };
}

describe("onboarding founds an organization", () => {
  describe("given a person whose address is unconfirmed, on an installation that sends email", () => {
    /** @scenario "Creating a second organization is refused while onboarding's first is not" */
    it("founds the first organization and refuses the second with email_confirmation_required", async () => {
      const { app, initializeOrganization } = onboarding({
        emailVerified: false,
        mailProvider: "smtp",
      });

      await expect(app.initializeOrganization(INPUT, CALLER)).resolves.toMatchObject({
        organizationId: "organization_1",
      });
      await expect(app.initializeOrganization(INPUT, CALLER)).rejects.toMatchObject({
        code: "email_confirmation_required",
        httpStatus: 403,
      });
      expect(initializeOrganization).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a person whose address is confirmed", () => {
    it("founds a second organization", async () => {
      const { app, initializeOrganization } = onboarding({
        emailVerified: true,
        mailProvider: "smtp",
      });

      await app.initializeOrganization(INPUT, CALLER);
      await app.initializeOrganization(INPUT, CALLER);

      expect(initializeOrganization).toHaveBeenCalledTimes(2);
    });
  });

  describe("given an installation that sends no email", () => {
    it("founds a second organization for a person whose address is unconfirmed", async () => {
      const { app, initializeOrganization } = onboarding({ emailVerified: false });

      await app.initializeOrganization(INPUT, CALLER);
      await app.initializeOrganization(INPUT, CALLER);

      expect(initializeOrganization).toHaveBeenCalledTimes(2);
    });
  });
});
