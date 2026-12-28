/**
 * A turn's worker credentials, composed from the module's config, the gateway and project secrets.
 * @vitest-environment node
 * @see specs/langy/langy-internal-control-plane.feature
 * @see modules/langy/specs/langy-virtual-key.feature
 * @see specs/langy/team-conversation.feature
 */
import {
  isLangyTeamApiKey,
  RUN_KEY_MAX_REMAINING_MS,
  type CreateHeldApiKeyInput,
} from "@langwatch/api-key-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import {
  LANGY_TEAM_KEY_PERMISSIONS,
  LangyCredentialResolutionError,
  type LangyServerConfig,
} from "@langwatch/langy-contract";
import type { SecretApi } from "@langwatch/secret-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { storedLangyKey } from "../../features/session-key/services/__tests__/langy-virtual-key.fixture.ts";
import { LangyVirtualKeyGatewayService } from "../../features/session-key/services/langy-virtual-key-gateway.service.ts";
import type { LangyCredentialRepository } from "../../repositories/langy-credential.repository.ts";
import { langyWorkerRuntimeOf } from "../../rules/langy-worker-runtime.rules.ts";
import { LangyCredentialService } from "../langy-credential.service.ts";
import type { LangySessionKeyMintingService } from "../langy-credential.service.ts";
import { LANGY_TEAM_READ, type LangyTeamReadAnswer } from "../langy-team-read-gate.service.ts";

const NO_ADDRESSES: LangyServerConfig = {
  agentUrl: undefined,
  workerCallbackUrl: undefined,
  workerGatewayUrl: undefined,
  mirrorProjectId: undefined,
  gatewayInternalUrl: undefined,
  gatewayPublicUrl: undefined,
  gatewayLegacyUrl: undefined,
  publicBaseUrl: undefined,
};

const PUBLIC_ORIGIN = "https://app.example.test";
const GATEWAYS = {
  gatewayInternalUrl: "http://gateway.internal:5563",
  gatewayPublicUrl: "https://gateway.example.test",
  gatewayLegacyUrl: "https://legacy.example.test",
};

/** The credentials a turn's worker is handed, over `config` as LangyModule composes them. */
function credentialsFor(config: Partial<LangyServerConfig>) {
  const composed = { ...NO_ADDRESSES, ...config };
  return LangyCredentialService.create({
    repository: createApiFixture<LangyCredentialRepository>({
      getProject: async () => ({ organizationId: "org_1" }),
    }),
    sessionKeys: createApiFixture<LangySessionKeyMintingService>(),
    teamKeys: { createHeld: vi.fn() },
    teamKeyBindings: { saveKeyBinding: vi.fn() },
    virtualKeys: LangyVirtualKeyGatewayService.create({
      secrets: createApiFixture<SecretApi>({
        getReserved: async () => ({ state: "readable", value: "vk-stored" }),
      }),
      gateway: createApiFixture<GatewayApi>({
        findVirtualKeyBySecret: async () => storedLangyKey(),
      }),
    }),
    github: { enabled: false, findTurnTokens: () => Promise.resolve([]) },
    runtime: langyWorkerRuntimeOf({ config: composed, publicBaseUrl: composed.publicBaseUrl }),
  }).getOrProvision({
    projectId: "project_1",
    session: { user: { id: "user_1" } },
    mintSessionKey: false,
  });
}

/**
 * The api-key contract's held mint: one key per `holdKey`, with the owner, scope and permissions
 * the caller asked for, and the binding each key was given.
 */
function teamKeyStore() {
  const keys = new Map<string, CreateHeldApiKeyInput["key"]>();
  const conversationOf = new Map<string, unknown>();
  const createHeld = vi.fn(async ({ holdKey, key }: CreateHeldApiKeyInput) => {
    const created = !keys.has(holdKey);
    keys.set(holdKey, key);
    return { token: `token:${holdKey}`, apiKeyId: `id:${holdKey}`, created };
  });
  const saveKeyBinding = vi.fn(
    async ({ apiKeyId, binding }: { apiKeyId: string; binding: unknown }) =>
      void conversationOf.set(apiKeyId, binding),
  );
  return {
    createHeld,
    saveKeyBinding,
    keyOf: (token: string) => keys.get(token.replace("token:", "")),
    conversationOf: (token: string) => conversationOf.get(token.replace("token:", "id:")),
  };
}

/** A turn's key, team or private, for a person the turn's team answer puts on or off the team. */
function keysFor({ team }: { team: LangyTeamReadAnswer }) {
  const { createHeld, saveKeyBinding, keyOf, conversationOf } = teamKeyStore();
  const mint = vi.fn(async () => ({ token: "person-key", apiKeyId: "person-key-id" }));
  const service = LangyCredentialService.create({
    repository: createApiFixture<LangyCredentialRepository>({
      getProject: async () => ({ organizationId: "org_1" }),
    }),
    sessionKeys: createApiFixture<LangySessionKeyMintingService>({ mint }),
    teamKeys: { createHeld },
    teamKeyBindings: { saveKeyBinding },
    virtualKeys: { provision: async () => "vk" },
    github: { enabled: false, findTurnTokens: async () => [] },
    runtime: {
      workerCallbackUrl: PUBLIC_ORIGIN,
      workerGatewayBaseUrl: GATEWAYS.gatewayInternalUrl,
      mirrorProjectId: undefined,
    },
  });
  const session = { user: { id: "user_1" } };
  const provision = () => service.getOrProvision({ projectId: "project_1", session });
  const mintTeamKey = (conversation = { id: "conv_1", turnId: "turn_1" }) =>
    service.mintTeamTurnKey({
      projectId: "project_1",
      organizationId: "org_1",
      userId: session.user.id,
      conversation,
      team,
    });

  return { provision, mintTeamKey, session, createHeld, keyOf, conversationOf, mint };
}

describe("LangyCredentialService", () => {
  describe("when a team member's team turn asks for its key", () => {
    /** @scenario "A team turn runs on a key held to its project" */
    it("mints a key nobody owns, held to the project, that reads and writes there", async () => {
      const { mintTeamKey, createHeld, keyOf, mint } = keysFor({ team: LANGY_TEAM_READ.MEMBER });

      const { token } = await mintTeamKey();

      expect(keyOf(token)).toMatchObject({
        userId: null,
        organizationId: "org_1",
        isSystemManaged: true,
        permissionMode: "restricted",
        bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: "project_1" }],
        permissions: [...LANGY_TEAM_KEY_PERMISSIONS],
      });
      expect(keyOf(token)).toSatisfy(isLangyTeamApiKey);
      expect(createHeld).toHaveBeenCalledWith(
        expect.objectContaining({ minRemainingMs: RUN_KEY_MAX_REMAINING_MS }),
      );
      expect(LANGY_TEAM_KEY_PERMISSIONS).toEqual(
        expect.arrayContaining(["traces:view", "traces:create"]),
      );
      expect(mint).not.toHaveBeenCalled();
    });

    /** @scenario "A team conversation's key names the conversation its cards show in" */
    it("binds one key to each conversation, on the turn that runs now", async () => {
      const { mintTeamKey, conversationOf } = keysFor({ team: LANGY_TEAM_READ.MEMBER });

      const first = await mintTeamKey({ id: "conv_1", turnId: "turn_1" });
      const next = await mintTeamKey({ id: "conv_1", turnId: "turn_2" });
      const other = await mintTeamKey({ id: "conv_2", turnId: "turn_9" });

      expect(next.token).toBe(first.token);
      expect(other.token).not.toBe(first.token);
      expect(conversationOf(next.token)).toEqual({
        projectId: "project_1",
        conversationId: "conv_1",
        turnId: "turn_2",
      });
      expect(conversationOf(other.token)).toMatchObject({ conversationId: "conv_2" });
    });
  });

  describe("when a private turn's credentials mint their own key", () => {
    it("mints the person's own session key and never asks for the team key", async () => {
      const { provision, session, createHeld, mint } = keysFor({ team: LANGY_TEAM_READ.MEMBER });

      await expect(provision()).resolves.toMatchObject({
        langwatchApiKey: "person-key",
        langwatchApiKeyId: "person-key-id",
      });
      expect(mint).toHaveBeenCalledWith({
        session,
        projectId: "project_1",
        organizationId: "org_1",
      });
      expect(createHeld).not.toHaveBeenCalled();
    });
  });

  describe("when a person who is not on the team asks for a team turn", () => {
    /** @scenario "A custom role that lacks one permission of the team key is not a team member" */
    it("refuses the team key, and still provisions their private turn", async () => {
      const { provision, mintTeamKey, createHeld } = keysFor({ team: LANGY_TEAM_READ.NOT_MEMBER });

      await expect(mintTeamKey()).rejects.toBeInstanceOf(LangyCredentialResolutionError);
      expect(createHeld).not.toHaveBeenCalled();
      await expect(provision()).resolves.toMatchObject({ langwatchApiKey: "person-key" });
    });

    it("refuses the team key where team Langy is not released", async () => {
      const { mintTeamKey, createHeld } = keysFor({ team: LANGY_TEAM_READ.NO_TEAM });

      await expect(mintTeamKey()).rejects.toBeInstanceOf(LangyCredentialResolutionError);
      expect(createHeld).not.toHaveBeenCalled();
    });
  });

  describe("when a turn's credentials are composed", () => {
    /** @scenario "The worker calls back on the deployment's public origin unless told otherwise" */
    it("calls back on the public origin, and on the override when one is set", async () => {
      await expect(
        credentialsFor({ publicBaseUrl: PUBLIC_ORIGIN, ...GATEWAYS }),
      ).resolves.toMatchObject({ langwatchEndpoint: PUBLIC_ORIGIN });
      await expect(
        credentialsFor({
          publicBaseUrl: PUBLIC_ORIGIN,
          workerCallbackUrl: "http://host.docker.internal:5560",
          ...GATEWAYS,
        }),
      ).resolves.toMatchObject({ langwatchEndpoint: "http://host.docker.internal:5560" });
    });

    /** @scenario "The worker reaches the gateway at its internal address before its public one" */
    it("hands the worker the gateway's internal address, and the override over both", async () => {
      await expect(
        credentialsFor({ publicBaseUrl: PUBLIC_ORIGIN, ...GATEWAYS }),
      ).resolves.toMatchObject({ gatewayBaseUrl: "http://gateway.internal:5563/v1" });
      await expect(
        credentialsFor({
          publicBaseUrl: PUBLIC_ORIGIN,
          ...GATEWAYS,
          workerGatewayUrl: "http://host.docker.internal:5563",
        }),
      ).resolves.toMatchObject({ gatewayBaseUrl: "http://host.docker.internal:5563/v1" });
      await expect(
        credentialsFor({
          publicBaseUrl: PUBLIC_ORIGIN,
          gatewayLegacyUrl: "https://legacy.example.test",
        }),
      ).resolves.toMatchObject({ gatewayBaseUrl: "https://legacy.example.test/v1" });
    });
  });

  describe("given the process composes Langy with the gateway and project secrets", () => {
    /** @scenario "A conversation's credentials resolve once the project's Langy key is provisioned" */
    it("hands out the project's Langy key rather than refusing that Langy is not enabled", async () => {
      await expect(
        credentialsFor({ publicBaseUrl: PUBLIC_ORIGIN, ...GATEWAYS }),
      ).resolves.toMatchObject({ llmVirtualKey: "vk-stored" });
    });
  });
});
