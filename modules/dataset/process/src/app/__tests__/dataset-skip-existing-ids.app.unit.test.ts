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
  await app.batchCreateRecords({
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
  return stored.data.map((record) => [record.id, record.entry.input]);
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
      expect(await retriedAdd("record table")).toEqual(kept);
    });

    /** @scenario "A retried add that skips existing ids keeps one copy of each row in chunks" */
    it("keeps one copy of each in chunks", async () => {
      expect(await retriedAdd("chunks")).toEqual(kept);
    });

    /** @scenario "A retried add that skips existing ids keeps one copy of each row in a single legacy file" */
    it("keeps one copy of each in a single legacy file", async () => {
      expect(await retriedAdd("single file")).toEqual(kept);
    });
  });
});

describe("given a chunked dataset that gained chunks after the scan before the lock", () => {
  /** @scenario "A chunked dataset finds a retried row after other rows were appended" */
  it("reads the chunks written since and finds the retried row in them", async () => {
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
    const heldIds = DatasetChunkHeldIdsService.create();
    const ids = new Set(["rec-a", "rec-b"]);
    const before = await stateOf([{ ids: ["rec-a"] }, { ids: ["other-1"] }]);
    const scan = await heldIds.scan({ storage, projectId, dataset: before, ids });
    const after = await stateOf([{ ids: ["rec-a"] }, { ids: ["other-1"] }, { ids: ["rec-b"] }]);

    const held = await heldIds.confirm({ storage, projectId, current: after, ids, scan });

    expect([...scan.foundIn.keys()]).toEqual(["rec-a"]);
    expect([...held].toSorted()).toEqual(["rec-a", "rec-b"]);
  });
});
