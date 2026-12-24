/**
 * The organization's provider rows as a staff investigation reads them (ADR-202): settings, a
 * stored-key flag and a keyed fingerprint, never key material.
 */
import type { ModelProviderOpsFacts } from "@langwatch/model-provider-contract";

import type { ModelProviderRepository } from "../repositories/model-provider.repository.ts";
import { opsFactsOf } from "../rules/model-provider-ops.rules.ts";

export class ModelProviderOpsFactsService {
  private constructor(
    private readonly repository: Pick<ModelProviderRepository, "findWithKeyStateForOrganization">,
    private readonly fingerprintKey: Buffer | undefined,
  ) {}

  /** `fingerprintKey` absent (no key pepper deployed) answers every fingerprint as null. */
  static create(input: {
    repository: Pick<ModelProviderRepository, "findWithKeyStateForOrganization">;
    fingerprintKey: Buffer | undefined;
  }): ModelProviderOpsFactsService {
    return new ModelProviderOpsFactsService(input.repository, input.fingerprintKey);
  }

  async findForOrganization(input: { organizationId: string }): Promise<ModelProviderOpsFacts[]> {
    const rows = await this.repository.findWithKeyStateForOrganization(input.organizationId);
    return rows.map(({ provider, keyState }) =>
      opsFactsOf({ row: provider, keyState, fingerprintKey: this.fingerprintKey }),
    );
  }
}
