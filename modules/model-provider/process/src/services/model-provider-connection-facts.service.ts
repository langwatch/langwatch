/**
 * How an organization's Azure and Vertex AI rows are connected, as a staff read answers it
 * (ADR-202): which addresses a row saves, never the addresses, and its Google Cloud region.
 * Spec: modules/staff-access/specs/staff-access-functions-connections.feature
 */
import {
  hasDeploymentNamedOtherwise,
  type ModelProviderConnectionFacts,
} from "@langwatch/model-provider-contract";

import type {
  ModelProviderRepository,
  ModelProviderStoredKeys,
} from "../repositories/model-provider.repository.ts";
import { reportedGoogleRegionOf } from "../rules/google-region.rules.ts";
import type { ModelProviderCatalog } from "./registry-model-provider-catalog.service.ts";

export class ModelProviderConnectionFactsService {
  private constructor(
    private readonly repository: Pick<ModelProviderRepository, "findStoredKeysForOrganization">,
    private readonly catalog: Pick<ModelProviderCatalog, "pickStoredExecutionValue">,
  ) {}

  /** `catalog` judges a saved value as the execution of a model call does. */
  static create(input: {
    repository: Pick<ModelProviderRepository, "findStoredKeysForOrganization">;
    catalog: Pick<ModelProviderCatalog, "pickStoredExecutionValue">;
  }): ModelProviderConnectionFactsService {
    return new ModelProviderConnectionFactsService(input.repository, input.catalog);
  }

  async findForOrganization({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<ModelProviderConnectionFacts[]> {
    const rows = await this.repository.findStoredKeysForOrganization({
      organizationId,
      providers: ["azure", "vertex_ai"],
    });
    return rows.map((row) => this.factsOf(row));
  }

  private factsOf({
    id,
    provider,
    enabled,
    read,
    deploymentMapping,
  }: ModelProviderStoredKeys): ModelProviderConnectionFacts {
    const readable = read.state !== "unreadable";
    const saved = (key: string): string | null =>
      this.catalog.pickStoredExecutionValue({ customKeys: read.keys, key });
    if (provider === "azure") {
      return {
        id,
        provider,
        enabled,
        readable,
        directEndpointSet: readable ? saved("AZURE_OPENAI_ENDPOINT") !== null : null,
        ownGatewaySet: readable ? saved("AZURE_API_GATEWAY_BASE_URL") !== null : null,
        deploymentNameDiffers: hasDeploymentNamedOtherwise({ deploymentMapping }),
      };
    }
    const location = saved("VERTEXAI_LOCATION");
    return {
      id,
      provider: "vertex_ai",
      enabled,
      readable,
      region: location === null ? null : reportedGoogleRegionOf({ location }),
    };
  }
}
