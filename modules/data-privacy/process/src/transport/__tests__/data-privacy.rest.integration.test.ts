/**
 * `POST /api/v1/pii/redact` mounted on the real REST host, with the real redact service over a
 * stand-in for the model's route: the body it takes, the answer it writes and its error shapes.
 * @see modules/data-privacy/specs/pii-redact-api.feature
 * @vitest-environment node
 */
import type { RestIdentity } from "@langwatch/api/hosting";
import { RestHost } from "@langwatch/api/rest";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { modelAnswerTo } from "../../services/__tests__/pii-redact.fixture.ts";
import { PiiRedactService } from "../../services/pii-redact.service.ts";
import { PresidioRedactionService } from "../../services/presidio-redaction.service.ts";
import { dataPrivacyRest } from "../data-privacy.rest.ts";

const API_KEY = { type: "api_key" as const, id: "key-of-project-1" };

function host({
  refusal,
}: { refusal?: "not_enabled" | "not_accepted" | "not_licensed" | "not_subscribed" } = {}) {
  const billed: number[] = [];
  const model = PresidioRedactionService.create({
    presidio: { detect: async (input) => modelAnswerTo(input) },
    metrics: { analysisCalled: () => {}, analysisObserved: () => {}, analysisFinished: () => {} },
    timeoutMs: 1_000,
    method: "pii_redaction_model",
  });
  const service = PiiRedactService.create({
    model,
    routing: {
      redactApiRoutingOf: async () =>
        refusal
          ? { kind: refusal }
          : { kind: "model" as const, organizationId: "organization-1", priced: true },
    },
    spend: { record: async (call) => void billed.push(call.texts.length) },
    log: { info: () => {}, warn: () => {} },
  });
  const app = createApiFixture<DataPrivacyApi>({
    redactPii: (input) => service.redact(input),
  });
  const admit = () => ({ actor: API_KEY, scope: { tier: "project" as const, id: "project-1" } });
  const door: RestIdentity = { authenticate: admit, identify: admit };
  const rest = RestHost.create({
    identities: {
      project: door,
      organization: door,
      api_key: door,
      instance_admin: door,
      browser: door,
    },
    authz: restTestAuthorization().forRequest(),
    audit: { record: async () => {} },
  });
  rest.mount(dataPrivacyRest.router(), () => app);
  const post = async (body: unknown) => {
    const response = await rest.app.request("/api/v1/pii/redact", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk-lw-test" },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as Record<string, unknown> };
  };
  return { post, billed };
}

describe("POST /api/v1/pii/redact", () => {
  describe("given a project key and the model routed for its organization", () => {
    /** @scenario "The route answers through the REST door with a project key" */
    it("answers the redacted texts, the full mapping and the entities", async () => {
      const { post, billed } = host();

      const { status, json } = await post({
        texts: ["Alice and Dave wrote", "Mail dave@acme.com"],
        mapping: { "[NAME_1]": "Alice" },
      });

      expect(status).toBe(200);
      expect(json).toEqual({
        texts: ["[NAME_1] and [NAME_2] wrote", "Mail [EMAIL_1]"],
        mapping: { "[NAME_1]": "Alice", "[NAME_2]": "Dave", "[EMAIL_1]": "dave@acme.com" },
        mappingId: expect.stringMatching(/^pii_map_/),
        entities: [
          { placeholder: "[NAME_1]", type: "NAME", index: 0, start: 0, end: 5 },
          { placeholder: "[NAME_2]", type: "NAME", index: 0, start: 10, end: 14 },
          { placeholder: "[EMAIL_1]", type: "EMAIL", index: 1, start: 5, end: 18 },
        ],
      });
      expect(billed).toEqual([2]);
    });

    it("refuses a body with both texts and messages as invalid input, 422", async () => {
      const { post, billed } = host();

      const { status } = await post({ texts: ["a"], messages: [{ role: "user", content: "a" }] });

      expect(status).toBe(422);
      expect(billed).toEqual([]);
    });

    it("refuses a mapping key that is not a placeholder", async () => {
      const { post } = host();

      const { status } = await post({ texts: ["a"], mapping: { Alice: "Alice" } });

      expect(status).toBe(422);
    });
  });

  describe("given the model is not routed for the organization", () => {
    /** @scenario "A project without the model is refused, never sent to Presidio" */
    it("answers 403 pii_redaction_model_not_available with its reason", async () => {
      const { post, billed } = host({ refusal: "not_enabled" });

      const { status, json } = await post({ texts: ["Alice"] });

      expect(status).toBe(403);
      expect(JSON.stringify(json)).toContain("pii_redaction_model_not_available");
      expect(JSON.stringify(json)).toContain("not_enabled");
      expect(billed).toEqual([]);
    });
  });

  describe("given the organization is on the Free plan", () => {
    /** @scenario "An organization on the Free plan is asked to upgrade" */
    it("answers 402 pii_redaction_paid_plan_required", async () => {
      const { post, billed } = host({ refusal: "not_subscribed" });

      const { status, json } = await post({ texts: ["Alice"] });

      expect(status).toBe(402);
      expect(JSON.stringify(json)).toContain("pii_redaction_paid_plan_required");
      expect(billed).toEqual([]);
    });
  });
});
