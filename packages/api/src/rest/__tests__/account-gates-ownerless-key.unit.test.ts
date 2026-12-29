/** @vitest-environment node */
/**
 * A key with no person behind it is judged by the organization it acts in, resolved once and
 * handed to both account gates: the address check, then the sign-up review (ADR-220 decision 10).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { moduleApi } from "@langwatch/module";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { authorizeDefaults } from "../../__tests__/api-double.ts";
import type { Authorize } from "../../access/access.ts";
import { createErrorHandler } from "../../errors.ts";
import { defineRestRouter } from "../declaration.ts";
import { createRestRuntime } from "../runtime.ts";

type ThingsApi = { run(input: { projectId: string }): Promise<{ ok: boolean }> };

const ThingsApi = moduleApi<ThingsApi>()("workflow");

function mounted({ ownerlessKeyId }: { ownerlessKeyId?: string } = {}) {
  const asked: string[] = [];
  const organizationOf = vi.fn<Authorize["organizationOf"]>(async () => "org_acme");
  const assertEmailConfirmed = vi.fn<Authorize["assertEmailConfirmed"]>(async () => {
    asked.push("address");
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
    projectKindOf: async () => "application",
    assertEmailConfirmed,
    assertReviewSettled,
  };
  const routes = defineRestRouter(ThingsApi)
    .withNamespace("things")
    .withVersion("2026-12-07")
    .withCredential("project")
    .withAddressing("literal", { v1Twin: false })
    .post("/api/things/:projectId/run", "run")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .spends()
    .withParams(z.object({ projectId: z.string() }))
    .withPermission("workflows:manage", { at: "route", param: "projectId" })
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(async () => ({ ok: true }))
    .build()
    .router();
  const server = createRestRuntime({
    identity: {
      authenticate: () => ({
        actor: null,
        scope: { tier: "project", id: "project_1" },
        ...(ownerlessKeyId ? { ownerlessKeyId } : {}),
      }),
      identify: () => ({ actor: null, scope: null }),
      authorize: () => ({ permitted: true, organizationRole: "MEMBER" }),
    },
    authorization: { forRequest: () => authorize },
  }).mount(routes, { app: () => ({}), credential: "project", onError: createErrorHandler() });

  const post = (path: string) =>
    server.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

  return { post, asked, organizationOf, assertEmailConfirmed, assertReviewSettled };
}

describe("given a project key with no person behind it", () => {
  describe("when it calls a route that spends", () => {
    /** @scenario "An ownerless key is judged by one organization for both gates" */
    it("hands the project's organization to the address check and then to the review", async () => {
      const { post, asked, organizationOf, assertEmailConfirmed, assertReviewSettled } = mounted();

      expect((await post("/api/things/project_1/run")).status).toBe(200);

      expect(organizationOf).toHaveBeenCalledWith({ tier: "project", id: "project_1" });
      expect(assertEmailConfirmed).toHaveBeenCalledExactlyOnceWith({
        userId: null,
        projectId: "project_1",
        organizationId: "org_acme",
      });
      expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({ organizationId: "org_acme" });
      expect(asked).toEqual(["address", "review"]);
    });

    /** @scenario "An ownerless key is judged by one organization for both gates" */
    it("hands the review the key's own id where the door resolved one", async () => {
      const { post, assertReviewSettled } = mounted({ ownerlessKeyId: "key_1" });

      expect((await post("/api/things/project_1/run")).status).toBe(200);

      expect(assertReviewSettled).toHaveBeenCalledExactlyOnceWith({
        organizationId: "org_acme",
        apiKeyId: "key_1",
      });
    });
  });
});
