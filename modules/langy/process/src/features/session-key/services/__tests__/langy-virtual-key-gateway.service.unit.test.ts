import type {
  GatewayApi,
  GatewayPresentedVirtualKey,
  GatewayVirtualKeyCreateCommand,
  GatewayVirtualKeyOpsFacts,
} from "@langwatch/gateway-contract";
import {
  LANGY_VK_SECRET_NAME,
  SecretUnreadableError,
  type CreateReservedSecretInput,
  type SecretApi,
} from "@langwatch/secret-contract";
/**
 * @vitest-environment node
 * @see modules/langy/specs/langy-virtual-key.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { LangyVirtualKeyGatewayService } from "../langy-virtual-key-gateway.service.ts";
import {
  LANGY_KEY_CREATED_AT,
  mintedLangyKey,
  storedLangyKey,
} from "./langy-virtual-key.fixture.ts";

/** A key the gateway lists for the project; unless told otherwise it fills Langy's own slot. */
type ProjectKey = Partial<GatewayVirtualKeyOpsFacts> & { id: string; createdAt?: number };

const OWN_SLOT = {
  organizationId: "org_1",
  purpose: "LANGY",
  principalUserId: null,
  scopes: [{ scopeType: "PROJECT", scopeId: "project_1" }],
} as const;

/** The read failures a fixture can be told to raise, kept out of `setup` to bound its size. */
function assertReadable({
  input,
  name,
  wrote,
}: {
  input: { refused?: boolean; rereadFails?: boolean };
  name: string;
  wrote: boolean;
}) {
  if (input.refused) throw new SecretUnreadableError(name);
  if (input.rereadFails && wrote) throw new Error("secret store unavailable");
}

function setup(input: {
  stored?: Record<string, string>;
  winner?: string;
  /** A racing turn's secret, written over this call's own replace as it lands. */
  racer?: string;
  storedKey?: GatewayPresentedVirtualKey | null;
  revokeFails?: boolean;
  lookupFails?: boolean;
  storeFails?: boolean;
  /** The secret service refuses the stored row for a reason other than the encryption key. */
  refused?: boolean;
  /** The write lands and then throws, as a connection reset after commit would. */
  commitThenThrow?: boolean;
  /** Reading the secret back throws once a write has been tried. */
  rereadFails?: boolean;
  /** The stored row cannot be opened under this deployment's key until it is replaced. */
  unreadable?: boolean;
  /** Other reserved secrets of the project that cannot be opened; Langy's row is not among them. */
  unreadableOthers?: string[];
  /** The project's keys as the gateway lists them, besides the ones this turn mints. */
  projectKeys?: ProjectKey[];
  sweepFails?: boolean;
  /** The gateway cannot find the key this turn minted, so the sweep cannot tell which to keep. */
  mintedUnknown?: boolean;
}) {
  const values: Record<string, string> = { ...input.stored };
  const statuses = new Map<string, "ACTIVE" | "REVOKED">();
  const mints: GatewayVirtualKeyCreateCommand[] = [];
  const writes: CreateReservedSecretInput[] = [];
  const replaces: CreateReservedSecretInput[] = [];
  const lookups: string[] = [];
  const reads: string[] = [];
  const revokes: string[] = [];
  const listings: number[] = [];
  const mintedIds = new Map<string, string>();
  let unreadable = input.unreadable ?? false;
  const secrets = createApiFixture<SecretApi>({
    getReserved: async ({ name }) => {
      reads.push(name);
      if (input.unreadableOthers?.includes(name)) return { state: "unreadable" };
      assertReadable({ input, name, wrote: writes.length + replaces.length > 0 });
      if (unreadable) return { state: "unreadable" };
      const value = values[name];

      return value === undefined ? { state: "absent" } : { state: "readable", value };
    },
    createReserved: async (write) => {
      writes.push(write);
      if (input.storeFails) throw new Error("secret store unavailable");
      values[write.name] ??= input.winner ?? write.value;
      if (input.commitThenThrow) throw new Error("connection reset");
      return { value: values[write.name] ?? write.value };
    },
    // The real service's compare-and-swap: a write lands only over the value it replaces.
    replaceReserved: async (write) => {
      replaces.push(write);
      if (input.storeFails) throw new Error("secret store unavailable");
      if (input.racer) {
        values[write.name] = input.racer;
        unreadable = false;
      }
      const seen = unreadable ? write.replacing === null : values[write.name] === write.replacing;
      if (seen) {
        values[write.name] = write.value;
        unreadable = false;
      }
      if (input.commitThenThrow) throw new Error("connection reset");
      return { value: values[write.name] ?? write.value };
    },
  });
  const gateway = createApiFixture<GatewayApi>({
    findVirtualKeyBySecret: async (secret) => {
      lookups.push(secret);
      if (input.lookupFails) throw new Error("gateway unavailable");
      const mintedId = mintedIds.get(secret);
      if (mintedId) return input.mintedUnknown ? null : storedLangyKey({ id: mintedId });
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
      mintedIds.set(minted.secret, minted.virtualKey.id);
      return minted;
    },
    findVirtualKeysForProject: async () => {
      listings.push(1);
      if (input.sweepFails) throw new Error("gateway unavailable");
      const minted = [...statuses.keys()].map((id) => ({ id, createdAt: 1000 }));
      const listed = (input.projectKeys ?? []).map(({ id, createdAt }) => ({
        id,
        createdAt: createdAt ?? 0,
      }));

      return [...listed, ...minted];
    },
    findVirtualKeyOpsFacts: async ({ ids }) => {
      const listed = new Map((input.projectKeys ?? []).map((key) => [key.id, key]));

      return ids.map((id) =>
        createApiFixture<GatewayVirtualKeyOpsFacts>({
          ...OWN_SLOT,
          status: statuses.get(id) ?? "ACTIVE",
          ...listed.get(id),
          id,
        }),
      );
    },
    revokeManagedVirtualKey: async ({ id }) => {
      revokes.push(id);
      if (input.revokeFails) throw new Error("gateway unavailable");
      if (statuses.has(id)) statuses.set(id, "REVOKED");
    },
  });

  const { logger, lines } = createTestLogger();

  return {
    values,
    reads,
    lines,
    mints,
    writes,
    replaces,
    lookups,
    revokes,
    listings,
    statuses,
    service: LangyVirtualKeyGatewayService.create({ secrets, gateway, logger }),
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

  describe("given the stored Langy key is refused for a reason other than the encryption key", () => {
    /** @scenario "A stored Langy key the cipher refuses for another reason is never replaced" */
    it("rejects and mints nothing", async () => {
      const { service, mints, revokes } = setup({ refused: true });

      await expect(service.provision(PROVISION)).rejects.toBeInstanceOf(SecretUnreadableError);

      expect(mints).toEqual([]);
      expect(revokes).toEqual([]);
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

  describe("when the stored Langy key cannot be opened under this deployment's key", () => {
    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("mints, replaces the row by its version, warns with the project only and answers the new key", async () => {
      const { service, mints, replaces, values, lines } = setup({ unreadable: true });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(mints).toHaveLength(1);
      expect(replaces).toEqual([expect.objectContaining({ replacing: null })]);
      expect(values[LANGY_VK_SECRET_NAME]).toBe("vk-secret-minted");
      const line = lines.findLine("warn", "encryption key cannot open");
      expect(line).toMatchObject({ projectId: "project_1" });
      expect(JSON.stringify(line)).not.toContain("vk-secret");
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("answers the stored replacement on the next turn without minting again", async () => {
      const { service, mints } = setup({ unreadable: true });

      await service.provision(PROVISION);
      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(mints).toHaveLength(1);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("revokes the project's other live Langy keys and leaves the kept and user keys alone", async () => {
      const { service, revokes } = setup({
        unreadable: true,
        projectKeys: [
          { id: "vk_orphan", status: "ACTIVE" },
          { id: "vk_old_disabled", status: "DISABLED" },
          { id: "vk_old_revoked", status: "REVOKED" },
          { id: "vk_user", purpose: "USER", principalUserId: "user_2" },
        ],
      });

      await service.provision(PROVISION);

      expect(revokes).toEqual(["vk_orphan", "vk_old_disabled"]);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it.each([
      ["scoped to another project", { scopes: [{ scopeType: "PROJECT", scopeId: "project_2" }] }],
      ["owned by a user", { principalUserId: "user_2" }],
      ["of another organisation", { organizationId: "org_2" }],
      [
        "with an extra scope",
        {
          scopes: [
            { scopeType: "PROJECT", scopeId: "project_1" },
            { scopeType: "PROJECT", scopeId: "project_2" },
          ],
        },
      ],
      ["of the user purpose", { purpose: "USER" }],
    ] satisfies [string, Partial<GatewayVirtualKeyOpsFacts>][])(
      "leaves a Langy-looking key alone when it is %s",
      async (_case, other) => {
        const { service, revokes } = setup({
          unreadable: true,
          projectKeys: [{ id: "vk_other", ...other }],
        });

        await service.provision(PROVISION);

        expect(revokes).toEqual([]);
      },
    );

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("lets two turns that start at once leave one live key, swept by the winner only", async () => {
      const { service, mints, statuses, listings } = setup({ unreadable: true });

      const answers = await Promise.all([
        service.provision(PROVISION),
        service.provision(PROVISION),
      ]);

      expect(mints).toHaveLength(2);
      expect(answers[0]).toBe(answers[1]);
      expect([...statuses.values()].filter((status) => status === "ACTIVE")).toHaveLength(1);
      expect(listings).toHaveLength(1);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("leaves a newer key in the slot alone, as a later turn may have stored it", async () => {
      const { service, revokes } = setup({
        unreadable: true,
        projectKeys: [
          { id: "vk_older", createdAt: 10 },
          { id: "vk_newer", createdAt: 2000 },
        ],
      });

      await service.provision(PROVISION);

      expect(revokes).toEqual(["vk_older"]);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("revokes a stray made in the same millisecond as the kept key, never the kept key", async () => {
      const { service, revokes } = setup({
        unreadable: true,
        projectKeys: [{ id: "vk_same_instant", createdAt: 1000 }],
      });

      await service.provision(PROVISION);

      expect(revokes).toEqual(["vk_same_instant"]);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("keeps the key and sweeps when the replace landed and then threw", async () => {
      const { service, revokes, listings } = setup({
        unreadable: true,
        commitThenThrow: true,
        projectKeys: [{ id: "vk_older", createdAt: 10 }],
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");

      expect(revokes).toEqual(["vk_older"]);
      expect(listings).toHaveLength(1);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("leaves the key live and rethrows the write error when the re-read throws", async () => {
      const { service, revokes } = setup({
        unreadable: true,
        storeFails: true,
        rereadFails: true,
      });

      await expect(service.provision(PROVISION)).rejects.toThrow("secret store unavailable");

      expect(revokes).toEqual([]);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("sweeps nothing when another turn already replaced the row", async () => {
      const { service, listings } = setup({ unreadable: true, racer: "vk-racer" });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-racer");
      expect(listings).toEqual([]);
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it.each([
      ["the sweep cannot list the project's keys", { sweepFails: true }],
      ["revoking a stray fails", { revokeFails: true }],
    ])("still answers the new key when %s", async (_case, failure) => {
      const { service } = setup({
        unreadable: true,
        projectKeys: [{ id: "vk_orphan", status: "ACTIVE" }],
        ...failure,
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
    });

    /** @scenario "A Langy key sealed under another encryption key is replaced and its strays revoked" */
    it("does not sweep when the stored replacement cannot be found at the gateway", async () => {
      const { service, revokes } = setup({
        unreadable: true,
        mintedUnknown: true,
        projectKeys: [{ id: "vk_orphan", status: "ACTIVE" }],
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-secret-minted");
      expect(revokes).toEqual([]);
    });
  });

  describe("when an unrelated project secret is unreadable", () => {
    /** @scenario "An unreadable secret that is not Langy's key does not stop Langy" */
    it("reads only the Langy row, so the stored key is still used", async () => {
      const { service, mints, reads } = setup({
        stored: { [LANGY_VK_SECRET_NAME]: "vk-stored" },
        unreadableOthers: ["OTHER_SECRET"],
      });

      await expect(service.provision(PROVISION)).resolves.toBe("vk-stored");
      expect(reads).toEqual([LANGY_VK_SECRET_NAME]);
      expect(mints).toEqual([]);
    });
  });
});
