/**
 * @vitest-environment node
 * The background step that releases grants revoked system keys still hold, against the real authz
 * module: it pages by key id, releases as a revoke does, and a second pass finds nothing left.
 */
import { AGENT_SANDBOX_API_KEY_NAME, WORKFLOW_RUN_API_KEY_NAME } from "@langwatch/api-key-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type RevokedKeyGrantSweepReport,
  RevokedSystemKeyGrantSweepService,
} from "../revoked-system-key-grant-sweep.service.ts";
import {
  NOTHING_HELD,
  type SystemKeysOverMemory,
  systemKeysOverMemory,
} from "./system-keys.fixture.ts";

async function seededKeys({ key }: SystemKeysOverMemory) {
  return {
    released: [
      await key({ revoked: true }),
      await key({ name: AGENT_SANDBOX_API_KEY_NAME, revoked: true }),
      await key({ name: WORKFLOW_RUN_API_KEY_NAME, revoked: true }),
    ],
    kept: [
      await key(),
      await key({ pending: true }),
      await key({ name: WORKFLOW_RUN_API_KEY_NAME, revoked: true, systemManaged: false }),
      await key({ name: "my production key", revoked: true, systemManaged: false }),
    ],
  };
}

describe("RevokedSystemKeyGrantSweepService.releaseLeftGrants", () => {
  let world: SystemKeysOverMemory;
  let keys: Awaited<ReturnType<typeof seededKeys>>;
  let saved: RevokedKeyGrantSweepReport[];

  beforeEach(async () => {
    world = await systemKeysOverMemory();
    keys = await seededKeys(world);
    saved = [];
  });
  afterEach(() => world.stop());

  const run = ({
    dryRun = false,
    from = null,
    pageSize,
  }: {
    dryRun?: boolean;
    from?: RevokedKeyGrantSweepReport | null;
    pageSize?: number;
  } = {}) =>
    RevokedSystemKeyGrantSweepService.create({
      repository: world.repositories.apiKeys,
      grants: world.authz,
      pageSize,
    }).releaseLeftGrants({
      from,
      dryRun,
      signal: new AbortController().signal,
      onPage: async (report) => void saved.push(report),
    });

  describe("given revoked system keys still holding grants, a live one and customer keys", () => {
    /** @scenario A background step releases the grants revoked system keys still hold */
    it("releases the grants and custom roles of the revoked system keys only", async () => {
      const report = await run();

      expect(report).toMatchObject({ scanned: 3, holdingGrants: 3 });
      for (const key of keys.released) expect(await world.heldBy(key)).toEqual(NOTHING_HELD);
      for (const key of keys.kept) expect(await world.heldBy(key)).toEqual(world.allOf(key));
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("finds nothing left to release on a second run", async () => {
      await run();

      expect(await run()).toMatchObject({ scanned: 3, holdingGrants: 0 });
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("releases nothing and saves no checkpoint on a dry run", async () => {
      const report = await run({ dryRun: true });

      expect(report).toMatchObject({ scanned: 3, holdingGrants: 3 });
      for (const key of keys.released) expect(await world.heldBy(key)).toEqual(world.allOf(key));
      expect(saved).toEqual([]);
    });

    /** @scenario A background step releases the grants revoked system keys still hold */
    it("saves a checkpoint per page and resumes after the last saved key", async () => {
      await run({ pageSize: 2 });
      const [firstPage, lastPage] = saved;

      expect(saved.map((report) => report.scanned)).toEqual([2, 3]);
      expect(firstPage).toMatchObject({ scanned: 2, holdingGrants: 2 });

      const resumed = await run({ from: firstPage!, pageSize: 2 });

      expect(resumed).toMatchObject({ afterId: lastPage!.afterId, scanned: 3, holdingGrants: 2 });
    });
  });

  describe("given more revoked system keys than one page holds", () => {
    /** @scenario A background step releases the grants revoked system keys still hold */
    it("saves its place after 50 keys and never waits to read a role's deletion back", async () => {
      for (let count = keys.released.length; count < 51; count++)
        await world.key({ revoked: true });

      await run();

      expect(saved.map((report) => report.scanned)).toEqual([50, 51]);
      expect(world.roleDeletionWaits).toEqual(Array.from({ length: 51 }, () => false));
    });
  });

  describe("given authz fails one write part-way", () => {
    /** @scenario A background step releases the grants revoked system keys still hold */
    it.each(["deleteRole", "revokeBindingsWhere"] as const)(
      "throws before saving the page when %s fails, and a retry releases what was left",
      async (operation) => {
        world.failNext({ operation, organizationId: keys.released[0]!.organizationId });

        await expect(run()).rejects.toThrow(/could not be released/);

        expect(saved).toEqual([]);
        const left = await Promise.all(keys.released.map((key) => world.heldBy(key)));
        expect(left.filter((held) => held.grants.length > 0)).toHaveLength(1);

        expect(await run()).toMatchObject({ scanned: 3, holdingGrants: 1 });
        for (const key of keys.released) expect(await world.heldBy(key)).toEqual(NOTHING_HELD);
      },
    );
  });
});
