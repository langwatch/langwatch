/**
 * A redelivered add that skips existing ids writes each row once, whatever the dataset's layout.
 * Spec: modules/dataset/specs/dataset-service.feature
 */
import { memoryObjectStorage } from "@langwatch/process-stores";
import { describe, expect, it } from "vitest";

import { MemoryDatasetRepositories } from "../../repositories/memory/memory.dataset.repositories.ts";
import { ObjectStorageDatasetChunkRepository } from "../../repositories/object-storage/object-storage.dataset-chunk.repository.ts";
import type { DatasetMutationRecord } from "../../rules/dataset-chunk-lines.rules.ts";
import { DatasetChunkHeldIdsService } from "../../services/dataset-chunk-held-ids.service.ts";
import { createDatasetTestApp } from "./dataset.fixture.ts";

const projectId = "project_skip_existing";
const columnTypes = [{ name: "input", type: "string" as const }];
type Layout = "record table" | "chunks" | "single file";

async function datasetIn(layout: Layout) {
  const repositories = MemoryDatasetRepositories.create();
  const app = createDatasetTestApp({ repositories });
  if (layout === "chunks") {
    const dataset = await app.upsertDataset({ projectId, name: "retried", columnTypes });
    expect(dataset.contentLayout).toBe("s3_jsonl");
    return { app, slugOrId: dataset.id };
  }
  const dataset = await repositories.content.create({
    projectId,
    name: "retried",
    slug: "retried",
    columnTypes,
    ...(layout === "single file" ? { useS3: true, s3RecordCount: 0 } : {}),
  });
  if (layout === "single file") {
    await repositories.singleFiles.putSingleFile({ projectId, datasetId: dataset.id, text: "[]" });
  }
  return { app, slugOrId: dataset.id };
}

async function retriedAdd(layout: Layout) {
  const { app, slugOrId } = await datasetIn(layout);
  await app.batchCreateRecords({
    slugOrId,
    projectId,
    entries: [
      { id: "rec-a", input: "first a" },
      { id: "rec-b", input: "first b" },
    ],
  });
  const answered = await app.batchCreateRecords({
    slugOrId,
    projectId,
    skipExistingIds: true,
    entries: [
      { id: "rec-a", input: "again a" },
      { id: "rec-b", input: "again b" },
      { id: "rec-c", input: "c" },
    ],
  });
  const stored = await app.listRecords({ slugOrId, projectId, limit: 100 });
  return {
    stored: stored.data.map((record) => [record.id, record.entry.input]),
    answered: answered.map((record) => [record.id, record.entry.input]),
  };
}

const kept = [
  ["rec-a", "first a"],
  ["rec-b", "first b"],
  ["rec-c", "c"],
];

describe("given rows rec-a and rec-b already added", () => {
  describe("when they are added again with rec-c, skipping existing ids", () => {
    /** @scenario "A retried add that skips existing ids keeps one copy of each row in the record table" */
    it("keeps one copy of each in the record table", async () => {
      expect((await retriedAdd("record table")).stored).toEqual(kept);
    });

    /** @scenario "A retried add that skips existing ids keeps one copy of each row in chunks" */
    it("keeps one copy of each in chunks", async () => {
      expect((await retriedAdd("chunks")).stored).toEqual(kept);
    });

    /** @scenario "A retried add that skips existing ids keeps one copy of each row in a single legacy file" */
    it("keeps one copy of each in a single legacy file", async () => {
      expect((await retriedAdd("single file")).stored).toEqual(kept);
    });

    /** @scenario "A retried add that skips existing ids answers the rows as stored" */
    it("answers rec-a and rec-b as first stored in every layout", async () => {
      for (const layout of ["record table", "chunks", "single file"] as const) {
        expect((await retriedAdd(layout)).answered).toEqual(kept);
      }
    });
  });
});

describe("given row rec-a belongs to another dataset in the record table", () => {
  /** @scenario "A skipped id another dataset holds stores no row of the write" */
  it("refuses with dataset_record_id_taken and stores neither row", async () => {
    const repositories = MemoryDatasetRepositories.create();
    const app = createDatasetTestApp({ repositories });
    const create = (name: string) =>
      repositories.content.create({ projectId, name, slug: name, columnTypes });
    const other = await create("other");
    const target = await create("target");
    await app.batchCreateRecords({
      slugOrId: other.id,
      projectId,
      entries: [{ id: "rec-a", input: "a" }],
    });

    const failure = await app
      .batchCreateRecords({
        slugOrId: target.id,
        projectId,
        skipExistingIds: true,
        entries: [
          { id: "rec-a", input: "a again" },
          { id: "rec-n", input: "n" },
        ],
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure).toMatchObject({ code: "dataset_record_id_taken" });
    expect((await app.listRecords({ slugOrId: target.id, projectId, limit: 10 })).data).toEqual([]);
  });
});

function chunkedStore() {
  const storage = ObjectStorageDatasetChunkRepository.create({
    objectStorage: memoryObjectStorage(),
  });
  const datasetId = "dataset_held";
  const write = async (fromIndex: number, ids: string[]) =>
    storage.writeChunks({
      projectId,
      datasetId,
      fromIndex,
      records: ids.map((id) => ({ id, entry: { input: id } })),
    });
  const stateOf = async (chunks: { ids: string[] }[]): Promise<DatasetMutationRecord> => {
    const chunkOffsets = [];
    let row = 0;
    for (const [index, { ids }] of chunks.entries()) {
      const [written] = await write(index, ids);
      chunkOffsets.push({
        index,
        startRow: row,
        endRow: row + ids.length,
        byteSize: written!.byteSize,
      });
      row += ids.length;
    }
    return {
      id: datasetId,
      status: "ready",
      statusError: null,
      chunkCount: chunks.length,
      chunkOffsets,
      rowCount: row,
      sizeBytes: 0n,
      columnTypes,
    };
  };
  return { storage, stateOf };
}

describe("given a chunked dataset whose older chunk was rewritten after the scan", () => {
  /** @scenario "A chunked dataset rereads every chunk when an older chunk changed before the lock" */
  it("rereads the older chunk under the lock and finds the retried id there", async () => {
    const { storage, stateOf } = chunkedStore();
    const heldIds = DatasetChunkHeldIdsService.create();
    const ids = new Set(["rec-a", "rec-b"]);
    const before = await stateOf([{ ids: ["other-1", "other-2"] }, { ids: ["rec-a"] }]);
    const scan = await heldIds.scan({ storage, projectId, dataset: before, ids });
    const after = await stateOf([{ ids: ["rec-b"] }, { ids: ["rec-a"] }]);

    const held = await heldIds.confirm({ storage, projectId, current: after, ids, scan });

    expect([...scan.foundIn.keys()]).toEqual(["rec-a"]);
    expect([...held.keys()].toSorted()).toEqual(["rec-a", "rec-b"]);
  });
});

describe("given a chunked dataset whose chunk read fails during the scan", () => {
  /** @scenario "A chunked dataset rereads every chunk when a chunk could not be read before the lock" */
  it("marks the scan unreadable, and the confirm under the lock still finds the held id", async () => {
    const { storage, stateOf } = chunkedStore();
    const heldIds = DatasetChunkHeldIdsService.create();
    const ids = new Set(["rec-a"]);
    const dataset = await stateOf([{ ids: ["rec-a"] }, { ids: ["other-1"] }]);
    const failing = Object.assign(Object.create(storage) as typeof storage, {
      readChunk: () => Promise.reject(new Error("chunk rewritten during the scan")),
    });

    const scan = await heldIds.scan({ storage: failing, projectId, dataset, ids });
    const held = await heldIds.confirm({ storage, projectId, current: dataset, ids, scan });

    expect(scan.readable).toBe(false);
    expect([...held.keys()]).toEqual(["rec-a"]);
  });
});

describe("given a chunked dataset that gained chunks after the scan before the lock", () => {
  /** @scenario "A chunked dataset finds a retried row after other rows were appended" */
  it("reads the chunks written since and finds the retried row in them", async () => {
    const { storage, stateOf } = chunkedStore();
    const heldIds = DatasetChunkHeldIdsService.create();
    const ids = new Set(["rec-a", "rec-b"]);
    const before = await stateOf([{ ids: ["rec-a"] }, { ids: ["other-1"] }]);
    const scan = await heldIds.scan({ storage, projectId, dataset: before, ids });
    const after = await stateOf([{ ids: ["rec-a"] }, { ids: ["other-1"] }, { ids: ["rec-b"] }]);

    const held = await heldIds.confirm({ storage, projectId, current: after, ids, scan });

    expect([...scan.foundIn.keys()]).toEqual(["rec-a"]);
    expect([...held.keys()].toSorted()).toEqual(["rec-a", "rec-b"]);
  });
});
