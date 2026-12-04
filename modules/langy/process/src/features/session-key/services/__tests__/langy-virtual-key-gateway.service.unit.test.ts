import type {
  GatewayApi,
  GatewayPresentedVirtualKey,
  GatewayVirtualKeyCreateCommand,
} from "@langwatch/gateway-contract";
import {
  LANGY_VK_SECRET_NAME,
  type CreateReservedSecretInput,
  type SecretApi,
} from "@langwatch/secret-contract";
/**
 * @vitest-environment node
 * @see modules/langy/specs/langy-virtual-key.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { LangyVirtualKeyGatewayService } from "../langy-virtual-key-gateway.service.ts";
import {
  LANGY_KEY_CREATED_AT,
  mintedLangyKey,
  storedLangyKey,
} from "./langy-virtual-key.fixture.ts";

function setup(input: {
  stored?: Record<string, string>;
  winner?: string;
  storedKey?: GatewayPresentedVirtualKey | null;
}) {
  const mints: GatewayVirtualKeyCreateCommand[] = [];
  const writes: CreateReservedSecretInput[] = [];
  const replaces: CreateReservedSecretInput[] = [];
  const lookups: string[] = [];
  const secrets = createApiFixture<SecretApi>({
    getValues: async () => input.stored ?? {},
    createReserved: async (write) => {
      writes.push(write);
      return { value: input.winner ?? write.value };
    },
    replaceReserved: async (write) => {
      replaces.push(write);
    },
  });
  const gateway = createApiFixture<GatewayApi>({
    findVirtualKeyBySecret: async (secret) => {
      lookups.push(secret);
      return input.storedKey === undefined ? storedLangyKey() : input.storedKey;
    },
    createVirtualKey: async (command) => {
      mints.push(command);
      return mintedLangyKey("vk-secret-minted");
    },
  });

  return {
    mints,
    writes,
    replaces,
    lookups,
    service: LangyVirtualKeyGatewayService.create({ secrets, gateway }),
  };
}

const PROVISION = { projectId: "project_1", organizationId: "org_1", actorUserId: "user_1" };

describe("LangyVirtualKeyGatewayService", () => {
  describe("given the project has no Langy key yet", () => {
    /** @scenario "Langy mints its project's gateway key on first need and keeps it" */
    it("mints a product-managed key scoped to the project and stores its secret", async () => {
      const { service, mints, writes } = setup({});

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(mints).toEqual([
        {
          organizationId: "org_1",
          name: "Langy",
          description: "Auto-provisioned virtual key for the Langy in-product assistant.",
          principalUserId: null,
          scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
          actorUserId: "user_1",
          purpose: "LANGY",
        },
      ]);
      expect(writes).toEqual([
        {
          projectId: "project_1",
          name: LANGY_VK_SECRET_NAME,
          value: "vk-secret-minted",
          actorId: "user_1",
        },
      ]);
    });
  });

  describe("given the project already stores a Langy key the gateway still serves", () => {
    /** @scenario "A project's stored Langy key is reused, never minted again" */
    it("answers the stored key, minting and writing nothing", async () => {
      const { service, mints, writes, replaces, lookups } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-stored");
      expect(lookups).toEqual(["vk-stored"]);
      expect(mints).toEqual([]);
      expect(writes).toEqual([]);
      expect(replaces).toEqual([]);
    });

    /** @scenario "A project's stored Langy key is reused, never minted again" */
    it("answers a key whose expiry is still ahead", async () => {
      const { service, mints } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        storedKey: storedLangyKey({ expiresAt: Temporal.Instant.from("2999-01-01T00:00:00Z") }),
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-stored");
      expect(mints).toEqual([]);
    });
  });

  describe("given the project's stored Langy key no longer serves", () => {
    /** @scenario "A revoked Langy key is replaced on the next turn" */
    it.each([
      ["revoked", storedLangyKey({ status: "REVOKED", revokedAt: LANGY_KEY_CREATED_AT })],
      ["disabled", storedLangyKey({ status: "DISABLED", disabledAt: LANGY_KEY_CREATED_AT })],
      ["expired", storedLangyKey({ expiresAt: LANGY_KEY_CREATED_AT })],
      ["unknown to the gateway", null],
    ])("mints a new key and replaces the stored secret when it is %s", async (_case, storedKey) => {
      const { service, mints, writes, replaces } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        storedKey,
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(mints).toEqual([
        expect.objectContaining({
          organizationId: "org_1",
          principalUserId: null,
          scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
          purpose: "LANGY",
        }),
      ]);
      expect(replaces).toEqual([
        {
          projectId: "project_1",
          name: LANGY_VK_SECRET_NAME,
          value: "vk-secret-minted",
          actorId: "user_1",
        },
      ]);
      expect(writes).toEqual([]);
    });
  });

  describe("when another caller stored a key first", () => {
    /** @scenario "Two first chats racing on one project agree on one key" */
    it("answers the key that was stored first", async () => {
      const { service } = setup({ winner: "vk-secret-winner" });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-winner");
    });
  });
});
