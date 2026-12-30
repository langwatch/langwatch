/**
 * @vitest-environment node
 * @see specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import type { PrivateEndpointScope } from "@langwatch/model-provider-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import {
  organizationNameSuffix,
  readOrganizationNetworks,
} from "../../rules/nlp-lambda-placement.rules.ts";
import { NlpLambdaPlacementService } from "../nlp-lambda-placement.service.ts";

const ACME = "org_acme";

function placements(scopes: Record<string, PrivateEndpointScope>, raw: unknown) {
  const asked: string[] = [];
  const service = NlpLambdaPlacementService.create({
    modelProviders: {
      privateEndpointScopeForProject: ({ projectId }) => {
        asked.push(projectId);
        return Promise.resolve(scopes[projectId] ?? { kind: "unbound" });
      },
    },
    networks: readOrganizationNetworks(raw).networks,
    sharedSecurityGroupIds: ["sg-shared"],
    logger: createTestLogger().logger,
  });
  return { service, asked };
}

describe("NlpLambdaPlacementService", () => {
  it("places a bound project of a named organization on its organization's function", async () => {
    const { service } = placements(
      { project_a: { kind: "bound", organizationId: ACME } },
      { [ACME]: ["sg-0ac0e0001"] },
    );

    expect(await service.placeFor({ projectId: "project_a" })).toEqual({
      functionName: `langwatch_nlp-project_a-pe${organizationNameSuffix(ACME)}`,
      securityGroupIds: ["sg-shared", "sg-0ac0e0001"],
    });
  });

  it("asks nothing when the deployment names no organization", async () => {
    const { service, asked } = placements({}, undefined);

    expect(await service.placeFor({ projectId: "project_a" })).toEqual({
      functionName: "langwatch_nlp-project_a",
      securityGroupIds: ["sg-shared"],
    });
    expect(asked).toEqual([]);
  });

  /** @scenario "Stopping a project's runners covers every function it may run on" */
  it("lists the shared function and the named organizations' functions of a project", () => {
    const { service } = placements({}, { [ACME]: ["sg-0ac0e0001"] });

    expect(service.candidateNames({ projectId: "project_a" })).toEqual([
      "langwatch_nlp-project_a",
      `langwatch_nlp-project_a-pe${organizationNameSuffix(ACME)}`,
    ]);
  });
});
