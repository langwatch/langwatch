/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * Creating an organization or a project spends (ADR-210): the organization and project modules,
 * installed over memory, serve their own tRPC procedures behind auth's real door, which refuses
 * an unconfirmed person with email_confirmation_required before anything is stored.
 */
import { SessionReader } from "@langwatch/api/hosting";
import { bindTrpcMiddlewareContext, defineMiddlewareContext, TrpcHost } from "@langwatch/api/trpc";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { IdentityApi, SsoTestArrivalApi } from "@langwatch/identity-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { organizationProcessModule } from "@langwatch/organization-process";
import { organizationsOverMemory } from "@langwatch/organization-process/testing";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { ProjectApi } from "@langwatch/project-contract";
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
  const person = await users.create({ name: "Ana", email: "ana@acme.test", addressConfirmed });
  const door = ApiDoorService.create(
    emailCheckDoorPeers({ users, organizations: doorOrganizations }),
  ).door();
  let trpc: TrpcHost | undefined;

  const runtime = await createApp({ role: "api" })
    .withModules([organizationProcessModule, projectProcessModule])
    .withStores(memoryStores())
    .withObservability((observability) => observability.withLogging(createTestLogger().logger))
    .withConfig({
      organization: {
        signUp: { mode: "open", allowedDomains: [], adminEmails: [], disposableEmails: undefined },
        publicBaseUrl: undefined,
        isSaas: false,
      },
      project: undefined,
    })
    .provide({
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      identity: createApiFixture<IdentityApi>(
        {
          ssoTestArrival: () =>
            createApiFixture<SsoTestArrivalApi>({ standingFor: async () => ({ testing: false }) }),
        },
        "IdentityApi",
      ),
      entitlement: createApiFixture<EntitlementApi>({}, "EntitlementApi"),
      role: createApiFixture<RoleApi>({}, "RoleApi"),
      notification: createApiFixture<NotificationService>({}, "NotificationService"),
      billing: createApiFixture<BillingApi>({}, "BillingApi"),
      "audit-log": createApiFixture<AuditLogApi>({}, "AuditLogApi"),
      "data-privacy": createApiFixture<DataPrivacyApi>({}, "DataPrivacyApi"),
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
    const error = (
      (await response.json()) as { error?: { message?: string; data?: { httpStatus?: number } } }
    ).error;

    return { code: error?.message ?? null, httpStatus: error?.data?.httpStatus ?? null };
  };
  const organizationsHeld = () =>
    runtime.service(OrganizationApi).countMembershipsForUser({ userId: person.id });
  const projectsIn = (organizationId: string) =>
    runtime.service(ProjectApi).listIdsByOrganization({ organizationId });

  return { runtime, call, organizationsHeld, projectsIn };
}

describe("organization.createAndAssign behind auth's door", () => {
  describe("given a signed-in person whose address is unconfirmed", () => {
    /** @scenario "Organization create, project create and the image proxy refuse an unconfirmed person at their real declarations" */
    it("refuses with email_confirmation_required and creates no organization", async () => {
      const { runtime, call, organizationsHeld } = await installed({ addressConfirmed: false });

      try {
        const refusal = await call("organization.createAndAssign", { orgName: "Second" });

        expect(refusal).toEqual({ code: "email_confirmation_required", httpStatus: 403 });
        expect(await organizationsHeld()).toBe(0);
      } finally {
        await runtime.stop();
      }
    });
  });
});

describe("project.create behind auth's door", () => {
  describe("given a person whose address is unconfirmed and who belongs to an organization", () => {
    /** @scenario "Creating another project is refused to an unconfirmed owner" */
    it("refuses with email_confirmation_required and creates no project", async () => {
      const { runtime, call, projectsIn } = await installed({ addressConfirmed: false });

      try {
        const refusal = await call("project.create", {
          organizationId: "organization_1",
          teamId: "team_1",
          name: "Another",
          language: "python",
          framework: "other",
        });

        expect(refusal).toEqual({ code: "email_confirmation_required", httpStatus: 403 });
        expect(await projectsIn("organization_1")).toEqual([]);
      } finally {
        await runtime.stop();
      }
    });
  });
});
