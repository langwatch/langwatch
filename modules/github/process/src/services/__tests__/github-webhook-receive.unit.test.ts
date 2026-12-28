import { createHmac } from "node:crypto";

import type { AuthzApi } from "@langwatch/authz-contract";
/**
 * @vitest-environment node
 * The webhook door on the real GithubFeatureService: secret, then signature, then apply.
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { GithubModule } from "../../app/github.app.ts";
import { MemoryGithubApiAdapter } from "../../channels/memory/memory.github-api.channel.ts";
import { MemoryGithubRepositories } from "../../repositories/memory/memory.github.repositories.ts";
import { TestOrganizationService, createTestProjects } from "./fixtures/github-services.fixture.ts";

const rawBody = JSON.stringify({ zen: "Keep it logically awesome." });

function harness({ webhookSecret }: { webhookSecret: string }) {
  const github = GithubModule.composeApi({
    standing: createApiFixture<AuthzApi>({
      getStanding: async () => ({ person: true, organization: true }),
    }),
    repositories: MemoryGithubRepositories.create(),
    api: MemoryGithubApiAdapter.create(),
    config: {
      appSlug: "test-app",
      webhookSecret,
      signingKey: "test-signing-key",
    },
    organization: new TestOrganizationService().api,
    project: createTestProjects({ organizationId: "org-1" }),
  });
  const apply = vi.spyOn(github, "applyWebhookPayload");

  return { github, apply };
}

function sign({ body, secret }: { body: string; secret: string }): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

describe("GithubFeatureService.receiveWebhook", () => {
  describe("when the signature does not match the secret", () => {
    it("refuses with invalid_signature and applies nothing", async () => {
      const { github, apply } = harness({ webhookSecret: "real-secret" });

      const receipt = await github.receiveWebhook({
        rawBody,
        signature: sign({ body: rawBody, secret: "wrong-secret" }),
        eventType: "ping",
        deliveryId: "delivery-1",
      });

      expect(receipt).toEqual({ refused: "invalid_signature" });
      expect(apply).not.toHaveBeenCalled();
    });
  });

  describe("when no webhook secret is configured", () => {
    it("refuses with not_configured and applies nothing", async () => {
      const { github, apply } = harness({ webhookSecret: "" });

      const receipt = await github.receiveWebhook({
        rawBody,
        signature: sign({ body: rawBody, secret: "anything" }),
        eventType: "ping",
        deliveryId: "delivery-2",
      });

      expect(receipt).toEqual({ refused: "not_configured" });
      expect(apply).not.toHaveBeenCalled();
    });
  });

  describe("when the body is signed with the configured secret", () => {
    it("applies the payload once", async () => {
      const { github, apply } = harness({ webhookSecret: "real-secret" });

      const receipt = await github.receiveWebhook({
        rawBody,
        signature: sign({ body: rawBody, secret: "real-secret" }),
        eventType: "ping",
        deliveryId: "delivery-3",
      });

      expect(receipt).toEqual({ received: true });
      expect(apply).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledWith(
        expect.objectContaining({ eventType: "ping", deliveryId: "delivery-3" }),
      );
    });
  });

  describe("when the signed announcement is one this instance has nothing to do with", () => {
    /** @scenario "Every announcement is acknowledged, applied or not" */
    it("still acknowledges the delivery", async () => {
      const { github } = harness({ webhookSecret: "real-secret" });
      const body = JSON.stringify({
        action: "opened",
        installation: { id: 987654 },
        pull_request: { number: 1, head: { ref: "feat/x", repo: { full_name: "acme/other" } } },
        repository: { full_name: "acme/other" },
      });

      const receipt = await github.receiveWebhook({
        rawBody: body,
        signature: sign({ body, secret: "real-secret" }),
        eventType: "pull_request",
        deliveryId: "delivery-4",
      });

      expect(receipt).toEqual({ received: true });
    });
  });
});
