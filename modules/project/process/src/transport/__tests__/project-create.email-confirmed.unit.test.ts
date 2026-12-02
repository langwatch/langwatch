/**
 * @vitest-environment node
 * @see packages/api/specs/email-confirmed-door.feature
 * `project.create` over a real tRPC host spends (ADR-210): the door asks whether the caller's
 * address is confirmed, so an unconfirmed owner creates nothing beyond onboarding's first project.
 */
import type { Authorize } from "@langwatch/api/access";
import { SessionReader } from "@langwatch/api/hosting";
import { composeTrpcRouters, TrpcHost } from "@langwatch/api/trpc";
import { HandledError } from "@langwatch/handled-error";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { describe, expect, it, vi } from "vitest";

import { type ProjectBrowserApi, projectTrpcTransport } from "../project.trpc.ts";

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
  const projects = vi.fn<ProjectBrowserApi["projects"]>();
  const trpc = TrpcHost.create({
    sessions: SessionReader.create({ verify: async () => ({ userId: "user_ana" }) }),
    authz: createApiFixture<Authorize>({
      checkScopeLineage: async () => ({ kind: "consistent" }),
      assertEmailConfirmed,
    }),
    entitlements: { holds: async () => true },
  });
  trpc.mount(composeTrpcRouters("project", [projectTrpcTransport]), () =>
    createApiFixture<ProjectBrowserApi>({ projects }),
  );

  const create = async (input: unknown) => {
    const request = new Request(`http://api.test${TrpcHost.path}/project.create`, {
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

  return { create, assertEmailConfirmed, projects };
}

describe("project.create", () => {
  describe("given a person whose address is unconfirmed and who belongs to an organization", () => {
    /** @scenario "Creating another project is refused to an unconfirmed owner" */
    it("refuses with email_confirmation_required and creates no project", async () => {
      const { create, assertEmailConfirmed, projects } = served();

      const refusal = await create({
        organizationId: "organization_1",
        teamId: "team_1",
        name: "Another",
        language: "python",
        framework: "other",
      });

      expect(refusal).toEqual({ code: "email_confirmation_required", httpStatus: 403 });
      expect(assertEmailConfirmed).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user_ana" }),
      );
      expect(projects).not.toHaveBeenCalled();
    });
  });
});
