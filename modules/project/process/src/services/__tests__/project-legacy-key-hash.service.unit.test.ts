/**
 * The `project:hash-legacy-api-keys` step over the memory twin: every live legacy key gets its
 * digest once, revoked keys hold none, and the plaintext column is left as it was.
 * @see modules/project/specs/legacy-key-hash-lookup.feature
 */
import { fromDate } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryProjectDatabase } from "../../repositories/memory/memory.project.database.ts";
import { MemoryProjectRepository } from "../../repositories/memory/memory.project.repository.ts";
import { legacyKeyHash } from "../../rules/legacy-project-key.rules.ts";
import {
  ProjectLegacyKeyHashService,
  type LegacyKeyHashReport,
} from "../project-legacy-key-hash.service.ts";

const ORGANIZATION_ID = "organization_1";
const TEAM_ID = "team_1";
const NOTHING: LegacyKeyHashReport = { hashed: 0, cleared: 0, wouldHash: 0, wouldClear: 0 };

/** Projects as an older release wrote them: the key column, no digest. */
async function seeded(keys: Readonly<Record<string, string>>) {
  const database = MemoryProjectDatabase.create();
  database.putOrganization({
    id: ORGANIZATION_ID,
    name: ORGANIZATION_ID,
    presenceEnabled: true,
    traceSharingEnabled: true,
    adminUserIds: [],
    onboardingVariant: null,
    createdAt: fromDate(new Date("2023-10-01T00:00:00.000Z")),
  });
  database.putTeam({
    id: TEAM_ID,
    name: TEAM_ID,
    slug: TEAM_ID,
    organizationId: ORGANIZATION_ID,
    createdAt: new Date("2023-10-01T00:00:00.000Z"),
    updatedAt: new Date("2023-10-01T00:00:00.000Z"),
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    departmentId: null,
  });
  const repository = MemoryProjectRepository.create({ memory: database });
  for (const [id, apiKey] of Object.entries(keys)) {
    await repository.create({
      id,
      name: id,
      slug: id,
      apiKey,
      teamId: TEAM_ID,
      language: "python",
      framework: "openai",
    });
    database.putLegacyKeyHash(id, null);
  }
  const service = ProjectLegacyKeyHashService.create({ projects: repository });
  const saved: { afterProjectId: string; report: LegacyKeyHashReport }[] = [];
  const run = ({
    dryRun = false,
    afterProjectId = null,
    signal = new AbortController().signal,
  }: { dryRun?: boolean; afterProjectId?: string | null; signal?: AbortSignal } = {}) =>
    service.hashExisting({
      dryRun,
      signal,
      afterProjectId,
      countedBefore: NOTHING,
      onPageDone: async (page) => {
        saved.push(page);
      },
    });
  return { database, run, saved };
}

describe("ProjectLegacyKeyHashService", () => {
  describe("when live keys have no digest and one key is revoked", () => {
    /** @scenario "The backfill stores the digest of every live key once" */
    it("stores each live digest once and none for the revoked key", async () => {
      const { database, run } = await seeded({
        p1: "sk-lw-p1",
        p2: "sk-lw-p2",
        p3: "lw-revoked-p3",
      });

      const first = await run();

      expect(first).toEqual({ ...NOTHING, hashed: 2 });
      expect(database.findLegacyKeyHash("p1")).toBe(legacyKeyHash("sk-lw-p1"));
      expect(database.findLegacyKeyHash("p2")).toBe(legacyKeyHash("sk-lw-p2"));
      expect(database.findLegacyKeyHash("p3")).toBeUndefined();
      expect(await run()).toEqual(NOTHING);
    });
  });

  describe("when an older release revoked a key and left its digest", () => {
    /** @scenario "The backfill clears a digest an older release left behind" */
    it("clears the digest", async () => {
      const { database, run } = await seeded({ p1: "lw-revoked-p1" });
      database.putLegacyKeyHash("p1", legacyKeyHash("sk-lw-p1"));

      expect(await run()).toEqual({ ...NOTHING, cleared: 1 });
      expect(database.findLegacyKeyHash("p1")).toBeUndefined();
    });
  });

  describe("when it runs as a dry run", () => {
    /** @scenario "The backfill dry run writes nothing" */
    it("reports what it would hash and writes nothing", async () => {
      const { database, run, saved } = await seeded({ p1: "sk-lw-p1" });

      expect(await run({ dryRun: true })).toEqual({ ...NOTHING, wouldHash: 1 });
      expect(database.findLegacyKeyHash("p1")).toBeUndefined();
      expect(saved).toEqual([]);
    });
  });

  describe("when it resumes from a checkpoint", () => {
    /** @scenario "The backfill resumes after its checkpoint" */
    it("hashes only the projects after it", async () => {
      const { database, run } = await seeded({ p1: "sk-lw-p1", p2: "sk-lw-p2" });

      expect(await run({ afterProjectId: "p1" })).toEqual({ ...NOTHING, hashed: 1 });
      expect(database.findLegacyKeyHash("p1")).toBeUndefined();
      expect(database.findLegacyKeyHash("p2")).toBe(legacyKeyHash("sk-lw-p2"));
    });
  });

  describe("when its signal is already aborted", () => {
    /** @scenario "The backfill stops when it is aborted" */
    it("hashes nothing and saves no checkpoint", async () => {
      const { database, run, saved } = await seeded({ p1: "sk-lw-p1" });
      const aborted = new AbortController();
      aborted.abort();

      expect(await run({ signal: aborted.signal })).toEqual(NOTHING);
      expect(database.findLegacyKeyHash("p1")).toBeUndefined();
      expect(saved).toEqual([]);
    });
  });

  describe("when a key is hashed", () => {
    /** @scenario "The backfill leaves the plaintext column as it was" */
    it("leaves the key column untouched", async () => {
      const { database, run, saved } = await seeded({ p1: "sk-lw-p1" });

      await run();

      expect(database.findProject("p1")?.apiKey).toBe("sk-lw-p1");
      expect(saved).toEqual([{ afterProjectId: "p1", report: { ...NOTHING, hashed: 1 } }]);
    });
  });
});
