import { parseHandledError } from "@langwatch/handled-error/langwatch-handled-error";
import { z } from "zod";

import { isFailedResponse } from "@/client-sdk/services/_shared/failed-response";
import { formatApiErrorMessage } from "@/client-sdk/services/_shared/format-api-error";
import { createTracingProxy } from "@/client-sdk/tracing/create-tracing-proxy";
import { type LangwatchApiClient } from "@/internal/api/client";
import { isLangWatchHandledError } from "@/internal/api/errors";
import { buildRequestHeaders } from "@/internal/api/request-headers";
import { resolveEndpoint } from "@/internal/endpoint";
import { type operations } from "@/internal/generated/openapi/api-client";
import { langwatchFetch } from "@/internal/http/langwatchFetch";
import { type Logger } from "@/logger";

import {
  DatasetApiError,
  DatasetNotFoundError,
  DatasetPlanLimitError,
  DatasetValidationError,
} from "./errors";
import { DATASETS_PAGE_LIMIT, PageSizer, isPageTooLarge, suggestedLimitOf } from "./paged-records";
import { tracer } from "./tracing";
import {
  type Dataset,
  type DatasetColumnType,
  type DatasetEntry,
  type DatasetMetadata,
  type GetDatasetApiResponse,
  type GetDatasetOptions,
  type ListDatasetsOptions,
  type ListDatasetsApiResponse,
  type ListRecordsOptions,
  type ListRecordsApiResponse,
  type CreateDatasetOptions,
  type UpdateDatasetOptions,
  type CreateFromUploadOptions,
  type CreateFromUploadResponse,
  type BatchCreateRecordsResponse,
  type DeleteRecordsResponse,
  type UploadResponse,
  type DatasetRecordResponse,
  type UpsertRecordsOptions,
  type UpsertRecordsResult,
} from "./types";
import { keyOf, stableJson } from "./upsert-keys";

type ApiColumnType = NonNullable<
  operations["postApiDataset"]["requestBody"]["content"]["application/json"]["columnTypes"]
>[number]["type"];

/** Every column type the API accepts; `satisfies` keeps it in step with the generated contract. */
const API_COLUMN_TYPES = {
  string: "string",
  boolean: "boolean",
  number: "number",
  date: "date",
  list: "list",
  json: "json",
  spans: "spans",
  rag_contexts: "rag_contexts",
  chat_messages: "chat_messages",
  annotations: "annotations",
  evaluations: "evaluations",
  image: "image",
  file: "file",
} as const satisfies { [Type in ApiColumnType]: Type };

const apiColumnTypeSchema = z.enum(API_COLUMN_TYPES);

/** The public `type` is a plain string; the API takes one of its column types, checked here. */
function toApiColumnTypes(
  columnTypes: DatasetColumnType[],
): { name: string; type: ApiColumnType }[] {
  return columnTypes.map(({ name, type }) => {
    const parsed = apiColumnTypeSchema.safeParse(type);
    if (!parsed.success) {
      throw new DatasetValidationError(
        `Column "${name}" has type "${type}", which is not one of: ${apiColumnTypeSchema.options.join(", ")}`,
      );
    }
    return { name, type: parsed.data };
  });
}

/** The codes a plan-limit refusal carries: the legacy body's `error`, and the platform's own. */
const PLAN_LIMIT_CODES = new Set(["limit_exceeded", "resource_limit_exceeded"]);

/**
 * A 403 is a plan limit only when its body says so; otherwise it is missing access (tasks#1132).
 */
function namesPlanLimit({ body }: { body: unknown }): boolean {
  const { code, meta } = parseHandledError({ status: 403, body });
  return PLAN_LIMIT_CODES.has(code) || typeof meta.limitType === "string";
}

/** Rows sent per batch create by an upsert: the smallest batch any plan accepts. */
const CREATE_BATCH_SIZE = 1000;

/** Old record ids a replace deletes per call: the smallest batch any plan accepts. */
const REPLACE_DELETE_BATCH_SIZE = 1000;

/** The HTTP status behind an SDK error, so a wrapped refusal keeps it. */
function statusOf(error: unknown): number {
  if (error instanceof DatasetApiError) return error.status;
  if (error instanceof DatasetNotFoundError) return 404;
  return 0;
}

function sameEntry(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return stableJson(a) === stableJson(b);
}

type DatasetServiceConfig = {
  langwatchApiClient: LangwatchApiClient;
  logger: Logger;
  endpoint: string;
  apiKey: string;
};

/**
 * Service for managing dataset resources via the LangWatch API.
 */
export class DatasetService {
  private readonly config: DatasetServiceConfig;

  constructor(config: DatasetServiceConfig) {
    this.config = { ...config, endpoint: resolveEndpoint(config.endpoint) };

    /**
     * Wraps the service in a tracing proxy that automatically creates
     * OpenTelemetry spans for all public methods.
     */
    return createTracingProxy(this as DatasetService, tracer);
  }

  /** Handles API errors by mapping status codes to appropriate error types. */
  private handleApiError(
    operation: string,
    error: unknown,
    status: number,
    slugOrId?: string,
  ): never {
    if (status === 404 && slugOrId) {
      throw new DatasetNotFoundError(slugOrId);
    }

    if (status === 403 && namesPlanLimit({ body: error })) {
      const errorMessage = this.extractErrorMessage(error, status);
      throw new DatasetPlanLimitError(errorMessage, error);
    }

    const errorMessage = this.extractErrorMessage(error, status);

    // NO handled-error throw here, deliberately.
    throw new DatasetApiError(`Failed to ${operation}: ${errorMessage}`, status, operation, error);
  }

  /**
   * Extracts a human-readable error message from an API error response.
   */
  private extractErrorMessage(error: unknown, status: number): string {
    return formatApiErrorMessage({ error: error, options: { status } });
  }

  /**
   * Puts a transport-thrown domain error back into the `{ error, response }` envelope this
   * service reads.
   */
  private async asResponseEnvelope(
    request: Promise<{ data?: unknown; error?: unknown; response: { status: number } }>,
  ): Promise<{ data?: unknown; error?: unknown; response: { status: number } }> {
    try {
      return await request;
    } catch (error) {
      if (isLangWatchHandledError(error)) {
        return { error: error.body, response: { status: error.httpStatus } };
      }
      throw error;
    }
  }

  /**
   * Unwraps an API response, throwing a mapped error if the response contains an error.
   * Centralizes the repeated `if (error) handleApiError; return data` pattern.
   */
  private unwrapResponse<T>(
    response: { data?: unknown; error?: unknown; response: { status: number; ok?: boolean } },
    operation: string,
    slugOrId?: string,
  ): T {
    // A body-less refusal leaves `error` empty, so the response status decides too.
    if (isFailedResponse({ error: response.error, response: response.response })) {
      this.handleApiError(operation, response.error, response.response.status, slugOrId);
    }
    if (response.data === undefined) {
      this.handleApiError(operation, response.error, response.response.status, slugOrId);
    }
    return response.data as T;
  }

  /**
   * Gets a dataset with all its entries, read page by page so its size is not bound by one
   * response. A server without the records endpoint is asked for it in one request instead.
   * @param slugOrId - The slug or ID of the dataset
   */
  async getDataset<T extends Record<string, unknown> = Record<string, unknown>>(
    slugOrId: string,
    _options?: GetDatasetOptions,
  ): Promise<Dataset<T>> {
    this.config.logger.debug(`Fetching dataset: ${slugOrId}`);

    // No records page means either the dataset does not exist or the server has no records
    // endpoint: the single request tells the two apart. A server that sends no dataset with
    // its pages is asked for it through the datasets list, then through the single request.
    const read = await this.readAllRecords(slugOrId);
    const metadata =
      read && (read.dataset ?? (await this.findDatasetMetadata(slugOrId, read.records)));
    const data = metadata
      ? { ...metadata, data: read.records }
      : await this.getDatasetInline(slugOrId);

    const entries: DatasetEntry<T>[] = data.data.map((item) => ({
      id: item.id,
      datasetId: item.datasetId,
      projectId: item.projectId,
      entry: item.entry as T,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));

    this.config.logger.debug(`Fetched dataset ${slugOrId} with ${entries.length} entries`);

    return {
      id: data.id,
      name: data.name,
      slug: data.slug,
      columnTypes: data.columnTypes,
      createdAt: data.createdAt,
      updatedAt: data.updatedAt,
      entries,
    };
  }

  /** The dataset and its entries in one response. */
  private async getDatasetInline(slugOrId: string): Promise<GetDatasetApiResponse> {
    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.GET("/api/v1/dataset/{slugOrId}", {
        params: {
          path: {
            slugOrId,
          },
        },
      }) as Promise<{ data?: unknown; error?: unknown; response: { status: number } }>,
    );

    return this.unwrapResponse<GetDatasetApiResponse>(
      response,
      `fetch dataset "${slugOrId}"`,
      slugOrId,
    );
  }

  /**
   * Reads every record of a dataset in order, with the dataset a page names. Answers `null`
   * when the records endpoint answers 404.
   */
  private async readAllRecords(
    slugOrId: string,
  ): Promise<{ records: DatasetRecordResponse[]; dataset?: DatasetMetadata } | null> {
    const records: DatasetRecordResponse[] = [];
    let dataset: DatasetMetadata | undefined;
    for await (const page of this.recordPages(slugOrId)) {
      if (page === "missing") return null;
      for (const row of page.rows) records.push(row);
      dataset ??= page.dataset;
    }
    return { records, dataset };
  }

  /**
   * The records of a dataset one page at a time, or `"missing"` once when the records
   * endpoint answers 404. A page refused as too large is asked for again with the size the
   * refusal suggests, or half the rows, down to one.
   */
  private async *recordPages(
    slugOrId: string,
  ): AsyncGenerator<"missing" | { rows: DatasetRecordResponse[]; dataset?: DatasetMetadata }> {
    const sizer = new PageSizer();
    let rowsRead = 0;

    for (;;) {
      const limit = sizer.limit;
      const page = await this.readRecordsPage(slugOrId, sizer.pageAfter(rowsRead), limit);
      if (page === "missing") {
        yield "missing";
        return;
      }
      if ("refused" in page) {
        sizer.shrinkAfterRefusal({ suggested: page.suggestedLimit, rowsRead });
        continue;
      }

      const rows = page.data ?? [];
      rowsRead += rows.length;
      yield { rows, dataset: page.dataset };

      const total = page.pagination?.total;
      const readAll = typeof total === "number" && rowsRead >= total;
      if (rows.length < limit || readAll) return;

      sizer.accept({ rowsRead, pageRows: rows.length, pageBytes: JSON.stringify(rows).length });
    }
  }

  /**
   * One page of records. Answers `"missing"` on a 404, and the refusal when the server
   * refuses the page for its size and it holds more than one row.
   */
  private async readRecordsPage(
    slugOrId: string,
    page: number,
    limit: number,
  ): Promise<ListRecordsApiResponse | "missing" | { refused: true; suggestedLimit?: number }> {
    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.GET("/api/v1/dataset/{slugOrId}/records", {
        params: { path: { slugOrId }, query: { page, limit } },
      }),
    );
    if (
      !isFailedResponse({ error: response.error, response: response.response }) &&
      response.data !== undefined
    ) {
      return response.data as ListRecordsApiResponse;
    }

    const status = response.response.status;
    if (status === 404) return "missing";
    if (limit > 1 && isPageTooLarge({ status, error: response.error })) {
      return { refused: true, suggestedLimit: suggestedLimitOf(response.error) };
    }
    this.handleApiError(`fetch dataset "${slugOrId}"`, response.error, status, slugOrId);
  }

  /**
   * The dataset's metadata from the datasets list, or `undefined` when it is not listed. The
   * records name their dataset by id, which settles a slug that is another dataset's id.
   */
  private async findDatasetMetadata(
    slugOrId: string,
    records: DatasetRecordResponse[],
  ): Promise<DatasetMetadata | undefined> {
    const datasetId = records[0]?.datasetId;

    for (let page = 1; ; page++) {
      const response = await this.asResponseEnvelope(
        this.config.langwatchApiClient.GET("/api/v1/dataset", {
          params: { query: { page, limit: DATASETS_PAGE_LIMIT } },
        }),
      );
      if (response.response.status === 404) return undefined;

      const list = this.unwrapResponse<ListDatasetsApiResponse>(
        response,
        `fetch dataset "${slugOrId}"`,
      );
      const datasets = list.data ?? [];
      const match = datasets.find((dataset) =>
        datasetId ? dataset.id === datasetId : dataset.id === slugOrId || dataset.slug === slugOrId,
      );
      if (match) return match;

      const totalPages = list.pagination?.totalPages;
      if (datasets.length === 0 || typeof totalPages !== "number" || page >= totalPages) {
        return undefined;
      }
    }
  }

  /** Whether a dataset exists, without reading its entries. */
  private async datasetExists(slugOrId: string): Promise<boolean> {
    try {
      await this.listRecords(slugOrId, { page: 1, limit: 1 });
      return true;
    } catch (error) {
      if (!(error instanceof DatasetNotFoundError)) throw error;
    }

    try {
      await this.getDatasetInline(slugOrId);
      return true;
    } catch (error) {
      if (error instanceof DatasetNotFoundError) return false;
      throw error;
    }
  }

  /**
   * Lists all datasets for the project, with optional pagination.
   */
  async listDatasets(options?: ListDatasetsOptions): Promise<ListDatasetsApiResponse> {
    this.config.logger.debug("Listing datasets");

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.GET("/api/v1/dataset", {
        params: {
          query: {
            page: options?.page,
            limit: options?.limit,
          },
        },
      }),
    );

    return this.unwrapResponse<ListDatasetsApiResponse>(response, "list datasets");
  }

  /**
   * Creates a new dataset.
   */
  async createDataset(options: CreateDatasetOptions): Promise<DatasetMetadata> {
    this.config.logger.debug(`Creating dataset: ${options.name}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.POST("/api/v1/dataset", {
        body: {
          name: options.name,
          columnTypes: toApiColumnTypes(options.columnTypes ?? []),
          ...(options.entries && options.entries.length > 0 ? { entries: options.entries } : {}),
        },
      }),
    );

    return this.unwrapResponse<DatasetMetadata>(response, `create dataset "${options.name}"`);
  }

  /**
   * Updates a dataset by its slug or ID.
   */
  async updateDataset(slugOrId: string, options: UpdateDatasetOptions): Promise<DatasetMetadata> {
    this.config.logger.debug(`Updating dataset: ${slugOrId}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.PATCH("/api/v1/dataset/{slugOrId}", {
        params: {
          path: { slugOrId },
        },
        body: {
          name: options.name,
          columnTypes: options.columnTypes && toApiColumnTypes(options.columnTypes),
        },
      }),
    );

    return this.unwrapResponse<DatasetMetadata>(response, `update dataset "${slugOrId}"`, slugOrId);
  }

  /**
   * Deletes (archives) a dataset by its slug or ID.
   */
  async deleteDataset(slugOrId: string): Promise<DatasetMetadata> {
    this.config.logger.debug(`Deleting dataset: ${slugOrId}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.DELETE("/api/v1/dataset/{slugOrId}", {
        params: {
          path: { slugOrId },
        },
      }),
    );

    return this.unwrapResponse<DatasetMetadata>(response, `delete dataset "${slugOrId}"`, slugOrId);
  }

  /**
   * Creates records in a dataset in batch.
   */
  async createRecords(
    slugOrId: string,
    entries: Record<string, unknown>[],
  ): Promise<BatchCreateRecordsResponse> {
    this.config.logger.debug(`Creating ${entries.length} records in dataset: ${slugOrId}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.POST("/api/v1/dataset/{slugOrId}/records", {
        params: {
          path: { slugOrId },
        },
        body: { entries },
      }),
    );

    return this.unwrapResponse<BatchCreateRecordsResponse>(
      response,
      `create records in dataset "${slugOrId}"`,
      slugOrId,
    );
  }

  /**
   * Updates a single record in a dataset.
   */
  async updateRecord(
    slugOrId: string,
    recordId: string,
    entry: Record<string, unknown>,
  ): Promise<DatasetRecordResponse> {
    this.config.logger.debug(`Updating record ${recordId} in dataset: ${slugOrId}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.PATCH("/api/v1/dataset/{slugOrId}/records/{recordId}", {
        params: {
          path: { slugOrId, recordId },
        },
        body: { entry },
      }),
    );

    return this.unwrapResponse<DatasetRecordResponse>(
      response,
      `update record "${recordId}" in dataset "${slugOrId}"`,
      slugOrId,
    );
  }

  /**
   * Updates the rows whose `key` column matches an entry, adds the entries whose key is new, and
   * leaves alone the rows an entry would not change. Columns an entry leaves out keep their
   * values. Refuses, before writing anything, a key that more than one existing row holds.
   */
  async upsertRecords(
    slugOrId: string,
    entries: Record<string, unknown>[],
    { key }: UpsertRecordsOptions,
  ): Promise<UpsertRecordsResult> {
    const result: UpsertRecordsResult = { created: [], updated: [], unchanged: 0 };
    if (entries.length === 0) {
      // Still a read, so a mistyped slug answers DatasetNotFoundError.
      await this.listRecords(slugOrId, { page: 1, limit: 1 });
      return result;
    }

    const existing = new Map<string | undefined, DatasetEntry[]>();
    for (const row of (await this.getDataset(slugOrId)).entries) {
      if (!(key in row.entry)) continue;
      const rowKey = keyOf(row.entry[key]);
      existing.set(rowKey, [...(existing.get(rowKey) ?? []), row]);
    }
    const duplicated = entries
      .filter((entry) => (existing.get(keyOf(entry[key]))?.length ?? 0) > 1)
      .map((entry) => keyOf(entry[key]));
    if (duplicated.length > 0) {
      throw new DatasetValidationError(
        `More than one row holds ${key} = ${duplicated.join(", ")}. ` +
          "Delete the extra rows, then upsert again.",
        "dataset_has_duplicate_key",
      );
    }

    const toCreate: Record<string, unknown>[] = [];
    for (const entry of entries) {
      const row = existing.get(keyOf(entry[key]))?.[0];
      if (!row) {
        toCreate.push(entry);
        continue;
      }
      const merged = { ...row.entry, ...entry };
      if (sameEntry(merged, row.entry)) {
        result.unchanged++;
        continue;
      }
      result.updated.push(await this.updateRecord(slugOrId, row.id, merged));
    }
    for (let start = 0; start < toCreate.length; start += CREATE_BATCH_SIZE) {
      const batch = toCreate.slice(start, start + CREATE_BATCH_SIZE);
      result.created.push(...(await this.createRecords(slugOrId, batch)).data);
    }

    return result;
  }

  /**
   * Deletes records from a dataset by IDs.
   */
  async deleteRecords(slugOrId: string, recordIds: string[]): Promise<DeleteRecordsResponse> {
    this.config.logger.debug(`Deleting ${recordIds.length} records from dataset: ${slugOrId}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.DELETE("/api/v1/dataset/{slugOrId}/records", {
        params: {
          path: { slugOrId },
        },
        body: { recordIds },
      }),
    );

    return this.unwrapResponse<DeleteRecordsResponse>(
      response,
      `delete records from dataset "${slugOrId}"`,
      slugOrId,
    );
  }

  /**
   * @param slugOrId - The slug or ID of the dataset
   * @param options - Pagination options (page, limit)
   * @returns Paginated list of records
   */
  async listRecords(
    slugOrId: string,
    options?: ListRecordsOptions,
  ): Promise<ListRecordsApiResponse> {
    this.config.logger.debug(`Listing records for dataset: ${slugOrId}`);

    const response = await this.asResponseEnvelope(
      this.config.langwatchApiClient.GET("/api/v1/dataset/{slugOrId}/records", {
        params: {
          path: { slugOrId },
          query: {
            page: options?.page,
            limit: options?.limit,
          },
        },
      }),
    );

    return this.unwrapResponse<ListRecordsApiResponse>(
      response,
      `list records in dataset "${slugOrId}"`,
      slugOrId,
    );
  }

  /**
   * Sends a multipart/form-data request using raw fetch, since openapi-fetch
   * hardcodes content-type: application/json and file uploads must bypass it.
   */
  private async fetchMultipart<T>(
    path: string,
    formData: FormData,
    operation: string,
    slugOrId?: string,
  ): Promise<T> {
    const { endpoint, apiKey } = this.config;
    const url = `${endpoint}${path}`;

    const response = await langwatchFetch(url, {
      method: "POST",
      headers: buildRequestHeaders({ apiKey }),
      body: formData,
    });

    if (!response.ok) {
      const rawBody = await response.text();
      let errorBody: unknown = rawBody;
      if (rawBody) {
        try {
          errorBody = JSON.parse(rawBody);
        } catch {
          // Keep the plain-text body.
          void 0;
        }
      }

      this.handleApiError(operation, errorBody, response.status, slugOrId);
    }

    return (await response.json()) as T;
  }

  /**
   * Creates a new dataset from a file upload.
   * @param options - The dataset name and file to upload
   * @returns The created dataset metadata with record count
   */
  async createDatasetFromUpload(
    options: CreateFromUploadOptions,
  ): Promise<CreateFromUploadResponse> {
    this.config.logger.debug(`Creating dataset from upload: ${options.name}`);

    const formData = new FormData();
    formData.append("name", options.name);
    formData.append("file", options.file);

    return this.fetchMultipart<CreateFromUploadResponse>(
      "/api/v1/dataset/upload",
      formData,
      `create dataset from upload "${options.name}"`,
    );
  }

  /**
   * @param slugOrId - The slug or ID of the dataset
   * @param file - The file to upload (File or Blob)
   * @param ifExists - Strategy when dataset exists: "append" (default), "replace", or "error"
   */
  async uploadWithStrategy(
    slugOrId: string,
    file: File | Blob,
    ifExists: "append" | "replace" | "error" = "append",
  ): Promise<UploadResponse> {
    switch (ifExists) {
      case "append":
        return this._uploadAppend(slugOrId, file);
      case "replace":
        return this._uploadReplace(slugOrId, file);
      case "error":
        return this._uploadError(slugOrId, file);
    }
  }

  /**
   * Converts a CreateFromUploadResponse to the unified UploadResponse shape.
   */
  private toUploadResponse(result: CreateFromUploadResponse): UploadResponse {
    return {
      dataset: {
        id: result.id,
        name: result.name,
        slug: result.slug,
        columnTypes: result.columnTypes,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
      },
      recordsCreated: result.recordsCreated,
      datasetId: result.id,
    };
  }

  /**
   * Append strategy: try uploading to existing dataset; if not found, create from file.
   */
  private async _uploadAppend(slugOrId: string, file: File | Blob): Promise<UploadResponse> {
    try {
      return await this.uploadFile(slugOrId, file);
    } catch (error) {
      if (error instanceof DatasetNotFoundError) {
        return this.toUploadResponse(await this.createDatasetFromUpload({ name: slugOrId, file }));
      }
      throw error;
    }
  }

  /**
   * Replace strategy: upload the file, then remove the records that were there
   * before, so a refused file leaves them untouched. Creates the dataset if it
   * is not found.
   */
  private async _uploadReplace(slugOrId: string, file: File | Blob): Promise<UploadResponse> {
    let oldRecordIds: string[];
    try {
      if (!(await this.datasetExists(slugOrId))) throw new DatasetNotFoundError(slugOrId);
      oldRecordIds = await this._listAllRecordIds(slugOrId);
    } catch (error) {
      if (error instanceof DatasetNotFoundError) {
        return this.toUploadResponse(await this.createDatasetFromUpload({ name: slugOrId, file }));
      }
      throw error;
    }

    const result = await this.uploadFile(slugOrId, file);
    await this._deleteOldRecords(slugOrId, oldRecordIds);
    return result;
  }

  /**
   * Error strategy: if dataset exists, throw 409; if not found, create from file.
   */
  private async _uploadError(slugOrId: string, file: File | Blob): Promise<UploadResponse> {
    if (await this.datasetExists(slugOrId)) {
      throw new DatasetApiError(`Dataset already exists: ${slugOrId}`, 409, "upload");
    }

    return this.toUploadResponse(await this.createDatasetFromUpload({ name: slugOrId, file }));
  }

  /** The ids of every record in the dataset, page by page, keeping no row's values. */
  private async _listAllRecordIds(slugOrId: string): Promise<string[]> {
    const ids: string[] = [];
    for await (const page of this.recordPages(slugOrId)) {
      if (page === "missing") throw new DatasetNotFoundError(slugOrId);
      for (const row of page.rows) ids.push(row.id);
    }
    return ids;
  }

  /**
   * Removes the records a replace found before its upload. The new rows are
   * already in, so a failure here leaves them with the old rows not yet
   * removed, and the error says how many may be left.
   */
  private async _deleteOldRecords(slugOrId: string, recordIds: string[]): Promise<void> {
    let removed = 0;
    try {
      for (; removed < recordIds.length; removed += REPLACE_DELETE_BATCH_SIZE) {
        await this.deleteRecords(
          slugOrId,
          recordIds.slice(removed, removed + REPLACE_DELETE_BATCH_SIZE),
        );
      }
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error);
      throw new DatasetApiError(
        `The new rows were added to dataset "${slugOrId}", but removing the rows that were there before failed (${cause}): ${removed} of ${recordIds.length} were removed and up to ${recordIds.length - removed} may still be there beside the new rows. Run the replace again to remove them.`,
        statusOf(error),
        "replace: remove old records",
        error,
      );
    }
  }

  /**
   * Uploads a file to an existing dataset.
   */
  async uploadFile(slugOrId: string, file: File | Blob): Promise<UploadResponse> {
    this.config.logger.debug(`Uploading file to dataset: ${slugOrId}`);

    const formData = new FormData();
    formData.append("file", file);

    return this.fetchMultipart<UploadResponse>(
      `/api/v1/dataset/${encodeURIComponent(slugOrId)}/upload`,
      formData,
      `upload file to dataset "${slugOrId}"`,
      slugOrId,
    );
  }
}
