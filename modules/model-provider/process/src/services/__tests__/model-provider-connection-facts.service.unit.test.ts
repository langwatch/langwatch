/**
 * How a saved Azure or Vertex AI row reads as connected, judged as a model call judges it.
 * Spec: modules/staff-access/specs/staff-access-functions-connections.feature
 */
import { describe, expect, it } from "vitest";

import { UnavailableModelProviderCredentialProbeService } from "../../features/credential-probe/services/unavailable-model-provider-credential-probe.service.ts";
import type { ModelProviderStoredKeys } from "../../repositories/model-provider.repository.ts";
import { ModelProviderConnectionFactsService } from "../model-provider-connection-facts.service.ts";
import { RegistryModelProviderCatalogService } from "../registry-model-provider-catalog.service.ts";
import { UnmanagedModelProviderGatewayService } from "../unmanaged-model-provider-gateway.service.ts";

const DIRECT = "https://acme.openai.azure.example";
const OWN_GATEWAY = "https://gateway.acme.example";

function rowOf({
  provider,
  keys,
  deploymentMapping = null,
}: {
  provider: string;
  keys: Record<string, unknown> | null;
  deploymentMapping?: unknown;
}): ModelProviderStoredKeys {
  return {
    id: "mp_1",
    provider,
    enabled: true,
    read: keys === null ? { state: "absent", keys: {} } : { state: "read", keys },
    deploymentMapping,
  };
}

/** One row's facts, on a deployment whose own settings hold every address. */
async function factsOf(row: ModelProviderStoredKeys) {
  const [facts] = await ModelProviderConnectionFactsService.create({
    repository: { findStoredKeysForOrganization: async () => [row] },
    catalog: RegistryModelProviderCatalogService.create({
      managed: UnmanagedModelProviderGatewayService.create(),
      probe: UnavailableModelProviderCredentialProbeService.create(),
      systemProviderEnvironment: {
        AZURE_OPENAI_ENDPOINT: DIRECT,
        AZURE_API_GATEWAY_BASE_URL: OWN_GATEWAY,
      },
      isSaas: false,
    }),
  }).findForOrganization({ organizationId: "org_1" });
  return facts;
}

describe("given an Azure row", () => {
  describe("when its connection facts are read", () => {
    /** @scenario "An Azure row's saved addresses count as a model call counts them" */
    it.each([
      {
        saves: "both addresses",
        keys: { AZURE_OPENAI_ENDPOINT: DIRECT, AZURE_API_GATEWAY_BASE_URL: OWN_GATEWAY },
        directEndpointSet: true,
        ownGatewaySet: true,
      },
      {
        saves: "the direct address and an empty gateway",
        keys: { AZURE_OPENAI_ENDPOINT: DIRECT, AZURE_API_GATEWAY_BASE_URL: "" },
        directEndpointSet: true,
        ownGatewaySet: false,
      },
      {
        saves: "the gateway and a direct value that is no text",
        keys: { AZURE_OPENAI_ENDPOINT: 1, AZURE_API_GATEWAY_BASE_URL: OWN_GATEWAY },
        directEndpointSet: false,
        ownGatewaySet: true,
      },
      { saves: "nothing", keys: null, directEndpointSet: false, ownGatewaySet: false },
    ])("counts what it saves: $saves", async ({ keys, directEndpointSet, ownGatewaySet }) => {
      await expect(factsOf(rowOf({ provider: "azure", keys }))).resolves.toEqual({
        id: "mp_1",
        provider: "azure",
        enabled: true,
        readable: true,
        directEndpointSet,
        ownGatewaySet,
        deploymentNameDiffers: false,
      });
    });

    /** @scenario "Only a deployment with another name counts as mapped to another name" */
    it.each([
      { maps: "nothing", deploymentMapping: null, differs: false },
      { maps: "a model to its own name", deploymentMapping: { "gpt-5": "gpt-5" }, differs: false },
      {
        maps: "a qualified model to its own name",
        deploymentMapping: { "azure/gpt-5": "gpt-5" },
        differs: false,
      },
      { maps: "a model to an empty text", deploymentMapping: { "gpt-5": "" }, differs: false },
      {
        maps: "one of two models to another name",
        deploymentMapping: { "gpt-5": "gpt-5", "gpt-5-mini": "acme-small" },
        differs: true,
      },
    ])("answers $differs for a row that maps $maps", async ({ deploymentMapping, differs }) => {
      const facts = await factsOf(rowOf({ provider: "azure", keys: null, deploymentMapping }));

      expect(facts).toMatchObject({ deploymentNameDiffers: differs });
      expect(JSON.stringify(facts)).not.toContain("acme-small");
    });
  });
});

describe("given a Vertex AI row", () => {
  describe("when its connection facts are read", () => {
    /** @scenario "Only the shape of a Google Cloud region is repeated" */
    it.each([
      { saved: "europe-west4", region: "europe-west4" },
      { saved: "northamerica-northeast1", region: "northamerica-northeast1" },
      { saved: "global", region: "global" },
      { saved: "acme-project-1", region: "invalid" },
      { saved: "https://europe-west4.example", region: "invalid" },
      { saved: "europe-west4\nacme", region: "invalid" },
      { saved: "EUROPE-WEST4", region: "invalid" },
      { saved: "", region: null },
      { saved: undefined, region: null },
    ])("answers $saved as $region", async ({ saved, region }) => {
      await expect(
        factsOf(rowOf({ provider: "vertex_ai", keys: { VERTEXAI_LOCATION: saved } })),
      ).resolves.toEqual({
        id: "mp_1",
        provider: "vertex_ai",
        enabled: true,
        readable: true,
        region,
      });
    });
  });
});
