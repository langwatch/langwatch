/**
 * `/api/experiments/execute`, `/execute/follow` and `/api/experiments/abort` - the workbench
 * doors a BROWSER opens, behind the session door. The project a run names
 * resolves `evaluations:manage` from the project in the body before each operation.
 */
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import {
  abortExperimentRunRequestSchema,
  abortExperimentRunResponseSchema,
  executionRequestSchema,
  followExperimentRunRequestSchema,
} from "@langwatch/experiment-contract";

import { ExperimentV3RestApi, runEventsOf } from "./experiment-v3.rest.ts";

export const experimentWorkbenchRunRest = defineRestRouter(ExperimentV3RestApi)
  .withNamespace("experiments")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("browser")

  // ── POST /execute ──────────────────────────────────────────────────────
  // Kept out of the published document: no API client can present the browser
  // session this door opens on, so publishing it would document an endpoint
  // that answers 401 to everyone reading the reference.
  .post("/execute", "executeExperiment")
  .keepsRecords()
  .withInput(executionRequestSchema)
  .withPermission("evaluations:manage", { at: "route", param: "projectId" })
  .withoutAudit("run, not a change")
  .spends()
  .runsCode()
  .withResponse("sse", {})
  .withDocs({ hide: true })
  .handle(async ({ app, input, actor, response }) =>
    response.events(runEventsOf((await app.executeWorkbenchRun(input, actor)).events)),
  )

  // ── POST /execute/follow ───────────────────────────────────────────────
  // The page's way back to a run it started when that run's stream was lost.
  .post("/execute/follow", "followExperimentRun")
  .keepsRecords()
  .withInput(followExperimentRunRequestSchema)
  .withPermission("evaluations:manage", { at: "route", param: "projectId" })
  .withoutAudit("reads a run")
  .withoutSpend("reads a run already started")
  .withResponse("sse", {})
  .withDocs({ hide: true })
  .handle(async ({ app, input, response }) =>
    response.events(runEventsOf((await app.followWorkbenchRun(input)).events)),
  )

  // ── POST /abort ────────────────────────────────────────────────────────
  .post("/abort", "abortExperimentRun")
  .keepsRecords()
  .withInput(abortExperimentRunRequestSchema)
  .withPermission("evaluations:manage", { at: "route", param: "projectId" })
  .withoutAudit("run, not a change")
  .withoutSpend("stops a run")
  .withOutput(abortExperimentRunResponseSchema)
  .withDocs({ hide: true })
  .handle(({ app, input, actor }) => app.abortWorkbenchRun(input, actor))

  .build();
