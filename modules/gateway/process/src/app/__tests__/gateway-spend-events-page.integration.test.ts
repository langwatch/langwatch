/**
 * @vitest-environment node
 * `GatewayModule.listSpendEventsPage` over its memory twins: filters, cursor and page size reach
 * the ledger read, virtual-key display names resolve, and a project with no organization is
 * refused, so REST and tRPC agree.
 */
import { GatewayOrganizationNotFoundError } from "@langwatch/gateway-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  memorySpendStateSeed,
  memoryVirtualKeySeed,
} from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { MemoryGatewayChannels } from "../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { GatewayModule } from "../gateway.app.ts";

/** A peer that answers nothing: the composition resolves it, no test call reaches it. */
function peer(name: string): never {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property === "symbol") return undefined;
        throw new Error(`The ${name} peer was called for "${String(property)}".`);
      },
    },
  ) as never;
}

const PROJECT_ID = "project_1";
/** A project the project module knows of no organization for. */
const ORPHANED_PROJECT_ID = "project_orphaned";

/** Each project's organization; a project missing here has none. */
const ORGANIZATION_OF: Readonly<Record<string, string>> = { [PROJECT_ID]: "org_1" };

/** One settled request on the ledger: its id, the key it was spent through, and when. */
type SeededEvent = { gatewayRequestId: string; virtualKeyId: string; occurredAt: string };

const EVENT: SeededEvent = {
  gatewayRequestId: "req_1",
  virtualKeyId: "vk_1",
  occurredAt: "2026-07-20T12:00:00Z",
};

async function seededRepositories({ events }: { events: readonly SeededEvent[] }) {
  const repositories = MemoryGatewayRepositories.create();
  await repositories.virtualKeys.create(
    memoryVirtualKeySeed({ id: "vk_1", name: "Customer A key", organizationId: "org_1" }),
  );
  await repositories.spendEvents.upsertFromFold(
    events.map(({ gatewayRequestId, virtualKeyId, occurredAt }) => ({
      tenantId: PROJECT_ID,
      gatewayRequestId,
      state: memorySpendStateSeed({
        virtualKeyId,
        occurredAtMs: Temporal.Instant.from(occurredAt).epochMilliseconds,
      }),
    })),
  );
  return repositories;
}

/** No handle is ever resolved through it in these tests. */
const noSecrets = new ScopedSecrets(async (_handle, build) => build(undefined));

/** The gateway over memory twins holding `events`. */
async function gatewayApp({ events = [EVENT] }: { events?: readonly SeededEvent[] } = {}) {
  return GatewayModule.create({
    channels: MemoryGatewayChannels.create(),
    dependencies: {
      authz: peer("authz"),
      projects: createApiFixture<ProjectApi>({
        findOrganizationId: async (projectId) => ORGANIZATION_OF[projectId],
      }),
      evaluators: peer("evaluators"),
      evaluations: peer("evaluations"),
      monitors: peer("monitors"),
      organizations: peer("organizations"),
      featureFlags: peer("featureFlags"),
      modelProviders: peer("modelProviders"),
      traces: peer("traces"),
      oneTimeReveals: peer("oneTimeReveals"),
      apiKeys: peer("apiKeys"),
      licensing: peer("licensing"),
      instantEvalJudge: peer("instantEvalJudge"),
      dataPrivacy: peer("dataPrivacy"),
    },
    repositories: await seededRepositories({ events }),
    config: {
      foldCacheTtlSeconds: 300,
      spendSettlementGraceMs: void 0,
      internalUrl: void 0,
      controlPlaneUrl: void 0,
      publicBaseUrl: void 0,
      baseUrl: undefined,
      publicUrl: undefined,
      isSaas: false,
      nodeEnvironment: void 0,
      allowLoopbackVoiceProviders: false,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      configSealingPublicKey: undefined,
      internalStrict: false,
    },
    resources: new ResourceScope(),
    secrets: noSecrets,
  });
}

/** The system reader sees every key, so these pin the page's wiring alone. */
const BASE_INPUT = {
  reader: { kind: "system" } as const,
  projectId: PROJECT_ID,
  fromMs: Date.parse("2026-07-01T00:00:00Z"),
  toMs: Date.parse("2026-07-29T00:00:00Z"),
};

describe("GatewayModule.listSpendEventsPage", () => {
  describe("given a page request carrying filters, a page size and a cursor", () => {
    /** Newest first: vk_1's two requests either side of one through vk_2. */
    const events: readonly SeededEvent[] = [
      { gatewayRequestId: "req_new", virtualKeyId: "vk_1", occurredAt: "2026-07-20T12:00:00Z" },
      { gatewayRequestId: "req_other", virtualKeyId: "vk_2", occurredAt: "2026-07-20T11:00:00Z" },
      { gatewayRequestId: "req_old", virtualKeyId: "vk_1", occurredAt: "2026-07-20T10:00:00Z" },
    ];
    const filters = { virtualKeyIds: ["vk_1"], models: ["gpt-5"] };

    /** @scenario Ledger filters and cursor pass through to the repository page read */
    it("reads the filtered rows a page at a time, walking on from the cursor", async () => {
      const app = await gatewayApp({ events });

      const first = await app.listSpendEventsPage({ ...BASE_INPUT, filters, limit: 1 });
      const second = await app.listSpendEventsPage({
        ...BASE_INPUT,
        filters,
        limit: 1,
        ...(first.nextCursor ? { cursor: first.nextCursor } : {}),
      });

      expect(first.rows.map((row) => row.gatewayRequestId)).toEqual(["req_new"]);
      expect(first.nextCursor).not.toBeNull();
      expect(second.rows.map((row) => row.gatewayRequestId)).toEqual(["req_old"]);
    });
  });

  describe("given rows naming a virtual key", () => {
    /** @scenario Ledger rows resolve virtual key display names */
    /** @scenario Virtual key rows are read only through the gateway feature */
    /** @scenario "A compatibility transport resolves a project's organization" */
    it("resolves virtual-key display names alongside the rows", async () => {
      const result = await (await gatewayApp()).listSpendEventsPage(BASE_INPUT);

      expect(result.rows).toHaveLength(1);
      expect(result.virtualKeyNames).toEqual({ vk_1: "Customer A key" });
      expect(result.clickHouseDisabled).toBe(false);
    });
  });

  describe("given a page naming no keys", () => {
    it("names no key", async () => {
      const app = await gatewayApp({ events: [{ ...EVENT, virtualKeyId: "" }] });

      const result = await app.listSpendEventsPage(BASE_INPUT);

      expect(result.rows).toHaveLength(1);
      expect(result.virtualKeyNames).toEqual({});
    });
  });

  describe("when the project resolves to no organization", () => {
    /** @scenario "A project that resolves to no organization is refused rather than listed unfiltered" */
    /** @scenario "A compatibility transport resolves a project's organization" */
    it("refuses the page", async () => {
      const app = await gatewayApp();

      await expect(
        app.listSpendEventsPage({ ...BASE_INPUT, projectId: ORPHANED_PROJECT_ID }),
      ).rejects.toBeInstanceOf(GatewayOrganizationNotFoundError);
    });

    /** @scenario "The spend event list leaves out another member's personal-key events" */
    it("refuses a member's page the same way, rather than leaving no key out", async () => {
      const app = await gatewayApp();

      await expect(
        app.listSpendEventsPage({
          ...BASE_INPUT,
          projectId: ORPHANED_PROJECT_ID,
          reader: { kind: "member", userId: "usr_1" },
        }),
      ).rejects.toBeInstanceOf(GatewayOrganizationNotFoundError);
    });
  });
});
