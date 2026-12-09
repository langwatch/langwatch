/**
 * @vitest-environment node
 * ADR-228: the OTLP receiver's credential names the scenario run a run key was minted for.
 * Spec: modules/trace/specs/scenario-run-own-trace-content.feature
 */
import type { ResolvedApiKeyCredential } from "@langwatch/api-key-contract";
import { describe, expect, it } from "vitest";

import { MemoryTraceIngestSourceBillingRepository } from "../../../../repositories/memory/memory.trace-ingest-source-billing.repository.ts";
import { TraceIngestCredentialService } from "../trace-ingest-credential.service.ts";
import { TraceIngestSourceBillingService } from "../trace-ingest-source-billing.service.ts";

const PROJECT = { id: "project-1", teamId: "team-1", organizationId: "organization-1" };

function resolvedKey(run: { scenarioRunId?: string }): ResolvedApiKeyCredential {
  return {
    type: "apiKey",
    apiKeyId: "key_run",
    userId: null,
    organizationId: PROJECT.organizationId,
    ingestSourceType: null,
    ingestionTemplateId: null,
    ...run,
    project: { ...PROJECT, name: "Project", slug: "project", isPersonal: false },
  } as ResolvedApiKeyCredential;
}

function resolveFor(resolved: ResolvedApiKeyCredential) {
  const credentials = TraceIngestCredentialService.create({
    apiKeys: { findResolvedToken: async () => resolved, markUsed: () => undefined },
    authz: { hasApiKeyPermission: async () => true },
    sourceBilling: TraceIngestSourceBillingService.create({
      repository: MemoryTraceIngestSourceBillingRepository.create(),
    }),
  });
  return credentials.resolveForOtlp({
    authorization: "Bearer sk-lw-run",
    xAuthToken: null,
    xProjectId: null,
  });
}

describe("TraceIngestCredentialService.resolveForOtlp", () => {
  describe("given a scenario run's own key", () => {
    /** @scenario "A span a scenario run's own key sends carries that run's mark" */
    it("names the run the key was minted for", async () => {
      const credential = await resolveFor(resolvedKey({ scenarioRunId: "scenariorun_1" }));

      expect(credential.scenarioRunId).toBe("scenariorun_1");
    });
  });

  describe("given any other key", () => {
    it("names no run", async () => {
      const credential = await resolveFor(resolvedKey({}));

      expect(credential).not.toHaveProperty("scenarioRunId");
    });
  });
});
