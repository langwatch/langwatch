/**
 * Which function a project runs on now, and in which network: its organization's when the
 * deployment names that organization and it has a bound private endpoint (ADR-203).
 * @see specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { Logger } from "@langwatch/observability";

import {
  nlpLambdaCandidateNames,
  placeNlpLambda,
  type NlpLambdaPlacement,
  type OrganizationNetworks,
} from "../rules/nlp-lambda-placement.rules.ts";

type PrivateEndpointScopes = Pick<ModelProviderApi, "privateEndpointScopeForProject">;

export class NlpLambdaPlacementService {
  static create(options: {
    modelProviders: PrivateEndpointScopes;
    networks: OrganizationNetworks;
    sharedSecurityGroupIds: readonly string[];
    logger?: Pick<Logger, "error"> | undefined;
  }): NlpLambdaPlacementService {
    return new NlpLambdaPlacementService(options);
  }

  private constructor(
    private readonly options: {
      modelProviders: PrivateEndpointScopes;
      networks: OrganizationNetworks;
      sharedSecurityGroupIds: readonly string[];
      logger?: Pick<Logger, "error"> | undefined;
    },
  ) {}

  /** Asked on every run, so a project that moves organization moves function at once. */
  async placeFor({ projectId }: { projectId: string }): Promise<NlpLambdaPlacement> {
    const { networks, sharedSecurityGroupIds } = this.options;
    const scope =
      networks.size === 0
        ? { kind: "unbound" as const }
        : await this.options.modelProviders.privateEndpointScopeForProject({
            projectId,
            organizationIds: [...networks.values()].map((network) => network.organizationId),
          });
    const placed = placeNlpLambda({ projectId, scope, networks, sharedSecurityGroupIds });
    if (placed.problem) {
      this.options.logger?.error(
        { projectId, problem: placed.problem },
        "the project's private endpoint function cannot be named; it runs on the shared function",
      );
    }

    return placed.placement;
  }

  /** Every function the project may run on, for the calls that act on all of them. */
  candidateNames({ projectId }: { projectId: string }): string[] {
    return nlpLambdaCandidateNames({ projectId, networks: this.options.networks });
  }
}
