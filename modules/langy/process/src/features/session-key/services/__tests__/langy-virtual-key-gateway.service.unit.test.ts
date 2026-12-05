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
  /** A racing turn's secret, written over this call's own replace as it lands. */
  racer?: string;
  storedKey?: GatewayPresentedVirtualKey | null;
  revokeFails?: boolean;
  lookupFails?: boolean;
  storeFails?: boolean;
}) {
  const values: Record<string, string> = { ...input.stored };
  const statuses = new Map<string, "ACTIVE" | "REVOKED">();
  const mints: GatewayVirtualKeyCreateCommand[] = [];
  const writes: CreateReservedSecretInput[] = [];
  const replaces: CreateReservedSecretInput[] = [];
  const lookups: string[] = [];
  const revokes: string[] = [];
  const secrets = createApiFixture<SecretApi>({
    getValues: async () => ({ ...values }),
    createReserved: async (write) => {
      writes.push(write);
      if (input.storeFails) throw new Error("secret store unavailable");
      values[write.name] ??= input.winner ?? write.value;
      return { value: values[write.name] ?? write.value };
    },
    // The real service's compare-and-swap: a write lands only over the value it replaces.
    replaceReserved: async (write) => {
      replaces.push(write);
      if (input.storeFails) throw new Error("secret store unavailable");
      if (input.racer) values[write.name] = input.racer;
      if (values[write.name] === write.replacing) values[write.name] = write.value;
      return { value: values[write.name] ?? write.value };
    },
  });
  const gateway = createApiFixture<GatewayApi>({
    findVirtualKeyBySecret: async (secret) => {
      lookups.push(secret);
      if (input.lookupFails) throw new Error("gateway unavailable");
      return input.storedKey === undefined ? storedLangyKey() : input.storedKey;
    },
    createVirtualKey: async (command) => {
      mints.push(command);
      const nth = mints.length;
      const minted = mintedLangyKey(
        nth === 1 ? "vk-secret-minted" : `vk-secret-minted-${nth}`,
        `vk_${nth}`,
      );
      statuses.set(minted.virtualKey.id, "ACTIVE");
      return minted;
    },
    revokeManagedVirtualKey: async ({ id }) => {
      revokes.push(id);
      if (input.revokeFails) throw new Error("gateway unavailable");
      if (statuses.has(id)) statuses.set(id, "REVOKED");
    },
  });

  return {
    values,
    mints,
    writes,
    replaces,
    lookups,
    revokes,
    statuses,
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
          replacing: "vk-stored",
          actorId: "user_1",
        },
      ]);
      expect(writes).toEqual([]);
    });
  });

  describe("when another caller stored a key first", () => {
    /** @scenario "Two first chats racing on one project agree on one key" */
    it("answers the key that was stored first and revokes its own", async () => {
      const { service, statuses } = setup({ winner: "vk-secret-winner" });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-winner");
      expect(statuses.get("vk_1")).toBe("REVOKED");
    });
  });

  describe("when another turn's replacement lands over this turn's", () => {
    /** @scenario "Two turns replacing a revoked Langy key agree on one key" */
    it("answers the stored key and revokes the one it minted", async () => {
      const { service, statuses } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        storedKey: storedLangyKey({ status: "REVOKED", revokedAt: LANGY_KEY_CREATED_AT }),
        racer: "vk-secret-racer",
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-racer");
      expect(statuses.get("vk_1")).toBe("REVOKED");
    });
  });

  describe("when this turn's replacement is the one stored", () => {
    /** @scenario "A revoked Langy key is replaced on the next turn" */
    it("keeps the key it minted live", async () => {
      const { service, statuses } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        storedKey: null,
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(statuses.get("vk_1")).toBe("ACTIVE");
    });
  });

  describe("when two turns see the same dead key and replace it at once", () => {
    /** @scenario "Two turns replacing a revoked Langy key agree on one key" */
    it("ends with one stored key, and the loser's minted key revoked", async () => {
      const { service, statuses, values } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-dead" },
        storedKey: null,
      });

      const answers = await Promise.all([
        service.provision(PROVISION),
        service.provision(PROVISION),
      ]);

      expect(answers).toEqual(["vk-secret-minted", "vk-secret-minted"]);
      expect(values[LANGY_VK_SECRET_NAME]).toBe("vk-secret-minted");
      expect(statuses.get("vk_1")).toBe("ACTIVE");
      expect(statuses.get("vk_2")).toBe("REVOKED");
    });
  });

  describe("when revoking the key it minted fails", () => {
    /** @scenario "A failed revoke of an unstored Langy key does not fail the turn" */
    it("still answers the stored key", async () => {
      const { service } = setup({ winner: "vk-secret-winner", revokeFails: true });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-winner");
    });
  });

  describe("when the gateway cannot check the stored key", () => {
    /** @scenario "A failed check of the stored Langy key does not fail the turn" */
    it("answers the stored key, minting nothing", async () => {
      const { service, mints, replaces } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        lookupFails: true,
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-stored");
      expect(mints).toEqual([]);
      expect(replaces).toEqual([]);
    });
  });

  describe("when storing the key it minted fails", () => {
    /** @scenario "A Langy key minted but not stored is revoked when the store fails" */
    it.each([
      ["first mint", {}],
      ["replacement", { stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" }, storedKey: null }],
    ])("revokes the minted key and rethrows on a %s", async (_case, extra) => {
      const { service, revokes } = setup({ ...extra, storeFails: true });

      await expect(service.provision(PROVISION)).rejects.toThrow("secret store unavailable");
      expect(revokes).toEqual(["vk_1"]);
    });

    /** @scenario "A Langy key minted but not stored is revoked when the store fails" */
    it("rethrows the store's error even when the revoke fails too", async () => {
      const { service } = setup({ storeFails: true, revokeFails: true });

      await expect(service.provision(PROVISION)).rejects.toThrow("secret store unavailable");
    });
  });

  describe("when the replaced key was disabled or expired rather than revoked", () => {
    const stored = { [LANGY_VK_SECRET_NAME]: "vk-stored" };

    /** @scenario "A replaced Langy key that was disabled is revoked" */
    it.each([
      ["disabled", storedLangyKey({ status: "DISABLED", disabledAt: LANGY_KEY_CREATED_AT })],
      ["expired", storedLangyKey({ expiresAt: LANGY_KEY_CREATED_AT })],
    ])("revokes the old %s key after the replacement is stored", async (_case, storedKey) => {
      const { service, revokes } = setup({ stored, storedKey });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(revokes).toEqual(["vk_stored"]);
    });

    /** @scenario "A replaced Langy key that was disabled is revoked" */
    it("still answers the replacement when revoking the old key fails", async () => {
      const { service, revokes } = setup({
        stored,
        storedKey: storedLangyKey({ status: "DISABLED", disabledAt: LANGY_KEY_CREATED_AT }),
        revokeFails: true,
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(revokes).toEqual(["vk_stored"]);
    });
  });

  describe("when the replaced key is already revoked or unknown to the gateway", () => {
    /** @scenario "A revoked or unknown stored Langy key is not revoked again" */
    it.each([
      ["revoked", storedLangyKey({ status: "REVOKED", revokedAt: LANGY_KEY_CREATED_AT })],
      ["unknown", null],
    ])("requests no revoke for the old %s key", async (_case, storedKey) => {
      const { service, revokes } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        storedKey,
      });

      await service.provision(PROVISION);

      expect(revokes).toEqual([]);
    });
  });
});
