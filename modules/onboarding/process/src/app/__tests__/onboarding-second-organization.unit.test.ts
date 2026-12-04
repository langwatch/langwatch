/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * ADR-210 decision 5: onboarding founds a person's first organization whatever their address;
 * another waits for a confirmed one, unless the installation sends no email at all. The
 * organizations and the person are the real organization and user modules, over memory.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DashboardApi } from "@langwatch/dashboard-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { organizationsOverMemory } from "@langwatch/organization-process/testing";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import type { PromptApi } from "@langwatch/prompt-contract";
import type { ScenarioApi } from "@langwatch/scenario-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { usersOverMemory } from "@langwatch/user-process/testing";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { OnboardingModule } from "../onboarding.app.ts";

const INPUT = {
  orgName: "ACME",
  primaryIntent: "AGENT_GOVERNANCE" as const,
  language: "python",
  framework: "other",
};

/** Onboarding over user's and organization's modules; `mailProvider` absent sends no email. */
async function onboarding({
  addressConfirmed,
  mailProvider,
}: {
  addressConfirmed: boolean;
  mailProvider?: string;
}) {
  const { users } = usersOverMemory();
  const { organizations } = await organizationsOverMemory();
  const person = await users.create({ name: "Ana", email: "ana@acme.test", addressConfirmed });
  const caller = { id: person.id, name: "Ana", email: "ana@acme.test" };

  const app = OnboardingModule.create({
    dependencies: {
      permissions: createApiFixture<AuthzApi>({}),
      organizations,
      users,
      notifications: createApiFixture<NotificationService>({
        getMailDelivery: async () => ({
          provider: mailProvider,
          smtpConfigured: false,
          smtpSendsCredentials: false,
          misconfigured: false,
        }),
      }),
      gateway: createApiFixture<GatewayApi>({}),
      projects: createApiFixture<ProjectApi>({}),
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

  const found = () => app.initializeOrganization(INPUT, caller);
  const memberships = () => organizations.countMembershipsForUser({ userId: caller.id });
  return { found, memberships };
}

describe("onboarding founds an organization", () => {
  describe("given a person whose address is unconfirmed, on an installation that sends email", () => {
    /** @scenario "Creating a second organization is refused while onboarding's first is not" */
    it("founds the first organization and refuses the second with email_confirmation_required", async () => {
      const { found, memberships } = await onboarding({
        addressConfirmed: false,
        mailProvider: "smtp",
      });

      await expect(found()).resolves.toMatchObject({ success: true });
      await expect(found()).rejects.toMatchObject({
        code: "email_confirmation_required",
        httpStatus: 403,
      });
      expect(await memberships()).toBe(1);
    });
  });

  describe("given a person whose address is confirmed", () => {
    it("founds a second organization", async () => {
      const { found, memberships } = await onboarding({
        addressConfirmed: true,
        mailProvider: "smtp",
      });

      await found();
      await found();

      expect(await memberships()).toBe(2);
    });
  });

  describe("given an installation that sends no email", () => {
    it("founds a second organization for a person whose address is unconfirmed", async () => {
      const { found, memberships } = await onboarding({ addressConfirmed: false });

      await found();
      await found();

      expect(await memberships()).toBe(2);
    });
  });
});
