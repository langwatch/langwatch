/**
 * `GET /api/gateway/v1/langwatch-models`, real declaration: a signed-in person's access token is
 * asked models:call at its project, then served the models a managed model key is served.
 * @vitest-environment node
 * @see specs/ai-gateway/langwatch-models-list.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  type IdempotentRunner,
  type RestPermissionReach,
} from "@langwatch/api/rest";
import { PermissionDeniedError } from "@langwatch/authorization";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { GatewayApi, GatewayVirtualKeyCaller } from "@langwatch/gateway-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { LangwatchModelsKeyService } from "../../services/langwatch-models-door-key.service.ts";
import {
  gatewayKeyCaller,
  gatewayPlatformRest,
  gatewayRestCredential,
  gatewayVirtualKeyCaller,
} from "../gateway-platform.rest.ts";

const PERSON = {
  kind: "cliAccessToken",
  userId: "user_acme",
  organizationId: "org_acme",
  projectId: "project_acme",
  teamId: "team_acme",
} as const satisfies GatewayVirtualKeyCaller;

/** The family's writes declare receipts; this read never reaches the runner. */
const passthroughIdempotency: IdempotentRunner = async ({ handler }) => {
  const response = await handler();
  return { isReplayed: false, status: response.status, response };
};

type DoorQuestion = Readonly<{ permission: string; reach: RestPermissionReach["at"] | undefined }>;

function mount({
  holds,
  releasedFor = ["org_acme"],
}: {
  holds: boolean;
  releasedFor?: readonly string[];
}) {
  const asked: DoorQuestion[] = [];
  const listedFor: string[] = [];
  const models = LangwatchModelsKeyService.create({
    apiKeys: createApiFixture({}),
    authz: createApiFixture({}),
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (_flag, target) =>
        target.kind === "organization" && releasedFor.includes(target.organizationId),
    }),
    managedKeys: { ensureForProjectInternal: () => Promise.reject(new Error("no key is minted")) },
  });
  const app = createApiFixture<GatewayApi>({
    getVirtualKeyCaller: async ({ caller }) => ({
      organizationId: caller.kind === "project" ? "org_of_project" : caller.organizationId,
      projectId: null,
      actor: null as never,
      actorUserId: "user_acme",
      requestedBy: { apiKeyId: null, userId: "user_acme" },
    }),
    listLangwatchModels: async (input) => {
      listedFor.push(input.organizationId);
      return models.listOffered(input);
    },
  });
  const caller = () => ({
    actor: { type: "user" as const, id: PERSON.userId },
    scope: { tier: "organization" as const, id: PERSON.organizationId },
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: { authenticate: caller, identify: caller },
    idempotency: passthroughIdempotency,
    doors: {
      api_key: {
        authenticate: ({
          permission,
          reach,
        }: {
          permission: string;
          reach?: DoorQuestion["reach"];
        }) => {
          asked.push({ permission, reach });
          if (holds) return caller();
          throw new PermissionDeniedError({
            permission,
            scope: { type: "project", id: PERSON.projectId },
            denialReason: "no-grant",
          });
        },
        identify: caller,
      },
    },
  });
  const hono = runtime.mount(gatewayPlatformRest.router(), {
    app: () => app,
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(gatewayVirtualKeyCaller, () => PERSON),
      bindMiddlewareContext(gatewayKeyCaller, () => {
        throw new Error("this route reads the virtual key caller");
      }),
      bindMiddlewareContext(gatewayRestCredential, () => {
        throw new Error("this route reads the virtual key caller");
      }),
    ],
  });
  const list = async () => {
    const response = await hono.request("/api/gateway/v1/langwatch-models", {
      headers: { "X-Auth-Token": "lw_at_acme" },
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { list, asked, listedFor };
}

describe("the LangWatch models list", () => {
  describe("given a person whose project role holds models:call", () => {
    /** @scenario "A signed-in person who may call models lists the LangWatch models and their prices" */
    it("lists each model offered on the gateway with its price, for the person's organization", async () => {
      const world = mount({ holds: true });

      const { status, body } = await world.list();

      expect([status, body.object]).toEqual([200, "list"]);
      const data = body.data as Record<string, unknown>[];
      expect(data.map(({ id }) => id)).toContain("langwatch/instant-preview");
      for (const model of data) {
        expect(Object.keys(model).toSorted()).toEqual([
          "created",
          "id",
          "object",
          "owned_by",
          "pricing",
        ]);
        expect(model).toMatchObject({ object: "model", created: 0, owned_by: "langwatch" });
      }
      expect(world.listedFor).toEqual(["org_acme"]);
    });

    /** @scenario "The LangWatch models list asks models:call at the caller's project" */
    it("asks models:call at the caller's own reach, never the organization", async () => {
      const world = mount({ holds: true });

      await world.list();

      expect(world.asked).toEqual([{ permission: "models:call", reach: undefined }]);
    });
  });

  describe("given a person without models:call in the project", () => {
    /** @scenario "A person without models:call is refused the LangWatch models list" */
    it("refuses 403 permission_denied and lists nothing", async () => {
      const world = mount({ holds: false });

      const { status, body } = await world.list();

      expect([status, body.code]).toEqual([403, "permission_denied"]);
      expect(world.listedFor).toEqual([]);
    });
  });

  describe("given an organization with LangWatch models off", () => {
    /** @scenario "The LangWatch models list is empty while LangWatch models are off" */
    it("answers an empty list", async () => {
      const world = mount({ holds: true, releasedFor: ["org_other"] });

      const { status, body } = await world.list();

      expect([status, body.object, body.data]).toEqual([200, "list", []]);
    });
  });
});
