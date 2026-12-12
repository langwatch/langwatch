/**
 * `/api/evaluations/v3/*` - the older name of the `/api/experiments` workbench doors, which the
 * Python and TypeScript SDKs still call. Same operations, permissions, doors and bodies; kept out
 * of the published document, as main kept it.
 */
import {
  defineRestRouter,
  MANAGEMENT_API_VERSION,
  projectRequestContext,
} from "@langwatch/api/rest";
import {
  abortExperimentRunRequestSchema,
  abortExperimentRunResponseSchema,
  evaluationSlugParamsSchema,
  evaluationSlugVersionParamsSchema,
  executionRequestSchema,
  listRunsQuerySchema,
  listRunsResponseSchema,
  listVersionsQuerySchema,
  listWorkbenchVersionsResponseSchema,
  restoreWorkbenchVersionBodySchema,
  restoreWorkbenchVersionResponseSchema,
  runIdParamsSchema,
  runRefusalSchema,
  runResultsQuerySchema,
  runResultsResponseSchema,
  runStatusResponseSchema,
  saveWorkbenchStateBodySchema,
  saveWorkbenchStateResponseSchema,
  workbenchStateAnswerSchema,
  workbenchStateQuerySchema,
} from "@langwatch/experiment-contract";
import { resolveRequestBound } from "@langwatch/plans";

import {
  experimentWorkbenchCredential,
  ExperimentV3RestApi,
  runEventsOf,
  negotiatedRunAnswer,
} from "./experiment-v3.rest.ts";

const BODY_LIMIT_JSON_BYTES = resolveRequestBound("bodyLimitJsonBytes", "ENTERPRISE");

const HIDDEN = { hide: true } as const;

export const experimentV3LegacyRest = defineRestRouter(ExperimentV3RestApi)
  .withNamespace("evaluations")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("v1-in-path", { generation: "v3" })

  .post("/:evaluationSlug/run", "postApiEvaluationsV3BySlugRun")
  .spends()
  .runsCode()
  .keepsRecords()
  .withParams(evaluationSlugParamsSchema)
  .withRawBody("text", { mediaType: "application/json", mismatch: "accepted" })
  .withBodyLimit({ maxBytes: BODY_LIMIT_JSON_BYTES })
  .withPermission("evaluations:create", { legacyKey: "legacy_project_key_experiments" })
  .withoutAudit("run, not a change")
  .withResponse("negotiated", {})
  .withDocs(HIDDEN)
  .withMiddlewareContext(projectRequestContext, experimentWorkbenchCredential)
  .handle(async ({ app, input, raw, response, scope }, project, credential) =>
    negotiatedRunAnswer(
      response,
      await app.startSavedRun({
        projectId: scope.id,
        projectSlug: project.projectSlug,
        slug: input.evaluationSlug,
        body: raw,
        acceptsEvents: response.wantsEvents,
        credential,
      }),
    ),
  )

  .get("/runs", "getApiEvaluationsV3Runs")
  .withQuery(listRunsQuerySchema)
  .withPermission("evaluations:view", { legacyKey: "legacy_project_key_experiments" })
  .responds({ 200: listRunsResponseSchema, 400: runRefusalSchema })
  .withDocs(HIDDEN)
  .handle(({ app, input, scope }) => app.listRunsPage({ ...input, projectId: scope.id }))

  .get("/runs/:runId", "getApiEvaluationsV3RunsByRunId")
  .withParams(runIdParamsSchema)
  .withPermission("evaluations:view", { legacyKey: "legacy_project_key_experiments" })
  .withOutput(runStatusResponseSchema)
  .withDocs(HIDDEN)
  .handle(({ app, input, scope }) => app.pollRun({ projectId: scope.id, runId: input.runId }))

  .get("/runs/:runId/results", "getApiEvaluationsV3RunsByRunIdResults")
  .withParams(runIdParamsSchema)
  .withQuery(runResultsQuerySchema)
  .withPermission("evaluations:view", { legacyKey: "legacy_project_key_experiments" })
  .servesContent()
  .withOutput(runResultsResponseSchema)
  .withDocs(HIDDEN)
  .handle(({ app, input, scope }) => app.readRunResults({ ...input, projectId: scope.id }))

  .get("/:evaluationSlug/workbench-state", "getApiEvaluationsV3BySlugWorkbenchState")
  .withParams(evaluationSlugParamsSchema)
  .withQuery(workbenchStateQuerySchema)
  .withPermission("experiments:view", { legacyKey: "legacy_project_key_experiments" })
  .withOutput(workbenchStateAnswerSchema)
  .withDocs(HIDDEN)
  .handle(({ app, input, scope }) =>
    app.readWorkbenchStateBySlug({
      projectId: scope.id,
      slug: input.evaluationSlug,
      fields: input.fields,
    }),
  )

  .put("/:evaluationSlug/workbench-state", "putApiEvaluationsV3BySlugWorkbenchState")
  .keepsRecords()
  .withParams(evaluationSlugParamsSchema)
  .withInput(saveWorkbenchStateBodySchema)
  .withPermission("experiments:update", { legacyKey: "legacy_project_key_experiments" })
  .withAudit("experiments.saveEvaluationsV3")
  .withOutput(saveWorkbenchStateResponseSchema)
  .withDocs(HIDDEN)
  .withMiddlewareContext(projectRequestContext, experimentWorkbenchCredential)
  .handle(({ app, input: { evaluationSlug, ...body }, scope }, _project, credential) =>
    app.saveWorkbenchStateBySlug(
      { ...body, projectId: scope.id, slug: evaluationSlug },
      { kind: "credential", credential },
    ),
  )

  .get("/:evaluationSlug/versions", "getApiEvaluationsV3BySlugVersions")
  .withParams(evaluationSlugParamsSchema)
  .withQuery(listVersionsQuerySchema)
  .withPermission("experiments:view", { legacyKey: "legacy_project_key_experiments" })
  .withOutput(listWorkbenchVersionsResponseSchema)
  .withDocs(HIDDEN)
  .handle(({ app, input: { evaluationSlug, ...query }, scope }) =>
    app.listWorkbenchVersionsBySlug({ ...query, projectId: scope.id, slug: evaluationSlug }),
  )

  .post(
    "/:evaluationSlug/versions/:version/restore",
    "postApiEvaluationsV3BySlugVersionsByVersionRestore",
  )
  .keepsRecords()
  .withParams(evaluationSlugVersionParamsSchema)
  .withPermission("experiments:update", { legacyKey: "legacy_project_key_experiments" })
  .withAudit("experiments.restoreWorkbenchVersion")
  .withInput(restoreWorkbenchVersionBodySchema)
  .withOutput(restoreWorkbenchVersionResponseSchema)
  .withDocs(HIDDEN)
  .withMiddlewareContext(projectRequestContext, experimentWorkbenchCredential)
  .handle(async ({ app, input, scope }, _project, credential) => ({
    version: (
      await app.restoreWorkbenchVersionBySlug(
        { projectId: scope.id, slug: input.evaluationSlug, version: input.version },
        { kind: "credential", credential },
      )
    ).version,
  }))

  .build();

/** The two browser-session doors main's alias forwarded as well. */
export const experimentWorkbenchRunLegacyRest = defineRestRouter(ExperimentV3RestApi)
  .withNamespace("evaluations")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("v1-in-path", { generation: "v3" })
  .withCredential("browser")

  .post("/execute", "executeEvaluationsV3Experiment")
  .spends()
  .runsCode()
  .keepsRecords()
  .withInput(executionRequestSchema)
  .withPermission("evaluations:manage", { at: "route", param: "projectId" })
  .withoutAudit("run, not a change")
  .withResponse("sse", {})
  .withDocs(HIDDEN)
  .handle(async ({ app, input, actor, response }) =>
    response.events(runEventsOf((await app.executeWorkbenchRun(input, actor)).events)),
  )

  .post("/abort", "abortEvaluationsV3ExperimentRun")
  .keepsRecords()
  .withInput(abortExperimentRunRequestSchema)
  .withPermission("evaluations:manage", { at: "route", param: "projectId" })
  .withoutAudit("run, not a change")
  .withoutSpend("stops a run")
  .withOutput(abortExperimentRunResponseSchema)
  .withDocs(HIDDEN)
  .handle(({ app, input, actor }) => app.abortWorkbenchRun(input, actor))

  .build();
