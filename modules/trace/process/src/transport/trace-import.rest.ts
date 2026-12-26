/**
 * The import door: old traces of a self-hosted install that kept them in Elasticsearch, sent by
 * `cmd/esimport`. Closed unless LANGWATCH_TRACE_IMPORT_ENABLED is set, always on Cloud. ADR-289.
 */
import {
  badRequestSchema,
  baseResponses,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
  resolver,
} from "@langwatch/api/rest";
import { moduleApi } from "@langwatch/module";
import {
  traceImportBodySchema,
  type TraceImportResponse,
  traceImportResponseSchema,
  type TraceImportSettings,
  traceImportSettingsSchema,
} from "@langwatch/trace-contract";

export interface TraceImportMembers {
  traceImportMaxBodyBytes(): number;
  getTraceImportSettings(input: { projectId: string }): Promise<TraceImportSettings>;
  importTraces(input: {
    projectId: string;
    traces: readonly Record<string, unknown>[];
  }): Promise<TraceImportResponse>;
}

const TraceImportApi = moduleApi<TraceImportMembers>()("trace");

export const TRACE_IMPORT_PATH = "/api/trace-import";

export const traceImportRest = defineRestRouter(TraceImportApi)
  .withNamespace("trace-import")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")

  .get("/", "getTraceImportSettings")
  .withPermission("traces:create")
  .withOutput(traceImportSettingsSchema)
  .withDocs({
    operationId: "getApiTraceImport",
    summary: "Read the trace import settings",
    description:
      "What an import of old traces must fit: how far back it reaches, how long the project keeps traces, and the size of one request. Refused with `trace_import_disabled` unless a self-hosted install has switched the import on.",
    responses: {
      ...baseResponses,
      200: {
        description: "The import is switched on",
        content: { "application/json": { schema: resolver(traceImportSettingsSchema) } },
      },
    },
  })
  .handle(({ app, scope }) => app.getTraceImportSettings({ projectId: scope.id }))

  .post("/", "importTraces")
  .keepsRecords()
  .withoutAudit("ingestion")
  .withInput(traceImportBodySchema)
  .withBodyLimit({ maxBytes: (app) => app.traceImportMaxBodyBytes() })
  .withPermission("traces:create")
  .withOutput(traceImportResponseSchema)
  .withDocs({
    operationId: "postApiTraceImport",
    summary: "Import old traces",
    description:
      "Stores whole traces of an older self-hosted install with their own ids and times: spans, metadata, evaluations and user events, up to five years old. Answers each trace on its own. No online evaluation, alert or automation runs on them. Traces that started before the current month do not count towards the plan. Refused with `trace_import_disabled` unless a self-hosted install has switched the import on.",
    responses: {
      ...baseResponses,
      200: {
        description: "One result per trace, in the order sent",
        content: { "application/json": { schema: resolver(traceImportResponseSchema) } },
      },
      400: {
        description: "The body is not a list of traces",
        content: { "application/json": { schema: resolver(badRequestSchema) } },
      },
    },
  })
  .handle(({ app, input, scope }) =>
    app.importTraces({ projectId: scope.id, traces: input.traces }),
  )

  .build();
