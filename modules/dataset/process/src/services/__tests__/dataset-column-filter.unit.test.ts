import {
  datasetSchema,
  DatasetTooLargeToSearchError,
  type Dataset,
  type DatasetRecord,
} from "@langwatch/dataset-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createDatasetTestAttachments,
  createDatasetTestInlineAttachments,
  createDatasetTestRequestBounds,
} from "../../app/__tests__/dataset.fixture.ts";
import type { DatasetChunkRepository } from "../../repositories/dataset-chunk.repository.ts";
import type { DatasetContentRepository } from "../../repositories/dataset-content.repository.ts";
import type { DatasetRecordRepository } from "../../repositories/dataset-record.repository.ts";
import type { DatasetSingleFileRepository } from "../../repositories/dataset-single-file.repository.ts";
import type { DatasetRepository } from "../../repositories/dataset.repository.ts";
import { DatasetContentService } from "../dataset-content.service.ts";
import type { DatasetRequestBoundsService } from "../dataset-request-bounds.service.ts";
import { DatasetSingleFileService } from "../dataset-single-file.service.ts";
import { DatasetService } from "../dataset.service.ts";

let activeDataset: Dataset;
let activeStorage: DatasetChunkRepository;

const makeService = (overrides: {
  recordRepository?: Partial<DatasetRecordRepository>;
  requestBounds?: DatasetRequestBoundsService;
  singleFile?: DatasetSingleFileService;
}) => {
  const repository = createApiFixture<DatasetRepository>(
    {
      findById: async () => activeDataset,
      findBySlug: async () => activeDataset,
    },
    "dataset repository",
  );
  const records = createApiFixture<DatasetRecordRepository>(
    overrides.recordRepository,
    "record repository",
  );
  const storage = createApiFixture<DatasetChunkRepository>(
    {
      readChunks: (params) => activeStorage.readChunks(params),
      readChunk: (params) => activeStorage.readChunk(params),
      readMeasuredChunk: (params) => activeStorage.readMeasuredChunk(params),
    },
    "dataset chunks",
  );
  const content = DatasetContentService.create({
    datasets: createApiFixture<DatasetContentRepository>(),
    storage,
  });
  return DatasetService.create({
    repository,
    records,
    content,
    singleFile: overrides.singleFile,
    requestBounds: overrides.requestBounds ?? createDatasetTestRequestBounds(),
    attachments: createDatasetTestAttachments(),
    inlineAttachments: createDatasetTestInlineAttachments(),
  });
};

const baseS3Dataset = {
  id: "dataset_1",
  projectId: "p1",
  name: "DS",
  slug: "ds",
  columnTypes: [{ name: "text", type: "string" }],
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-02T00:00:00Z"),
  contentLayout: "s3_jsonl",
  status: "ready",
  statusError: null,
  rowCount: 6,
  chunkCount: 3,
  chunkOffsets: [
    { index: 0, startRow: 0, endRow: 2 },
    { index: 1, startRow: 2, endRow: 4 },
    { index: 2, startRow: 4, endRow: 6 },
  ],
};

const record = (id: string, entry: Record<string, unknown>): DatasetRecord => ({
  id,
  datasetId: "dataset_1",
  projectId: "p1",
  entry,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
});

const jsonlBytes = (rows: unknown[]): number =>
  Buffer.byteLength(rows.map((row) => `${JSON.stringify(row)}\n`).join(""));

const mockChunks = (
  byIndex: Record<number, unknown[]> = chunks,
  storedBytes: Record<number, number> = {},
) => {
  const readChunks = vi.fn();
  const readChunk = vi.fn(({ index }: { index: number }) => Promise.resolve(byIndex[index] ?? []));
  const readMeasuredChunk = vi.fn(({ index }: { index: number }) => {
    const rows = byIndex[index] ?? [];
    return Promise.resolve({ rows, byteSize: storedBytes[index] ?? jsonlBytes(rows) });
  });
  activeStorage = createApiFixture<DatasetChunkRepository>(
    { readChunks, readChunk, readMeasuredChunk },
    "dataset storage",
  );
  return { readChunks, readChunk, readMeasuredChunk };
};

const chunks: Record<number, unknown[]> = {
  0: [
    { label: "ham", text: "billing" },
    { label: "ham", text: "reset" },
  ],
  1: [
    { label: "ham", text: "refund" },
    { label: "spam", text: "shipping" },
  ],
  2: [
    { label: "Spam", text: "one" },
    { label: "spam", text: "two" },
  ],
};

const pageWith = ({
  service,
  dataset,
  columnFilters,
  limit = 50,
}: {
  service: DatasetService;
  dataset: Record<string, unknown>;
  columnFilters?: { column: string; operator: "contains" | "is"; value: string }[];
  limit?: number;
}) => {
  activeDataset = datasetSchema.parse({
    archivedAt: null,
    mapping: null,
    useS3: dataset.contentLayout === "s3_jsonl",
    s3RecordCount: null,
    stagingKey: null,
    uploadFilename: null,
    sizeBytes: null,
    ...dataset,
  });
  return service.getDatasetPage({
    slugOrId: activeDataset.id,
    projectId: "p1",
    page: 1,
    limit,
    columnFilters,
  });
};

beforeEach(() => vi.clearAllMocks());

describe("dataset column filters", () => {
  /** @scenario A column filter finds rows beyond the first page on a chunked dataset */
  it("finds matches in later chunks without any search text", async () => {
    mockChunks();
    const result = await pageWith({
      service: makeService({}),
      dataset: baseS3Dataset,
      columnFilters: [{ column: "label", operator: "is", value: "spam" }],
    });

    expect(result.datasetRecords.map((r) => r.entry.text)).toEqual(["shipping", "two"]);
    expect(result.count).toBe(2);
    expect(result.totalPages).toBe(1);
  });

  it("pages over the matches, not the whole dataset", async () => {
    mockChunks();
    const result = await pageWith({
      service: makeService({}),
      dataset: baseS3Dataset,
      limit: 1,
      columnFilters: [{ column: "label", operator: "contains", value: "SPAM" }],
    });

    expect(result.count).toBe(3);
    expect(result.totalPages).toBe(3);
    expect(result.datasetRecords).toHaveLength(1);
  });

  /** @scenario A column filter finds rows beyond the first page on a postgres dataset */
  it("applies the same filter to a postgres-backed dataset", async () => {
    const rows = [
      { label: "ham", text: "a" },
      { label: "spam", text: "b" },
      { label: "ham", text: "c" },
    ].map((entry, i) => record(`rec_${i}`, entry));
    const recordRepository = {
      count: vi.fn().mockResolvedValue(rows.length),
      findPage: vi.fn(({ limit, cursorId }: { limit: number; cursorId?: string }) => {
        const start = cursorId ? rows.findIndex((r) => r.id === cursorId) + 1 : 0;
        return Promise.resolve(rows.slice(start, start + limit));
      }),
    };
    const result = await pageWith({
      service: makeService({ recordRepository }),
      dataset: {
        ...baseS3Dataset,
        contentLayout: "postgres",
        rowCount: null,
        chunkCount: null,
        chunkOffsets: null,
      },
      columnFilters: [{ column: "label", operator: "is", value: "spam" }],
    });

    expect(result.datasetRecords.map((r) => r.entry.text)).toEqual(["b"]);
    expect(result.count).toBe(1);
  });

  /** @scenario A column filter finds rows beyond the first page on a single-file dataset */
  it("applies the same filter to a single-file dataset", async () => {
    const text = JSON.stringify([
      { id: "r0", entry: { label: "ham", text: "a" } },
      { id: "r1", entry: { label: "spam", text: "b" } },
      { id: "r2", entry: { label: "ham", text: "c" } },
      { id: "r3", entry: { label: "spam", text: "d" } },
    ]);
    const files = createApiFixture<DatasetSingleFileRepository>(
      { getSingleFile: async () => ({ outcome: "found", text }) },
      "single-file repository",
    );
    const singleFile = DatasetSingleFileService.create({
      files,
      datasets: createApiFixture<DatasetContentRepository>(),
      generateId: () => "generated",
    });
    const result = await pageWith({
      service: makeService({ singleFile }),
      dataset: {
        ...baseS3Dataset,
        contentLayout: "postgres",
        useS3: true,
        rowCount: null,
        chunkCount: null,
        chunkOffsets: null,
      },
      limit: 1,
      columnFilters: [{ column: "label", operator: "is", value: "spam" }],
    });

    expect(result.datasetRecords.map((r) => r.entry.text)).toEqual(["b"]);
    expect(result.count).toBe(2);
    expect(result.totalPages).toBe(2);
  });

  /** @scenario A column filter on a dataset over the row limit refuses the read */
  it("refuses a dataset over the scan limit rather than filtering part of it", async () => {
    mockChunks();
    await expect(
      pageWith({
        service: makeService({}),
        dataset: { ...baseS3Dataset, rowCount: 100_000_000 },
        columnFilters: [{ column: "label", operator: "is", value: "spam" }],
      }),
    ).rejects.toBeInstanceOf(DatasetTooLargeToSearchError);
  });

  it("takes the unscanned path when no filter is sent", async () => {
    const { readMeasuredChunk } = mockChunks();
    await pageWith({ service: makeService({}), dataset: baseS3Dataset });

    expect(readMeasuredChunk).not.toHaveBeenCalled();
  });
});
