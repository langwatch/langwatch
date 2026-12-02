/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * `organization.createAndAssign` over a real tRPC host spends (ADR-210): a new organization is a
 * new tenant, so the door refuses it to an unconfirmed person. Onboarding founds the first one.
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import { bindTrpcMiddlewareContext, composeTrpcRouters, TrpcHost } from "@langwatch/api/trpc";
import { HandledError } from "@langwatch/handled-error";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it, vi } from "vitest";

import {
  organizationSessionPersonContext,
  organizationTrpcTransport,
} from "../organization.trpc.ts";

/** Auth's refusal as the door passes it on; this package does not import auth's contract. */
class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "confirm your email address first", { httpStatus: 403 });
  }
}

function served() {
  const assertEmailConfirmed = vi.fn<Authorize["assertEmailConfirmed"]>(async () => {
    throw new EmailConfirmationRequired();
  });
  const createAndAssign = vi.fn<OrganizationApi["createAndAssign"]>();
  const trpc = TrpcHost.create({
    sessions: SessionReader.create({
      verify: async () => ({ userId: "user_ana", name: "Ana", email: "ana@acme.test" }),
    }),
    authz: createApiFixture<Authorize>({
      checkScopeLineage: async () => ({ kind: "consistent" }),
      assertEmailConfirmed,
    }),
    entitlements: { holds: async () => true },
    middlewareContext: [
      bindTrpcMiddlewareContext(organizationSessionPersonContext, () => ({
        name: "Ana",
        email: "ana@acme.test",
        image: null,
      })),
    ],
  });
  trpc.mount(composeTrpcRouters("organization", [organizationTrpcTransport]), () =>
    createApiFixture<OrganizationApi>({ createAndAssign }),
  );

  const createOrganization = async (input: unknown) => {
    const request = new Request(`http://api.test${TrpcHost.path}/organization.createAndAssign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const response = await fetchRequestHandler({
      endpoint: TrpcHost.path,
      req: request,
      router: trpc.router,
      createContext: () => trpc.context({ request }),
    });
    const error = (
      (await response.json()) as { error?: { message?: string; data?: { httpStatus?: number } } }
    ).error;

    return { code: error?.message ?? null, httpStatus: error?.data?.httpStatus ?? null };
  };

  return { createOrganization, assertEmailConfirmed, createAndAssign };
}

describe("organization.createAndAssign", () => {
  describe("given a signed-in person whose address is unconfirmed", () => {
    /** @scenario "Organization create, project create and the image proxy refuse an unconfirmed person at their real declarations" */
    it("refuses with email_confirmation_required and creates no organization", async () => {
      const { createOrganization, assertEmailConfirmed, createAndAssign } = served();

      const refusal = await createOrganization({ orgName: "Second" });

      expect(refusal).toEqual({ code: "email_confirmation_required", httpStatus: 403 });
      expect(assertEmailConfirmed).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user_ana" }),
      );
      expect(createAndAssign).not.toHaveBeenCalled();
    });
  });
});
