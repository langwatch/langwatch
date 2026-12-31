/** @vitest-environment node */
/**
 * A deployment-secret caller names no person, so a gated route behind it may read the tenant its
 * verified body names, and the account gates judge that tenant (ADR-220 decision 11, #10598).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { moduleApi } from "@langwatch/module";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { authorizeDefaults } from "../../__tests__/api-double.ts";
import { anyAuthenticated, type Authorize } from "../../access/access.ts";
import { createErrorHandler } from "../../errors.ts";
import type { RestIdentity } from "../../hosting/api-door.ts";
import {
  defineRestRouter,
  type RestSignedKeyPeople,
  type RestSignedTenant,
} from "../declaration.ts";
import { createRestRuntime } from "../runtime.ts";

type CallsApi = { call(input: { raw: string }): Promise<{ ok: boolean }> };

const CallsApi = moduleApi<CallsApi>()("gateway");

const GATE = "a test stand-in for a family verified by its own deployment secret";

class EmailConfirmationRequired extends HandledError {
  constructor() {
    super("email_confirmation_required", "confirm your email address first", { httpStatus: 403 });
  }
}

/** The project the signed body names, else nothing. */
const projectInBody: RestSignedTenant = (raw) => {
  const parsed = z.object({ project_id: z.string().min(1) }).safeParse(JSON.parse(raw));
  return parsed.success ? { tier: "project", id: parsed.data.project_id } : null;
};

const deploymentSecretDoor: RestIdentity = {
  authenticate: () => {
    throw new Error("the deployment secret admitted the call before any route ran");
  },
  identify: () => ({
    actor: null,
    scope: null,
    internal: { type: "internalSecret" as const, secretName: "deployment-secret" },
  }),
};

function mounted({
  reads,
  people,
}: {
  reads: RestSignedTenant | null;
  people?: RestSignedKeyPeople<CallsApi>;
}) {
  const asked: string[] = [];
  const organizationOf = vi.fn<Authorize["organizationOf"]>(async (scope) =>
    scope.id === "project_confirmed" ? "org_confirmed" : "org_other",
  );
  const assertEmailConfirmed = vi.fn<Authorize["assertEmailConfirmed"]>(async (subject) => {
    asked.push("address");
    if (subject.organizationId !== "org_confirmed") throw new EmailConfirmationRequired();
  });
  const assertReviewSettled = vi.fn<Authorize["assertReviewSettled"]>(async () => {
    asked.push("review");
  });
  const authorize: Authorize = {
    ...authorizeDefaults,
    getDecision: async () => ({ permitted: true, organizationRole: "MEMBER" }),
    getProjectAnyDecision: async () => ({ permitted: true, organizationRole: "MEMBER" }),
    checkScopeLineage: async () => ({ kind: "consistent" }),
    organizationOf,
    assertEmailConfirmed,
    assertReviewSettled,
  };
  const route = defineRestRouter(CallsApi)
    .withNamespace("calls")
    .withVersion("2026-12-14")
    .withCredential("internal_secret")
    .withAddressing("literal", { v1Twin: false })
    .post("/api/internal/calls", "call")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .spends()
    .withRawBody("text", { mediaType: "application/json" })
    .withAccess(anyAuthenticated({ reason: GATE }));
  const tenant = reads ? route.withSignedTenant(reads) : route;
  const routes = (people ? tenant.withSignedKeyPeople(people) : tenant)
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(async () => ({ ok: true }))
    .build()
    .router();
  const server = createRestRuntime({
    identity: deploymentSecretDoor,
    doors: { internal_secret: deploymentSecretDoor },
    audit: { record: () => undefined },
    authorization: { forRequest: () => authorize },
  }).mount(routes, { app: () => ({}), onError: createErrorHandler() });

  const post = (body: unknown) =>
    server.request("/api/internal/calls", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  return { post, asked, organizationOf, assertEmailConfirmed, assertReviewSettled };
}

describe("given a gated route behind a deployment-secret door that reads its signed tenant", () => {
  describe("when the door's caller calls it for a project", () => {
    /** @scenario "The signed tenant's organization is handed to both account gates" */
    it("asks the address and then the review about that project's organization", async () => {
      const { post, asked, organizationOf, assertEmailConfirmed, assertReviewSettled } = mounted({
        reads: projectInBody,
      });

      expect((await post({ project_id: "project_confirmed" })).status).toBe(200);

      expect(organizationOf).toHaveBeenCalledWith({ tier: "project", id: "project_confirmed" });
      expect(assertEmailConfirmed).toHaveBeenCalledExactlyOnceWith({
        userId: null,
        projectId: "project_confirmed",
        organizationId: "org_confirmed",
      });
      expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({
        organizationId: "org_confirmed",
      });
      expect(asked).toEqual(["address", "review"]);
    });
  });

  describe("when the route also reads the people behind the key that body names", () => {
    /** @scenario "The people behind a signed key are handed to the review, read only when it asks" */
    it("hands the review a read of those people and does not run it itself", async () => {
      const people = vi.fn<RestSignedKeyPeople<CallsApi>>(async () => ["user_maker"]);
      const { post, assertReviewSettled } = mounted({ reads: projectInBody, people });
      const body = { project_id: "project_confirmed", virtual_key_id: "vk_1" };

      expect((await post(body)).status).toBe(200);

      expect(people).not.toHaveBeenCalled();
      const [asked] = assertReviewSettled.mock.calls[0] ?? [];
      if (!asked || !("organizationId" in asked))
        throw new Error("no organization was asked about");
      await expect(asked.keyPeople?.()).resolves.toEqual(["user_maker"]);
      expect(people).toHaveBeenCalledExactlyOnceWith({
        app: expect.anything(),
        signedBody: JSON.stringify(body),
      });
    });
  });
});

describe("given a gated route behind a deployment-secret door", () => {
  const NOBODY = { userId: null, projectId: null, organizationId: null };

  describe("when the signed body names no tenant", () => {
    /** @scenario "A deployment-secret call naming no tenant is still refused" */
    it("asks about nobody and is refused, as is a route that reads no tenant", async () => {
      const reading = mounted({ reads: projectInBody });
      const notReading = mounted({ reads: null });

      const answers = {
        namesNone: (await reading.post({ organization: "org_confirmed" })).status,
        readsNone: (await notReading.post({ project_id: "project_confirmed" })).status,
      };

      expect(answers).toEqual({ namesNone: 403, readsNone: 403 });
      expect(reading.assertEmailConfirmed).toHaveBeenCalledExactlyOnceWith(NOBODY);
      expect(notReading.assertEmailConfirmed).toHaveBeenCalledExactlyOnceWith(NOBODY);
    });
  });
});

describe("given a route that may not read its tenant from the signed body", () => {
  const routeOn = (credential: "internal_secret" | "project") =>
    defineRestRouter(CallsApi)
      .withNamespace("calls")
      .withVersion("2026-12-14")
      .withCredential(credential)
      .withAddressing("literal", { v1Twin: false })
      .post("/api/internal/calls", "call")
      .keepsRecords()
      .withoutAudit("a test stand-in")
      .spends();
  const withRawBody = (credential: "internal_secret" | "project") => () =>
    routeOn(credential)
      .withRawBody("text", { mediaType: "application/json" })
      .withAccess(anyAuthenticated({ reason: GATE }))
      .withSignedTenant(projectInBody)
      .withOutput(z.object({ ok: z.boolean() }))
      .handle(async () => ({ ok: true }));
  const withoutRawBody = () =>
    routeOn("internal_secret")
      .withAccess(anyAuthenticated({ reason: GATE }))
      .withSignedTenant(projectInBody)
      .withOutput(z.object({ ok: z.boolean() }))
      .handle(async () => ({ ok: true }));

  describe("when it reads the people behind a signed key without a signed tenant", () => {
    /** @scenario "The people behind a signed key are handed to the review, read only when it asks" */
    it("is refused at build", () => {
      expect(() => mounted({ reads: null, people: async () => [] })).toThrow(/no signed tenant/);
    });
  });

  describe("when it declares a signed tenant", () => {
    /** @scenario "Only a deployment-secret route may read its tenant from the signed body" */
    it("is refused at build on another credential or without a raw text body", () => {
      expect(withRawBody("project")).toThrow(/deployment secret/);
      expect(withoutRawBody).toThrow(/raw text body/);
      expect(withRawBody("internal_secret")).not.toThrow();
    });
  });
});
