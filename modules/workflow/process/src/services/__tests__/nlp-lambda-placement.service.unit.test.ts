/**
 * @vitest-environment node
 * @see specs/nlp-go/studio-lambda-private-endpoint-network.feature
 */
import type { PrivateEndpointScope, ModelProviderApi } from "@langwatch/model-provider-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  organizationNameSuffix,
  readOrganizationNetworks,
} from "../../rules/nlp-lambda-placement.rules.ts";
import { NlpLambdaPlacementService } from "../nlp-lambda-placement.service.ts";

const ACME = "org_acme";

function placements(
  scopes: Record<string, PrivateEndpointScope>,
  raw: unknown,
  { failing = false }: { failing?: boolean } = {},
) {
  const asked: { projectId: string; organizationIds?: readonly string[] | undefined }[] = [];
  const service = NlpLambdaPlacementService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      privateEndpointScopeForProject: (input) => {
        asked.push(input);
        if (failing) return Promise.reject(new Error("scope read failed"));
        return Promise.resolve(scopes[input.projectId] ?? { kind: "unbound" });
      },
    }),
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
      { [ACME]: ["sg-0ac0e001"] },
    );

    expect(await service.placeFor({ projectId: "project_a" })).toMatchObject({
      functionName: `langwatch_nlp-project_a-pe${organizationNameSuffix(ACME)}`,
      securityGroupIds: ["sg-shared", "sg-0ac0e001"],
    });
  });

  it("asks nothing when the deployment names no organization", async () => {
    const { service, asked } = placements({}, undefined);

    expect(await service.placeFor({ projectId: "project_a" })).toMatchObject({
      functionName: "langwatch_nlp-project_a",
      securityGroupIds: ["sg-shared"],
    });
    expect(asked).toEqual([]);
  });

  /** @scenario "A run whose organization the deployment does not name reads no bindings" */
  it("asks only about the organizations the deployment names", async () => {
    const { service, asked } = placements({}, { [ACME]: ["sg-0ac0e001"] });

    await service.placeFor({ projectId: "project_b" });

    expect(asked).toEqual([{ projectId: "project_b", organizationIds: [ACME] }]);
  });

  it("fails the run, and names no function, when the scope cannot be read", async () => {
    const { service } = placements({}, { [ACME]: ["sg-0ac0e001"] }, { failing: true });

    await expect(service.placeFor({ projectId: "project_a" })).rejects.toThrow("scope read failed");
  });

  /** @scenario "Stopping a project's runners covers every function it may run on" */
  it("lists the shared function and the named organizations' functions of a project", () => {
    const { service } = placements({}, { [ACME]: ["sg-0ac0e001"] });

    expect(service.candidateNames({ projectId: "project_a" })).toEqual([
      "langwatch_nlp-project_a",
      `langwatch_nlp-project_a-pe${organizationNameSuffix(ACME)}`,
    ]);
  });
});
