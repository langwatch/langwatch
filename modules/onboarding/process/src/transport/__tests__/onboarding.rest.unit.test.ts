/**
 * @vitest-environment node
 * @see specs/features/onboarding/guided-onboarding-variant.feature
 */
import {
  bindMiddlewareContext,
  createRestRuntime,
  canonicalErrorResponse,
} from "@langwatch/api/rest";
import { PermissionDeniedError, type AuthzPermission } from "@langwatch/authorization";
import {
  GuidedOnboardingPathUnknownError,
  type OnboardingApi,
} from "@langwatch/onboarding-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it, vi } from "vitest";

import { GuidedOnboardingService } from "../../services/guided-onboarding.service.ts";
import { onboardingRest, onboardingRestCredential } from "../onboarding.rest.ts";

const PROJECT = "project-1";
const ORGANIZATION = "organization-1";

type Credential = { organizationId: string; userId: string | null };

function mount(
  options: {
    credential?: Credential;
    onboarding?: Partial<OnboardingApi>;
    permits?: (permission: string) => boolean;
  } = {},
) {
  const credential =
    options.credential === undefined
      ? { organizationId: ORGANIZATION, userId: "user-1" }
      : options.credential;
  const app = createApiFixture<OnboardingApi>(options.onboarding ?? {});
  const hono = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      /* The project door asks the route's permission of the credential, as the real one does. */
      authenticate: ({ permission }: { permission: string }) => {
        if (options.permits && !options.permits(permission)) {
          throw new PermissionDeniedError({
            permission: permission as AuthzPermission,
            scope: { type: "project", id: PROJECT },
            denialReason: "no-grant",
          });
        }
        return {
          actor: credential.userId ? { type: "user", id: credential.userId } : null,
          scope: { tier: "project", id: PROJECT },
        };
      },
    },
  } as never).mount(onboardingRest.router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [bindMiddlewareContext(onboardingRestCredential, () => credential)],
  });

  const send = (method: string, path: string) =>
    hono.fetch(new Request(`http://api.test${path}`, { method }));

  return { send };
}

describe("given a project API key bound to a user", () => {
  describe("when it reads the guided onboarding state", () => {
    /** @scenario "A bound key reads the organization's guided onboarding state" */
    it("calls the application with the resolved organization and user", async () => {
      const getGuidedState = vi.fn(async () => ({ paths: [], donePaths: [], variant: null }));
      const { send } = mount({ onboarding: { getGuidedState: getGuidedState as never } });

      const response = await send("GET", "/api/onboarding/guided");

      expect(response.status).toBe(200);
      expect(getGuidedState).toHaveBeenCalledWith({
        organizationId: ORGANIZATION,
        userId: "user-1",
      });
    });
  });
});

describe("given a project whose organization recorded llmops and gateway", () => {
  describe("when the guided state is read with that project's credential", () => {
    /** @scenario "the REST route reads the guided state of the project's organization" */
    it("answers the state with both paths", async () => {
      const getGuidedState = vi.fn(async () => ({
        paths: ["llmops", "gateway"],
        currentPath: "llmops",
        donePaths: [],
        variant: null,
      }));
      const { send } = mount({ onboarding: { getGuidedState: getGuidedState as never } });

      const response = await send("GET", "/api/onboarding/guided");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        paths: ["llmops", "gateway"],
        currentPath: "llmops",
        donePaths: [],
      });
    });
  });

  describe("when the llmops path is completed with that project's credential", () => {
    /** @scenario "the REST route completes a path for the project's organization" */
    it("completes it on the project's organization and answers llmops among the done paths", async () => {
      const completePath = vi.fn(async () => ({
        paths: ["llmops", "gateway"],
        donePaths: ["llmops"],
      }));
      const { send } = mount({ onboarding: { completePath: completePath as never } });

      const response = await send("POST", "/api/onboarding/guided/paths/llmops/complete");

      expect(response.status).toBe(200);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ donePaths: ["llmops"] });
      expect(body).not.toHaveProperty("currentPath");
      expect(completePath).toHaveBeenCalledWith({
        organizationId: ORGANIZATION,
        userId: "user-1",
        path: "llmops",
      });
    });

    it("refuses a path the product does not know with the named code", async () => {
      const completePath = vi.fn(async ({ path }: { path: string }) => {
        throw new GuidedOnboardingPathUnknownError(path);
      });
      const { send } = mount({ onboarding: { completePath: completePath as never } });

      const response = await send("POST", "/api/onboarding/guided/paths/billing/complete");

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "guided_onboarding_path_unknown",
      });
    });

    /** @scenario "the models path is unknown while it is not offered" */
    it("refuses the models path the same way while it is not offered", async () => {
      const guided = GuidedOnboardingService.create({
        organizations: createApiFixture<OrganizationApi>({}),
        announce: async () => {},
        isModelsPathOffered: async () => false,
      });
      const { send } = mount({
        onboarding: {
          completePath: ({ organizationId, userId, path }) =>
            guided.completePath({ organizationId, userId: userId ?? undefined }, { path }),
        },
      });

      const response = await send("POST", "/api/onboarding/guided/paths/models/complete");

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        code: "guided_onboarding_path_unknown",
      });
    });
  });
});

describe("given Langy's governance opener was answered", () => {
  describe("when the start is recorded with the project's credential", () => {
    /** @scenario "the REST route records Langy's start for the project's organization" */
    it("records the start on the project's organization and refuses an unknown start", async () => {
      const recordLangyStart = vi.fn(async () => ({
        paths: ["governance"],
        donePaths: [],
        langyStart: "call",
      }));
      const { send } = mount({ onboarding: { recordLangyStart: recordLangyStart as never } });

      const response = await send("POST", "/api/onboarding/guided/start/call");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ langyStart: "call" });
      expect(recordLangyStart).toHaveBeenCalledWith({
        organizationId: ORGANIZATION,
        userId: "user-1",
        start: "call",
      });

      const refused = await send("POST", "/api/onboarding/guided/start/meeting");

      expect(refused.status).toBe(422);
      await expect(refused.json()).resolves.toMatchObject({ code: "validation_error" });
      expect(recordLangyStart).toHaveBeenCalledTimes(1);
    });
  });
});

describe("given a key that holds only the project's read permissions", () => {
  const readOnly = (permission: string) => permission.endsWith(":view");

  /** @scenario "completing a path asks a write permission, so a read-only key cannot" */
  it("reads the guided state but is refused 403 completing a path, writing nothing", async () => {
    const getGuidedState = vi.fn(async () => ({ paths: [], donePaths: [], variant: null }));
    const completePath = vi.fn();
    const { send } = mount({
      permits: readOnly,
      onboarding: {
        getGuidedState: getGuidedState as never,
        completePath: completePath as never,
      },
    });

    expect((await send("GET", "/api/onboarding/guided")).status).toBe(200);
    const refused = await send("POST", "/api/onboarding/guided/paths/llmops/complete");

    expect(refused.status).toBe(403);
    expect(completePath).not.toHaveBeenCalled();
  });
});

describe("given a project API key that names no user", () => {
  describe("when it reads the guided onboarding state", () => {
    it("reads the key's organization with no user, as main does", async () => {
      const getGuidedState = vi.fn(async () => ({ paths: [], donePaths: [], variant: null }));
      const { send } = mount({
        credential: { organizationId: ORGANIZATION, userId: null },
        onboarding: { getGuidedState: getGuidedState as never },
      });

      const response = await send("GET", "/api/onboarding/guided");

      expect(response.status).toBe(200);
      expect(getGuidedState).toHaveBeenCalledWith({ organizationId: ORGANIZATION, userId: null });
    });
  });

  describe("when it completes a guided onboarding path", () => {
    it("completes it on the key's organization with no user", async () => {
      const completePath = vi.fn(async () => ({ paths: ["llmops"], donePaths: ["llmops"] }));
      const { send } = mount({
        credential: { organizationId: ORGANIZATION, userId: null },
        onboarding: { completePath: completePath as never },
      });

      const response = await send("POST", "/api/onboarding/guided/paths/llmops/complete");

      expect(response.status).toBe(200);
      expect(completePath).toHaveBeenCalledWith({
        organizationId: ORGANIZATION,
        userId: null,
        path: "llmops",
      });
    });
  });

  describe("given the published API document", () => {
    it("leaves every guided route out, because only Langy's CLI calls them", () => {
      const hidden = onboardingRest.router().routes.map((route) => route.docs?.hide);

      expect(hidden).toEqual([true, true, true]);
    });
  });
});
