import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  PII_REDACTION_SPEND_AGGREGATE_TYPE,
  PII_REDACTION_SPEND_PIPELINE_NAME,
} from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { BillingApi } from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { DataPrivacyModule } from "../../app/data-privacy.app.ts";
import { dataPrivacyProcessModule } from "../../data-privacy.module.ts";
import { dataPrivacyTestGraph, dataPrivacyTestSecrets } from "./data-privacy.fixture.ts";

const PROJECT_ID = dataPrivacyTestGraph.projectId;
const ORGANIZATION_ID = dataPrivacyTestGraph.organizationId;

function process(role: "api" | "worker", googleCredentials?: string) {
  return createApp({ role, secrets: dataPrivacyTestSecrets({ googleCredentials }) })
    .withModules([dataPrivacyProcessModule])
    .withStores(memoryStores())
    .withConfig({
      "data-privacy": {
        googleDlpDisabled: undefined,
        enforcement: undefined,
        nodeEnvironment: undefined,
        isSaas: true,
        langevalsEndpoint: undefined,
        enablePresidio: undefined,
        piiRedactionModelEndpoint: undefined,
        modelDataResidency: "any" as const,
      },
    })
    .provide({
      authz: createApiFixture<AuthzApi>(),
      "feature-flag": createApiFixture<FeatureFlagApi>(),
      entitlement: createApiFixture<EntitlementApi>(),
      "api-key": createApiFixture<ApiKeyApi>(),
      organization: createApiFixture<OrganizationApi>(),
      billing: createApiFixture<BillingApi>(),
    });
}

describe("data privacy app installation", () => {
  it("installs a working app in the api role, which refuses a project with no row", async () => {
    const runtime = await process("api").boot();

    try {
      const app = runtime.service(DataPrivacyApi);

      expect(runtime.module(dataPrivacyProcessModule).provided).toBe(app);
      await expect(app.getResolvedForProject({ projectId: PROJECT_ID })).rejects.toMatchObject({
        code: "project_not_found",
      });
      await expect(app.listOrganizationRules({ organizationId: ORGANIZATION_ID })).resolves.toEqual(
        [],
      );
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "Data privacy keeps no project peer and no project-scope fold" */
  it("names no project peer and, in the worker role, hosts no project-scope pipeline", async () => {
    const runtime = await process("worker").boot();

    try {
      const app = runtime.service(DataPrivacyApi);

      expect(Object.keys(DataPrivacyModule.dependencies)).not.toContain("projects");
      // Its pipelines are the PII redaction spend's, keyed by organization (ADR-201), and the
      // global fold of billing's usage-billed fact (ADR 002).
      expect(dataPrivacyProcessModule.eventing?.pipeline).toBe(
        `${PII_REDACTION_SPEND_PIPELINE_NAME}, data_privacy_facts`,
      );
      expect(PII_REDACTION_SPEND_AGGREGATE_TYPE).not.toContain("project");
      await expect(app.getResolvedForProject({ projectId: PROJECT_ID })).rejects.toMatchObject({
        code: "project_not_found",
      });
    } finally {
      await runtime.stop();
    }
  });

  /** @scenario "A peer borrows the Google credential without the value leaving data privacy" */
  it("lends the Google credential to a peer's closure, and undefined where none is set", async () => {
    const configured = await process("api", "service-account-json").boot();
    const unconfigured = await process("api").boot();

    try {
      const lend = (runtime: typeof configured) =>
        runtime.service(DataPrivacyApi).intoGoogleApplicationCredentials((credential) => ({
          credential,
        }));

      expect(lend(configured)).toEqual({ credential: "service-account-json" });
      expect(lend(unconfigured)).toEqual({ credential: undefined });
    } finally {
      await configured.stop();
      await unconfigured.stop();
    }
  });
});
