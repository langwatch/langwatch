/**
 * What a new virtual key descends from (ADR-210): every create passes here, so a suspended
 * organisation mints by no route, and the requesting key is read once for its person.
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import { type AuthzApi, OrganizationSuspendedError } from "@langwatch/authz-contract";

import {
  type VirtualKeyLineage,
  virtualKeyLineageOf,
} from "../../../rules/virtual-key-lineage.rules.ts";
import type { CreateVirtualKeyInput } from "./virtual-key-validation.service.ts";

export class VirtualKeyLineageService {
  static create(input: {
    standing: Pick<AuthzApi, "getStanding">;
    apiKeys: Pick<ApiKeyApi, "findById">;
  }): VirtualKeyLineageService {
    return new VirtualKeyLineageService(input.standing, input.apiKeys);
  }

  private constructor(
    private readonly standing: Pick<AuthzApi, "getStanding">,
    private readonly apiKeys: Pick<ApiKeyApi, "findById">,
  ) {}

  /** Refuses a create where nobody stands, then answers the lineage the new key records. */
  async lineageForCreate(input: CreateVirtualKeyInput): Promise<VirtualKeyLineage> {
    const standing = await this.standing.getStanding({
      organizationId: input.organizationId,
      userId: null,
    });
    if (!standing.organization) throw new OrganizationSuspendedError();

    const apiKeyId = input.requestedBy?.apiKeyId ?? null;
    const requesting = apiKeyId ? await this.apiKeys.findById({ id: apiKeyId }) : null;
    return virtualKeyLineageOf({
      principalUserId: input.principalUserId,
      requestedBy: input.requestedBy,
      requesting,
    });
  }
}
