/**
 * @vitest-environment node
 * `overseerAccess.*` behind a real tRPC host and door, over the real organization module on its
 * memory repositories: an admin's request is stored and audited, anybody else is refused first.
 * @see modules/organization/specs/overseer-access-request.feature
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader, type TrpcAuditSink } from "@langwatch/api/hosting";
import { bindTrpcMiddlewareContext, composeTrpcRouters, TrpcHost } from "@langwatch/api/trpc";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it } from "vitest";

import {
  ADA,
  ORGANIZATION_ID,
  overseerAccessApplication,
} from "../../app/__tests__/support/overseer-access-application.ts";
import { organizationSessionPersonContext } from "../organization.trpc.ts";
import { overseerAccessTrpcTransport } from "../overseer-access.trpc.ts";

const MO = { id: "user-mo", name: "Mo Member", email: "mo@acme.example" };
const ask = { organizationId: ORGANIZATION_ID, reason: "Our security review needs it" };

type AuditEntry = Parameters<TrpcAuditSink["record"]>[0];

async function served() {
  const { app, staffSlack, stored } = await overseerAccessApplication();
  const audited: AuditEntry[] = [];

  const as = (person: typeof ADA) => {
    const trpc = TrpcHost.create({
      sessions: SessionReader.create({
        verify: async () => ({ userId: person.id, name: person.name, email: person.email }),
      }),
      authz: createApiFixture<Authorize>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
        assertSecondFactor: async () => {},
        getDecision: async ({ userId, permission }) => ({
          permitted: userId === ADA.id && permission === "organization:manage",
          organizationRole: userId === ADA.id ? "ADMIN" : "MEMBER",
        }),
      }),
      entitlements: { holds: async () => true },
      audit: {
        record: async (entry) => {
          audited.push(entry);
        },
      },
      middlewareContext: [
        bindTrpcMiddlewareContext(organizationSessionPersonContext, (ctx) =>
          ctx.session?.user
            ? { name: ctx.session.user.name ?? null, email: ctx.session.user.email ?? null }
            : null,
        ),
      ],
    });
    trpc.mount(composeTrpcRouters("overseerAccess", [overseerAccessTrpcTransport]), () => app);

    return async (procedure: "status" | "request", input: object) => {
      const path = `http://api.test${TrpcHost.path}/overseerAccess.${procedure}`;
      const body = JSON.stringify(input);
      const request =
        procedure === "status"
          ? new Request(`${path}?input=${encodeURIComponent(body)}`)
          : new Request(path, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body,
            });
      const response = await fetchRequestHandler({
        endpoint: TrpcHost.path,
        req: request,
        router: trpc.router,
        createContext: () => trpc.context({ request }),
      });
      const answer = (await response.json()) as { result?: { data?: unknown }; error?: unknown };
      return { status: response.status, data: answer.result?.data, isRefused: "error" in answer };
    };
  };

  return { as, audited, staffSlack, stored };
}

describe("overseerAccess behind the tRPC door", () => {
  describe("when an admin asks", () => {
    /** @scenario "An admin asks for overseer access" */
    /** @scenario "The request leaves an audit log row" */
    it("stores the request, answers where it stands and audits who asked and why", async () => {
      const { as, audited, stored } = await served();
      const ada = as(ADA);
      const requested = {
        status: "requested",
        requestedBy: ADA.name,
        requestedAt: expect.any(Number),
        isStaffTold: true,
        hasStaffChannel: true,
      };

      await expect(ada("request", ask)).resolves.toMatchObject({ status: 200, data: requested });
      await expect(ada("status", { organizationId: ORGANIZATION_ID })).resolves.toMatchObject({
        data: requested,
      });

      await expect(stored()).resolves.toMatchObject([
        { requestedByUserId: ADA.id, reason: ask.reason },
      ]);
      expect(audited).toEqual([
        expect.objectContaining({
          userId: ADA.id,
          organizationId: ORGANIZATION_ID,
          action: "overseerAccess.request",
          args: ask,
        }),
      ]);
    });
  });

  describe("when a member who is not an admin asks or reads", () => {
    /** @scenario "Someone who is not an admin cannot ask or read the request" */
    it("refuses both, and stores and sends nothing", async () => {
      const { as, staffSlack, stored } = await served();
      const mo = as(MO);

      await expect(mo("request", ask)).resolves.toMatchObject({ isRefused: true });
      await expect(mo("status", { organizationId: ORGANIZATION_ID })).resolves.toMatchObject({
        isRefused: true,
      });

      await expect(stored()).resolves.toEqual([]);
      expect(staffSlack.posted).toEqual([]);
    });
  });
});
