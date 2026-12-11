/**
 * A turn's worker credentials, composed from the module's config, the gateway and project secrets.
 * @vitest-environment node
 * @see specs/langy/langy-internal-control-plane.feature
 * @see modules/langy/specs/langy-virtual-key.feature
 * @see specs/langy/team-conversation.feature
 */
import { RUN_KEY_MAX_REMAINING_MS } from "@langwatch/api-key-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import {
  LANGY_TEAM_KEY_PERMISSIONS,
  LangyCredentialResolutionError,
  type LangyConversationVisibility,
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
    teamKeys: { mintRunKey: vi.fn() },
    teamAccess: { isTeamMember: vi.fn() },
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

/** A turn's key, team or private, for a person who is or is not on the project's team. */
function keysFor({ isTeamMember }: { isTeamMember: boolean }) {
  const mintRunKey = vi.fn(async () => "team-key");
  const mint = vi.fn(async () => ({ token: "person-key", apiKeyId: "person-key-id" }));
  const isMember = vi.fn(async () => isTeamMember);
  const service = LangyCredentialService.create({
    repository: createApiFixture<LangyCredentialRepository>({
      getProject: async () => ({ organizationId: "org_1" }),
    }),
    sessionKeys: createApiFixture<LangySessionKeyMintingService>({ mint }),
    teamKeys: { mintRunKey },
    teamAccess: { isTeamMember: isMember },
    virtualKeys: { provision: async () => "vk" },
    github: { enabled: false, findTurnTokens: async () => [] },
    runtime: {
      workerCallbackUrl: PUBLIC_ORIGIN,
      workerGatewayBaseUrl: GATEWAYS.gatewayInternalUrl,
      mirrorProjectId: undefined,
    },
  });
  const session = { user: { id: "user_1" } };
  const provision = (visibility?: LangyConversationVisibility) =>
    service.getOrProvision({
      projectId: "project_1",
      session,
      ...(visibility ? { visibility } : {}),
    });

  return { provision, session, mintRunKey, mint, isMember };
}

describe("LangyCredentialService", () => {
  describe("when a team member's turn runs in a team conversation", () => {
    /** @scenario "A team turn runs on a key held to its project" */
    it("runs on a key nobody owns, held to the project, that reads and writes there", async () => {
      const { provision, mintRunKey, mint } = keysFor({ isTeamMember: true });

      const credentials = await provision("team");

      expect(credentials.langwatchApiKey).toBe("team-key");
      expect(credentials).not.toHaveProperty("langwatchApiKeyId");
      expect(mintRunKey).toHaveBeenCalledWith({
        userId: null,
        projectId: "project_1",
        permissions: [...LANGY_TEAM_KEY_PERMISSIONS],
        minRemainingMs: RUN_KEY_MAX_REMAINING_MS,
      });
      expect(LANGY_TEAM_KEY_PERMISSIONS).toEqual(
        expect.arrayContaining(["traces:view", "traces:create"]),
      );
      expect(mint).not.toHaveBeenCalled();
    });
  });

  describe("when a turn runs in a private conversation", () => {
    /** @scenario "A private turn runs on the person's own access" */
    it("runs on the person's own session key and never asks for the team key", async () => {
      const { provision, session, mintRunKey, mint, isMember } = keysFor({ isTeamMember: true });

      await expect(provision("private")).resolves.toMatchObject({
        langwatchApiKey: "person-key",
        langwatchApiKeyId: "person-key-id",
      });
      await expect(provision()).resolves.toMatchObject({ langwatchApiKey: "person-key" });
      expect(mint).toHaveBeenCalledWith({
        session,
        projectId: "project_1",
        organizationId: "org_1",
      });
      expect(mintRunKey).not.toHaveBeenCalled();
      expect(isMember).not.toHaveBeenCalled();
    });
  });

  describe("when a person who is not on the team asks for a team turn", () => {
    /** @scenario "A custom role that lacks one permission of the team key is not a team member" */
    it("refuses the team key, and still provisions their private turn", async () => {
      const { provision, mintRunKey } = keysFor({ isTeamMember: false });

      await expect(provision("team")).rejects.toBeInstanceOf(LangyCredentialResolutionError);
      expect(mintRunKey).not.toHaveBeenCalled();
      await expect(provision("private")).resolves.toMatchObject({ langwatchApiKey: "person-key" });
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
