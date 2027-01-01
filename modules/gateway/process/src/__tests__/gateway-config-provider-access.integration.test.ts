import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant, toDate } from "@langwatch/time";
/**
 * @vitest-environment node
 * Real Postgres. Routing policy, allowlist and safety type narrow a key's providers; a slow spend
 * read ships the stored spend. Specs: governance/vk-provider-access.feature, budgets.feature
 */
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../app/__tests__/gateway-prisma.fixture.ts";
import type { GatewayBudgetSpendRepository } from "../repositories/gateway-budget-spend.repository.ts";
import { PrismaGatewayScopeResolutionRepository } from "../repositories/prisma/prisma.gateway-scope-resolution.repository.ts";
import { PrismaGatewayVirtualKeyRepository } from "../repositories/prisma/prisma.virtual-key.repository.ts";
import { GatewayConfigAssemblyService } from "../services/gateway-config-assembly.service.ts";
import {
  CONFIG_SPEND_READ_TIMEOUT_MS,
  GatewayConfigMaterialiserService,
} from "../services/gateway-config-materialisation.service.ts";
import { GatewayKeyChainReadService } from "../services/gateway-key-chain-read.service.ts";
import { GatewayScopeResolutionService } from "../services/gateway-scope-resolution.service.ts";
import type { GatewayService } from "../services/gateway.service.ts";
import { PrismaGatewayAdapter } from "./support/postgres.gateway-service.ts";
import { PostgresVirtualKeyAdapter } from "./support/postgres.virtual-key.ts";
import { organizationApiOver } from "./support/prisma-organization-api.ts";
import { seededCustomKeys } from "./support/seeded-custom-keys.ts";

const noPlatformProviders = createApiFixture<ModelProviderApi>({
  platformProviderChain: () => Promise.resolve([]),
});

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

/** The destination reads the materialiser makes, answered from seeded rows. */
function createSuiteProjects(): ProjectApi {
  const projects = createApiFixture<ProjectApi>(
    {
      async listNamesByIds(
        input: Parameters<ProjectApi["listNamesByIds"]>[0],
      ): ReturnType<ProjectApi["listNamesByIds"]> {
        const rows = await prisma.project.findMany({
          where: { id: { in: input.projectIds } },
          include: { team: { select: { organizationId: true } } },
        });
        return rows.map((row) => ({
          id: row.id,
          name: row.name,
          slug: row.slug,
          teamId: row.teamId,
          organizationId: row.team.organizationId,
          isPersonal: false,
          ownerUserId: null,
          kind: "application",
        }));
      },

      async listIdsByOrganization(
        input: Parameters<ProjectApi["listIdsByOrganization"]>[0],
      ): ReturnType<ProjectApi["listIdsByOrganization"]> {
        const rows = await prisma.project.findMany({
          where: { team: { organizationId: input.organizationId } },
          select: { id: true },
        });
        return rows.map((row) => row.id);
      },

      async findTraceDestination(
        projectId: string,
      ): ReturnType<ProjectApi["findTraceDestination"]> {
        return prisma.project.findUnique({
          where: { id: projectId },
          select: { id: true, teamId: true, archivedAt: true, kind: true },
        });
      },

      async listTraceDestinations(
        projectIds: string[],
      ): ReturnType<ProjectApi["listTraceDestinations"]> {
        return prisma.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, teamId: true, archivedAt: true, kind: true },
        });
      },

      async resolveTraceDestination(
        input: Parameters<ProjectApi["resolveTraceDestination"]>[0],
      ): ReturnType<ProjectApi["resolveTraceDestination"]> {
        const projectId = input.traceProjectId ?? input.projectScopeIds[0];
        if (!projectId) return { outcome: "no_destination" };
        const project = await projects.findTraceDestination(projectId);
        return project ? { outcome: "resolved", project } : { outcome: "unknown" };
      },
    },
    "SuiteProjectService",
  );
  return projects;
}

const suffix = nanoid(8);
const ORG_ID = `org-mat-${suffix}`;
const TEAM_ID = `team-mat-${suffix}`;
const PROJECT_ID = `proj-mat-${suffix}`;
const USER_ID = `usr-mat-${suffix}`;
const MP_ID = `mp-mat-${suffix}`;
const MP_CUSTOM_ID = `mp-mat-custom-${suffix}`;
const MP_OPENAI_BASE_ID = `mp-mat-openai-base-${suffix}`;
const MP_ANTHROPIC_BASE_ID = `mp-mat-anthropic-base-${suffix}`;
const MP_ANTHROPIC_PLAIN_ID = `mp-mat-anthropic-plain-${suffix}`;
const MP_ANTHROPIC_KEYLESS_ID = `mp-mat-anthropic-keyless-${suffix}`;
const MP_SAFETY_ID = `mp-mat-safety-${suffix}`;
// A dispatchable, org-scoped provider the routing policy deliberately leaves
// OUT of its modelProviderIds. Scope-reachable, so savable in a key's
// allowlist, but the policy must keep it out of the dispatch chain.
const MP_POLICY_OMITTED_ID = `mp-mat-omitted-${suffix}`;
// Live key use reads: their own organization, one row a live key reaches and one only dead keys do.
const USE_ORG_ID = `org-mat-use-${suffix}`;
const MP_USED_ID = `mp-mat-used-${suffix}`;
const MP_UNUSED_ID = `mp-mat-unused-${suffix}`;
const RP_ID = `rp-mat-${suffix}`;
const VK_NO_RP_ID = `vk-mat-norp-${suffix}`;
const VK_POLICY_ALLOWLIST_ID = `vk-mat-policy-allow-${suffix}`;
// Staff key-chain reads: a product-managed key, a key that only traces into the project, a key
// the project does not reach, and another organization's key.
const VK_LANGY_ID = `vk-mat-langy-${suffix}`;
const VK_TRACE_ONLY_ID = `vk-mat-trace-only-${suffix}`;
const VK_ELSEWHERE_ID = `vk-mat-elsewhere-${suffix}`;
const OTHER_ORG_ID = `org-mat-other-${suffix}`;
const VK_OTHER_ORG_ID = `vk-mat-other-org-${suffix}`;
const STAFF_READ_KEY_IDS = [VK_LANGY_ID, VK_TRACE_ONLY_ID, VK_ELSEWHERE_ID, VK_OTHER_ORG_ID];

const MODEL_PROVIDER_IDS = [
  MP_ID,
  MP_CUSTOM_ID,
  MP_OPENAI_BASE_ID,
  MP_ANTHROPIC_BASE_ID,
  MP_ANTHROPIC_PLAIN_ID,
  MP_ANTHROPIC_KEYLESS_ID,
  MP_SAFETY_ID,
  MP_POLICY_OMITTED_ID,
];

let gateway: GatewayService;

const materialiser = (chRepo: GatewayBudgetSpendRepository | null = null) =>
  GatewayConfigMaterialiserService.create({
    scopeResolution: GatewayScopeResolutionService.create({
      repository: PrismaGatewayScopeResolutionRepository.create({ database: prisma }),
      platformProviders: noPlatformProviders,
      projects: createSuiteProjects(),
    }),
    projects: createSuiteProjects(),
    chRepo,
    budgetDecisions: gateway,
    modelProviders: seededCustomKeys(prisma),
    assembly: GatewayConfigAssemblyService.create({
      repository: PrismaGatewayScopeResolutionRepository.create({ database: prisma }),
      platformProviders: noPlatformProviders,
      projects: createSuiteProjects(),
    }),
  });

const keyChains = () =>
  GatewayKeyChainReadService.create({
    virtualKeys: PostgresVirtualKeyAdapter.createVirtualKeyServiceForTest(
      prisma,
      createSuiteProjects(),
    ),
    dispatch: materialiser(),
  });

/** One staff-read key row; every one belongs to the suite's user. */
async function createStaffReadKey({
  id,
  organizationId = ORG_ID,
  purpose = "USER",
  traceProjectId,
  scope,
}: {
  id: string;
  organizationId?: string;
  purpose?: "USER" | "LANGY";
  traceProjectId: string | null;
  scope: { scopeType: "ORGANIZATION" | "PROJECT"; scopeId: string };
}) {
  await prisma.virtualKey.create({
    data: {
      id,
      organizationId,
      purpose,
      name: id,
      hashedSecret: `hash-${id}`,
      displayPrefix: "lw_vk_live_xxx_9",
      principalUserId: USER_ID,
      createdById: USER_ID,
      traceProjectId,
      config: {},
      scopes: { create: [scope] },
    },
  });
}

async function bundleFor(keyId: string, chRepo: GatewayBudgetSpendRepository | null = null) {
  const vk = await PrismaGatewayVirtualKeyRepository.create(prisma).findById({
    id: keyId,
    organizationId: ORG_ID,
  });
  return materialiser(chRepo).materialise(vk!);
}

async function createProvider({
  id,
  name,
  provider,
  customKeys,
  organizationId = ORG_ID,
}: {
  id: string;
  name: string;
  provider: string;
  customKeys: Record<string, string>;
  organizationId?: string;
}) {
  await prisma.modelProvider.create({
    data: {
      id,
      name,
      provider,
      enabled: true,
      organizationId,
      customKeys,
      scopes: { create: [{ scopeType: "ORGANIZATION", scopeId: organizationId }] },
    },
  });
}

describe.skipIf(!databaseUrl)("gateway bundle provider access (real PG)", () => {
  beforeAll(async () => {
    gateway = PrismaGatewayAdapter.create({
      database: prisma,
      organizations: organizationApiOver(prisma),
      projects: createSuiteProjects(),
      evaluators: {} as never,
      monitors: {} as never,
      changes: {} as never,
      audit: {} as never,
    }).build();

    await prisma.organization.create({
      data: { id: ORG_ID, name: `Mat Org ${suffix}`, slug: `mat-${suffix}` },
    });
    await prisma.team.create({
      data: {
        id: TEAM_ID,
        name: `Mat Team ${suffix}`,
        slug: `mat-team-${suffix}`,
        organizationId: ORG_ID,
      },
    });
    await prisma.project.create({
      data: {
        id: PROJECT_ID,
        name: `Mat Project ${suffix}`,
        slug: `mat-proj-${suffix}`,
        teamId: TEAM_ID,
        language: "en",
        framework: "openai",
        apiKey: `key-${suffix}`,
      },
    });
    await prisma.user.create({
      data: { id: USER_ID, email: `${suffix}@mat.local`, name: "Mat" },
    });

    await createProvider({ id: MP_ID, name: "openai", provider: "openai", customKeys: {} });
    // Custom (OpenAI-compatible) provider: base URL required, API key
    // legitimately empty (unauthenticated self-hosted vLLM/LiteLLM).
    await createProvider({
      id: MP_CUSTOM_ID,
      name: "custom",
      provider: "custom",
      customKeys: { CUSTOM_API_KEY: "", CUSTOM_BASE_URL: "http://llm-server:8000/v1" },
    });
    await createProvider({
      id: MP_OPENAI_BASE_ID,
      name: "openai-proxy",
      provider: "openai",
      customKeys: {
        OPENAI_API_KEY: "sk-proxy-test",
        OPENAI_BASE_URL: "https://proxy.example.com/v1",
      },
    });
    await createProvider({
      id: MP_ANTHROPIC_BASE_ID,
      name: "anthropic-selfhosted",
      provider: "anthropic",
      customKeys: {
        ANTHROPIC_API_KEY: "sk-ant-selfhosted",
        ANTHROPIC_BASE_URL: "http://vllm-anthropic:8000",
      },
    });
    await createProvider({
      id: MP_ANTHROPIC_PLAIN_ID,
      name: "anthropic-plain",
      provider: "anthropic",
      customKeys: { ANTHROPIC_API_KEY: "sk-ant-plain" },
    });
    await createProvider({
      id: MP_ANTHROPIC_KEYLESS_ID,
      name: "anthropic-keyless",
      provider: "anthropic",
      customKeys: { ANTHROPIC_BASE_URL: "http://vllm-anthropic:8000" },
    });
    // Safety-type provider (azure_safety): holds evaluator credentials,
    // not chat-dispatchable — must never appear in a bundle's providers[],
    // because the Go router has no adapter for it.
    await createProvider({
      id: MP_SAFETY_ID,
      name: "azure-safety",
      provider: "azure_safety",
      customKeys: {
        AZURE_CONTENT_SAFETY_ENDPOINT: "https://safety.example.com",
        AZURE_CONTENT_SAFETY_KEY: "safety-key",
      },
    });
    // Dispatchable and scope-reachable, but intentionally NOT in the routing
    // policy below. A key can still allowlist it; the policy keeps it out.
    await createProvider({
      id: MP_POLICY_OMITTED_ID,
      name: "openai-omitted",
      provider: "openai",
      customKeys: { OPENAI_API_KEY: "sk-omitted-test" },
    });

    await prisma.routingPolicy.create({
      data: {
        id: RP_ID,
        organizationId: ORG_ID,
        scopes: { create: [{ scopeType: "ORGANIZATION", scopeId: ORG_ID }] },
        name: `mat-rp-${suffix}`,
        modelProviderIds: [
          MP_ID,
          MP_CUSTOM_ID,
          MP_OPENAI_BASE_ID,
          MP_ANTHROPIC_BASE_ID,
          MP_ANTHROPIC_PLAIN_ID,
          MP_ANTHROPIC_KEYLESS_ID,
        ],
        modelAliases: { "gpt-5": "gpt-5-mini" },
        policyRules: {
          tools: { deny: ["^shell_.*$"], allow: null },
          mcp: { deny: [], allow: null },
          urls: { deny: [], allow: null },
          models: { deny: [], allow: null },
        },
        isDefault: true,
      },
    });

    // No routing policy and no allowlist: every scope-reachable dispatchable
    // provider is in the chain.
    await prisma.virtualKey.create({
      data: {
        id: VK_NO_RP_ID,
        organizationId: ORG_ID,
        name: "vk-bare",
        hashedSecret: `hash-bare-${suffix}`,
        displayPrefix: "lw_vk_live_xxx_2",
        principalUserId: USER_ID,
        createdById: USER_ID,
        traceProjectId: PROJECT_ID,
        config: {},
        scopes: { create: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }] },
      },
    });
    // On the routing policy, with an allowlist that names the policy-omitted
    // provider. Dispatch must still exclude it.
    await prisma.virtualKey.create({
      data: {
        id: VK_POLICY_ALLOWLIST_ID,
        organizationId: ORG_ID,
        name: "vk-policy-allowlist",
        hashedSecret: `hash-policy-allow-${suffix}`,
        displayPrefix: "lw_vk_live_xxx_5",
        principalUserId: USER_ID,
        createdById: USER_ID,
        traceProjectId: PROJECT_ID,
        routingPolicyId: RP_ID,
        config: { providersAllowed: [MP_ID, MP_POLICY_OMITTED_ID] },
        scopes: { create: [{ scopeType: "PROJECT", scopeId: PROJECT_ID }] },
      },
    });

    await prisma.organization.create({
      data: { id: OTHER_ORG_ID, name: `Mat Other ${suffix}`, slug: `mat-other-${suffix}` },
    });
    await createStaffReadKey({
      id: VK_LANGY_ID,
      purpose: "LANGY",
      traceProjectId: null,
      scope: { scopeType: "PROJECT", scopeId: PROJECT_ID },
    });
    await createStaffReadKey({
      id: VK_TRACE_ONLY_ID,
      traceProjectId: PROJECT_ID,
      scope: { scopeType: "ORGANIZATION", scopeId: ORG_ID },
    });
    await createStaffReadKey({
      id: VK_ELSEWHERE_ID,
      traceProjectId: null,
      scope: { scopeType: "ORGANIZATION", scopeId: ORG_ID },
    });
    await createStaffReadKey({
      id: VK_OTHER_ORG_ID,
      organizationId: OTHER_ORG_ID,
      traceProjectId: null,
      scope: { scopeType: "ORGANIZATION", scopeId: OTHER_ORG_ID },
    });
  }, 60_000);

  afterAll(async () => {
    await prisma.virtualKey.deleteMany({
      where: { id: { in: [VK_NO_RP_ID, VK_POLICY_ALLOWLIST_ID, ...STAFF_READ_KEY_IDS] } },
    });
    await prisma.routingPolicyScope.deleteMany({ where: { routingPolicyId: RP_ID } });
    await prisma.routingPolicy.deleteMany({ where: { id: RP_ID } });
    await prisma.modelProviderScope.deleteMany({
      where: { modelProviderId: { in: MODEL_PROVIDER_IDS } },
    });
    await prisma.modelProvider.deleteMany({ where: { id: { in: MODEL_PROVIDER_IDS } } });
    await prisma.gatewayChangeEvent.deleteMany({ where: { organizationId: ORG_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await prisma.project.deleteMany({ where: { id: PROJECT_ID } });
    await prisma.team.deleteMany({ where: { id: TEAM_ID } });
    await prisma.gatewayChangeEvent.deleteMany({ where: { organizationId: OTHER_ORG_ID } });
    await prisma.organization.deleteMany({ where: { id: { in: [ORG_ID, OTHER_ORG_ID] } } });
    await connection?.closeOnce();
  }, 60_000);

  describe("when materialising a VK with no linked routing policy", () => {
    /** @scenario "Safety-type providers are excluded from gateway dispatch chains" */
    it("excludes safety-type providers from the dispatch chain", async () => {
      const bundle = await bundleFor(VK_NO_RP_ID);

      // Naming the LLM provider that must survive, rather than just asserting
      // a non-empty list, keeps this from passing vacuously if the filter ever
      // drops dispatchable providers too.
      expect(bundle.providers.map((provider) => provider.id)).toContain(MP_ID);
      expect(bundle.providers.map((provider) => provider.id)).not.toContain(MP_SAFETY_ID);
      expect(bundle.fallback.chain).toContain(MP_ID);
      expect(bundle.fallback.chain).not.toContain(MP_SAFETY_ID);
    });
  });

  describe("when a VK on a routing policy allowlists a provider the policy omits", () => {
    /** @scenario "The routing policy still narrows the dispatch chain when the allowlist names an omitted provider" */
    it("excludes the policy-omitted provider from dispatch even though the allowlist names it", async () => {
      const bundle = await bundleFor(VK_POLICY_ALLOWLIST_ID);

      const dispatchIds = bundle.providers.map((provider) => provider.id);
      // The allowlist named MP_ID and the policy-omitted provider; only MP_ID
      // survives, because the routing policy keeps the omitted provider out of
      // dispatch regardless of the allowlist. The allowlist narrows within the
      // policy's set, it cannot widen past it.
      expect(dispatchIds).toContain(MP_ID);
      expect(dispatchIds).not.toContain(MP_POLICY_OMITTED_ID);
      expect(bundle.fallback.chain).not.toContain(MP_POLICY_OMITTED_ID);
    });

    /** @scenario "The bundle names why each undispatchable provider was dropped" */
    it("names why each undispatchable provider was dropped, so the gateway can say the reason", async () => {
      const bundle = await bundleFor(VK_POLICY_ALLOWLIST_ID);

      // Routing dropped the policy-omitted provider: scope-reachable and
      // allowed, but not in the policy's own list.
      expect(bundle.routing_excluded_providers).toEqual([
        { id: MP_POLICY_OMITTED_ID, type: "openai" },
      ]);
      // Provider access dropped every scope-reachable dispatchable provider
      // the allowlist leaves out. The non-dispatchable safety provider is not
      // scope-reachable for dispatch, so it is in neither list.
      expect(new Set(bundle.access_excluded_providers.map((provider) => provider.id))).toEqual(
        new Set([
          MP_CUSTOM_ID,
          MP_OPENAI_BASE_ID,
          MP_ANTHROPIC_BASE_ID,
          MP_ANTHROPIC_PLAIN_ID,
          MP_ANTHROPIC_KEYLESS_ID,
        ]),
      );
      expect(bundle.access_excluded_providers.map((provider) => provider.id)).not.toContain(
        MP_SAFETY_ID,
      );
      expect(bundle.routing_policy_name).toBe(`mat-rp-${suffix}`);
    });
  });

  describe("when staff read a key's dispatch chain", () => {
    /** @scenario "The gateway answers a key's dispatch chain from the same resolution its config ships" */
    it("answers the bundle's provider order and the bundle's own exclusions", async () => {
      const vk = await PrismaGatewayVirtualKeyRepository.create(prisma).findById({
        id: VK_POLICY_ALLOWLIST_ID,
        organizationId: ORG_ID,
      });
      const bundle = await materialiser().materialise(vk!);

      const chain = await materialiser().dispatchChain(vk!);

      expect(chain.chain.map((entry) => entry.modelProviderId)).toEqual(bundle.fallback.chain);
      expect(chain.routingExcluded).toEqual(
        bundle.routing_excluded_providers.map(({ id, type }) => ({
          modelProviderId: id,
          provider: type,
        })),
      );
      expect(chain.accessExcluded).toEqual(
        bundle.access_excluded_providers.map(({ id, type }) => ({
          modelProviderId: id,
          provider: type,
        })),
      );
      expect(chain).toMatchObject({
        virtualKeyId: VK_POLICY_ALLOWLIST_ID,
        routingPolicyId: RP_ID,
        routingPolicyName: `mat-rp-${suffix}`,
        providersAllowed: [MP_ID, MP_POLICY_OMITTED_ID],
      });
      expect(JSON.stringify(chain)).not.toContain("sk-");
    });
  });

  describe("when staff read named keys' chains through the gateway", () => {
    /** @scenario "org.gateway_key_chain answers one key's allowlist, routing policy and dispatch chain" */
    it("answers a product-managed key's chain and each named key once", async () => {
      const chains = await keyChains().findKeyDispatchChains({
        organizationId: ORG_ID,
        virtualKeyIds: [VK_LANGY_ID, VK_POLICY_ALLOWLIST_ID, VK_LANGY_ID],
      });

      expect(chains.map((chain) => chain.virtualKeyId).toSorted()).toEqual(
        [VK_LANGY_ID, VK_POLICY_ALLOWLIST_ID].toSorted(),
      );
      expect(chains.find((chain) => chain.virtualKeyId === VK_LANGY_ID)?.purpose).toBe("LANGY");
    });

    /** @scenario "org.gateway_key_chain refuses a key or project outside the organization" */
    it("leaves out another organization's key and an id that names no key", async () => {
      const chains = await keyChains().findKeyDispatchChains({
        organizationId: ORG_ID,
        virtualKeyIds: [VK_OTHER_ORG_ID, `vk-missing-${suffix}`],
      });

      expect(chains).toEqual([]);
    });
  });

  describe("when staff list the keys a project reaches", () => {
    /** @scenario "org.gateway_key_chain answers each key of one project" */
    it("finds keys by project scope and by trace project, product-managed ones too, oldest first", async () => {
      const refs = await keyChains().findVirtualKeysForProject({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
      });

      expect(refs.map((ref) => ref.id).toSorted()).toEqual(
        [VK_NO_RP_ID, VK_POLICY_ALLOWLIST_ID, VK_LANGY_ID, VK_TRACE_ONLY_ID].toSorted(),
      );
      const times = refs.map((ref) => ref.createdAt);
      expect(times).toEqual(times.toSorted((left, right) => left - right));
    });

    /** @scenario "org.gateway_key_chain refuses a key or project outside the organization" */
    it("finds none of the project's keys for another organization", async () => {
      await expect(
        keyChains().findVirtualKeysForProject({
          organizationId: OTHER_ORG_ID,
          projectId: PROJECT_ID,
        }),
      ).resolves.toEqual([]);
    });
  });

  describe("when staff ask which provider rows live keys use", () => {
    const LIVE_ID = `vk-use-live-${suffix}`;
    const past = toDate(nowInstant().subtract({ hours: 1 }));
    const gone = {
      revoked: { status: "REVOKED", revokedAt: past },
      disabled: { status: "DISABLED", disabledAt: past },
      expired: { expiresAt: past },
    } as const;
    const goneIds = Object.keys(gone).map((state) => `vk-use-${state}-${suffix}`);

    beforeAll(async () => {
      const key = (id: string, modelProviderId: string) => ({
        id,
        organizationId: USE_ORG_ID,
        name: id,
        hashedSecret: `hash-${id}`,
        displayPrefix: "lw_vk_live_xxx_7",
        principalUserId: USER_ID,
        createdById: USER_ID,
        config: { providersAllowed: [modelProviderId] },
        scopes: { create: [{ scopeType: "ORGANIZATION" as const, scopeId: USE_ORG_ID }] },
      });
      await prisma.organization.create({
        data: { id: USE_ORG_ID, name: `Mat Use ${suffix}`, slug: `mat-use-${suffix}` },
      });
      for (const id of [MP_USED_ID, MP_UNUSED_ID]) {
        await createProvider({
          id,
          name: id,
          provider: "openai",
          customKeys: { OPENAI_API_KEY: "sk-use-test" },
          organizationId: USE_ORG_ID,
        });
      }
      await prisma.virtualKey.create({ data: key(LIVE_ID, MP_USED_ID) });
      for (const [state, fields] of Object.entries(gone)) {
        await prisma.virtualKey.create({
          data: { ...key(`vk-use-${state}-${suffix}`, MP_UNUSED_ID), ...fields },
        });
      }
    });

    afterAll(async () => {
      await prisma.virtualKeyScope.deleteMany({
        where: { virtualKeyId: { in: [LIVE_ID, ...goneIds] } },
      });
      await prisma.virtualKey.deleteMany({ where: { organizationId: USE_ORG_ID } });
      await prisma.modelProviderScope.deleteMany({
        where: { modelProviderId: { in: [MP_USED_ID, MP_UNUSED_ID] } },
      });
      await prisma.modelProvider.deleteMany({ where: { organizationId: USE_ORG_ID } });
      await prisma.gatewayChangeEvent.deleteMany({ where: { organizationId: USE_ORG_ID } });
      await prisma.organization.deleteMany({ where: { id: USE_ORG_ID } });
    });

    /** @scenario "The gateway answers which provider rows an organization's live keys use" */
    it("answers the row a live key dispatches to, not one only dead keys reach", async () => {
      await expect(
        keyChains().getLiveKeyProviderUse({
          organizationId: USE_ORG_ID,
          modelProviderIds: [MP_UNUSED_ID, MP_USED_ID],
        }),
      ).resolves.toEqual({ usedModelProviderIds: [MP_USED_ID], everyKeyChecked: true });
    });

    /** @scenario "The gateway answers which provider rows an organization's live keys use" */
    it("answers none of them for another organization", async () => {
      await expect(
        keyChains().getLiveKeyProviderUse({
          organizationId: OTHER_ORG_ID,
          modelProviderIds: [MP_UNUSED_ID, MP_USED_ID],
        }),
      ).resolves.toEqual({ usedModelProviderIds: [], everyKeyChecked: true });
    });
  });

  describe("when the ClickHouse spend read does not answer", () => {
    const BUDGET_ID = `bdg-mat-slow-${suffix}`;

    beforeAll(async () => {
      await prisma.gatewayBudget.create({
        data: {
          id: BUDGET_ID,
          name: `Slow spend ${suffix}`,
          organizationId: ORG_ID,
          scopeType: "ORGANIZATION",
          scopeId: ORG_ID,
          window: "MONTH",
          limitUsd: "100.00",
          spentUsd: "12.34",
          onBreach: "BLOCK",
          createdById: USER_ID,
          resetsAt: toDate(nowInstant().add({ milliseconds: 30 * 24 * 60 * 60 * 1000 })),
        },
      });
    });

    afterAll(async () => {
      await prisma.gatewayBudget.deleteMany({ where: { id: BUDGET_ID } });
    });

    /** @scenario "A slow spend read does not hold up the key's config" */
    it("ships the stored spend even when the read ignores its signal", async () => {
      const ignoresSignal = createApiFixture<GatewayBudgetSpendRepository>({
        findSpendForBudgetsAcrossTenantsUntil: () => new Promise(() => undefined),
      });
      const startedAt = nowInstant().epochMilliseconds;

      const bundle = await bundleFor(VK_NO_RP_ID, ignoresSignal);

      expect(nowInstant().epochMilliseconds - startedAt).toBeLessThan(
        CONFIG_SPEND_READ_TIMEOUT_MS + 3_000,
      );
      const budget = bundle.budgets.find((b) => b.id === BUDGET_ID);
      expect(budget?.spent_micro_usd).toBe(12_340_000);
    });

    /** @scenario "A slow spend read does not hold up the key's config" */
    it("ships the stored spend within the deadline and cancels the read", async () => {
      let readSignal: AbortSignal | undefined;
      const hangingSpendRead = createApiFixture<GatewayBudgetSpendRepository>({
        findSpendForBudgetsAcrossTenantsUntil: ({ signal }) =>
          new Promise((_resolve, reject) => {
            readSignal = signal;
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      });
      const startedAt = nowInstant().epochMilliseconds;

      const bundle = await bundleFor(VK_NO_RP_ID, hangingSpendRead);

      expect(nowInstant().epochMilliseconds - startedAt).toBeLessThan(
        CONFIG_SPEND_READ_TIMEOUT_MS + 3_000,
      );
      const budget = bundle.budgets.find((b) => b.id === BUDGET_ID);
      expect(budget?.spent_micro_usd).toBe(12_340_000);
      expect(readSignal?.aborted).toBe(true);
    });
  });
});
