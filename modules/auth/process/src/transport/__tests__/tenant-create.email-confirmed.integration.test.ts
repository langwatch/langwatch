/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Creating an organization or a project creates a tenant (ADR-220): both installed
 * over memory behind auth's real door, with real authz (an administrator) and notification
 * (SMTP), so the email check alone stands between the person and the create.
 */
import { SessionReader } from "@langwatch/api/hosting";
import { bindTrpcMiddlewareContext, defineMiddlewareContext, TrpcHost } from "@langwatch/api/trpc";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { authzOverMemory } from "@langwatch/authz-process/testing";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import type { IdentityApi, SsoTestArrivalApi } from "@langwatch/identity-contract";
import { notificationsOverMemory } from "@langwatch/notification-process/testing";
import { OrganizationApi } from "@langwatch/organization-contract";
import { organizationProcessModule } from "@langwatch/organization-process";
import { organizationsOverMemory } from "@langwatch/organization-process/testing";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { projectProcessModule } from "@langwatch/project-process";
import type { RoleApi } from "@langwatch/role-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { usersOverMemory } from "@langwatch/user-process/testing";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { emailCheckDoorPeers } from "../../services/__tests__/support/email-check-door-peers.ts";
import { ApiDoorService } from "../../services/api-door.service.ts";

/** The session person the api binds for every procedure that names them, by context name. */
const sessionPersonContext = defineMiddlewareContext("organizationSessionPerson", z.unknown());

const mountNothing = { mount: () => undefined };

/** The two modules installed over memory, served behind auth's door for one signed-in person. */
async function installed({ addressConfirmed }: { addressConfirmed: boolean }) {
  const { users } = usersOverMemory();
  const { organizations: doorOrganizations } = await organizationsOverMemory();
  const { authz, placeTeam, seatMember, bindRole } = authzOverMemory();
  const { notifications } = await notificationsOverMemory({ sendsEmail: true });
  const person = await users.create({ name: "Ana", email: "ana@acme.test", addressConfirmed });
  const door = ApiDoorService.create(
    emailCheckDoorPeers({ users, organizations: doorOrganizations, authz, notifications }),
  ).door();
  let trpc: TrpcHost | undefined;

  const runtime = await createApp({ role: "api" })
    .withModules([organizationProcessModule, projectProcessModule])
    .withStores(memoryStores())
    .withEventing(
      new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        processStore: InMemoryProcessStore.createForTesting(),
      }),
    )
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .withConfig({
      organization: {
        slackApiBase: "https://slack.com/api",
        signUp: {
          mode: "open",
          allowedDomains: [],
          adminEmails: [],
          disposableEmails: undefined,
          screening: undefined,
          screeningModel: undefined,
          screeningPromptProject: undefined,
          companySeriesWindowHours: 48,
          companySeriesMinMatches: 2,
          runnerGate: true,
          restrictEmailAliases: false,
          slackChannelId: undefined,
        },
        publicBaseUrl: undefined,
        gateway: { internalUrl: undefined, publicUrl: undefined, legacyUrl: undefined },
        isSaas: false,
      },
      project: undefined,
    })
    .provide({
      authz,
      identity: createApiFixture<IdentityApi>(
        {
          ssoTestArrival: () =>
            createApiFixture<SsoTestArrivalApi>({ standingFor: async () => ({ testing: false }) }),
        },
        "IdentityApi",
      ),
      entitlement: createApiFixture<EntitlementApi>({}, "EntitlementApi"),
      role: createApiFixture<RoleApi>({}, "RoleApi"),
      notification: notifications,
      billing: createApiFixture<BillingApi>({}, "BillingApi"),
      "audit-log": createApiFixture<AuditLogApi>({}, "AuditLogApi"),
      "data-privacy": createApiFixture<DataPrivacyApi>({}, "DataPrivacyApi"),
      licensing: createApiFixture<LicensingApi>({}, "LicensingApi"),
      user: users,
    })
    .expose(() => {
      trpc = TrpcHost.create({
        sessions: SessionReader.create({ verify: async () => ({ userId: person.id }) }),
        authz: door.authz,
        sessionVersions: door.authz,
        entitlements: { holds: async () => true },
        middlewareContext: [
          bindTrpcMiddlewareContext(sessionPersonContext, () => ({
            name: "Ana",
            email: "ana@acme.test",
          })),
        ],
      });
      return {
        hosts: { rest: mountNothing, trpc, websocket: mountNothing, rawhttp: mountNothing },
        serve: () => undefined,
      } as never;
    })
    .boot();
  if (!trpc) throw new Error("the api booted without a tRPC host");
  const host = trpc;
  // Onboarding founds the first organization, never through the door (decision 5); authz then
  // reads Ana's administrator seat and role grant in it, as the shared tables hold them.
  const first = await runtime
    .service(OrganizationApi)
    .createAndAssign({ orgName: "ACME" }, { id: person.id, name: "Ana", email: "ana@acme.test" });
  const acme = { organizationId: first.organization.id, teamId: first.team.id };
  placeTeam(acme);
  seatMember({ organizationId: acme.organizationId, userId: person.id, role: "ADMIN" });
  bindRole({
    organizationId: acme.organizationId,
    userId: person.id,
    roleKey: "admin",
    scope: { type: "ORGANIZATION", id: acme.organizationId },
  });

  const call = async (procedure: string, input: unknown) => {
    const request = new Request(`http://api.test${TrpcHost.path}/${procedure}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: request,
      router: host.router,
      createContext: () => host.context({ request }),
    });
    const body = (await response.json()) as {
      error?: { message?: string; data?: { httpStatus?: number } };
      result?: { data?: unknown };
    };

    return {
      code: body.error?.message ?? null,
      httpStatus: body.error?.data?.httpStatus ?? null,
      data: body.result?.data ?? null,
    };
  };
  const organizationsHeld = () =>
    runtime.service(OrganizationApi).countMembershipsForUser({ userId: person.id });

  return { runtime, call, organizationsHeld, acme };
}

describe("organization.createAndAssign behind auth's door", () => {
  describe("given a signed-in person whose address is unconfirmed", () => {
    /** @scenario "Organization create, project create and the image proxy refuse an unconfirmed person at their real declarations" */
    it("refuses a second organization with email_confirmation_required", async () => {
      const { runtime, call, organizationsHeld } = await installed({ addressConfirmed: false });

      try {
        const refusal = await call("organization.createAndAssign", { orgName: "Second" });

        expect(refusal).toEqual({
          code: "email_confirmation_required",
          httpStatus: 403,
          data: null,
        });
        expect(await organizationsHeld()).toBe(1);
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given the same person once their address is confirmed", () => {
    /** @scenario "Organization create, project create and the image proxy refuse an unconfirmed person at their real declarations" */
    it("creates the second organization and seats them in it", async () => {
      const { runtime, call, organizationsHeld } = await installed({ addressConfirmed: true });

      try {
        const answer = await call("organization.createAndAssign", { orgName: "Second" });

        expect(answer).toMatchObject({ code: null, httpStatus: null, data: { success: true } });
        expect(await organizationsHeld()).toBe(2);
      } finally {
        await runtime.stop();
      }
    });
  });
});

/** Another project in the administrator's own team, as the project screen asks for it. */
const anotherProject = (acme: { organizationId: string; teamId: string }) => ({
  ...acme,
  name: "Another",
  language: "python",
  framework: "other",
});

describe("project.create behind auth's door", () => {
  describe("given an administrator of the organization whose address is unconfirmed", () => {
    /** @scenario "Creating another project is refused to an unconfirmed owner" */
    it("refuses with email_confirmation_required before the create runs", async () => {
      const { runtime, call, acme } = await installed({ addressConfirmed: false });

      try {
        const refusal = await call("project.create", anotherProject(acme));

        expect(refusal).toEqual({
          code: "email_confirmation_required",
          httpStatus: 403,
          data: null,
        });
      } finally {
        await runtime.stop();
      }
    });
  });

  describe("given the same administrator once their address is confirmed", () => {
    /** @scenario "Creating another project is refused to an unconfirmed owner" */
    it("creates the project", async () => {
      const { runtime, call, acme } = await installed({ addressConfirmed: true });

      try {
        const answer = await call("project.create", anotherProject(acme));

        // The project module's memory tier holds no copy of the team table, so the answer is read.
        expect(answer).toEqual({
          code: null,
          httpStatus: null,
          data: { success: true, projectSlug: expect.stringMatching(/^another-/) },
        });
      } finally {
        await runtime.stop();
      }
    });
  });
});
