/**
 * The config version token must move when a guardrail the key runs changes, or a gateway that
 * already holds the key keeps running the old one.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { fromDate } from "@langwatch/time";
import { describe, expect, it, vi } from "vitest";

import { memoryGatewayService } from "../../__tests__/support/memory.gateway-service.ts";
import { virtualKeyRow } from "../../app/__tests__/gateway-virtual-key.fixture.ts";
import { MemoryGatewayScopeResolutionRepository } from "../../repositories/memory/memory.gateway-scope-resolution.repository.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import type { GatewayConfigAssembly } from "../../rules/gateway-config-wire.rules.ts";
import { GatewayConfigMaterialiserService } from "../gateway-config-materialisation.service.ts";
import { GatewayScopeResolutionService } from "../gateway-scope-resolution.service.ts";

const notReached = (): never => {
  throw new Error("the version token reads only the key's token and its guardrails");
};
const assembly: GatewayConfigAssembly = {
  versionToken: async () => "cfg-1",
  withTierFallthrough: notReached,
  findDeclaredModelsForProvider: notReached,
  buildCredentials: notReached,
};

async function projectWithTwoGuardrails() {
  const projects = createApiFixture<ProjectApi>({
    findTraceDestination: async () => ({
      id: "project-1",
      teamId: "team-1",
      archivedAt: null,
      kind: "application",
    }),
  });
  const store = MemoryGatewayStore.create();
  const { service, repositories } = memoryGatewayService({ store, projects });
  const materialiser = GatewayConfigMaterialiserService.create({
    scopeResolution: GatewayScopeResolutionService.create({
      repository: MemoryGatewayScopeResolutionRepository.create(store),
      platformProviders: createApiFixture<ModelProviderApi>(),
      projects,
    }),
    projects,
    chRepo: null,
    budgetDecisions: service,
    modelProviders: createApiFixture<ModelProviderApi>({
      getGatewayKeysEpoch: () => "",
      privateEndpointBindingsForOrganization: async () => [],
    }),
    assembly,
  });
  const guardrail = (name: string) =>
    repositories.guardrails.create({
      projectId: "project-1",
      actorUserId: "user-1",
      name,
      evaluatorId: "evaluator-1",
      evaluatorLabel: null,
      variables: { output: "output" },
      usesMonitor: false,
      direction: "POST",
    });
  const attached = await guardrail("attached");
  const other = await guardrail("other");
  const tokenOf = (guardrailIds: string[]) =>
    materialiser.versionToken({
      ...virtualKeyRow(),
      traceProjectId: "project-1",
      config: {
        guardrailAttachments: guardrailIds.length > 0 ? [{ direction: "post", guardrailIds }] : [],
      },
    });
  const readsRequest = ({ id, updatedAt }: typeof attached) =>
    repositories.guardrails.update({
      id,
      projectId: "project-1",
      actorUserId: "user-1",
      variables: { input: "input", output: "output" },
      readAt: fromDate(updatedAt),
    });
  const moveBeforeCall = ({ id, updatedAt }: typeof attached) =>
    repositories.guardrails.update({
      id,
      projectId: "project-1",
      actorUserId: "user-1",
      direction: "PRE",
      variables: { input: "input" },
      readAt: fromDate(updatedAt),
    });
  const readBundle = vi.spyOn(repositories.guardrails, "findBundleEntries");
  return { attached, other, tokenOf, readsRequest, moveBeforeCall, readBundle };
}

describe("GatewayConfigMaterialiserService.versionToken", () => {
  /** @scenario "Editing a guardrail reaches a gateway that already holds the key" */
  it("moves when an attached guardrail starts to read the request", async () => {
    const { attached, other, tokenOf, readsRequest } = await projectWithTwoGuardrails();
    const before = await tokenOf([attached.id]);

    await readsRequest(other);
    expect(await tokenOf([attached.id])).toBe(before);

    await readsRequest(attached);
    expect(await tokenOf([attached.id])).not.toBe(before);
  });

  /** @scenario "A guardrail that changes sides reaches a gateway that already holds the key" */
  it("moves when an attached guardrail changes sides", async () => {
    const { attached, tokenOf, moveBeforeCall } = await projectWithTwoGuardrails();
    const before = await tokenOf([attached.id]);

    await moveBeforeCall(attached);

    expect(await tokenOf([attached.id])).not.toBe(before);
  });

  /** @scenario "A key without guardrails keeps the version it had" */
  it("adds nothing and reads nothing for a key that runs no guardrail", async () => {
    const { tokenOf, readBundle } = await projectWithTwoGuardrails();

    expect(await tokenOf([])).toBe("cfg-1");
    expect(readBundle).not.toHaveBeenCalled();
  });
});
