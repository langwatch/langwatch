import { PayloadTooLargeError } from "@langwatch/api";
import {
  defineMiddlewareContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
} from "@langwatch/api/rest";
import { resolveRequestBound } from "@langwatch/plans";
import {
  workflowRunAnswerSchema,
  workflowRunRestBodySchema,
  workflowRunRestParamsSchema,
  workflowRunRestVersionedParamsSchema,
  WorkflowApi,
  type WorkflowRunPrincipal,
} from "@langwatch/workflow-contract";
import { z } from "zod";

const BODY_LIMIT_JSON_BYTES = resolveRequestBound("bodyLimitJsonBytes", "ENTERPRISE");
const bodyLimit = {
  maxBytes: BODY_LIMIT_JSON_BYTES,
  onExceeded: () => new PayloadTooLargeError(),
} as const;

/**
 * The API key a run was started with, so the run's own key holds no more; null for a legacy
 * API key or a project-bound access token, which have no key row.
 */
export const workflowRunCallerKey = defineMiddlewareContext(
  "workflowRunCallerKey",
  z.string().min(1).nullable(),
);

/** The member a run acts as and the key they called with, else the calling key alone. */
function runPrincipalFields({
  userId,
  callerKey,
}: {
  userId: string | null;
  callerKey: string | null;
}): { principal?: WorkflowRunPrincipal } {
  if (userId !== null) {
    return { principal: { userId, ...(callerKey ? { callerApiKeyId: callerKey } : {}) } };
  }
  return callerKey ? { principal: { userId: null, callerApiKeyId: callerKey } } : {};
}

export const workflowRunRest = defineRestRouter(WorkflowApi)
  .withNamespace("workflow-run")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")
  .withAddressing("literal", { v1Twin: true })

  .post("/api/optimization/:workflowId/:versionId", "postApiOptimizationByWorkflowIdByVersionId")
  .keepsRecords()
  .withoutAudit("run, not a change")
  .spends()
  .runsCode()
  .withParams(workflowRunRestVersionedParamsSchema)
  .withInput(workflowRunRestBodySchema)
  .withBodyLimit(bodyLimit)
  .withPermission("workflows:manage")
  .withOutput(workflowRunAnswerSchema)
  .withDocs({
    summary: "Run a workflow version (legacy path)",
    description:
      "Run one pinned version of an Optimization Studio workflow synchronously. Identical to " +
      "`POST /api/workflows/{workflowId}/{versionId}/run`, which is the path to use in new " +
      "integrations; this one stays for callers written against it. The body is the workflow's " +
      "own input fields, named as its entry node names them.",
    tags: ["Workflows"],
    requestBody: { schema: workflowRunRestBodySchema },
  })
  .withMiddlewareContext(workflowRunCallerKey)
  .handle(({ app, input, scope, actor }, callerKey) => {
    const { workflowId, versionId, ...inputs } = input;

    return app.runSynchronous({
      workflowId,
      versionId,
      projectId: scope.id,
      inputs,
      ...runPrincipalFields({ userId: actor?.type === "user" ? actor.id : null, callerKey }),
    });
  })

  .post("/api/workflows/:workflowId/run", "postApiWorkflowsByWorkflowIdRun")
  .spends()
  .runsCode()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withParams(workflowRunRestParamsSchema)
  .withInput(workflowRunRestBodySchema)
  .withBodyLimit(bodyLimit)
  .withPermission("workflows:manage")
  .withOutput(workflowRunAnswerSchema)
  .withDocs({
    summary: "Run a workflow",
    description:
      "Run an Optimization Studio workflow synchronously and return its output. Runs the " +
      "workflow's published version; address a specific version with the `{versionId}` form of " +
      "this path. The body is the workflow's own input fields, named as its entry node names them.",
    tags: ["Workflows"],
    requestBody: { schema: workflowRunRestBodySchema },
  })
  .withMiddlewareContext(workflowRunCallerKey)
  .handle(({ app, input, scope, actor }, callerKey) => {
    const { workflowId, ...inputs } = input;

    return app.runSynchronous({
      workflowId,
      projectId: scope.id,
      inputs,
      ...runPrincipalFields({ userId: actor?.type === "user" ? actor.id : null, callerKey }),
    });
  })

  .post("/api/workflows/:workflowId/:versionId/run", "postApiWorkflowsByWorkflowIdByVersionIdRun")
  .spends()
  .runsCode()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withParams(workflowRunRestVersionedParamsSchema)
  .withInput(workflowRunRestBodySchema)
  .withBodyLimit(bodyLimit)
  .withPermission("workflows:manage")
  .withOutput(workflowRunAnswerSchema)
  .withDocs({
    summary: "Run a specific workflow version",
    description:
      "Run one pinned version of an Optimization Studio workflow synchronously and return its " +
      "output. Use this when a caller must keep hitting the same version as the workflow is " +
      "edited. The body is the workflow's own input fields, named as its entry node names them.",
    tags: ["Workflows"],
    requestBody: { schema: workflowRunRestBodySchema },
  })
  .withMiddlewareContext(workflowRunCallerKey)
  .handle(({ app, input, scope, actor }, callerKey) => {
    const { workflowId, versionId, ...inputs } = input;

    return app.runSynchronous({
      workflowId,
      versionId,
      projectId: scope.id,
      inputs,
      ...runPrincipalFields({ userId: actor?.type === "user" ? actor.id : null, callerKey }),
    });
  })
  .build();
