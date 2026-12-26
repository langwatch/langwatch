import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
/**
 * Integration tests for Dataset TypeScript SDK
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from "vitest";

import { LangWatch } from "@/client-sdk";

import { DatasetNotFoundError, DatasetApiError } from "../errors";

const TEST_ENDPOINT = "http://localhost:5560";

// -- Fixtures --

function datasetMetadata(overrides: Record<string, unknown> = {}) {
  return {
    id: "dataset_abc123",
    name: "my-data",
    slug: "my-data",
    columnTypes: [{ name: "input", type: "string" }],
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

function recordFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "rec-1",
    datasetId: "dataset_abc123",
    projectId: "project_123",
    entry: { input: "hello", output: "world" },
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "2025-01-01T00:00:00Z",
    ...overrides,
  };
}

const server = setupServer();

describe("Feature: Dataset TypeScript SDK", () => {
  let langwatch: LangWatch;

  beforeAll(() => {
    server.listen({ onUnhandledRequest: "bypass" });
    langwatch = new LangWatch({
      apiKey: "test-api-key",
      endpoint: TEST_ENDPOINT,
    });
  });

  afterEach(() => {
    server.resetHandlers();
  });

  afterAll(() => {
    server.close();
  });

  // ── List Datasets ───────────────────────────────────────────────

  describe("list()", () => {
    describe("when the API returns a paginated list of 3 datasets", () => {
      beforeEach(() => {
        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset`, () => {
            return HttpResponse.json({
              data: [
                datasetMetadata({
                  id: "d1",
                  name: "ds-1",
                  slug: "ds-1",
                  recordCount: 10,
                }),
                datasetMetadata({ id: "d2", name: "ds-2", slug: "ds-2", recordCount: 5 }),
                datasetMetadata({ id: "d3", name: "ds-3", slug: "ds-3", recordCount: 0 }),
              ],
              pagination: {
                page: 1,
                limit: 50,
                total: 3,
                totalPages: 1,
              },
            });
          }),
        );
      });

      /** @scenario "List datasets returns paginated results with record counts" */
      it("receives a response containing 3 datasets with id, name, slug, columnTypes, and recordCount", async () => {
        const result = await langwatch.datasets.list();

        expect(result.data).toHaveLength(3);
        for (const dataset of result.data) {
          expect(dataset).toHaveProperty("id");
          expect(dataset).toHaveProperty("name");
          expect(dataset).toHaveProperty("slug");
          expect(dataset).toHaveProperty("columnTypes");
          expect(dataset).toHaveProperty("recordCount");
        }
        expect(result.pagination).toEqual({
          page: 1,
          limit: 50,
          total: 3,
          totalPages: 1,
        });
      });
    });
  });

  // ── Create Dataset ──────────────────────────────────────────────

  describe("create()", () => {
    describe("when the API accepts the dataset creation payload", () => {
      let capturedBody: Record<string, unknown> | null = null;

      beforeEach(() => {
        capturedBody = null;
        server.use(
          http.post(`${TEST_ENDPOINT}/api/v1/dataset`, async ({ request }) => {
            capturedBody = (await request.json()) as Record<string, unknown>;
            return HttpResponse.json(datasetMetadata({ name: capturedBody?.name ?? "my-data" }), {
              status: 201,
            });
          }),
        );
      });

      /** @scenario "Create a dataset with name and column types" */
      it("sends POST /api/v1/dataset with name and columnTypes and returns dataset metadata", async () => {
        const result = await langwatch.datasets.create({
          name: "my-data",
          columnTypes: [{ name: "input", type: "string" }],
        });

        expect(capturedBody).toMatchObject({
          name: "my-data",
          columnTypes: [{ name: "input", type: "string" }],
        });

        expect(result).toHaveProperty("id");
        expect(result).toHaveProperty("name");
        expect(result).toHaveProperty("slug");
        expect(result).toHaveProperty("columnTypes");
      });
    });

    describe("when the API responds with 409 Conflict for a duplicate slug", () => {
      beforeEach(() => {
        server.use(
          http.post(`${TEST_ENDPOINT}/api/v1/dataset`, () => {
            return HttpResponse.json(
              { error: "Conflict", message: "A dataset with this slug already exists" },
              { status: 409 },
            );
          }),
        );
      });

      /** @scenario "Create a dataset propagates conflict error" */
      it("throws a DatasetApiError with status 409", async () => {
        const error = await langwatch.datasets
          .create({ name: "existing-name" })
          .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(DatasetApiError);
        expect((error as DatasetApiError).status).toBe(409);
      });
    });
  });

  // ── Get Dataset ─────────────────────────────────────────────────

  describe("get()", () => {
    describe("when the API returns a dataset with 5 records", () => {
      beforeEach(() => {
        const records = Array.from({ length: 5 }, (_, i) => recordFixture({ id: `rec-${i}` }));

        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
            return HttpResponse.json({
              data: records,
              pagination: { page: 1, limit: 16, total: 5, totalPages: 1 },
            });
          }),
          http.get(`${TEST_ENDPOINT}/api/v1/dataset`, () => {
            return HttpResponse.json({
              data: [{ ...datasetMetadata(), recordCount: 5 }],
              pagination: { page: 1, limit: 1000, total: 1, totalPages: 1 },
            });
          }),
        );
      });

      /** @scenario "Get dataset by slug returns metadata and entries" */
      it("receives a dataset with 5 entries", async () => {
        const dataset = await langwatch.datasets.get("my-dataset");

        expect(dataset.entries).toHaveLength(5);
        expect(dataset).toHaveProperty("id");
        expect(dataset).toHaveProperty("name");
        expect(dataset).toHaveProperty("slug");
        expect(dataset).toHaveProperty("columnTypes");
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "Get non-existent dataset throws DatasetNotFoundError" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(langwatch.datasets.get("does-not-exist")).rejects.toThrow(
          DatasetNotFoundError,
        );
      });
    });
  });

  // ── Update Dataset ──────────────────────────────────────────────

  describe("update()", () => {
    describe("when the API accepts the update payload and returns the updated dataset", () => {
      let capturedBody: Record<string, unknown> | null = null;
      let capturedPath: string | null = null;

      beforeEach(() => {
        capturedBody = null;
        capturedPath = null;
        server.use(
          http.patch(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId`, async ({ request, params }) => {
            capturedBody = (await request.json()) as Record<string, unknown>;
            capturedPath = params.slugOrId as string;
            return HttpResponse.json(datasetMetadata({ name: "new-name", slug: "new-name" }));
          }),
        );
      });

      /** @scenario "Update a dataset name" */
      it("sends PATCH /api/v1/dataset/my-data with name and returns updated dataset", async () => {
        const result = await langwatch.datasets.update("my-data", { name: "new-name" });

        expect(capturedPath).toBe("my-data");
        expect(capturedBody).toMatchObject({ name: "new-name" });
        expect(result.name).toBe("new-name");
        expect(result.slug).toBe("new-name");
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.patch(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "Update a non-existent dataset throws DatasetNotFoundError" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(langwatch.datasets.update("ghost", { name: "x" })).rejects.toThrow(
          DatasetNotFoundError,
        );
      });
    });
  });

  // ── Delete Dataset ──────────────────────────────────────────────

  describe("delete()", () => {
    describe("when the API accepts the delete request and returns the archived dataset", () => {
      let capturedPath: string | null = null;

      beforeEach(() => {
        capturedPath = null;
        server.use(
          http.delete(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId`, ({ params }) => {
            capturedPath = params.slugOrId as string;
            return HttpResponse.json(datasetMetadata({ archivedAt: "2025-06-01T00:00:00Z" }));
          }),
        );
      });

      /** @scenario "Delete dataset sends DELETE and returns archived result" */
      it("sends DELETE /api/v1/dataset/my-data and returns the archived dataset", async () => {
        const result = await langwatch.datasets.delete("my-data");

        expect(capturedPath).toBe("my-data");
        expect(result).toHaveProperty("id");
        expect(result).toHaveProperty("name");
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.delete(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "Delete a non-existent dataset throws DatasetNotFoundError" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(langwatch.datasets.delete("ghost")).rejects.toThrow(DatasetNotFoundError);
      });
    });
  });

  // ── Create Records (Batch) ──────────────────────────────────────

  describe("createRecords()", () => {
    describe("when the API accepts the batch create payload and returns created records", () => {
      let capturedBody: Record<string, unknown> | null = null;
      let capturedPath: string | null = null;

      beforeEach(() => {
        capturedBody = null;
        capturedPath = null;
        server.use(
          http.post(
            `${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`,
            async ({ request, params }) => {
              capturedBody = (await request.json()) as Record<string, unknown>;
              capturedPath = params.slugOrId as string;
              return HttpResponse.json({ data: [recordFixture()] }, { status: 201 });
            },
          ),
        );
      });

      /** @scenario "Batch create records in a dataset" */
      it("sends POST /api/v1/dataset/my-data/records with entries and returns created records", async () => {
        const result = await langwatch.datasets.createRecords("my-data", [
          { input: "hello", output: "world" },
        ]);

        expect(capturedPath).toBe("my-data");
        expect(capturedBody).toMatchObject({
          entries: [{ input: "hello", output: "world" }],
        });
        expect(result.data).toHaveLength(1);
        expect(result.data[0]).toHaveProperty("id");
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.post(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "Batch create records for non-existent dataset throws error" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(langwatch.datasets.createRecords("ghost", [{ input: "x" }])).rejects.toThrow(
          DatasetNotFoundError,
        );
      });
    });
  });

  // ── Update Record ───────────────────────────────────────────────

  describe("updateRecord()", () => {
    describe("when the API accepts the record update and returns the updated record", () => {
      let capturedBody: Record<string, unknown> | null = null;
      let capturedSlug: string | null = null;
      let capturedRecordId: string | null = null;

      beforeEach(() => {
        capturedBody = null;
        capturedSlug = null;
        capturedRecordId = null;
        server.use(
          http.patch(
            `${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records/:recordId`,
            async ({ request, params }) => {
              capturedBody = (await request.json()) as Record<string, unknown>;
              capturedSlug = params.slugOrId as string;
              capturedRecordId = params.recordId as string;
              return HttpResponse.json(recordFixture({ entry: { input: "updated" } }));
            },
          ),
        );
      });

      /** @scenario "Update a single record" */
      it("sends PATCH /api/v1/dataset/my-data/records/rec-1 and returns updated record", async () => {
        const result = await langwatch.datasets.updateRecord("my-data", "rec-1", {
          input: "updated",
        });

        expect(capturedSlug).toBe("my-data");
        expect(capturedRecordId).toBe("rec-1");
        expect(capturedBody).toMatchObject({ entry: { input: "updated" } });
        expect(result.entry).toMatchObject({ input: "updated" });
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.patch(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records/:recordId`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "Update a record for non-existent dataset throws error" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(
          langwatch.datasets.updateRecord("ghost", "rec-1", { input: "x" }),
        ).rejects.toThrow(DatasetNotFoundError);
      });
    });
  });

  // ── Delete Records ──────────────────────────────────────────────

  describe("deleteRecords()", () => {
    describe("when the API accepts the batch delete and returns deletedCount 2", () => {
      let capturedBody: Record<string, unknown> | null = null;
      let capturedPath: string | null = null;

      beforeEach(() => {
        capturedBody = null;
        capturedPath = null;
        server.use(
          http.delete(
            `${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`,
            async ({ request, params }) => {
              capturedBody = (await request.json()) as Record<string, unknown>;
              capturedPath = params.slugOrId as string;
              return HttpResponse.json({ deletedCount: 2 });
            },
          ),
        );
      });

      /** @scenario "Delete records by IDs" */
      it("sends DELETE /api/v1/dataset/my-data/records with recordIds and returns deletedCount", async () => {
        const result = await langwatch.datasets.deleteRecords("my-data", ["rec-1", "rec-2"]);

        expect(capturedPath).toBe("my-data");
        expect(capturedBody).toMatchObject({ recordIds: ["rec-1", "rec-2"] });
        expect(result.deletedCount).toBe(2);
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.delete(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "Delete records for non-existent dataset throws error" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(langwatch.datasets.deleteRecords("ghost", ["rec-1"])).rejects.toThrow(
          DatasetNotFoundError,
        );
      });
    });
  });

  // ── List Records ────────────────────────────────────────────────

  describe("listRecords()", () => {
    describe("when the API returns paginated records", () => {
      beforeEach(() => {
        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
            return HttpResponse.json({
              data: [recordFixture({ id: "rec-0" }), recordFixture({ id: "rec-1" })],
              pagination: {
                page: 1,
                limit: 50,
                total: 2,
                totalPages: 1,
              },
            });
          }),
        );
      });

      /** @scenario "List records returns paginated results" */
      it("returns records with pagination metadata", async () => {
        const result = await langwatch.datasets.listRecords("my-data");

        expect(result.data).toHaveLength(2);
        expect(result.data[0]).toHaveProperty("id");
        expect(result.data[0]).toHaveProperty("entry");
        expect(result.pagination).toEqual({
          page: 1,
          limit: 50,
          total: 2,
          totalPages: 1,
        });
      });
    });

    describe("when the API responds with 404", () => {
      beforeEach(() => {
        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
            return HttpResponse.json(
              { error: "Not Found", message: "Dataset not found" },
              { status: 404 },
            );
          }),
        );
      });

      /** @scenario "List records for non-existent dataset throws error" */
      it("throws a DatasetNotFoundError", async () => {
        await expect(langwatch.datasets.listRecords("does-not-exist")).rejects.toThrow(
          DatasetNotFoundError,
        );
      });
    });

    describe("when called with explicit pagination", () => {
      let capturedUrl: URL | undefined;

      beforeEach(() => {
        capturedUrl = undefined;
        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, ({ request }) => {
            capturedUrl = new URL(request.url);
            return HttpResponse.json({
              data: [],
              pagination: { page: 2, limit: 20, total: 0, totalPages: 0 },
            });
          }),
        );
      });

      /** @scenario "List records with explicit pagination" */
      it("includes page and limit query parameters in the request", async () => {
        await langwatch.datasets.listRecords("my-data", {
          page: 2,
          limit: 20,
        });

        expect(capturedUrl?.searchParams.get("page")).toBe("2");
        expect(capturedUrl?.searchParams.get("limit")).toBe("20");
      });
    });
  });

  // ── Upload (unified with ifExists strategy) ────────────────────

  describe("upload()", () => {
    describe("when using append strategy (default)", () => {
      describe("when the API accepts the file upload", () => {
        let capturedContentType: string | null = null;
        let capturedFormData: FormData | null = null;

        beforeEach(() => {
          capturedContentType = null;
          capturedFormData = null;
          server.use(
            http.post(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/upload`, async ({ request }) => {
              capturedContentType = request.headers.get("content-type");
              capturedFormData = await request.formData();
              return HttpResponse.json({
                records: [recordFixture()],
              });
            }),
          );
        });

        /** @scenario "Upload with append strategy appends to existing dataset" */
        it("uploads the file to the existing dataset", async () => {
          const file = new File(["input,output\nhello,world"], "data.csv", {
            type: "text/csv",
          });

          const result = await langwatch.datasets.upload("existing-data", file);

          expect(capturedContentType).toContain("multipart/form-data");
          expect(capturedFormData).not.toBeNull();
          expect(capturedFormData!.get("file")).toBeTruthy();
          expect(result.records).toHaveLength(1);
        });
      });

      describe("when the API responds with 404 for upload, then accepts create-from-file", () => {
        beforeEach(() => {
          server.use(
            http.post(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/upload`, () => {
              return HttpResponse.json(
                { error: "Not Found", message: "Dataset not found" },
                { status: 404 },
              );
            }),
            http.post(`${TEST_ENDPOINT}/api/v1/dataset/upload`, async () => {
              return HttpResponse.json({
                id: "dataset_new",
                name: "new-data",
                slug: "new-data",
                columnTypes: [{ name: "input", type: "string" }],
                createdAt: "2025-01-01T00:00:00Z",
                updatedAt: "2025-01-01T00:00:00Z",
                recordsCreated: 3,
              });
            }),
          );
        });

        /** @scenario "Upload with append strategy creates dataset if not found" */
        it("creates the dataset from the file", async () => {
          const file = new File(["input,output\nhello,world"], "data.csv", {
            type: "text/csv",
          });

          const result = await langwatch.datasets.upload("new-data", file);

          expect(result.dataset).toBeDefined();
          expect(result.dataset!.name).toBe("new-data");
          expect(result.recordsCreated).toBe(3);
          expect(result.datasetId).toBe("dataset_new");
        });
      });
    });

    describe("when using replace strategy", () => {
      /** A dataset held by the fake server: rows by id, paged like the API. */
      function useStoredDataset(input: {
        oldIds: string[];
        upload: "accept" | "refuse";
        /** Delete calls that succeed before every later one fails. */
        deletesBeforeFailure?: number;
      }) {
        const rows = new Map(input.oldIds.map((id) => [id, recordFixture({ id })]));
        const deleted: string[][] = [];

        server.use(
          http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, ({ request }) => {
            const url = new URL(request.url);
            const page = Number(url.searchParams.get("page") ?? 1);
            const limit = Number(url.searchParams.get("limit") ?? 50);
            const all = [...rows.values()];
            return HttpResponse.json({
              data: all.slice((page - 1) * limit, page * limit),
              pagination: {
                page,
                limit,
                total: all.length,
                totalPages: Math.ceil(all.length / limit),
              },
            });
          }),
          http.delete(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, async ({ request }) => {
            if (deleted.length >= (input.deletesBeforeFailure ?? Infinity)) {
              return HttpResponse.json({ error: "Internal" }, { status: 500 });
            }
            const { recordIds } = (await request.json()) as { recordIds: string[] };
            deleted.push(recordIds);
            for (const id of recordIds) rows.delete(id);
            return HttpResponse.json({ deletedCount: recordIds.length });
          }),
          http.post(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/upload`, () => {
            if (input.upload === "refuse") {
              return HttpResponse.json(
                {
                  error: "column_mismatch",
                  message: "The file's columns do not match the dataset's columns",
                },
                { status: 422 },
              );
            }
            rows.set("rec-new", recordFixture({ id: "rec-new" }));
            return HttpResponse.json({ datasetId: "dataset_abc123", recordsCreated: 1 });
          }),
        );

        return { rowIds: () => [...rows.keys()], deleted };
      }

      describe("when the server refuses the new file", () => {
        /** @scenario "Upload with replace strategy keeps the existing records when the file is refused" */
        it("throws and leaves every existing record in place", async () => {
          const store = useStoredDataset({ oldIds: ["rec-0", "rec-1"], upload: "refuse" });
          const file = new File(["id,output\nhello,world"], "data.csv", { type: "text/csv" });

          const error = await langwatch.datasets
            .upload("my-data", file, { ifExists: "replace" })
            .catch((e: unknown) => e);

          expect(error).toBeInstanceOf(DatasetApiError);
          expect((error as DatasetApiError).status).toBe(422);
          expect(store.deleted).toEqual([]);
          expect(store.rowIds()).toEqual(["rec-0", "rec-1"]);
        });
      });

      describe("when the server accepts the new file", () => {
        /** @scenario "Upload with replace strategy replaces every existing record with the file's rows" */
        it("leaves only the new rows, across more than one page of old rows", async () => {
          const oldIds = Array.from({ length: 1001 }, (_, i) => `rec-${i}`);
          const store = useStoredDataset({ oldIds, upload: "accept" });
          const file = new File(["input,output\nhello,world"], "data.csv", { type: "text/csv" });

          const result = await langwatch.datasets.upload("my-data", file, {
            ifExists: "replace",
          });

          expect(result.recordsCreated).toBe(1);
          expect(store.rowIds()).toEqual(["rec-new"]);
        });
      });

      describe("when removing the old records fails after the upload", () => {
        /** @scenario "Upload with replace strategy keeps both old and new records when the old ones cannot be removed" */
        it("throws an error that says both old and new rows are there", async () => {
          const store = useStoredDataset({
            oldIds: ["rec-0", "rec-1"],
            upload: "accept",
            deletesBeforeFailure: 0,
          });
          const file = new File(["input,output\nhello,world"], "data.csv", { type: "text/csv" });

          const error = await langwatch.datasets
            .upload("my-data", file, { ifExists: "replace" })
            .catch((e: unknown) => e);

          expect(error).toBeInstanceOf(DatasetApiError);
          expect((error as DatasetApiError).operation).toBe("replace: remove old records");
          expect((error as DatasetApiError).status).toBe(500);
          expect(store.rowIds()).toEqual(["rec-0", "rec-1", "rec-new"]);
        });

        it("keeps the new rows and the old rows not yet removed when a later batch fails", async () => {
          const oldIds = Array.from({ length: 2000 }, (_, i) => `rec-${i}`);
          const store = useStoredDataset({ oldIds, upload: "accept", deletesBeforeFailure: 1 });
          const file = new File(["input,output\nhello,world"], "data.csv", { type: "text/csv" });

          const error = await langwatch.datasets
            .upload("my-data", file, { ifExists: "replace" })
            .catch((e: unknown) => e);

          expect((error as DatasetApiError).operation).toBe("replace: remove old records");
          expect(store.deleted).toEqual([oldIds.slice(0, 1000)]);
          expect(store.rowIds()).toEqual([...oldIds.slice(1000), "rec-new"]);
        });
      });
    });

    describe("when using error strategy", () => {
      describe("when the dataset exists", () => {
        beforeEach(() => {
          server.use(
            http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
              return HttpResponse.json({
                data: [],
                pagination: { page: 1, limit: 1, total: 0, totalPages: 0 },
              });
            }),
          );
        });

        /** @scenario "Upload with error strategy throws if dataset exists" */
        it("throws a DatasetApiError with status 409", async () => {
          const file = new File(["data"], "data.csv", { type: "text/csv" });

          const error = await langwatch.datasets
            .upload("my-data", file, { ifExists: "error" })
            .catch((e: unknown) => e);
          expect(error).toBeInstanceOf(DatasetApiError);
          expect((error as DatasetApiError).status).toBe(409);
        });
      });

      describe("when the dataset does not exist", () => {
        beforeEach(() => {
          server.use(
            http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId/records`, () => {
              return HttpResponse.json(
                { error: "Not Found", message: "Dataset not found" },
                { status: 404 },
              );
            }),
            http.get(`${TEST_ENDPOINT}/api/v1/dataset/:slugOrId`, () => {
              return HttpResponse.json(
                { error: "Not Found", message: "Dataset not found" },
                { status: 404 },
              );
            }),
            http.post(`${TEST_ENDPOINT}/api/v1/dataset/upload`, async () => {
              return HttpResponse.json({
                id: "dataset_created",
                name: "new-data",
                slug: "new-data",
                columnTypes: [],
                createdAt: "2025-01-01T00:00:00Z",
                updatedAt: "2025-01-01T00:00:00Z",
                recordsCreated: 1,
              });
            }),
          );
        });

        it("creates the dataset from the file", async () => {
          const file = new File(["data"], "data.csv", { type: "text/csv" });

          const result = await langwatch.datasets.upload("new-data", file, {
            ifExists: "error",
          });

          expect(result.dataset).toBeDefined();
          expect(result.recordsCreated).toBe(1);
        });
      });
    });
  });
});
