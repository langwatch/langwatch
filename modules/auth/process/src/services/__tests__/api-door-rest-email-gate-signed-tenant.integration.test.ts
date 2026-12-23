/**
 * @vitest-environment node
 * A deployment-secret caller on a spending route, judged by auth's real door on the organization of
 * the project its signed body names (ADR-220 decision 11, #10598).
 * @see packages/api/specs/email-confirmed-door.feature
 */
import { createErrorHandler } from "@langwatch/api";
import { anyAuthenticated } from "@langwatch/api/access";
import type { RestIdentity } from "@langwatch/api/hosting";
import { createRestRuntime, defineRestRouter } from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { answerOf, gatedDoor, REFUSED } from "./api-door-rest-email-gate.fixture.ts";

type CallsApi = { call(input: Record<string, never>): Promise<{ ok: boolean }> };

const CallsApi = moduleApi<CallsApi>()("gateway");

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

/** One spending route behind the deployment secret, reading the project its body names. */
async function signedTenantDoor() {
  const door = await gatedDoor();
  await door.person({ name: "ada", confirmed: true, organizationId: "org_confirmed" });
  await door.person({ name: "bo", confirmed: false, organizationId: "org_unconfirmed" });
  const ran: string[] = [];
  const routes = defineRestRouter(CallsApi)
    .withNamespace("calls")
    .withVersion("2026-12-14")
    .withCredential("internal_secret")
    .withAddressing("literal", { v1Twin: false })
    .post("/api/internal/calls", "call")
    .keepsRecords()
    .withoutAudit("a test stand-in")
    .spends()
    .withRawBody("text", { mediaType: "application/json" })
    .withAccess(anyAuthenticated({ reason: "a test stand-in for a deployment-secret family" }))
    .withSignedTenant((raw) => {
      const body = z.object({ project_id: z.string() }).safeParse(JSON.parse(raw));
      return body.success ? { tier: "project", id: body.data.project_id } : null;
    })
    .withOutput(z.object({ ok: z.boolean() }))
    .handle(async () => (ran.push("call"), { ok: true }))
    .build()
    .router();
  const server = createRestRuntime({
    identity: deploymentSecretDoor,
    doors: { internal_secret: deploymentSecretDoor },
    audit: { record: () => undefined },
    authorization: { forRequest: () => door.authz },
  }).mount(routes, { app: () => ({}), onError: createErrorHandler() });
  const callFor = (projectId: string) =>
    server.request("/api/internal/calls", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project_id: projectId }),
    });

  return { callFor, ran };
}

describe("given a spending route behind a deployment-secret door that reads its signed tenant", () => {
  describe("when the door's caller calls it for a project of each organization", () => {
    /** @scenario "A deployment-secret call is judged by the organization of the project its signed body names" */
    it("serves the confirmed organization's project and refuses the other before its handler", async () => {
      const { callFor, ran } = await signedTenantDoor();

      const answers = {
        confirmed: (await answerOf(await callFor("project_confirmed_org"))).status,
        unconfirmed: await answerOf(await callFor("project_unconfirmed_org")),
      };

      expect(answers).toEqual({ confirmed: 200, unconfirmed: REFUSED });
      expect(ran).toEqual(["call"]);
    });
  });
});
