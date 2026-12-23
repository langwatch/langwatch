import type { AuthzApi } from "@langwatch/authz-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
/**
 * @vitest-environment node
 * @see specs/ai-gateway/governance/vk-scope-rbac.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { memoryVirtualKeySeed } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayModule } from "../gateway.app.ts";

const ORGANIZATION_ID = "org_1";
const ACTOR = { user: { id: "ian" } } as const;
const secrets = new ScopedSecrets(async (handle, build) =>
  build(handle.id === "LW_VIRTUAL_KEY_PEPPER" ? "test-virtual-key-pepper" : undefined),
);

/** `updateAt` names the project the caller holds `virtualKeys:update` at; `closed` says that
 *  project is a personal one, closed to all but its owner. */
async function gatewayHolding({
  updateAt,
  closed = false,
}: {
  updateAt: string[];
  closed?: boolean;
}) {
  const store = MemoryGatewayStore.create({
    teams: [{ id: "team_1", organizationId: ORGANIZATION_ID, name: "Platform", slug: "platform" }],
  });
  const repositories = new MemoryGatewayRepositories(store).repositories;
  await repositories.virtualKeys.create({
    ...memoryVirtualKeySeed({ id: "vk_demo", name: "demo", organizationId: ORGANIZATION_ID }),
    scopes: [{ scopeType: "PROJECT", scopeId: "demo" }],
    traceProjectId: "demo",
  });
  const hasPermission = vi.fn<AuthzApi["hasPermission"]>(
    async (input) =>
      input.permission === "virtualKeys:update" &&
      input.projectId !== undefined &&
      updateAt.includes(input.projectId),
  );
  const app = await GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: createApiFixture<AuthzApi>({
        hasPermission,
        findClosedPersonalProjects: async ({ projectIds }) => new Set(closed ? projectIds : []),
      }),
      projects: createApiFixture<ProjectApi>({
        findIdentity: async (id) => ({
          id,
          name: id,
          slug: id,
          teamId: "team_1",
          organizationId: ORGANIZATION_ID,
          isPersonal: false,
          ownerUserId: null,
          kind: "application",
        }),
        listTraceDestinations: async (projectIds) =>
          projectIds.map((id) => ({ id, teamId: "team_1", archivedAt: null, kind: "application" })),
      }),
      evaluators: createApiFixture({}),
      evaluations: createApiFixture({}),
      monitors: createApiFixture({}),
      organizations: createApiFixture({}),
      featureFlags: createApiFixture({}),
      modelProviders: createApiFixture({}),
      traces: createApiFixture({}),
      oneTimeReveals: createApiFixture({}),
      apiKeys: createApiFixture({}),
      licensing: createApiFixture({}),
      instantEvalJudge: createApiFixture({}),
      dataPrivacy: createApiFixture({}),
      billing: createApiFixture({}),
    },
    repositories,
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: "https://app.acme.example",
      baseUrl: void 0,
      publicUrl: void 0,
      isSaas: false,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      configSealingPublicKey: undefined,
      internalStrict: false,
    },
    resources: new ResourceScope(),
    secrets,
  });
  return { app, store, hasPermission, repositories };
}

describe("given a virtual key scoped to a project", () => {
  /** @scenario Updating a VK requires virtualKeys:update at every one of the VK's scopes */
  it("lets the holder of update at that project rename it and audits who changed it", async () => {
    const { app, store, hasPermission } = await gatewayHolding({ updateAt: ["demo"] });

    await app.authorizeVirtualKeyUpdate({
      actor: ACTOR,
      organizationId: ORGANIZATION_ID,
      id: "vk_demo",
    });
    const updated = await app.updateVirtualKey({
      id: "vk_demo",
      organizationId: ORGANIZATION_ID,
      actorUserId: ACTOR.user.id,
      name: "renamed",
    });

    expect(hasPermission).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "ian",
        permission: "virtualKeys:update",
        projectId: "demo",
      }),
    );
    expect(updated.name).toBe("renamed");
    expect(store.auditEntries).toEqual([
      expect.objectContaining({
        actorUserId: "ian",
        action: "gateway.virtual_key.updated",
        targetKind: "virtual_key",
        targetId: "vk_demo",
      }),
    ]);
  });

  it("refuses a holder of update at another project, changing and auditing nothing", async () => {
    const { app, store, repositories } = await gatewayHolding({ updateAt: ["elsewhere"] });

    await expect(
      app.authorizeVirtualKeyUpdate({
        actor: ACTOR,
        organizationId: ORGANIZATION_ID,
        id: "vk_demo",
      }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    expect(
      (await repositories.virtualKeys.findById({ id: "vk_demo", organizationId: ORGANIZATION_ID }))
        ?.name,
    ).toBe("demo");
    expect(store.auditEntries).toEqual([]);
  });
});

describe("given the virtual key of a personal project", () => {
  const redirect = {
    actor: ACTOR,
    organizationId: ORGANIZATION_ID,
    id: "vk_demo",
    routingMode: "FALLBACK_ALL",
  } as const;

  /** @scenario "PP08 Only its owner sends a personal project's gateway key elsewhere" */
  it("refuses an admin to change its routing once closed", async () => {
    const { app } = await gatewayHolding({ updateAt: ["demo"], closed: true });

    await expect(app.authorizeVirtualKeyUpdate(redirect)).rejects.toMatchObject({
      code: "personal_project_gateway_key_owner_only",
    });
  });

  /** @scenario "PP08c An admin still names, limits and stops the key" */
  it("lets an admin rename, disable and enable it once closed", async () => {
    const { app } = await gatewayHolding({ updateAt: ["demo"], closed: true });
    const key = { organizationId: ORGANIZATION_ID, id: "vk_demo" };
    const write = { ...key, actorUserId: ACTOR.user.id };

    await app.authorizeVirtualKeyUpdate({ ...key, actor: ACTOR });
    expect((await app.updateVirtualKey({ ...write, name: "renamed" })).name).toBe("renamed");
    await app.authorizeVirtualKeyOperation({
      ...key,
      actor: ACTOR,
      permission: "virtualKeys:update",
    });
    expect((await app.disableVirtualKey(write)).status).toBe("DISABLED");
    expect((await app.enableVirtualKey(write)).status).toBe("ACTIVE");
  });

  /** @scenario "PP08d With overseer access on, whoever may update the key changes all of it" */
  it("lets an admin change its routing with overseer access on", async () => {
    const { app } = await gatewayHolding({ updateAt: ["demo"] });

    await expect(app.authorizeVirtualKeyUpdate(redirect)).resolves.toMatchObject({ id: "vk_demo" });
  });
});
