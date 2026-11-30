/**
 * @vitest-environment node
 * Dataset versions over the memory twins: saving, reading, comparing,
 * restoring, experiment runs, retention, deletion and the first-version step.
 */
import type { DatasetVersionAuthor } from "@langwatch/dataset-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { MigrationStepReport } from "@langwatch/upgrade/step";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DatasetVersionNumberTakenError } from "../../repositories/dataset-version.repository.ts";
import type { DatasetRepositories } from "../../repositories/dataset.repositories.ts";
import { MemoryDatasetVersionRepository } from "../../repositories/memory/memory.dataset-version.repository.ts";
import { MemoryDatasetRepositories } from "../../repositories/memory/memory.dataset.repositories.ts";
import { StreamingChunkWriterService } from "../../services/dataset-chunk-writer.service.ts";
import { DatasetMigrationService } from "../../services/dataset-migration.service.ts";
import type { DatasetModule } from "../dataset.app.ts";
import {
  createDatasetTestApp,
  createDatasetTestEntitlementWith,
  createDatasetTestProjects,
} from "./dataset.fixture.ts";

const PROJECT = "project-1";
const ALICE: DatasetVersionAuthor = { kind: "user", id: "user-alice" };
const DAY_MS = 24 * 60 * 60 * 1000;

let clock = Date.UTC(2026, 9, 1);
let repositories: DatasetRepositories;
let app: DatasetModule;

function boot(
  projects: ProjectApi = createDatasetTestProjects(),
  entitlement = createDatasetTestEntitlementWith({}),
) {
  repositories = {
    ...MemoryDatasetRepositories.create(),
    versions: MemoryDatasetVersionRepository.create({
      now: () => Temporal.Instant.fromEpochMilliseconds(clock),
    }),
  };
  app = createDatasetTestApp({ repositories, dependencies: { projects, entitlement } });
}

async function createDataset(
  rows: { id: string; input: string }[] = [
    { id: "a", input: "first" },
    { id: "b", input: "second" },
  ],
) {
  const dataset = await app.upsertDataset({
    projectId: PROJECT,
    name: `qa-${Math.random().toString(36).slice(2, 8)}`,
    columnTypes: [{ name: "input", type: "string" }],
    datasetRecords: rows,
  });
  return dataset.id;
}

const save = (datasetId: string, name?: string) =>
  app.saveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE, ...(name ? { name } : {}) });

const versionsOf = async (datasetId: string) =>
  (await app.listVersions({ projectId: PROJECT, datasetId })).versions;

const edit = (datasetId: string, recordId: string, input: string) =>
  app.upsertRecord({
    projectId: PROJECT,
    slugOrId: datasetId,
    recordId,
    updatedRecord: { input },
    editedBy: ALICE,
  });

beforeEach(() => {
  clock = Date.UTC(2026, 9, 1);
  boot();
});

describe("given a dataset with version 1", () => {
  describe("when a user edits a row and the edits go quiet", () => {
    /** @scenario "Edits that go quiet save a version" */
    it("saves version 2 automatically, authored by that user", async () => {
      const datasetId = await createDataset();
      await save(datasetId);
      await edit(datasetId, "a", "changed");

      await app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE });

      const [latest] = await versionsOf(datasetId);
      expect(latest).toMatchObject({ version: 2, trigger: "autosave", authorId: "user-alice" });
    });
  });

  describe("when a user edits a row and saves a named version", () => {
    /** @scenario "Saving a version by hand with a name" */
    it("saves version 2 with that name", async () => {
      const datasetId = await createDataset();
      await save(datasetId);
      await edit(datasetId, "a", "changed");

      const saved = await save(datasetId, "Before relabel");

      expect(saved).toMatchObject({
        version: 2,
        name: "Before relabel",
        trigger: "manual",
        authorKind: "user",
        authorId: "user-alice",
      });
    });
  });
});

describe("given a dataset that was never versioned", () => {
  describe("when the first edit arrives", () => {
    /** @scenario "The first edit of a dataset with rows keeps its content as version 1" */
    it("keeps the content before the edit as version 1", async () => {
      const datasetId = await createDataset();
      await edit(datasetId, "a", "changed");

      const versions = await versionsOf(datasetId);
      expect(versions).toHaveLength(1);
      const page = await app.getVersionPage({ projectId: PROJECT, datasetId, version: 1 });
      expect(page.version.trigger).toBe("initial");
      expect(page.rows.find((row) => row.id === "a")?.entry).toEqual({ input: "first" });
    });
  });
});

describe("given a dataset created with columns and no rows", () => {
  describe("when a user adds rows and the edits go quiet", () => {
    /** @scenario "A dataset created empty gets no empty version 1" */
    it("saves version 1 as the autosave holding those rows", async () => {
      const datasetId = await createDataset([]);
      await edit(datasetId, "a", "first");
      expect(await versionsOf(datasetId)).toEqual([]);
      await edit(datasetId, "b", "second");

      await app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE });

      const versions = await versionsOf(datasetId);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ version: 1, trigger: "autosave", rowCount: 2 });
    });
  });

  describe("when the autosave runs before any row is added", () => {
    /** @scenario "The autosave of a dataset still empty saves nothing" */
    it("saves nothing, and the first autosave with rows is version 1", async () => {
      const datasetId = await createDataset([]);

      await app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE });
      expect(await versionsOf(datasetId)).toEqual([]);

      await edit(datasetId, "a", "first");
      await app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE });

      const versions = await versionsOf(datasetId);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ version: 1, trigger: "autosave", rowCount: 1 });
    });
  });
});

describe("given a dataset whose latest version holds its current content", () => {
  describe("when a version is saved automatically or by a run", () => {
    /** @scenario "Saving unchanged content creates no version" */
    it("creates no new version and answers the latest", async () => {
      const datasetId = await createDataset();
      const first = await save(datasetId);

      await app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE });
      const forRun = await app.resolveVersionForRun({ projectId: PROJECT, datasetId, by: ALICE });

      expect(forRun.id).toBe(first.id);
      expect(await versionsOf(datasetId)).toHaveLength(1);
    });
  });

  describe("when a user saves it with a name", () => {
    /** @scenario "Naming unchanged content names the latest version" */
    it("names the latest version instead of adding one", async () => {
      const datasetId = await createDataset();
      await save(datasetId);

      const named = await save(datasetId, "Baseline");

      expect(named).toMatchObject({ version: 1, name: "Baseline" });
      expect(await versionsOf(datasetId)).toHaveLength(1);
    });
  });
});

describe("given a dataset whose import is still processing", () => {
  /** @scenario "A dataset that is still importing is not snapshotted" */
  it("refuses a save with dataset_not_ready", async () => {
    const datasetId = await createDataset();
    await repositories.content.update({
      id: datasetId,
      projectId: PROJECT,
      data: { status: "processing" },
    });

    await expect(save(datasetId)).rejects.toMatchObject({ code: "dataset_not_ready" });
  });

  /** @scenario "A dataset that is still importing is not snapshotted" */
  it("lets the autosave pass without a version, so its intent is not retried", async () => {
    const datasetId = await createDataset();
    await repositories.content.update({
      id: datasetId,
      projectId: PROJECT,
      data: { status: "processing" },
    });

    await expect(
      app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE }),
    ).resolves.toBeUndefined();
    expect(await repositories.versions.findAll({ projectId: PROJECT, datasetId })).toEqual([]);
  });
});

describe("given a dataset connected to the autosave", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "Edits are recorded for the autosave at most once per window" */
  it("records edits inside 30 seconds once and an edit after them again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(clock);
    const recorded: string[] = [];
    const ignore = { send: async () => undefined };
    app.connectVersions({
      recordContentEdit: { send: async (input) => void recorded.push(input.datasetId) },
      recordVersionSaved: ignore,
      recordVersionRestored: ignore,
    });
    const datasetId = await createDataset();
    vi.setSystemTime(clock + 60_000);
    recorded.length = 0;

    await edit(datasetId, "a", "one");
    await edit(datasetId, "b", "two");
    vi.setSystemTime(clock + 91_000);
    await edit(datasetId, "a", "three");

    expect(recorded).toEqual([datasetId, datasetId]);
  });
});

describe("given a save racing another save for its version number", () => {
  async function editedDataset() {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    return datasetId;
  }

  /** @scenario "A save that loses its number to a concurrent save takes the next one" */
  it("takes the number after the one the other save took", async () => {
    const datasetId = await editedDataset();
    const create = repositories.versions.create.bind(repositories.versions);
    vi.spyOn(repositories.versions, "create").mockImplementationOnce(async (input) => {
      await create({ ...input, id: "concurrent", contentHash: "another-content" });
      throw new DatasetVersionNumberTakenError();
    });

    const saved = await save(datasetId);

    expect(saved.version).toBe(3);
  });

  /** @scenario "A save that never gets a number removes the rows it wrote" */
  it("fails after its tries and removes the rows it wrote", async () => {
    const datasetId = await editedDataset();
    vi.spyOn(repositories.versions, "create").mockRejectedValue(
      new DatasetVersionNumberTakenError(),
    );
    const deleteChunks = vi.spyOn(repositories.versionContent, "deleteChunks");

    await expect(save(datasetId)).rejects.toThrow(/took no version number/);

    expect(deleteChunks).toHaveBeenCalledWith(expect.objectContaining({ chunkCount: 1 }));
  });

  /** @scenario "A save whose version row fails to write removes the rows it wrote" */
  it("removes the rows it wrote when the version row fails for another reason", async () => {
    const datasetId = await editedDataset();
    vi.spyOn(repositories.versions, "create").mockRejectedValue(new Error("database down"));
    const deleteChunks = vi.spyOn(repositories.versionContent, "deleteChunks");

    await expect(save(datasetId)).rejects.toThrow("database down");

    expect(deleteChunks).toHaveBeenCalledWith(expect.objectContaining({ chunkCount: 1 }));
  });

  /** @scenario "A save whose read after writing its rows fails removes the rows it wrote" */
  it("removes the rows it wrote when reading the dataset again fails", async () => {
    const datasetId = await editedDataset();
    let written = false;
    const writeChunk = repositories.versionContent.writeChunk.bind(repositories.versionContent);
    vi.spyOn(repositories.versionContent, "writeChunk").mockImplementation(async (input) => {
      await writeChunk(input);
      written = true;
    });
    const failure = new Error("database down");
    const findById = repositories.datasets.findById.bind(repositories.datasets);
    vi.spyOn(repositories.datasets, "findById").mockImplementation(async (input) => {
      if (written) throw failure;
      return findById(input);
    });
    const deleteChunks = vi.spyOn(repositories.versionContent, "deleteChunks");

    await expect(save(datasetId)).rejects.toBe(failure);

    expect(deleteChunks).toHaveBeenCalledWith(expect.objectContaining({ chunkCount: 1 }));
  });

  /** @scenario "A save whose read after writing its rows fails removes the rows it wrote" */
  it("raises the read's failure, not the removal's, when removing the rows fails too", async () => {
    const datasetId = await editedDataset();
    let written = false;
    const writeChunk = repositories.versionContent.writeChunk.bind(repositories.versionContent);
    vi.spyOn(repositories.versionContent, "writeChunk").mockImplementation(async (input) => {
      await writeChunk(input);
      written = true;
    });
    const failure = new Error("database down");
    const findById = repositories.datasets.findById.bind(repositories.datasets);
    vi.spyOn(repositories.datasets, "findById").mockImplementation(async (input) => {
      if (written) throw failure;
      return findById(input);
    });
    vi.spyOn(repositories.versionContent, "deleteChunks").mockRejectedValue(
      new Error("storage down"),
    );

    await expect(save(datasetId)).rejects.toBe(failure);
  });

  /** @scenario "A save whose read after writing its rows fails removes the rows it wrote" */
  it("removes the rows it wrote when reading the latest version after a taken number fails", async () => {
    const datasetId = await editedDataset();
    let numberTaken = false;
    vi.spyOn(repositories.versions, "create").mockImplementation(async () => {
      numberTaken = true;
      throw new DatasetVersionNumberTakenError();
    });
    const failure = new Error("database down");
    const findLatest = repositories.versions.findLatest.bind(repositories.versions);
    vi.spyOn(repositories.versions, "findLatest").mockImplementation(async (input) => {
      if (numberTaken) throw failure;
      return findLatest(input);
    });
    const deleteChunks = vi.spyOn(repositories.versionContent, "deleteChunks");

    await expect(save(datasetId)).rejects.toBe(failure);

    expect(deleteChunks).toHaveBeenCalledWith(expect.objectContaining({ chunkCount: 1 }));
  });
});

describe("given a version whose rows are larger than one response", () => {
  /** @scenario "A page of a version larger than one response is refused with a smaller limit" */
  it("refuses the page with dataset_page_too_large and a smaller limit", async () => {
    boot(createDatasetTestProjects(), createDatasetTestEntitlementWith({ inlineReadBytes: 20 }));
    const datasetId = await createDataset([
      { id: "a", input: "a row value long enough" },
      { id: "b", input: "another long row value" },
    ]);
    await save(datasetId);

    await expect(
      app.getVersionPage({ projectId: PROJECT, datasetId, version: 1, limit: 2 }),
    ).rejects.toMatchObject({ code: "dataset_page_too_large", meta: { suggestedLimit: 1 } });

    const single = await app.getVersionPage({
      projectId: PROJECT,
      datasetId,
      version: 1,
      limit: 1,
    });
    expect(single.rows.map((row) => row.id)).toEqual(["a"]);
  });
});

describe("given a version larger than one whole read", () => {
  /** @scenario "A version larger than one whole read is refused before it is read" */
  it("refuses to read, compare or restore it with dataset_version_too_large", async () => {
    boot(createDatasetTestProjects(), createDatasetTestEntitlementWith({ rowsMax: 1 }));
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    const readChunk = vi.spyOn(repositories.versionContent, "readChunk");
    const lookup = { projectId: PROJECT, datasetId, version: 1 };

    await expect(app.readVersion(lookup)).rejects.toMatchObject({
      code: "dataset_version_too_large",
    });
    await expect(app.compareVersion(lookup)).rejects.toMatchObject({
      code: "dataset_version_too_large",
    });
    await expect(app.restoreVersion({ ...lookup, editedBy: ALICE })).rejects.toMatchObject({
      code: "dataset_version_too_large",
    });
    expect(readChunk).not.toHaveBeenCalled();
  });
});

describe("given current content past one whole read with no recorded counts", () => {
  /** @scenario "A version larger than one whole read is refused before it is read" */
  it("refuses the compare with dataset_version_too_large while streaming the rows", async () => {
    boot(createDatasetTestProjects(), createDatasetTestEntitlementWith({ rowsMax: 2 }));
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "c", "third");
    await repositories.content.update({
      id: datasetId,
      projectId: PROJECT,
      data: { rowCount: null, sizeBytes: null },
    });

    await expect(
      app.compareVersion({ projectId: PROJECT, datasetId, version: 1 }),
    ).rejects.toMatchObject({ code: "dataset_version_too_large" });
  });
});

describe("given no dataset by that name", () => {
  /** @scenario "Saving a version of a missing dataset is refused" */
  it("refuses a save with dataset_not_found", async () => {
    await expect(save("ghost")).rejects.toMatchObject({ code: "dataset_not_found" });
  });
});

describe("given a dataset with versions 1, 2 and 3", () => {
  /** @scenario "The history lists versions newest first with author and time" */
  it("lists them newest first with author, trigger, row count and time", async () => {
    const datasetId = await createDataset();
    for (const value of ["one", "two", "three"]) {
      await edit(datasetId, "a", value);
      clock += 60_000;
      await save(datasetId);
    }

    const versions = await versionsOf(datasetId);

    expect(versions.map((version) => version.version)).toEqual([4, 3, 2, 1]);
    expect(versions[0]).toMatchObject({
      authorId: "user-alice",
      authorName: "Name of user-alice",
      trigger: "manual",
      rowCount: 2,
    });
    expect(versions[0]!.createdAt.getTime()).toBeGreaterThan(versions[1]!.createdAt.getTime());
  });
});

describe("given a version older than the current content", () => {
  /** @scenario "Viewing a version shows its own rows and columns" */
  it("answers the version's own rows and columns", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await app.batchCreateRecords({
      projectId: PROJECT,
      slugOrId: datasetId,
      entries: [{ id: "c", input: "third" }],
    });

    const page = await app.getVersionPage({ projectId: PROJECT, datasetId, version: 1 });

    expect(page.rows.map((row) => row.id)).toEqual(["a", "b"]);
    expect(page.version.columnTypes).toEqual([{ name: "input", type: "string" }]);
    expect(page.pagination.total).toBe(2);
  });

  /** @scenario "Reading a version the dataset does not have is refused" */
  it("refuses a version number the dataset does not have", async () => {
    const datasetId = await createDataset();
    await save(datasetId);

    await expect(
      app.getVersionPage({ projectId: PROJECT, datasetId, version: 7 }),
    ).rejects.toMatchObject({ code: "dataset_version_not_found" });
  });

  /** @scenario "A version of another project is not readable" */
  it("refuses a version read from another project", async () => {
    const datasetId = await createDataset();
    await save(datasetId);

    await expect(
      app.getVersionPage({ projectId: "project-2", datasetId, version: 1 }),
    ).rejects.toMatchObject({ code: "dataset_not_found" });
  });
});

describe("when a version is compared with the current content", () => {
  /** @scenario "Comparing a version with the current content" */
  it("counts and lists added, removed and changed rows", async () => {
    const datasetId = await createDataset([
      { id: "a", input: "first" },
      { id: "b", input: "second" },
      { id: "c", input: "third" },
    ]);
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    await app.deleteRecords({ projectId: PROJECT, slugOrId: datasetId, recordIds: ["b"] });
    await app.batchCreateRecords({
      projectId: PROJECT,
      slugOrId: datasetId,
      entries: [{ id: "d", input: "fourth" }],
    });

    const comparison = await app.compareVersion({ projectId: PROJECT, datasetId, version: 1 });

    expect(comparison.counts).toEqual({ added: 1, removed: 1, changed: 1, unchanged: 1 });
    expect(comparison.added.map((row) => row.id)).toEqual(["d"]);
    expect(comparison.removed.map((row) => row.id)).toEqual(["b"]);
    expect(comparison.changed).toEqual([
      { id: "a", before: { input: "first" }, after: { input: "changed" } },
    ]);
  });

  /** @scenario "Comparing reports column changes" */
  it("lists added and removed columns", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await app.upsertDataset({
      projectId: PROJECT,
      slugOrId: datasetId,
      columnTypes: [
        { name: "input", type: "string" },
        { name: "expected", type: "string" },
      ],
    });

    const comparison = await app.compareVersion({ projectId: PROJECT, datasetId, version: 1 });

    expect(comparison.columns).toEqual({ added: ["expected"], removed: [] });
  });
});

describe("when a version is restored", () => {
  /** @scenario "Restoring a version writes a new version" */
  it("writes the version's content back as a new version and keeps the old ones", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    await save(datasetId);

    const restored = await app.restoreVersion({
      projectId: PROJECT,
      datasetId,
      version: 1,
      editedBy: ALICE,
    });

    expect(restored).toMatchObject({ changed: true });
    expect(restored.version).toMatchObject({
      version: 3,
      trigger: "restore",
      restoredFromVersion: 1,
      authorId: "user-alice",
    });
    const current = await app.getDatasetWithRecords({
      projectId: PROJECT,
      slugOrId: datasetId,
      limitMb: null,
    });
    expect(current.records.find((record) => record.id === "a")?.entry).toEqual({ input: "first" });
    const second = await app.getVersionPage({ projectId: PROJECT, datasetId, version: 2 });
    expect(second.rows.find((row) => row.id === "a")?.entry).toEqual({ input: "changed" });
  });

  /** @scenario "Restoring a version first saves the edits made since the latest version" */
  it("saves the unsaved edits as a version before writing the restore", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "unsaved edit");

    const restored = await app.restoreVersion({
      projectId: PROJECT,
      datasetId,
      version: 1,
      editedBy: ALICE,
    });

    expect(restored.version).toMatchObject({ version: 3, restoredFromVersion: 1 });
    const kept = await app.getVersionPage({ projectId: PROJECT, datasetId, version: 2 });
    expect(kept.rows.find((row) => row.id === "a")?.entry).toMatchObject({
      input: "unsaved edit",
    });
  });

  /** @scenario "Restoring a version writes a new version" */
  it("restores an object-storage dataset's rows and ids into its chunks", async () => {
    const datasetId = await createDataset([]);
    const writer = StreamingChunkWriterService.create({
      storage: repositories.chunks,
      projectId: PROJECT,
      datasetId,
    });
    await writer.push({ input: "first" }, { id: "a" });
    await writer.push({ input: "second" }, { id: "b" });
    const meta = await writer.finalize();
    await repositories.content.update({
      id: datasetId,
      projectId: PROJECT,
      data: {
        contentLayout: "s3_jsonl",
        rowCount: meta.rowCount,
        chunkCount: meta.chunkCount,
        sizeBytes: BigInt(meta.sizeBytes),
        chunkOffsets: meta.chunkOffsets,
      },
    });
    await save(datasetId);
    await app.deleteRecords({ projectId: PROJECT, slugOrId: datasetId, recordIds: ["b"] });
    await save(datasetId);

    const restored = await app.restoreVersion({ projectId: PROJECT, datasetId, version: 1 });

    expect(restored).toMatchObject({ changed: true, version: { version: 3, rowCount: 2 } });
    const current = await app.getDatasetWithRecords({
      projectId: PROJECT,
      slugOrId: datasetId,
      limitMb: null,
    });
    expect(current.records.map((record) => [record.id, record.entry])).toEqual([
      ["a", { input: "first" }],
      ["b", { input: "second" }],
    ]);
  });

  describe("when the dataset's rows are still in the records table", () => {
    /** A dataset kept in the records table, holding these rows there. */
    async function recordsTableDataset(rows: { id: string; input: string }[]) {
      const datasetId = await createDataset([]);
      await repositories.content.update({
        id: datasetId,
        projectId: PROJECT,
        data: {
          contentLayout: "postgres",
          rowCount: null,
          chunkCount: null,
          sizeBytes: null,
          chunkOffsets: null,
        },
      });
      await repositories.records.createMany({ datasetId, projectId: PROJECT, entries: rows });
      return datasetId;
    }

    /** Version 2 holds a, b, c and d; the table then loses c, so the restore has work to do. */
    async function withSavedVersion2() {
      const datasetId = await recordsTableDataset([
        { id: "a", input: "first" },
        { id: "b", input: "second" },
      ]);
      await save(datasetId);
      await app.batchCreateRecords({
        projectId: PROJECT,
        slugOrId: datasetId,
        entries: [
          { id: "c", input: "third" },
          { id: "d", input: "fourth" },
        ],
      });
      await save(datasetId);
      await app.deleteRecords({ projectId: PROJECT, slugOrId: datasetId, recordIds: ["c"] });
      return datasetId;
    }

    const currentIds = async (datasetId: string) =>
      (
        await app.getDatasetWithRecords({ projectId: PROJECT, slugOrId: datasetId, limitMb: null })
      ).records.map((record) => record.id);

    /** @scenario "Restoring a version of a dataset still in the records table keeps it there for the move" */
    it("writes the version's rows to the records table, where the move's change check sees them", async () => {
      const datasetId = await withSavedVersion2();

      await app.restoreVersion({ projectId: PROJECT, datasetId, version: 2 });

      const stored = await repositories.content.getOne({ id: datasetId, projectId: PROJECT });
      expect(stored).toMatchObject({ contentLayout: "postgres" });
      await expect(currentIds(datasetId)).resolves.toEqual(["a", "b", "c", "d"]);
      await expect(repositories.records.count({ datasetId, projectId: PROJECT })).resolves.toBe(4);
    });

    /** @scenario "Restoring a version of a dataset still in the records table keeps it there for the move" */
    it("writes the version as chunks when the move flipped the dataset while the restore waited", async () => {
      const datasetId = await withSavedVersion2();
      const lock = repositories.records.withDatasetLock.bind(repositories.records);
      repositories.records.withDatasetLock = async (key, write) => {
        repositories.records.withDatasetLock = lock;
        await DatasetMigrationService.create({
          repository: repositories.migration,
          storage: repositories.migrationChunks,
          projects: { listAllIds: async () => ({ ids: [PROJECT], next: null }) },
        }).run();
        return lock(key, write);
      };

      await app.restoreVersion({ projectId: PROJECT, datasetId, version: 2 });

      const stored = await repositories.content.getOne({ id: datasetId, projectId: PROJECT });
      expect(stored).toMatchObject({ contentLayout: "s3_jsonl", rowCount: 4 });
      await expect(currentIds(datasetId)).resolves.toEqual(["a", "b", "c", "d"]);
    });
  });

  /** @scenario "Restoring a version writes a new version" */
  it("records the restore so every open read of the dataset refreshes", async () => {
    const restoredEvents: unknown[] = [];
    const ignore = { send: async () => undefined };
    app.connectVersions({
      recordContentEdit: ignore,
      recordVersionSaved: ignore,
      recordVersionRestored: { send: async (input) => void restoredEvents.push(input) },
    });
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");

    await app.restoreVersion({ projectId: PROJECT, datasetId, version: 1 });

    expect(restoredEvents).toEqual([
      expect.objectContaining({
        projectId: PROJECT,
        datasetId,
        version: 3,
        restoredFromVersion: 1,
        tenantId: PROJECT,
      }),
    ]);
  });

  /** @scenario "Restoring a version that holds the current content changes nothing" */
  it("creates nothing when the version is the current content", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    await save(datasetId);

    const restored = await app.restoreVersion({ projectId: PROJECT, datasetId, version: 2 });

    expect(restored).toMatchObject({ changed: false, version: { version: 2 } });
    expect(await versionsOf(datasetId)).toHaveLength(2);
  });

  /** @scenario "Restoring a version the dataset does not have is refused" */
  it("refuses a version the dataset does not have", async () => {
    const datasetId = await createDataset();
    await save(datasetId);

    await expect(
      app.restoreVersion({ projectId: PROJECT, datasetId, version: 9 }),
    ).rejects.toMatchObject({ code: "dataset_version_not_found" });
  });

  /** @scenario "Restoring a legacy single-file dataset is refused" */
  it("refuses a legacy single-file dataset", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await repositories.content.update({
      id: datasetId,
      projectId: PROJECT,
      data: { useS3: true, contentLayout: "postgres" },
    });

    await expect(
      app.restoreVersion({ projectId: PROJECT, datasetId, version: 1 }),
    ).rejects.toMatchObject({ code: "dataset_version_restore_unsupported" });
    await expect(app.listVersions({ projectId: PROJECT, datasetId })).resolves.toMatchObject({
      restorable: false,
    });
  });
});

describe("given an experiment run over a saved dataset", () => {
  /** @scenario "An experiment run records the dataset version it ran on" */
  it("saves the changed content as an experiment_run version and links the run", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");

    const version = await app.resolveVersionForRun({ projectId: PROJECT, datasetId, by: ALICE });
    await app.linkRunVersions({
      projectId: PROJECT,
      runId: "run-1",
      versions: [{ datasetId, versionId: version.id }],
    });

    expect(version).toMatchObject({ version: 2, trigger: "experiment_run" });
    const read = await app.readVersion({ projectId: PROJECT, datasetId, version: 2 });
    expect(read.rows.find((row) => row.id === "a")?.entry).toEqual({ input: "changed" });
    const [listed] = await versionsOf(datasetId);
    expect(listed!.runCount).toBe(1);
  });

  /** @scenario "An experiment run can pin a dataset version" */
  it("answers the pinned version, not the current content", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    await save(datasetId);

    const version = await app.resolveVersionForRun({
      projectId: PROJECT,
      datasetId,
      version: 1,
      by: ALICE,
    });
    const read = await app.readVersion({ projectId: PROJECT, datasetId, version: version.version });

    expect(version.version).toBe(1);
    expect(read.rows.find((row) => row.id === "a")?.entry).toEqual({ input: "first" });
  });

  /** @scenario "A run pinned to a version keeps it out of retention" */
  it("marks the version a run pins as pinned", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    await save(datasetId);

    const version = await app.resolveVersionForRun({
      projectId: PROJECT,
      datasetId,
      version: 1,
      by: ALICE,
    });

    expect(version).toMatchObject({ version: 1, pinned: true });
    const listed = await versionsOf(datasetId);
    expect(listed.find((entry) => entry.version === 1)?.pinned).toBe(true);
  });

  /** @scenario "Pinning a version the dataset does not have refuses the run" */
  it("refuses a pin to a version the dataset does not have", async () => {
    const datasetId = await createDataset();
    await save(datasetId);

    await expect(
      app.resolveVersionForRun({ projectId: PROJECT, datasetId, version: 5, by: ALICE }),
    ).rejects.toMatchObject({ code: "dataset_version_not_found" });
  });

  /** @scenario "A run's dataset version is shown with the run" */
  it("answers the version a run read by its run id", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    const version = await save(datasetId);
    await app.linkRunVersions({
      projectId: PROJECT,
      runId: "run-7",
      experimentId: "experiment-1",
      versions: [{ datasetId, versionId: version.id }],
    });

    const links = await app.findRunVersions({ projectId: PROJECT, runIds: ["run-7", "run-8"] });

    expect(links).toEqual([{ runId: "run-7", datasetId, versionId: version.id, version: 2 }]);
  });
});

describe("when the retention sweep runs", () => {
  /** @scenario "Retention never thins named or run versions" */
  it("keeps named and run versions whatever their age", async () => {
    const datasetId = await createDataset();
    const named = await save(datasetId, "Keep me");
    for (let hour = 1; hour <= 4; hour++) {
      clock += 60 * 60 * 1000;
      await edit(datasetId, "a", `value ${hour}`);
      await app.autosaveVersion({ projectId: PROJECT, datasetId, editedBy: ALICE });
    }
    const all = await versionsOf(datasetId);
    const runVersion = all.find((version) => version.version === 3)!;
    await app.linkRunVersions({
      projectId: PROJECT,
      runId: "run-1",
      versions: [{ datasetId, versionId: runVersion.id }],
    });
    clock += 40 * DAY_MS;

    const summary = await app.sweepVersionRetention({ nowMs: clock });

    const kept = (await versionsOf(datasetId)).map((version) => version.version);
    expect(kept).toContain(named.version);
    expect(kept).toContain(3);
    expect(kept).toContain(5);
    expect(summary.thinned).toBe(2);
  });

  /** @scenario "Retention removes a thinned version's stored rows" */
  it("removes a thinned version's row and its stored chunks", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    clock += 60_000;
    await edit(datasetId, "a", "changed");
    await save(datasetId);
    clock += 60_000;
    await edit(datasetId, "a", "again");
    await save(datasetId);
    const [, middle] = await versionsOf(datasetId);
    clock += 3 * DAY_MS;

    await app.sweepVersionRetention({ nowMs: clock });

    expect((await versionsOf(datasetId)).map((version) => version.version)).toEqual([3]);
    await expect(
      repositories.versionContent.readChunk({
        projectId: PROJECT,
        datasetId,
        versionId: middle!.id,
        index: 0,
      }),
    ).rejects.toBeInstanceOf(Error);
  });
});

describe("given a dataset whose history may be retired", () => {
  const chunkOf = (datasetId: string, versionId: string) =>
    repositories.versionContent.readChunk({ projectId: PROJECT, datasetId, versionId, index: 0 });

  async function datasetWithRunVersion() {
    const datasetId = await createDataset();
    const version = await save(datasetId, "Named");
    await app.linkRunVersions({
      projectId: PROJECT,
      runId: "run-1",
      versions: [{ datasetId, versionId: version.id }],
    });
    clock += 2 * DAY_MS;
    return { datasetId, version };
  }

  const archive = async (datasetId: string, daysAgo: number) => {
    const dataset = await repositories.datasets.findById({ id: datasetId, projectId: PROJECT });
    await repositories.datasets.archive({
      id: datasetId,
      projectId: PROJECT,
      slug: `${dataset!.slug}-archived`,
      archivedAt: Temporal.Instant.fromEpochMilliseconds(clock - daysAgo * DAY_MS),
    });
  };

  /** @scenario "An archived dataset keeps its history while it can be restored" */
  it("keeps the history of a dataset archived 10 days ago", async () => {
    const { datasetId } = await datasetWithRunVersion();
    await archive(datasetId, 10);

    const summary = await app.sweepVersionRetention({ nowMs: clock });

    expect(summary.purged).toBe(0);
    expect(await repositories.versions.findAll({ projectId: PROJECT, datasetId })).toHaveLength(1);
  });

  /** @scenario "A dataset archived for 30 days loses its history" */
  it("removes the versions, chunks and run links of a dataset archived 30 days ago", async () => {
    const { datasetId, version } = await datasetWithRunVersion();
    await archive(datasetId, 30);

    const summary = await app.sweepVersionRetention({ nowMs: clock });

    expect(summary.purged).toBe(1);
    expect(await repositories.versions.findAll({ projectId: PROJECT, datasetId })).toEqual([]);
    expect(await app.findRunVersions({ projectId: PROJECT, runIds: ["run-1"] })).toEqual([]);
    await expect(chunkOf(datasetId, version.id)).rejects.toBeInstanceOf(Error);
  });

  /** @scenario "A dataset that no longer exists loses its history" */
  it("removes the versions and chunks of a dataset that is gone", async () => {
    const { datasetId, version } = await datasetWithRunVersion();
    vi.spyOn(repositories.datasets, "findById").mockResolvedValue(null);

    const summary = await app.sweepVersionRetention({ nowMs: clock });

    expect(summary.purged).toBe(1);
    expect(await repositories.versions.findAll({ projectId: PROJECT, datasetId })).toEqual([]);
    await expect(chunkOf(datasetId, version.id)).rejects.toBeInstanceOf(Error);
  });

  /** @scenario "Datasets in a project archived for 30 days lose their history" */
  it("removes the history of every dataset in a project archived 30 days ago", async () => {
    const projects = createDatasetTestProjects();
    boot(projects);
    const { datasetId, version } = await datasetWithRunVersion();
    vi.spyOn(projects, "findById").mockResolvedValue({
      archivedAt: new Date(clock - 30 * DAY_MS),
    } as Awaited<ReturnType<ProjectApi["findById"]>>);

    const summary = await app.sweepVersionRetention({ nowMs: clock });

    expect(summary.purged).toBe(1);
    expect(await repositories.versions.findAll({ projectId: PROJECT, datasetId })).toEqual([]);
    await expect(chunkOf(datasetId, version.id)).rejects.toBeInstanceOf(Error);
  });
});

describe("when a user who saved versions is erased", () => {
  /** @scenario "An erased user is cleared from the versions they saved" */
  it("clears the user from their versions and keeps the versions", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await edit(datasetId, "a", "changed");
    await app.saveVersion({
      projectId: PROJECT,
      datasetId,
      name: "By the platform",
      editedBy: { kind: "system", id: null },
    });

    const forgotten = await app.forgetVersionAuthor({ userId: ALICE.id! });

    expect(forgotten).toBe(1);
    const versions = await versionsOf(datasetId);
    expect(versions.map((version) => [version.authorKind, version.authorId])).toEqual([
      ["system", null],
      ["user", null],
    ]);
  });
});

describe("given datasets created before versioning", () => {
  const checkpointOf = (resumeFrom: MigrationStepReport | null) => {
    const saved: MigrationStepReport[] = [];
    return {
      saved,
      checkpoint: {
        resumeFrom,
        save: async ({ report }: { report: MigrationStepReport }) => void saved.push(report),
      },
    };
  };
  const run = (resumeFrom: MigrationStepReport | null = null, dryRun = false) => {
    const { saved, checkpoint } = checkpointOf(resumeFrom);
    return app
      .firstVersionsRun()({
        checkpoint,
        dryRun,
        signal: new AbortController().signal,
        log: { info: () => undefined, warn: () => undefined },
      })
      .then((report) => ({ report, saved }));
  };

  beforeEach(() => {
    boot(
      createApiFixture<ProjectApi>({
        getOrganizationId: async () => "organization-1",
        listAllIds: async (input) => ({
          ids: ["project-0", PROJECT].filter((id) => !input?.after || id > input.after),
          next: null,
        }),
      }),
    );
  });

  /** @scenario "Existing datasets get version 1 in the background" */
  it("gives each ready dataset version 1, once", async () => {
    const first = await createDataset([{ id: "first-a", input: "one" }]);
    const second = await createDataset([{ id: "second-a", input: "two" }]);
    const empty = await createDataset([]);

    const { report } = await run();
    const again = await run();

    expect(report).toMatchObject({ created: 2, failed: 0 });
    expect(await versionsOf(empty)).toEqual([]);
    expect(again.report).toMatchObject({ created: 0 });
    for (const datasetId of [first, second]) {
      const versions = await versionsOf(datasetId);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ version: 1, trigger: "initial", authorKind: "system" });
    }
  });

  /** @scenario "Existing datasets get version 1 in the background" */
  it("creates nothing and saves no checkpoint on a dry run", async () => {
    const datasetId = await createDataset();
    await createDataset([]);

    const { report, saved } = await run(null, true);

    expect(report).toMatchObject({ wouldCreate: 1, dryRun: true });
    expect(saved).toEqual([]);
    expect(await versionsOf(datasetId)).toEqual([]);
  });

  /** @scenario "The first-version step resumes from its checkpoint" */
  it("saves no checkpoint past a project that failed, so the retry reaches it", async () => {
    await app.upsertDataset({
      projectId: "project-0",
      name: "fails-once",
      columnTypes: [{ name: "input", type: "string" }],
      datasetRecords: [{ id: "a", input: "x" }],
    });
    await createDataset();
    vi.spyOn(repositories.versions, "create").mockRejectedValueOnce(new Error("disk full"));
    const { saved, checkpoint } = checkpointOf(null);

    await expect(
      app.firstVersionsRun()({
        checkpoint,
        dryRun: false,
        signal: new AbortController().signal,
        log: { info: () => undefined, warn: () => undefined },
      }),
    ).rejects.toThrow("datasets got no first version");

    expect(saved).toEqual([]);
  });

  /** @scenario "The first-version step retries a dataset whose rows it could not read" */
  it("fails and saves no checkpoint when a dataset's rows fail to read", async () => {
    // A dataset from before versioning keeps its rows in the Postgres records table.
    const legacy = await repositories.content.create({
      projectId: "project-0",
      name: "unreadable-once",
      slug: "unreadable-once",
      columnTypes: [{ name: "input", type: "string" }],
      contentLayout: "postgres",
    });
    await repositories.records.createMany({
      datasetId: legacy.id,
      projectId: "project-0",
      entries: [{ id: "a", input: "x" }],
    });
    const findPage = vi
      .spyOn(repositories.records, "findPage")
      .mockRejectedValueOnce(new Error("connection reset"));

    const { saved, checkpoint } = checkpointOf(null);
    await expect(
      app.firstVersionsRun()({
        checkpoint,
        dryRun: false,
        signal: new AbortController().signal,
        log: { info: () => undefined, warn: () => undefined },
      }),
    ).rejects.toThrow("datasets got no first version");

    expect(findPage).toHaveBeenCalled();
    expect(saved).toEqual([]);
  });

  /** @scenario "The first-version step retries a dataset whose rows it could not read" */
  it("skips a dataset that stops being ready by the time its rows are read", async () => {
    const datasetId = await createDataset();
    const hasAny = repositories.versions.hasAny.bind(repositories.versions);
    vi.spyOn(repositories.versions, "hasAny").mockImplementationOnce(async (input) => {
      await repositories.content.update({
        id: datasetId,
        projectId: PROJECT,
        data: { status: "processing" },
      });
      return hasAny(input);
    });

    const { report } = await run();

    expect(report).toMatchObject({ created: 0, skipped: 1, failed: 0 });
    expect(await versionsOf(datasetId)).toEqual([]);
  });

  /** @scenario "The first-version step resumes from its checkpoint" */
  it("continues after the project its checkpoint names", async () => {
    const finished = await app.upsertDataset({
      projectId: "project-0",
      name: "finished-before",
      columnTypes: [{ name: "input", type: "string" }],
      datasetRecords: [{ id: "a", input: "x" }],
    });
    const datasetId = await createDataset();

    const { report, saved } = await run({ afterProjectId: "project-0" });

    expect(report).toMatchObject({ created: 1 });
    expect(await versionsOf(datasetId)).toHaveLength(1);
    expect(
      (await app.listVersions({ projectId: "project-0", datasetId: finished.id })).versions,
    ).toEqual([]);
    expect(saved.at(-1)).toMatchObject({ afterProjectId: PROJECT });
  });
});

describe("given a records-table dataset the move flips while a version is saved", () => {
  /** @scenario "A version saved while the dataset moves holds every row" */
  it("saves every row, read again from the chunks", async () => {
    const datasetId = await createDataset();
    await repositories.content.update({
      id: datasetId,
      projectId: PROJECT,
      data: {
        contentLayout: "postgres",
        rowCount: null,
        chunkCount: null,
        sizeBytes: null,
        chunkOffsets: null,
      },
    });
    await repositories.records.createMany({
      datasetId,
      projectId: PROJECT,
      entries: ["a", "b", "c"].map((id) => ({ id, input: `row ${id}` })),
    });
    let flipped = false;
    // The first page read meets the move's flip; from then on the operator cleanup has emptied
    // the table, so every read of it finds nothing.
    vi.spyOn(repositories.records, "findPage").mockImplementation(async () => {
      if (!flipped) {
        flipped = true;
        await DatasetMigrationService.create({
          repository: repositories.migration,
          storage: repositories.migrationChunks,
          projects: { listAllIds: async () => ({ ids: [PROJECT], next: null }) },
        }).run();
      }
      return [];
    });

    await save(datasetId);

    expect((await versionsOf(datasetId))[0]).toMatchObject({ version: 1, rowCount: 3 });
  });
});

/** A dataset in object storage whose rows fill 2 chunks, after version 1 that fills 1. */
async function twoChunksOverVersionOne(): Promise<string> {
  const datasetId = await createDataset();
  await save(datasetId);
  await app.batchCreateRecords({
    projectId: PROJECT,
    slugOrId: datasetId,
    entries: [{ id: "c", input: "third" }],
  });
  expect(
    (await repositories.content.getOne({ id: datasetId, projectId: PROJECT })).chunkCount,
  ).toBe(2);
  return datasetId;
}

const readIds = async (datasetId: string) =>
  (
    await app.getDatasetWithRecords({ projectId: PROJECT, slugOrId: datasetId, limitMb: null })
  ).records.map((record) => record.id);

describe("given a restore whose transaction fails to commit after its writes", () => {
  /** @scenario "A restore whose commit fails leaves every chunk the dataset names" */
  it("deletes no chunk, so the dataset still reads from both chunks it names", async () => {
    const datasetId = await twoChunksOverVersionOne();
    const lock = repositories.content.withDatasetLock.bind(repositories.content);
    const failure = new Error("the commit failed");
    // The callback runs, its content update is rolled back, then the commit fails.
    vi.spyOn(repositories.content, "withDatasetLock").mockImplementation(async (id, mutate) => {
      await lock(id, (tx) =>
        mutate(Object.assign(Object.create(tx), { updateContent: async () => undefined })),
      );
      throw failure;
    });

    await expect(
      app.restoreVersion({ projectId: PROJECT, datasetId, version: 1, editedBy: ALICE }),
    ).rejects.toBe(failure);
    vi.restoreAllMocks();

    expect(await readIds(datasetId)).toContain("c");
  });
});

describe("given a restore whose clean-up of the chunks past the new count fails", () => {
  /** @scenario "A restore whose clean-up of the old chunks fails still restores" */
  it("restores the version and leaves the extra chunk for a later clean-up", async () => {
    const datasetId = await twoChunksOverVersionOne();
    vi.spyOn(repositories.chunks, "deleteChunksFrom").mockRejectedValue(
      new Error("object storage went away"),
    );

    await app.restoreVersion({ projectId: PROJECT, datasetId, version: 1, editedBy: ALICE });
    vi.restoreAllMocks();

    expect(await readIds(datasetId)).not.toContain("c");
    expect(
      (await repositories.content.getOne({ id: datasetId, projectId: PROJECT })).chunkCount,
    ).toBe(1);
  });
});

describe("given a restore whose commit fails", () => {
  /** @scenario "A restore whose commit fails leaves every chunk the dataset names" */
  it("leaves the chunk past the restored count for the dataset to read", async () => {
    const datasetId = await createDataset();
    await save(datasetId);
    await app.batchCreateRecords({
      projectId: PROJECT,
      slugOrId: datasetId,
      entries: [{ id: "c", input: "third" }],
    });
    expect(
      (await repositories.content.getOne({ id: datasetId, projectId: PROJECT })).chunkCount,
    ).toBe(2);
    const failure = new Error("the database went away");
    const lock = repositories.content.withDatasetLock.bind(repositories.content);
    vi.spyOn(repositories.content, "withDatasetLock").mockImplementation((id, mutate) =>
      lock(id, (tx) =>
        mutate(
          Object.assign(Object.create(tx), {
            updateContent: async () => {
              throw failure;
            },
          }),
        ),
      ),
    );

    await expect(
      app.restoreVersion({ projectId: PROJECT, datasetId, version: 1, editedBy: ALICE }),
    ).rejects.toBe(failure);
    vi.restoreAllMocks();

    const current = await app.getDatasetWithRecords({
      projectId: PROJECT,
      slugOrId: datasetId,
      limitMb: null,
    });
    expect(current.records.map((record) => record.id)).toContain("c");
  });
});
