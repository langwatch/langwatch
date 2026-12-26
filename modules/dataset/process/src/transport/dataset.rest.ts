/** Datasets REST API. */
import {
  BadRequestError,
  defineRestRouter,
  InternalServerError,
  MANAGEMENT_API_VERSION,
  projectRequestContext,
  type RestDoorCredential,
  type RestTransportDeclaration,
} from "@langwatch/api/rest";
import {
  DATASET_ATTACHMENT_MULTIPART_SLACK_BYTES,
  DATASET_ATTACHMENT_REQUEST_MAX_BYTES,
  DATASET_DEFAULT_LIMITS,
  DatasetApi,
  DatasetAttachmentTooLargeError,
  datasetAttachmentUploadSchema,
  datasetRestArchivedSchema,
  datasetRestAttachmentFieldsSchema,
  datasetRestAttachmentQuerySchema,
  datasetRestAttachmentUploadSchema,
  datasetRestBatchCreateRecordsSchema,
  datasetRestCreateSchema,
  datasetRestDeleteRecordsSchema,
  datasetRestDetailResponseSchema,
  datasetRestImportSchema,
  datasetRestAppendImportSchema,
  datasetRestNoUploadFieldsSchema,
  datasetRestUploadCreatedSchema,
  datasetRestUploadFieldsSchema,
  datasetImportAppendedSchema,
  datasetImportStartedSchema,
  datasetRestEntriesAddedSchema,
  datasetRestLegacyEntriesSchema,
  datasetRestListResponseSchema,
  datasetRestPaginationQuerySchema,
  datasetRecordSchema,
  datasetRestRecordPageSchema,
  datasetRestRecordParamsSchema,
  datasetRestRecordsCreatedSchema,
  datasetRestRecordsDeletedSchema,
  datasetRestSlugOrIdParamsSchema,
  datasetRestSlugParamsSchema,
  datasetRestSummarySchema,
  datasetRestUpdateRecordSchema,
  datasetRestUpdateSchema,
  formatDatasetByteLimit,
  storedDatasetAttachmentSchema,
  UploadValidationError,
  datasetRestSaveVersionSchema,
  datasetRestVersionListSchema,
  datasetRestNoBodySchema,
  datasetRestVersionPageQuerySchema,
  datasetRestVersionParamsSchema,
  datasetVersionPageSchema,
  datasetVersionRestoredSchema,
  datasetVersionSchema,
  type DatasetColumns,
  type DatasetRecordPage,
} from "@langwatch/dataset-contract";
import { markForeignText } from "@langwatch/observability";
import { resolveRequestBound } from "@langwatch/plans";

import { datasetAuthorOf } from "../rules/dataset-version-author.rules.ts";

/**
 * The two column refusals an append raises, given their HTTP grain here rather
 * than in the family's `onError`: both answer with the application's own
 * sentence in `error`. It names the customer's columns, so no log line keeps it.
 */
function rethrowColumnRefusal(error: unknown): never {
  if (error instanceof Error && error.name === "InvalidColumnError") {
    throw markForeignText(new BadRequestError(error.message));
  }
  if (error instanceof Error && error.name === "MalformedColumnTypesError") {
    throw markForeignText(new InternalServerError(error.message));
  }

  throw error;
}

/** Where a dataset lives in the platform, for the URL every answer carries. */
function datasetUrl(app: DatasetApi, projectSlug: string, datasetId: string): string {
  return app.platformUrl({ projectSlug, path: `/datasets/${datasetId}` });
}

/** One page of records as this family answers it: rows, paging and the dataset's summary. */
function recordPage(app: DatasetApi, projectSlug: string, page: DatasetRecordPage) {
  const { dataset } = page;

  return {
    data: page.data,
    pagination: page.pagination,
    ...(dataset && {
      dataset: {
        id: dataset.id,
        name: dataset.name,
        slug: dataset.slug,
        columnTypes: dataset.columnTypes,
        createdAt: dataset.createdAt,
        updatedAt: dataset.updatedAt,
        platformUrl: datasetUrl(app, projectSlug, dataset.id),
      },
    }),
  };
}

/**
 * How many files one caller may send in a minute: far above a person filling
 * cells, and enough to load tens of thousands of files in an hour.
 */
const ATTACHMENT_UPLOADS_PER_MINUTE = resolveRequestBound(
  "datasetAttachmentUploadsPerMinute",
  "FREE",
);

/** Where a dataset attachment's file is uploaded now. */
const ATTACHMENT_UPLOADS_SUCCESSOR = "/api/dataset/attachments/uploads";

/** Where a dataset is built from an uploaded file now (ADR-158 §8). */
const IMPORTS_SUCCESSOR = "/api/v1/dataset/imports";

/**
 * The deprecated /upload pair's whole-request cap. The pair holds the posted
 * file in memory, so it stops at one full row; a larger file is uploaded as a
 * stored object and imported, which reads it as a stream.
 */
const UPLOAD_FILE_MAX_BYTES = DATASET_DEFAULT_LIMITS.rowBytes;

const uploadBodyLimit = {
  maxBytes: UPLOAD_FILE_MAX_BYTES + DATASET_ATTACHMENT_MULTIPART_SLACK_BYTES,
  onExceeded: () =>
    new UploadValidationError(
      `The file is larger than the ${formatDatasetByteLimit(UPLOAD_FILE_MAX_BYTES)} this address accepts. ` +
        "Upload it as a stored object with the purpose dataset_import, then create the dataset " +
        "from it at POST /api/dataset/imports.",
      "file_too_large",
    ),
};

const UPLOAD_THEN_IMPORT =
  "upload the file as a stored object with the purpose dataset_import, then create the dataset from it";

export function createDatasetRest(): Readonly<{
  protocol: "rest";
  namespace: string;
  router: () => RestTransportDeclaration<
    DatasetApi,
    RestDoorCredential,
    typeof projectRequestContext
  >;
}> {
  return (
    defineRestRouter(DatasetApi)
      .withNamespace("dataset")
      .withVersion(MANAGEMENT_API_VERSION)

      .get("/", "getApiDataset")
      .withQuery(datasetRestPaginationQuerySchema)
      .withPermission("datasets:view", { legacyKey: "legacy_project_key_experiments" })
      .withMiddlewareContext(projectRequestContext)
      .withOutput(datasetRestListResponseSchema)
      .withDocs({
        description: "List all non-archived datasets for the project (paginated)",
      })
      .handle(async ({ app, input, scope }, project) => {
        const result = await app.listDatasets({
          projectId: scope.id,
          page: input.page,
          limit: input.limit,
        });

        return {
          ...result,
          data: result.data.map((dataset) => ({
            id: dataset.id,
            name: dataset.name,
            slug: dataset.slug,
            columnTypes: dataset.columnTypes,
            createdAt: dataset.createdAt,
            updatedAt: dataset.updatedAt,
            recordCount: dataset.recordCount,
            platformUrl: datasetUrl(app, project.projectSlug, dataset.id),
          })),
        };
      })

      // Creating asks for `datasets:create`, not `datasets:manage`. `:manage`
      // still implies `:create` through the RBAC hierarchy, so every role and
      // key that could create a dataset yesterday still can.
      .post("/", "postApiDataset")
      .keepsRecords()
      .withAudit("dataset.upsert")
      .withInput(datasetRestCreateSchema)
      .withPermission("datasets:create")
      .withMiddlewareContext(projectRequestContext)
      .withStatus(201)
      .withOutput(datasetRestSummarySchema)
      .withDocs({
        description:
          "Create a new dataset, optionally with its first rows in `entries`, written in the same call.",
      })
      .handle(async ({ app, input, scope, actor }, project) => {
        const dataset = await app
          .upsertDataset({
            projectId: scope.id,
            name: input.name,
            columnTypes: input.columnTypes,
            ...(input.entries && input.entries.length > 0
              ? { datasetRecords: input.entries, enforceBatchBound: true }
              : {}),
            editedBy: datasetAuthorOf({ actor }),
          })
          .catch(rethrowColumnRefusal);

        return {
          id: dataset.id,
          name: dataset.name,
          slug: dataset.slug,
          columnTypes: dataset.columnTypes,
          createdAt: dataset.createdAt,
          updatedAt: dataset.updatedAt,
          platformUrl: datasetUrl(app, project.projectSlug, dataset.id),
        };
      })

      // Rows live inside a dataset; adding them mutates that dataset —
      // `:update`, not `:create`.
      .post("/:slugOrId/records", "postApiDatasetBySlugOrIdRecords")
      .keepsRecords()
      .withAudit("datasetRecord.create")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withInput(datasetRestBatchCreateRecordsSchema)
      .withPermission("datasets:update")
      .withStatus(201)
      .withOutput(datasetRestRecordsCreatedSchema)
      .withDocs({ description: "Create records in a dataset in batch" })
      .handle(async ({ app, input, scope, actor }) => {
        const records = await app
          .batchCreateRecords({
            slugOrId: input.slugOrId,
            projectId: scope.id,
            entries: input.entries,
            editedBy: datasetAuthorOf({ actor }),
          })
          .catch(rethrowColumnRefusal);

        return { data: records };
      })

      // The legacy spelling of the batch-records route above; same grain, and
      // the same application operation, so the two can never disagree.
      .post("/:datasetSlug/entries", "postApiDatasetBySlugEntries")
      .keepsRecords()
      .withAudit("datasetRecord.create")
      .withParams(datasetRestSlugParamsSchema)
      .withInput(datasetRestLegacyEntriesSchema)
      .withPermission("datasets:update")
      .withOutput(datasetRestEntriesAddedSchema)
      .withDocs({ description: "Add entries to a dataset" })
      .handle(async ({ app, input, scope, actor }) => {
        await app
          .batchCreateRecords({
            slugOrId: input.datasetSlug,
            projectId: scope.id,
            entries: input.entries,
            editedBy: datasetAuthorOf({ actor }),
          })
          .catch(rethrowColumnRefusal);

        return { success: true as const };
      })

      // A dataset is built from a confirmed `dataset_import` file; the bytes never
      // pass through here (ADR-158 §6). Preparation runs in the background.
      .post("/imports", "postApiDatasetImports")
      .keepsRecords()
      .withAudit("dataset.createFromStoredObject")
      .withInput(datasetRestImportSchema)
      .withPermission("datasets:create")
      .withStatus(201)
      .withOutput(datasetImportStartedSchema)
      .withDocs({
        summary: "Create a dataset from an uploaded file",
        description: "Create a dataset from an uploaded and confirmed file",
      })
      .handle(({ app, input, scope }) =>
        app.createDatasetFromStoredObject({ ...input, projectId: scope.id }),
      )

      .post("/:slugOrId/imports", "postApiDatasetBySlugOrIdImports")
      .keepsRecords()
      .withAudit("dataset.appendStoredObject")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withInput(datasetRestAppendImportSchema)
      .withPermission("datasets:update")
      .withOutput(datasetImportAppendedSchema)
      .withDocs({
        summary: "Import an uploaded file into a dataset",
        description: "Add an uploaded and confirmed file's rows to a dataset",
      })
      .handle(({ app, input, scope }) =>
        app.appendStoredObjectToDataset({ ...input, projectId: scope.id }),
      )

      // Deprecated, time-boxed exception to "no bytes": the Python SDK still posts
      // files here. Both retire in the next release (ADR-158 §8).
      .post("/upload", "postApiDatasetUpload")
      .keepsRecords()
      .withAudit("dataset.createFromStoredObject")
      .withMultipart({ fields: datasetRestUploadFieldsSchema, files: { file: { required: true } } })
      .withBodyLimit(uploadBodyLimit)
      .withPermission("datasets:create")
      .withStatus(201)
      .withOutput(datasetRestUploadCreatedSchema)
      .withDeprecated({ successor: IMPORTS_SUCCESSOR, notice: UPLOAD_THEN_IMPORT })
      .withDocs({ description: "Create a new dataset from an uploaded file (CSV, JSON, JSONL)" })
      .handle(({ app, input, files, scope }) =>
        app.createDatasetFromUpload({
          projectId: scope.id,
          name: input.name,
          filename: files.file.name,
          bytes: files.file.stream(),
          fileSize: files.file.size,
        }),
      )

      .post("/:slugOrId/upload", "postApiDatasetBySlugOrIdUpload")
      .keepsRecords()
      .withAudit("dataset.appendStoredObject")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withMultipart({
        fields: datasetRestNoUploadFieldsSchema,
        files: { file: { required: true } },
      })
      .withBodyLimit(uploadBodyLimit)
      .withPermission("datasets:update")
      .withOutput(datasetImportAppendedSchema)
      .withDeprecated({ successor: IMPORTS_SUCCESSOR, notice: UPLOAD_THEN_IMPORT })
      .withDocs({ description: "Upload a file (CSV, JSON, JSONL) to an existing dataset" })
      .handle(({ app, input, files, scope }) =>
        app.uploadToExistingDataset({
          slugOrId: input.slugOrId,
          projectId: scope.id,
          filename: files.file.name,
          bytes: files.file.stream(),
          fileSize: files.file.size,
        }),
      )

      // Deprecated, the same time-boxed exception as the /upload pair: the posted
      // file is stored as a dataset attachment. Retires in the next release (ADR-158 §8).
      .post("/attachments", "postApiDatasetAttachments")
      .keepsRecords()
      .withAudit("dataset.createAttachmentUpload")
      .withQuery(datasetRestAttachmentQuerySchema)
      .withMultipart({
        fields: datasetRestAttachmentFieldsSchema,
        files: { file: { required: true } },
      })
      .withBodyLimit({
        maxBytes: DATASET_ATTACHMENT_REQUEST_MAX_BYTES,
        onExceeded: () =>
          new DatasetAttachmentTooLargeError(DATASET_DEFAULT_LIMITS.attachmentBytes),
      })
      .withRateLimit({ requests: ATTACHMENT_UPLOADS_PER_MINUTE, seconds: 60 })
      .withPermission("datasets:manage")
      .withOutput(storedDatasetAttachmentSchema)
      .withDeprecated({
        successor: ATTACHMENT_UPLOADS_SUCCESSOR,
        notice:
          "create the upload, send the file to the address it answers, confirm it as a stored object, then put its reference in the cell",
      })
      .withDocs({
        description:
          "Upload a file for an image or file column and get the reference a cell holds. The project is named by the `projectId` query parameter; the file goes in the `file` multipart field, with an optional `datasetId` field.",
        errors: [
          { status: 413, description: "The file is larger than the upload limit." },
          { status: 415, description: "The media type is not accepted." },
          { status: 429, description: "Too many uploads for this project in one minute." },
        ],
      })
      .handle(({ app, input, files, scope }) =>
        app.storeAttachmentUpload({
          projectId: scope.id,
          datasetId: input.datasetId,
          filename: files.file.name,
          mediaType: files.file.type,
          bytes: files.file.stream(),
          fileSize: files.file.size,
        }),
      )

      // The file's bytes never pass through here: the answer is the signed
      // address they are sent to, within the organization's per-file limit.
      .post("/attachments/uploads", "postApiDatasetAttachmentsUploads")
      .keepsRecords()
      .withAudit("dataset.createAttachmentUpload")
      .withInput(datasetRestAttachmentUploadSchema)
      .withRateLimit({ requests: ATTACHMENT_UPLOADS_PER_MINUTE, seconds: 60 })
      .withPermission("datasets:update")
      .withStatus(201)
      .withOutput(datasetAttachmentUploadSchema)
      .withDocs({
        summary: "Create an upload for an image or file cell",
        description:
          "Answers the address to PUT the file to. After the PUT, confirm the upload at `POST /api/v1/stored-objects/uploads/{objectId}/confirmation`, then write `/api/files/{projectId}/{objectId}/{filename}` into the cell.",
        errors: [
          { status: 413, description: "The file is larger than the organization's limit." },
          { status: 415, description: "The media type is not accepted." },
          { status: 429, description: "Too many uploads for this project in one minute." },
        ],
      })
      .handle(({ app, input, scope }) =>
        app.createAttachmentUpload({ ...input, projectId: scope.id }),
      )

      .get("/:slugOrId", "getApiDatasetBySlugOrId")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withPermission("datasets:view", { legacyKey: "legacy_project_key_experiments" })
      .withMiddlewareContext(projectRequestContext)
      .withOutput(datasetRestDetailResponseSchema)
      .withDocs({
        description:
          "Get a dataset by its slug or id, with every record inline. A dataset too large for one response is refused: read it page by page from `GET /{slugOrId}/records`.",
      })
      .handle(async ({ app, input, scope }, project) => {
        const { dataset, records } = await app.getDatasetWithinLimit({
          slugOrId: input.slugOrId,
          projectId: scope.id,
        });

        return {
          id: dataset.id,
          name: dataset.name,
          slug: dataset.slug,
          columnTypes: dataset.columnTypes,
          createdAt: dataset.createdAt,
          updatedAt: dataset.updatedAt,
          platformUrl: datasetUrl(app, project.projectSlug, dataset.id),
          data: records,
        };
      })

      // `:manage`, not `:update`. A change to the column KEY SET rewrites every
      // record onto the new set, so the shape of the whole dataset follows the
      // payload — that is administering a dataset, which is what `:manage` names.
      .patch("/:slugOrId", "patchApiDatasetBySlugOrId")
      // New column types re-map every record, which drops the values of a column left out.
      .withConfirmation({
        resource: "dataset",
        action: "edit",
        idParam: "slugOrId",
        when: (input) => input.columnTypes !== undefined,
        name: async ({ app, projectId, id }) =>
          (await app.findBySlugOrId({ slugOrId: id, projectId }))?.name,
      })
      .withAudit("dataset.upsert")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withInput(datasetRestUpdateSchema)
      .withPermission("datasets:manage")
      .withMiddlewareContext(projectRequestContext)
      .withOutput(datasetRestSummarySchema)
      .withDocs({
        description:
          "Update a dataset by its slug or id. New `columnTypes` re-key every record; send `columnRenames` to say which existing column each renamed column came from, so a save that deletes one column and renames another moves the right values.",
      })
      .handle(async ({ app, input, scope }, project) => {
        // Naming the dataset by slug is enough: the application resolves it and
        // takes the name and columns this patch did not send from the row it is
        // replacing.
        const updated = await app.upsertDataset({
          projectId: scope.id,
          slugOrId: input.slugOrId,
          name: input.name,
          columnTypes: input.columnTypes as DatasetColumns | undefined,
          ...(input.columnRenames ? { columnRenames: input.columnRenames } : {}),
        });

        return {
          id: updated.id,
          name: updated.name,
          slug: updated.slug,
          columnTypes: updated.columnTypes,
          createdAt: updated.createdAt,
          updatedAt: updated.updatedAt,
          platformUrl: datasetUrl(app, project.projectSlug, updated.id),
        };
      })

      // Destruction deliberately stays at `:manage` — it is the only grain that
      // carries it, and a read-and-write credential must not inherit it.
      .delete("/:slugOrId", "deleteApiDatasetBySlugOrId")
      .withAudit("dataset.deleteById")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withPermission("datasets:manage")
      .withConfirmation({
        resource: "dataset",
        action: "delete",
        idParam: "slugOrId",
        name: async ({ app, projectId, id }) =>
          (await app.findBySlugOrId({ slugOrId: id, projectId }))?.name,
      })
      .withOutput(datasetRestArchivedSchema)
      .withDocs({ description: "Archive a dataset (soft-delete)" })
      .handle(async ({ app, input, scope }) =>
        app.archiveDataset({ slugOrId: input.slugOrId, projectId: scope.id }),
      )

      .get("/:slugOrId/records", "getApiDatasetBySlugOrIdRecords")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withQuery(datasetRestPaginationQuerySchema)
      .withPermission("datasets:view", { legacyKey: "legacy_project_key_experiments" })
      .withMiddlewareContext(projectRequestContext)
      .withOutput(datasetRestRecordPageSchema)
      .withDocs({
        description:
          "List records for a dataset (paginated). Each page also carries the dataset itself. A page too large for one response is refused with `dataset_page_too_large`: ask again with the smaller `limit` the error names.",
      })
      .handle(async ({ app, input, scope }, project) =>
        recordPage(
          app,
          project.projectSlug,
          await app.listRecords({
            slugOrId: input.slugOrId,
            projectId: scope.id,
            page: input.page,
            limit: input.limit,
          }),
        ),
      )

      // The legacy spelling of the records list, beside the legacy `POST` of the
      // same path; SDKs that add entries there read them back from it too.
      .get("/:datasetSlug/entries", "getApiDatasetBySlugEntries")
      .withParams(datasetRestSlugParamsSchema)
      .withQuery(datasetRestPaginationQuerySchema)
      .withPermission("datasets:view", { legacyKey: "legacy_project_key_experiments" })
      .withMiddlewareContext(projectRequestContext)
      .withOutput(datasetRestRecordPageSchema)
      .withDocs({
        description: "List entries of a dataset (paginated). Same as GET /:slugOrId/records.",
      })
      .handle(async ({ app, input, scope }, project) =>
        recordPage(
          app,
          project.projectSlug,
          await app.listRecords({
            slugOrId: input.datasetSlug,
            projectId: scope.id,
            page: input.page,
            limit: input.limit,
          }),
        ),
      )

      // 201 when the record did not exist yet and was created, 200 when it was updated.
      .patch("/:slugOrId/records/:recordId", "patchApiDatasetBySlugOrIdRecordsByRecordId")
      .keepsRecords()
      .withAudit("datasetRecord.update")
      .withParams(datasetRestRecordParamsSchema)
      .withInput(datasetRestUpdateRecordSchema)
      .withPermission("datasets:update")
      .responds({ 200: datasetRecordSchema, 201: datasetRecordSchema })
      .withDocs({ description: "Update or create a record in a dataset" })
      .handle(async ({ app, input, scope, actor }) => {
        const { record, created } = await app.upsertRecord({
          slugOrId: input.slugOrId,
          projectId: scope.id,
          recordId: input.recordId,
          updatedRecord: input.entry,
          editedBy: datasetAuthorOf({ actor }),
        });

        return created ? { status: 201, body: record } : { status: 200, body: record };
      })

      // Destructive — stays at `:manage`, like the dataset archive above.
      .delete("/:slugOrId/records", "deleteApiDatasetBySlugOrIdRecords")
      .withAudit("datasetRecord.deleteMany")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withInput(datasetRestDeleteRecordsSchema)
      .withPermission("datasets:manage")
      .withConfirmation({
        resource: "dataset row",
        action: "delete",
        idsField: "recordIds",
        name: async () => null,
      })
      .withOutput(datasetRestRecordsDeletedSchema)
      .withDocs({ description: "Delete records from a dataset by IDs" })
      .handle(async ({ app, input, scope, actor }) =>
        app.deleteMatchingRecords({
          slugOrId: input.slugOrId,
          projectId: scope.id,
          recordIds: input.recordIds,
          editedBy: datasetAuthorOf({ actor }),
        }),
      )

      // Versions: spec modules/dataset/specs/dataset-versioning.feature.
      .get("/:slugOrId/versions", "getApiDatasetBySlugOrIdVersions")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withPermission("datasets:view", { legacyKey: "legacy_project_key_experiments" })
      .withOutput(datasetRestVersionListSchema)
      .withDocs({
        summary: "List dataset versions",
        description:
          "List a dataset's versions, newest first. A version is an immutable snapshot of the dataset's columns and rows, saved after edits go quiet, when an experiment run starts, by hand, or by a restore.",
      })
      .handle(async ({ app, input, scope }) => {
        const history = await app.listVersions({ projectId: scope.id, datasetId: input.slugOrId });
        return { data: history.versions, restorable: history.restorable };
      })

      .post("/:slugOrId/versions", "postApiDatasetBySlugOrIdVersions")
      .keepsRecords()
      .withAudit("dataset.saveVersion")
      .withParams(datasetRestSlugOrIdParamsSchema)
      .withInput(datasetRestSaveVersionSchema)
      .withPermission("datasets:update")
      .withOutput(datasetVersionSchema)
      .withDocs({
        summary: "Save a dataset version",
        description:
          "Save the dataset's current content as a version, with an optional name. When the content equals the latest version, no version is created and the latest one is answered (named, when a name is given).",
      })
      .handle(async ({ app, input, scope, actor }) =>
        app.saveVersion({
          projectId: scope.id,
          datasetId: input.slugOrId,
          ...(input.name !== undefined ? { name: input.name } : {}),
          editedBy: datasetAuthorOf({ actor }),
        }),
      )

      .get("/:slugOrId/versions/:version", "getApiDatasetBySlugOrIdVersionsByVersion")
      .withParams(datasetRestVersionParamsSchema)
      .withQuery(datasetRestVersionPageQuerySchema)
      .withPermission("datasets:view", { legacyKey: "legacy_project_key_experiments" })
      .withOutput(datasetVersionPageSchema)
      .withDocs({
        summary: "Get a dataset version",
        description:
          "Read one version of a dataset: its metadata and a page of the rows it held. A version the dataset does not have is refused with `dataset_version_not_found`.",
        errors: [{ status: 404, description: "The dataset has no version with that number." }],
      })
      .handle(async ({ app, input, scope }) =>
        app.getVersionPage({
          projectId: scope.id,
          datasetId: input.slugOrId,
          version: input.version,
          page: input.page,
          limit: input.limit,
        }),
      )

      .post(
        "/:slugOrId/versions/:version/restore",
        "postApiDatasetBySlugOrIdVersionsByVersionRestore",
      )
      // The content it replaces is saved as a version first, so nothing is lost.
      .keepsRecords()
      .withAudit("dataset.restoreVersion")
      .withParams(datasetRestVersionParamsSchema)
      .withInput(datasetRestNoBodySchema)
      .withPermission("datasets:manage")
      .withOutput(datasetVersionRestoredSchema)
      .withDocs({
        summary: "Restore a dataset version",
        description:
          "Restore a version: the dataset's columns and rows become the version's, and the result is saved as a new version. Earlier versions are never changed.",
        errors: [{ status: 404, description: "The dataset has no version with that number." }],
      })
      .handle(async ({ app, input, scope, actor }) =>
        app.restoreVersion({
          projectId: scope.id,
          datasetId: input.slugOrId,
          version: input.version,
          editedBy: datasetAuthorOf({ actor }),
        }),
      )
      .build()
  );
}
