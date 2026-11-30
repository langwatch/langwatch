/**
 * @vitest-environment node
 * Dataset repository contract against memory and Postgres backends.
 * Isolation by project: rows never leak between projects.
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nowInstant } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { DatasetRecordRepository } from "../dataset-record.repository.ts";
import type { DatasetRepository } from "../dataset.repository.ts";
import { MemoryDatasetRecordRepository } from "../memory/memory.dataset-record.repository.ts";
import { MemoryDatasetDatabase } from "../memory/memory.dataset.database.ts";
import { MemoryDatasetRepository } from "../memory/memory.dataset.repository.ts";
import { PrismaDatasetMigrationRepository } from "../prisma/prisma.dataset-migration.repository.ts";
import { PrismaDatasetRecordRepository } from "../prisma/prisma.dataset-record.repository.ts";
import { PrismaDatasetRepository } from "../prisma/prisma.dataset.repository.ts";

/** One backend under test, plus the project ids its rows are written under. */
type Backend = Readonly<{
  datasets: () => DatasetRepository;
  records: () => DatasetRecordRepository;
  mine: () => string;
  theirs: () => string;
  /** Marks a dataset as keeping its rows in object storage, as the content move does. */
  moveToObjectStorage: (input: { datasetId: string; projectId: string }) => Promise<void>;
  /** Marks a records-table dataset as one older single file, as a previous release wrote it. */
  markSingleFile: (input: { datasetId: string; projectId: string }) => Promise<void>;
}>;

const columns = [{ name: "input", type: "string" as const }];

function contractCases(backend: Backend): void {
  const create = (name: string, projectId = backend.mine()) =>
    backend
      .datasets()
      .create({ projectId, name, slug: name, columnTypes: columns, contentLayout: "postgres" });

  describe("when the dataset keeps its rows in object storage", () => {
    /** @scenario "A records-table write for a dataset kept in object storage is refused" */
    it("refuses every records-table write for it, naming it, and adds no row", async () => {
      const dataset = await create("moved");
      const projectId = backend.mine();
      await backend.moveToObjectStorage({ datasetId: dataset.id, projectId });
      const refused = {
        code: "dataset_records_table_write_refused",
        meta: { datasetId: dataset.id },
      };
      const entries = [{ id: "moved-1", input: "one" }];

      await expect(
        backend.records().createMany({ datasetId: dataset.id, projectId, entries }),
      ).rejects.toMatchObject(refused);
      await expect(
        backend.records().replaceAll({ datasetId: dataset.id, projectId, entries }),
      ).rejects.toMatchObject(refused);
      await expect(
        backend.records().update({
          id: "moved-1",
          datasetId: dataset.id,
          projectId,
          entry: { input: "two" },
        }),
      ).rejects.toMatchObject(refused);
      await expect(
        backend.records().deleteMany({ datasetId: dataset.id, projectId, recordIds: ["moved-1"] }),
      ).rejects.toMatchObject(refused);
      await expect(
        backend
          .records()
          .withDatasetLock({ datasetId: dataset.id, projectId }, (locked) =>
            locked.createMany({ datasetId: dataset.id, projectId, entries }),
          ),
      ).rejects.toMatchObject(refused);
      await expect(backend.records().count({ datasetId: dataset.id, projectId })).resolves.toBe(0);
    });

    /** @scenario "A records-table write for a dataset kept in object storage is refused" */
    it("refuses a column change under the lock once the dataset has moved", async () => {
      const dataset = await create("moved-columns");
      const projectId = backend.mine();
      await backend.moveToObjectStorage({ datasetId: dataset.id, projectId });

      await expect(
        backend
          .records()
          .withDatasetLock({ datasetId: dataset.id, projectId }, (locked) =>
            locked.setColumnTypes([{ name: "output", type: "string" }]),
          ),
      ).rejects.toMatchObject({
        code: "dataset_records_table_write_refused",
        meta: { datasetId: dataset.id },
      });
      const kept = await backend.datasets().findById({ id: dataset.id, projectId });
      expect(kept?.columnTypes).toEqual(columns);
    });

    /** @scenario "A records-table write for a dataset kept in object storage is refused" */
    it("refuses a write for a dataset kept as one older single file", async () => {
      const dataset = await create("single-file");
      const projectId = backend.mine();
      await backend.markSingleFile({ datasetId: dataset.id, projectId });

      await expect(
        backend.records().createMany({
          datasetId: dataset.id,
          projectId,
          entries: [{ id: "single-1", input: "one" }],
        }),
      ).rejects.toMatchObject({
        code: "dataset_records_table_write_refused",
        meta: { datasetId: dataset.id },
      });
      await expect(backend.records().count({ datasetId: dataset.id, projectId })).resolves.toBe(0);
    });
  });

  describe("when the dataset does not exist", () => {
    /** @scenario "A records-table write for a dataset that does not exist is refused" */
    it("refuses to add rows for it and adds none", async () => {
      const projectId = backend.mine();
      const datasetId = `dataset_gone_${nanoid(8)}`;

      await expect(
        backend
          .records()
          .createMany({ datasetId, projectId, entries: [{ id: "gone-1", input: "one" }] }),
      ).rejects.toMatchObject({ code: "dataset_not_found" });
      await expect(backend.records().count({ datasetId, projectId })).resolves.toBe(0);
    });
  });

  describe("when a dataset is written and read back", () => {
    /** @scenario "The memory and Postgres dataset repositories answer alike" */
    it("answers it by id and by slug, and counts its slug once", async () => {
      const created = await create("first");

      await expect(
        backend.datasets().findById({ id: created.id, projectId: backend.mine() }),
      ).resolves.toMatchObject({ id: created.id, name: "first", slug: "first" });

      await expect(
        backend.datasets().findBySlug({ slug: "first", projectId: backend.mine() }),
      ).resolves.toMatchObject({ id: created.id });

      await expect(
        backend.datasets().count({ projectId: backend.mine(), slug: "first" }),
      ).resolves.toBe(1);
    });

    it("excludes the dataset it is told to exclude from a slug lookup", async () => {
      const created = await create("second");

      await expect(
        backend
          .datasets()
          .findBySlug({ slug: "second", projectId: backend.mine(), excludeId: created.id }),
      ).resolves.toBeNull();
    });
  });

  describe("when a dataset is archived", () => {
    /** @scenario "The memory and Postgres dataset repositories answer alike" */
    it("hides it from every read that did not ask for archived rows", async () => {
      const created = await create("third");

      await backend.datasets().archive({
        id: created.id,
        projectId: backend.mine(),
        slug: "third-archived",
        archivedAt: nowInstant(),
      });

      await expect(
        backend.datasets().findById({ id: created.id, projectId: backend.mine() }),
      ).resolves.toBeNull();

      await expect(
        backend
          .datasets()
          .findById({ id: created.id, projectId: backend.mine(), includeArchived: true }),
      ).resolves.toMatchObject({ slug: "third-archived" });

      await expect(
        backend.datasets().findAll({ projectId: backend.mine(), page: 1, limit: 50 }),
      ).resolves.toEqual([]);
    });

    it("brings it back with the slug the restore names", async () => {
      const created = await create("fourth");

      await backend.datasets().archive({
        id: created.id,
        projectId: backend.mine(),
        slug: "fourth-archived",
        archivedAt: nowInstant(),
      });
      await backend
        .datasets()
        .restore({ id: created.id, projectId: backend.mine(), slug: "fourth" });

      await expect(
        backend.datasets().findById({ id: created.id, projectId: backend.mine() }),
      ).resolves.toMatchObject({ slug: "fourth", archivedAt: null });
    });
  });

  describe("when the project's datasets are listed", () => {
    /** @scenario "The memory and Postgres dataset repositories answer alike" */
    it("counts each dataset's own entries and nobody else's", async () => {
      const mine = await create("mine");
      const theirs = await create("theirs", backend.theirs());

      await backend.records().createMany({
        datasetId: mine.id,
        projectId: backend.mine(),
        entries: [{ id: "record-1", input: "one" }],
      });
      await backend.records().createMany({
        datasetId: theirs.id,
        projectId: backend.theirs(),
        entries: [
          { id: "record-2", input: "two" },
          { id: "record-3", input: "three" },
        ],
      });

      const listed = await backend.datasets().findAll({
        projectId: backend.mine(),
        page: 1,
        limit: 50,
      });
      const counted = await backend.records().countByDataset({
        projectId: backend.mine(),
        datasetIds: [mine.id, theirs.id],
      });

      expect(listed.map((dataset) => dataset.slug)).toEqual(["mine"]);
      expect(counted).toEqual([{ datasetId: mine.id, recordCount: 1 }]);
    });
  });

  describe("when another project holds a dataset with the same slug", () => {
    /** @scenario "The memory and Postgres dataset repositories answer alike" */
    it("never answers with it", async () => {
      const theirs = await create("shared-slug", backend.theirs());

      await expect(
        backend.datasets().findById({ id: theirs.id, projectId: backend.mine() }),
      ).resolves.toBeNull();

      await expect(
        backend.datasets().findBySlug({ slug: "shared-slug", projectId: backend.mine() }),
      ).resolves.toBeNull();
    });
  });

  describe("when a dataset's entries are paged", () => {
    /** @scenario "The memory and Postgres dataset repositories answer alike" */
    it("answers one page at a time with the authoritative total", async () => {
      const dataset = await create("paged");

      await backend.records().createMany({
        datasetId: dataset.id,
        projectId: backend.mine(),
        entries: [
          { id: "page-1", input: "one" },
          { id: "page-2", input: "two" },
          { id: "page-3", input: "three" },
        ],
      });

      const page = await backend.records().listAll({
        datasetId: dataset.id,
        projectId: backend.mine(),
        page: 2,
        limit: 2,
      });

      expect(page.total).toBe(3);
      expect(page.records).toHaveLength(1);
    });

    /** @scenario "Entries written together list in the byte order of their ids" */
    it("lists entries written together in the byte order of their ids", async () => {
      const dataset = await create("byte-ordered");
      const inByteOrder = ["Aaa", "Zzz", "aaa", "bbb", "zzz"];

      const created = await backend.records().createMany({
        datasetId: dataset.id,
        projectId: backend.mine(),
        entries: ["bbb", "Zzz", "aaa", "zzz", "Aaa"].map((id) => ({ id, input: id })),
      });
      const listed = await backend.records().listAll({
        datasetId: dataset.id,
        projectId: backend.mine(),
        page: 1,
        limit: 50,
      });
      const firstPage = await backend.records().findPage({
        datasetId: dataset.id,
        projectId: backend.mine(),
        limit: 3,
      });
      const afterZzz = await backend.records().findPage({
        datasetId: dataset.id,
        projectId: backend.mine(),
        limit: 50,
        cursorId: "Zzz",
      });

      expect(created.map((record) => record.id)).toEqual(inByteOrder);
      expect(listed.records.map((record) => record.id)).toEqual(inByteOrder);
      expect(firstPage.map((record) => record.id)).toEqual(["Aaa", "Zzz", "aaa"]);
      expect(afterZzz.map((record) => record.id)).toEqual(["aaa", "bbb", "zzz"]);
    });

    /** @scenario "A cursor naming no entry of the dataset answers an empty page" */
    it("answers an empty page after a cursor that names no entry of the dataset", async () => {
      const dataset = await create("cursor-miss");
      const other = await create("cursor-elsewhere");
      // The other dataset's entry is written first, so it would sit before this one.
      await backend.records().createMany({
        datasetId: other.id,
        projectId: backend.mine(),
        entries: [{ id: "elsewhere-1", input: "one" }],
      });
      await backend.records().createMany({
        datasetId: dataset.id,
        projectId: backend.mine(),
        entries: [{ id: "miss-1", input: "one" }],
      });

      const page = (cursorId: string) =>
        backend.records().findPage({
          datasetId: dataset.id,
          projectId: backend.mine(),
          limit: 50,
          cursorId,
        });

      await expect(page("no-such-entry")).resolves.toEqual([]);
      await expect(page("elsewhere-1")).resolves.toEqual([]);
    });

    it("removes only the entries it was asked to remove", async () => {
      const dataset = await create("deleted");

      await backend.records().createMany({
        datasetId: dataset.id,
        projectId: backend.mine(),
        entries: [
          { id: "delete-1", input: "one" },
          { id: "delete-2", input: "two" },
        ],
      });

      await expect(
        backend.records().deleteMany({
          datasetId: dataset.id,
          projectId: backend.mine(),
          recordIds: ["delete-1"],
        }),
      ).resolves.toBe(1);

      const remaining = await backend.records().listAll({
        datasetId: dataset.id,
        projectId: backend.mine(),
        page: 1,
        limit: 50,
      });

      expect(remaining.records.map((record) => record.id)).toEqual(["delete-2"]);
    });

    it("replaces every entry of the dataset with the ones it is given", async () => {
      const dataset = await create("replaced");
      const other = await create("kept");
      const projectId = backend.mine();
      await backend.records().createMany({
        datasetId: dataset.id,
        projectId,
        entries: [{ id: "old-1", input: "one" }],
      });
      await backend.records().createMany({
        datasetId: other.id,
        projectId,
        entries: [{ id: "other-1", input: "kept" }],
      });

      await backend.records().replaceAll({
        datasetId: dataset.id,
        projectId,
        entries: [
          { id: "new-1", input: "uno" },
          { id: "new-2", input: "dos" },
        ],
      });

      const ids = async (datasetId: string) =>
        (await backend.records().listAll({ datasetId, projectId, page: 1, limit: 50 })).records.map(
          (record) => record.id,
        );
      expect(await ids(dataset.id)).toEqual(["new-1", "new-2"]);
      expect(await ids(other.id)).toEqual(["other-1"]);
    });

    /** @scenario "Restoring a version keeps the version's row order" */
    it("keeps the given order of the entries, whatever their ids", async () => {
      const dataset = await create("replaced-in-order");
      const projectId = backend.mine();

      await backend.records().replaceAll({
        datasetId: dataset.id,
        projectId,
        entries: [
          { id: "row-c", input: "first" },
          { id: "row-a", input: "second" },
          { id: "row-b", input: "third" },
        ],
      });

      const page = await backend.records().listAll({
        datasetId: dataset.id,
        projectId,
        page: 1,
        limit: 50,
      });
      expect(page.records.map((record) => record.id)).toEqual(["row-c", "row-a", "row-b"]);
    });

    it("dates no replaced entry after the write, so an entry added next reads last", async () => {
      const dataset = await create("replaced-then-added");
      const projectId = backend.mine();
      const entries = Array.from({ length: 1500 }, (_, index) => ({
        id: `restored-${String(index).padStart(4, "0")}`,
        input: `row ${index}`,
      }));

      await backend.records().replaceAll({ datasetId: dataset.id, projectId, entries });
      await backend.records().createMany({
        datasetId: dataset.id,
        projectId,
        entries: [{ id: "added-after", input: "new" }],
      });

      const page = await backend.records().listAll({
        datasetId: dataset.id,
        projectId,
        page: 1,
        limit: 1501,
      });
      expect(page.records.at(-1)?.id).toBe("added-after");
      expect(page.records.at(0)?.id).toBe("restored-0000");
    });

    it("keeps the old entries when a later batch of the replacement fails", async () => {
      const dataset = await create("replace-failed");
      const projectId = backend.mine();
      await backend.records().createMany({
        datasetId: dataset.id,
        projectId,
        entries: [{ id: "kept-1", input: "one" }],
      });
      const entries = Array.from({ length: 600 }, (_, index) => ({
        id: `batch-${index}`,
        input: `row ${index}`,
      }));
      entries.push({ id: "batch-0", input: "a duplicate id in the second batch" });

      await expect(
        backend.records().replaceAll({ datasetId: dataset.id, projectId, entries }),
      ).rejects.toBeInstanceOf(Error);

      const remaining = await backend.records().listAll({
        datasetId: dataset.id,
        projectId,
        page: 1,
        limit: 50,
      });
      expect(remaining.records.map((record) => record.id)).toEqual(["kept-1"]);
    });
  });

  describe("when a storage migration pages the project's datasets", () => {
    /** @scenario "A storage migration pages one project's datasets by id, archived ones included" */
    it("answers id-ordered pages after the cursor, archived included, never another project's", async () => {
      const datasets = backend.datasets();
      const add = (name: string, projectId = backend.mine()) =>
        datasets.create({
          projectId,
          name,
          slug: name,
          columnTypes: columns,
          contentLayout: "postgres",
        });
      const kept = await add("inventory-kept");
      const archived = await add("inventory-archived");
      await datasets.archive({
        id: archived.id,
        projectId: backend.mine(),
        slug: "inventory-archived-gone",
        archivedAt: nowInstant(),
      });
      await add("inventory-theirs", backend.theirs());
      // Id order is the store's collation (Postgres orders "La" before "LZ"), so compare as a set.
      const ids = [kept.id, archived.id].toSorted();

      const first = await backend
        .datasets()
        .findStoragePage({ projectId: backend.mine(), limit: 1 });
      const second = await datasets.findStoragePage({
        projectId: backend.mine(),
        afterId: first[0]?.id,
        limit: 5,
      });

      const paged = [...first, ...second].map((entry) => entry.id);
      expect(paged.toSorted()).toEqual(ids);
      expect(first).toHaveLength(1);
      expect(second.map((entry) => entry.id)).not.toContain(first[0]?.id);
      expect([...first, ...second].find((entry) => entry.id === kept.id)).toEqual({
        id: kept.id,
        projectId: backend.mine(),
        contentLayout: "postgres",
        status: "ready",
        chunkCount: null,
      });
    });
  });

  describe("when a record is created under its own identifier", () => {
    /** @scenario "A record identifier is not treated as a column" */
    it("keeps the identifier beside the entry, never inside it", async () => {
      const dataset = await create("identified");

      const [created] = await backend.records().createMany({
        datasetId: dataset.id,
        projectId: backend.mine(),
        entries: [{ id: "record-own-id", input: "one" }],
      });
      const [read] = await backend.records().findByIds({
        datasetId: dataset.id,
        projectId: backend.mine(),
        ids: ["record-own-id"],
      });

      expect(created?.id).toBe("record-own-id");
      expect(created?.entry).toEqual({ input: "one" });
      expect(read?.entry).toEqual({ input: "one" });
    });
  });
}

describe("given the memory dataset repositories", () => {
  let database: MemoryDatasetDatabase;

  beforeEach(() => {
    database = MemoryDatasetDatabase.create();
  });

  contractCases({
    datasets: () => MemoryDatasetRepository.create({ database }),
    records: () => MemoryDatasetRecordRepository.create({ database }),
    mine: () => "project-mine",
    theirs: () => "project-theirs",
    moveToObjectStorage: async ({ datasetId, projectId }) => {
      database.putDataset({
        ...database.getDataset(projectId, datasetId),
        contentLayout: "s3_jsonl",
      });
    },
    markSingleFile: async ({ datasetId, projectId }) => {
      database.putDataset({ ...database.getDataset(projectId, datasetId), useS3: true });
    },
  });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("dataset-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function prisma(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");

  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres dataset repositories", () => {
  const suffix = nanoid(8);
  const organizationId = `org_dataset_contract_${suffix}`;
  const teamId = `team_dataset_contract_${suffix}`;
  const mine = `proj_dataset_contract_mine_${suffix}`;
  const theirs = `proj_dataset_contract_theirs_${suffix}`;

  const clearRows = async () => {
    await prisma().datasetRecord.deleteMany({ where: { projectId: { in: [mine, theirs] } } });
    await prisma().dataset.deleteMany({ where: { projectId: { in: [mine, theirs] } } });
  };

  beforeAll(async () => {
    await prisma().organization.create({
      data: { id: organizationId, name: organizationId, slug: organizationId },
    });
    await prisma().team.create({
      data: { id: teamId, name: teamId, slug: teamId, organizationId },
    });
    for (const id of [mine, theirs]) {
      await prisma().project.create({
        data: {
          id,
          name: id,
          slug: id,
          teamId,
          language: "typescript",
          framework: "other",
          apiKey: `key-${id}`,
        },
      });
    }
  });

  beforeEach(clearRows);

  afterAll(async () => {
    try {
      await clearRows();
      await prisma().project.deleteMany({ where: { id: { in: [mine, theirs] } } });
      await prisma().team.deleteMany({ where: { id: teamId } });
      await prisma().organization.deleteMany({ where: { id: organizationId } });
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("when the content migration pages entries written together", () => {
    /** @scenario "A content migration writes entries in the order the dataset lists them" */
    it("pages them in the byte order of their ids, as the dataset lists them", async () => {
      const dataset = await PrismaDatasetRepository.create({ prisma: prisma() }).create({
        projectId: mine,
        name: "migrated",
        slug: "migrated",
        columnTypes: columns,
        contentLayout: "postgres",
      });
      await PrismaDatasetRecordRepository.create({ prisma: prisma() }).createMany({
        datasetId: dataset.id,
        projectId: mine,
        entries: ["bbb", "Zzz", "aaa", "zzz", "Aaa"].map((id) => ({ id, input: id })),
      });
      const migration = PrismaDatasetMigrationRepository.create({ database: prisma() });
      const page = (afterId?: string) =>
        migration.findRecordPage({ datasetId: dataset.id, projectId: mine, afterId, limit: 3 });

      const first = await page();
      const second = await page(first.at(-1)?.id);

      expect([...first, ...second].map((record) => record.id)).toEqual([
        "Aaa",
        "Zzz",
        "aaa",
        "bbb",
        "zzz",
      ]);
      expect(first[0]?.entry).toEqual({ input: "Aaa" });
    });
  });

  contractCases({
    datasets: () => PrismaDatasetRepository.create({ prisma: prisma() }),
    records: () => PrismaDatasetRecordRepository.create({ prisma: prisma() }),
    mine: () => mine,
    theirs: () => theirs,
    moveToObjectStorage: async ({ datasetId, projectId }) => {
      await prisma().dataset.update({
        where: { id: datasetId, projectId },
        data: { contentLayout: "s3_jsonl" },
      });
    },
    markSingleFile: async ({ datasetId, projectId }) => {
      await prisma().dataset.update({ where: { id: datasetId, projectId }, data: { useS3: true } });
    },
  });
});
import { createLogger } from "@langwatch/observability";
