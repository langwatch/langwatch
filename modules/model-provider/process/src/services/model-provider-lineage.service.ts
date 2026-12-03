/**
 * What a new model provider descends from (ADR-210): every create passes here, so a suspended
 * organisation creates none by any route, and the requesting key is read once for its person.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { type AuthzApi, OrganizationSuspendedError } from "@langwatch/authz-contract";
import type { ModelProviderWriteInput } from "@langwatch/model-provider-contract";

import type { ModelProviderLineage } from "../repositories/model-provider.repository.ts";
import { modelProviderLineageOf } from "../rules/model-provider-lineage.rules.ts";

export class ModelProviderLineageService {
  static create(input: {
    standing: Pick<AuthzApi, "getStanding">;
    apiKeys: Pick<ApiKeyApi, "findById">;
  }): ModelProviderLineageService {
    return new ModelProviderLineageService(input.standing, input.apiKeys);
  }

  private constructor(
    private readonly standing: Pick<AuthzApi, "getStanding">,
    private readonly apiKeys: Pick<ApiKeyApi, "findById">,
  ) {}

  /** Refuses a create where nobody stands, then answers the lineage the new row records. */
  async lineageForCreate({
    input,
    organizationId,
  }: {
    input: ModelProviderWriteInput;
    organizationId: string;
  }): Promise<ModelProviderLineage> {
    const standing = await this.standing.getStanding({ organizationId, userId: null });
    if (!standing.organization) throw new OrganizationSuspendedError();

    const apiKeyId = input.requestedBy?.apiKeyId ?? null;
    const requesting = apiKeyId ? await this.apiKeys.findById({ id: apiKeyId }) : null;
    return modelProviderLineageOf({
      requestedBy: input.requestedBy,
      requesting,
      actorId: input.actorId,
    });
  }
}
