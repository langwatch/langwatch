/**
 * @vitest-environment node
 * Which organization's bound hostnames a credential probe carries (ADR-203): the caller's own, read
 * from the project or organization the probe names, and never another organization's.
 * @see specs/security/org-private-model-endpoints.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it } from "vitest";

import { RecordingCredentialProbe } from "../../transport/__tests__/model-provider.harness.ts";
import type { ModelProviderModule } from "../model-provider.app.ts";
import { createModelProviderTestApp } from "./model-provider.fixture.ts";

const ACME = "org-acme";
const RIVAL = "org-rival";
const ORGANIZATION_OF_PROJECT: Readonly<Record<string, string>> = {
  "project-acme": ACME,
  "project-rival": RIVAL,
};
const BY = { id: "user-1" };
const ACME_BINDING = { hostname: "llm.internal.acme.test", addresses: ["10.20.1.21"], port: 443 };

describe("credential probes and private endpoint bindings", () => {
  let app: ModelProviderModule;
  let probe: RecordingCredentialProbe;

  beforeEach(async () => {
    probe = RecordingCredentialProbe.create({ outcome: "verified", valid: true });
    app = createModelProviderTestApp({
      infrastructure: { credentialProbe: probe },
      dependencies: {
        projects: createApiFixture<ProjectApi>({
          findOrganizationId: async (projectId: string) => ORGANIZATION_OF_PROJECT[projectId],
        }),
        permissions: createApiFixture<AuthzApi>({
          getDecision: async () => ({ permitted: true, organizationRole: null }),
          passesOwnerOnlyRule: async () => true,
          getStanding: async () => ({ person: true, organization: true }),
        }),
      },
    });
    const endpoint = await app.registerPrivateEndpoint(
      {
        organizationId: ACME,
        name: "Inference",
        region: "eu-west-1",
        addresses: ["10.20.1.21"],
        port: 443,
      },
      BY,
    );
    await app.bindPrivateEndpointHostname(
      { organizationId: ACME, endpointId: endpoint.id, hostname: ACME_BINDING.hostname },
      BY,
    );
  });

  const keys = { provider: "openai", customKeys: { OPENAI_API_KEY: "sk-test" } };

  describe("given one organization bound a hostname", () => {
    it("probes a key named by that organization's project with its bindings", async () => {
      await app.validateApiKey({ ...keys, projectId: "project-acme" }, BY);

      expect(probe.probedBindings).toEqual([[ACME_BINDING]]);
    });

    it("probes a key named by that organization with its bindings", async () => {
      await app.validateApiKey({ ...keys, organizationId: ACME }, BY);

      expect(probe.probedBindings).toEqual([[ACME_BINDING]]);
    });

    /** @scenario "Test Connection carries only the caller's organization's bindings" */
    it("probes another organization's key, by project or by organization, with none", async () => {
      await app.validateApiKey({ ...keys, projectId: "project-rival" }, BY);
      await app.validateApiKey({ ...keys, organizationId: RIVAL }, BY);

      expect(probe.probedBindings).toEqual([[], []]);
    });

    /** @scenario "Test Connection carries only the caller's organization's bindings" */
    it("probes a stored key with the bindings of the project's own organization only", async () => {
      await app.validateStoredKey({ projectId: "project-acme", provider: "openai" }, BY);
      await app.validateStoredKey({ projectId: "project-rival", provider: "openai" }, BY);

      expect(probe.probedBindings).toEqual([[ACME_BINDING], []]);
    });
  });
});
