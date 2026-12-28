/**
 * Which row a key's write that names a provider by string lands on: the one its project (or,
 * with no project, its organization) already holds, or a new one at that scope.
 */
import {
  ModelProviderAmbiguousError,
  ModelProviderNotFoundError,
  type ModelDefaultScope,
  type ModelProvider,
  type ModelProviderCreateRequest,
  type ModelProviderWriteInput,
} from "@langwatch/model-provider-contract";

import type { ModelProviderRepository } from "../repositories/model-provider.repository.ts";
import { uniqueScopesOf } from "../rules/model-provider-write.rules.ts";

export class ModelProviderKeyTargetService {
  static create(input: {
    repository: Pick<ModelProviderRepository, "findForOrganization" | "getByProviderForProject">;
  }): ModelProviderKeyTargetService {
    return new ModelProviderKeyTargetService(input.repository);
  }

  private constructor(
    private readonly repository: Pick<
      ModelProviderRepository,
      "findForOrganization" | "getByProviderForProject"
    >,
  ) {}

  /** The write input carrying the id of the row to update, or the scope of the row to create. */
  async resolve(input: ModelProviderWriteInput): Promise<ModelProviderWriteInput> {
    if (!input.projectId && input.organizationId) {
      return this.resolveOrganizationRow({ ...input, organizationId: input.organizationId });
    }
    const [existing] = await this.findOwnProjectRows(input);
    return existing ? { ...input, id: existing.id } : input;
  }

  /** A new row's scopes, each once: the ones the key names, or its whole organization. */
  resolveNew(
    input: ModelProviderCreateRequest,
  ): ModelProviderCreateRequest & { scopes: ModelDefaultScope[] } {
    const whole = [{ scopeType: "ORGANIZATION" as const, scopeId: input.organizationId }];
    return { ...input, scopes: uniqueScopesOf(input.scopes ?? whole) };
  }

  /** With no project, an id must name one of the organization's own organization-level rows. */
  private async resolveOrganizationRow(
    input: ModelProviderWriteInput & { organizationId: string },
  ): Promise<ModelProviderWriteInput> {
    const rows = (await this.repository.findForOrganization(input.organizationId)).filter(
      (row) =>
        row.provider === input.provider &&
        row.scopes.some(
          (scope) => scope.scopeType === "ORGANIZATION" && scope.scopeId === input.organizationId,
        ),
    );
    if (input.id) {
      if (!rows.some((row) => row.id === input.id)) throw new ModelProviderNotFoundError();
      return input;
    }
    if (rows.length > 1) {
      throw new ModelProviderAmbiguousError({
        provider: input.provider,
        ids: rows.map((row) => row.id),
      });
    }
    const [existing] = rows;
    if (existing) return { ...input, id: existing.id };

    return { ...input, scopes: [{ scopeType: "ORGANIZATION", scopeId: input.organizationId }] };
  }

  private findOwnProjectRows(input: ModelProviderWriteInput): Promise<ModelProvider[]> {
    if (!input.projectId) return Promise.resolve([]);

    return this.repository
      .getByProviderForProject({
        provider: input.provider,
        projectScopes: [{ scopeType: "PROJECT", scopeId: input.projectId }],
      })
      .then((row) => [row])
      .catch((error: unknown) => {
        if (error instanceof ModelProviderNotFoundError) return [];
        throw error;
      });
  }
}
