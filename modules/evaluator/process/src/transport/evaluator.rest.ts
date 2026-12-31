/**
 * The `/api/evaluators` REST family: evaluators a project defines, at
 * dated, `latest`, bare and `/api/v1` paths. Dispatches through the
 * feature's application — this file owns the wire contract only.
 */
import {
  badRequestSchema,
  defineRestRouter,
  documentedResponses,
  MANAGEMENT_API_VERSION,
  projectRequestContext,
  requestValidationErrorFrom,
  type RestDoorCredential,
  type RestSpendingConfirmation,
  type RestSpendingStart,
  type RestTransportDeclaration,
} from "@langwatch/api/rest";
import {
  apiResponseEvaluatorSchema,
  archivedEvaluatorResponseSchema,
  createEvaluatorInputSchema,
  decisionAsksOf,
  EvaluatorApi,
  evaluatorIdOrSlugParamsSchema,
  evaluatorIdParamsSchema,
  evaluatorTemplateSchema,
  evaluatorWireSchema,
  EvaluatorNotFoundError,
  EvaluatorTypeImmutableError,
  type Evaluator,
  type EvaluatorCaller,
  type EvaluatorConfig,
  type EvaluatorSpendingPreview,
  type EvaluatorWithFields,
  isJudgeEngine,
  recordedEvaluatorEngineSchema,
  evaluatorLabelRemovedSchema,
  evaluatorLabelResponseSchema,
  evaluatorLabelRestBodySchema,
  evaluatorLabelRestParamsSchema,
  evaluatorRestGetQuerySchema,
  evaluatorRestoreResponseSchema,
  evaluatorRestoreRestBodySchema,
  evaluatorVersionListResponseSchema,
  evaluatorVersionRestParamsSchema,
  evaluatorVersionsRestParamsSchema,
  savedEvaluatorWireSchema,
  updatedEvaluatorConfigSchema,
  updateEvaluatorInputSchema,
} from "@langwatch/evaluator-contract";
import { withModelWarnings } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import { runningSentence, spendingChangeWords } from "../rules/evaluator-spending-card.rules.ts";
import { evaluatorCallerOf } from "../rules/evaluator-version-caller.rules.ts";

const logger = createLogger("langwatch:api:evaluators");

const notFound = documentedResponses({ 404: badRequestSchema });
const badRequest = documentedResponses({ 400: badRequestSchema, 404: badRequestSchema });
const badRequestOrRefused = documentedResponses({
  400: badRequestSchema,
  404: badRequestSchema,
  422: badRequestSchema,
});
const refused = documentedResponses({ 422: badRequestSchema });

/** What a route knows about the project behind the credential. */
type ProjectContext = z.output<typeof projectRequestContext.schema>;

/** One evaluator as the wire publishes it, with its editor address. */
function evaluatorWire(params: {
  app: EvaluatorApi;
  projectSlug: string;
  evaluator: unknown;
}): z.infer<typeof evaluatorWireSchema> {
  const parsed = apiResponseEvaluatorSchema.parse(params.evaluator);
  const { engine } = recordedEvaluatorEngineSchema.parse(params.evaluator);
  const decisionAsks = decisionAsksOf(engine);
  // The evaluators page opens a code evaluator in its own editor, so the link must too.
  const drawer = parsed.type === "code" ? "codeEvaluatorEditor" : "evaluatorEditor";

  return {
    ...parsed,
    failOn: (engine && isJudgeEngine(engine) && engine.failOn) || null,
    decisionAsks: Object.keys(decisionAsks).length > 0 ? decisionAsks : null,
    platformUrl: params.app.platformUrl({
      projectSlug: params.projectSlug,
      path: `/evaluators?drawer.open=${drawer}&drawer.evaluatorId=${parsed.id}`,
    }),
  };
}

/** The row this address names, refusing an evaluator the project does not hold. */
async function readEvaluator(params: {
  app: EvaluatorApi;
  idOrSlug: string;
  projectId: string;
  label?: string;
  version?: number;
}): Promise<EvaluatorWithFields> {
  const evaluator = await params.app.findByIdOrSlugWithFields({
    idOrSlug: params.idOrSlug,
    projectId: params.projectId,
    label: params.label,
    version: params.version,
  });

  if (!evaluator) throw new EvaluatorNotFoundError(params.idOrSlug);

  return evaluator;
}

/**
 * Creates the evaluator of whichever kind the body names, then reads it back
 * with the fields its type derives, which is what the wire publishes.
 */
async function createEvaluator(params: {
  app: EvaluatorApi;
  input: z.infer<typeof createEvaluatorInputSchema>;
  project: ProjectContext;
  projectId: string;
  caller: EvaluatorCaller;
}): Promise<z.infer<typeof savedEvaluatorWireSchema>> {
  const { app, projectId } = params;
  logger.info({ projectId, name: params.input.name }, "Creating evaluator");
  const { config, type = "evaluator" } = params.input;
  const warnings = await app.checkModelsForSave({ projectId, type, config });

  const created = await app.createWithResolvedDefaults({
    projectId,
    name: params.input.name,
    type: params.input.type,
    config: params.input.config,
    ...(params.input.workflowId !== void 0 && { workflowId: params.input.workflowId }),
    ...(params.input.failOn !== void 0 && { failOn: params.input.failOn }),
    ...(params.input.decisionAsks !== void 0 && { decisionAsks: params.input.decisionAsks }),
    caller: params.caller,
  });
  const enriched = await app.findByIdOrSlugWithFields({ idOrSlug: created.id, projectId });
  if (!enriched) throw new EvaluatorNotFoundError(created.id);
  logger.info({ projectId, evaluatorId: enriched.id }, "Successfully created evaluator");

  const { projectSlug } = params.project;
  return withModelWarnings({
    answer: evaluatorWire({ app, projectSlug, evaluator: enriched }),
    warnings,
  });
}

type UpdateInput = z.infer<typeof evaluatorIdParamsSchema> &
  z.infer<typeof updateEvaluatorInputSchema>;

/**
 * The config an update saves: the fields sent over the saved ones. The evaluator type is fixed at
 * creation: changing it would make every result already stored under it mean something else.
 */
function updatedConfigOf({
  existing,
  config,
  input,
}: {
  existing: Evaluator;
  config: Record<string, unknown>;
  input: UpdateInput;
}): EvaluatorConfig {
  const existingConfig = (existing.config as Record<string, unknown> | null) ?? {};
  const existingType = existingConfig.evaluatorType;
  const changesType =
    config.evaluatorType !== void 0 &&
    typeof existingType === "string" &&
    config.evaluatorType !== existingType;
  if (changesType) throw new EvaluatorTypeImmutableError(existingType);

  const updated = { ...existingConfig, ...config };
  const checked = updatedEvaluatorConfigSchema.safeParse({ config: updated });
  if (!checked.success) {
    throw requestValidationErrorFrom({ target: "json", error: checked.error, input });
  }
  return updated;
}

/** The card of a change that reaches online evaluations that are on. */
function startOf({
  preview,
  id,
  label,
}: {
  preview: EvaluatorSpendingPreview;
  id: string;
  label?: string;
}): RestSpendingStart {
  return {
    name: preview.name,
    recordId: id,
    change: spendingChangeWords({ preview, ...(label === undefined ? {} : { label }) }),
    cost: runningSentence(preview),
    runsOn: { evaluator: preview.runsOn, by: preview.running.map((each) => each.id).toSorted() },
  };
}

/** Asks when an update lets online evaluations that are on cost more. */
const updateSpends: RestSpendingConfirmation<EvaluatorApi> = {
  resource: "evaluator",
  action: "change",
  starts: async ({ app, projectId, input: fields }) => {
    const input = {
      ...updateEvaluatorInputSchema.parse(fields),
      ...evaluatorIdParamsSchema.parse(fields),
    };
    const { id, config, failOn, decisionAsks } = input;
    if (config === undefined && decisionAsks === undefined) return null;
    const existing = await app.findById({ id, projectId });
    if (!existing) return null;

    const preview = await app.previewUpdate({
      id,
      projectId,
      data: config ? { config: updatedConfigOf({ existing, config, input }) } : {},
      ...(failOn === undefined ? {} : { failOn }),
      ...(decisionAsks === undefined ? {} : { decisionAsks }),
    });
    if (preview.running.length === 0) return null;
    return startOf({ preview, id });
  },
};

/** Asks when an older version puts online evaluations that are on back on one that costs more. */
const restoreSpends: RestSpendingConfirmation<EvaluatorApi> = {
  resource: "evaluator",
  action: "change",
  starts: async ({ app, projectId, input }) => {
    const { evaluatorId, version } = evaluatorVersionRestParamsSchema.parse(input);
    const preview = await app.previewRestore({ projectId, evaluatorId, version });
    if (preview.running.length === 0) return null;
    return startOf({ preview, id: evaluatorId });
  },
};

/** Asks when a deploy label moves online evaluations that are on to a version that costs more. */
const labelSpends: RestSpendingConfirmation<EvaluatorApi> = {
  resource: "evaluator",
  action: "change",
  starts: async ({ app, projectId, input }) => {
    const { evaluatorId, label } = evaluatorLabelRestParamsSchema.parse(input);
    const { version } = evaluatorLabelRestBodySchema.parse(input);
    const preview = await app.previewLabel({ projectId, evaluatorId, label, version });
    if (preview.running.length === 0) return null;
    return startOf({ preview, id: evaluatorId, label });
  },
};

/** Applies a partial change, keeping every field the caller did not mention. */
async function updateEvaluator(params: {
  app: EvaluatorApi;
  input: UpdateInput;
  project: ProjectContext;
  projectId: string;
  caller: EvaluatorCaller;
}): Promise<z.infer<typeof savedEvaluatorWireSchema>> {
  const { app, input, projectId } = params;
  logger.info({ projectId, evaluatorId: input.id }, "Updating evaluator");

  const existing = await app.findById({ id: input.id, projectId });
  if (!existing) throw new EvaluatorNotFoundError(input.id);

  const data: { name?: string; config?: EvaluatorConfig } = {};
  if (input.name !== void 0) data.name = input.name;
  if (input.config !== void 0) {
    data.config = updatedConfigOf({ existing, config: input.config, input });
  }
  const warnings = data.config
    ? await app.checkModelsForSave({
        projectId,
        type: existing.type,
        config: data.config,
        savedConfig: existing.config,
      })
    : [];

  const updated = await app.update({
    id: input.id,
    projectId,
    data,
    commitMessage: input.commitMessage,
    ...(input.failOn !== void 0 && { failOn: input.failOn }),
    ...(input.decisionAsks !== void 0 && { decisionAsks: input.decisionAsks }),
    caller: params.caller,
  });
  const enriched = await app.findByIdOrSlugWithFields({ idOrSlug: updated.id, projectId });
  if (!enriched) throw new EvaluatorNotFoundError(updated.id);
  logger.info({ projectId, evaluatorId: enriched.id }, "Successfully updated evaluator");

  const { projectSlug } = params.project;
  return withModelWarnings({
    answer: evaluatorWire({ app, projectSlug, evaluator: enriched }),
    warnings,
  });
}

/** Archives the evaluator this id names, refusing one the project does not hold. */
async function archiveEvaluator(params: {
  app: EvaluatorApi;
  id: string;
  projectId: string;
  caller: EvaluatorCaller;
}): Promise<z.infer<typeof archivedEvaluatorResponseSchema>> {
  const { app, id, projectId } = params;
  logger.info({ projectId, evaluatorId: id }, "Archiving evaluator");

  const existing = await app.findById({ id, projectId });
  if (!existing) throw new EvaluatorNotFoundError(id);

  await app.archive({ id, projectId, caller: params.caller });
  logger.info({ projectId, evaluatorId: id }, "Successfully archived evaluator");

  return { success: true };
}

/** The `/api/evaluators` collection and item endpoints. */
export function createEvaluatorRest(): Readonly<{
  protocol: "rest";
  namespace: string;
  router: () => RestTransportDeclaration<
    EvaluatorApi,
    RestDoorCredential,
    typeof projectRequestContext
  >;
}> {
  return (
    defineRestRouter(EvaluatorApi)
      .withNamespace("evaluators")
      .withVersion(MANAGEMENT_API_VERSION)

      .get("/", "getApiEvaluators")
      .withPermission("evaluations:view", { legacyKey: "legacy_project_key_evaluations" })
      .withOutput(z.array(evaluatorWireSchema))
      .withDocs({ description: "Get all evaluators for a project" })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, scope }, project) => {
        logger.info({ projectId: scope.id }, "Getting all evaluators for project");
        const rows = await app.getAllWithFields({ projectId: scope.id });

        return rows.map((evaluator) =>
          evaluatorWire({ app, projectSlug: project.projectSlug, evaluator }),
        );
      })

      .get("/templates", "getApiEvaluatorsTemplates")
      .withPermission("evaluations:view", { legacyKey: "legacy_project_key_evaluations" })
      .withOutput(z.array(evaluatorTemplateSchema))
      .withDocs({
        summary: "List evaluator templates",
        description:
          "List the evaluator templates that ship with LangWatch: what each one asks, the level and query it reads and how it judges. Turn them on with POST /api/monitors/templates/apply.",
      })
      .handle(({ app, scope }) => app.listTemplates({ projectId: scope.id }))

      .get("/:idOrSlug", "getApiEvaluatorsByIdOrSlug")
      .withParams(evaluatorIdOrSlugParamsSchema)
      .withQuery(evaluatorRestGetQuerySchema)
      .withPermission("evaluations:view", { legacyKey: "legacy_project_key_evaluations" })
      .withOutput(evaluatorWireSchema)
      .withDocs({
        description:
          "Get a specific evaluator by ID or slug, at the latest version unless `label` or `version` is given. The address also takes a suffix: `toxicity:production`, `toxicity:2` or `toxicity:latest`.",
        responses: notFound,
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, input, scope }, project) => {
        logger.info({ projectId: scope.id, idOrSlug: input.idOrSlug }, "Getting evaluator");

        return evaluatorWire({
          app,
          projectSlug: project.projectSlug,
          evaluator: await readEvaluator({
            app,
            idOrSlug: input.idOrSlug,
            projectId: scope.id,
            label: input.label,
            version: input.version,
          }),
        });
      })

      // Creating asks for `evaluations:create`; `:manage` still implies it, so no
      // existing caller changes and a viewer is declined as before.
      .post("/", "postApiEvaluators")
      .keepsRecords()
      .withAudit("evaluators.create")
      .withInput(createEvaluatorInputSchema)
      .withCredential("project", { key: true })
      .withPermission("evaluations:create")
      // An evaluator's config picks the model a monitor or run pays for.
      .spends()
      .runsCode()
      .withOutput(savedEvaluatorWireSchema)
      .withDocs({
        description:
          'Create a new evaluator: a built-in one, a custom code evaluator (`type: "code"`) or one that wraps a workflow (`type: "workflow"`). A model its provider shut down is refused with 422 model_shut_down.',
        responses: refused,
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(({ app, input, scope, actor, key }, project) =>
        createEvaluator({
          app,
          input,
          project,
          projectId: scope.id,
          caller: evaluatorCallerOf({ actor, key }),
        }),
      )

      .put("/:id", "putApiEvaluatorsById")
      .keepsRecords()
      .withAudit("evaluators.update")
      .withParams(evaluatorIdParamsSchema)
      .withInput(updateEvaluatorInputSchema)
      .withCredential("project", { key: true })
      .withPermission("evaluations:update")
      // Live monitors run the evaluator's current config, so changing it changes what they spend.
      .spends()
      .runsCode()
      .confirmsSpending(updateSpends)
      .withOutput(savedEvaluatorWireSchema)
      .withDocs({
        description:
          "Update an existing evaluator. A new model its provider shut down is refused with 422 model_shut_down.",
        responses: badRequestOrRefused,
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(({ app, input, scope, actor, key }, project) =>
        updateEvaluator({
          app,
          input,
          project,
          projectId: scope.id,
          caller: evaluatorCallerOf({ actor, key }),
        }),
      )

      .delete("/:id", "deleteApiEvaluatorsById")
      .withAudit("evaluators.delete")
      .withParams(evaluatorIdParamsSchema)
      .withCredential("project", { key: true })
      .withPermission("evaluations:delete")
      .withConfirmation({
        resource: "evaluator",
        action: "delete",
        idParam: "id",
        name: async ({ app, projectId, id }) => (await app.findById({ id, projectId }))?.name,
      })
      .withOutput(archivedEvaluatorResponseSchema)
      .withDocs({
        description: "Archive (soft-delete) an evaluator",
        responses: notFound,
      })
      .handle(({ app, input, scope, actor, key }) =>
        archiveEvaluator({
          app,
          id: input.id,
          projectId: scope.id,
          caller: evaluatorCallerOf({ actor, key }),
        }),
      )

      .get("/:evaluatorId/versions", "getApiEvaluatorsVersions")
      .withParams(evaluatorVersionsRestParamsSchema)
      .withPermission("evaluations:view", { legacyKey: "legacy_project_key_evaluations" })
      .withOutput(evaluatorVersionListResponseSchema)
      .withDocs({
        description: "List an evaluator's versions, newest first, with the labels on each",
        responses: notFound,
      })
      .handle(async ({ app, input, scope }) => {
        const versions = await app.listVersions({
          evaluatorId: input.evaluatorId,
          projectId: scope.id,
        });

        return {
          data: versions.versions,
          labels: versions.labels.map(({ label, version }) => ({ label, version })),
        };
      })

      .post("/:evaluatorId/versions/:version/restore", "postApiEvaluatorsVersionRestore")
      .keepsRecords()
      .withAudit("evaluators.restoreVersion")
      .withParams(evaluatorVersionRestParamsSchema)
      .withInput(evaluatorRestoreRestBodySchema)
      .withCredential("project", { key: true })
      .withPermission("evaluations:update")
      // Live monitors run the evaluator's current config, so restoring one changes what they spend.
      .spends()
      .runsCode()
      .confirmsSpending(restoreSpends)
      .withOutput(evaluatorRestoreResponseSchema)
      .withDocs({
        summary: "Restore an evaluator version",
        description:
          "Save an older version whole as the latest one: name, settings, failing answers, extra questions and workflow. Nothing is merged, and nothing is saved when the evaluator already is that version (`saved: false`). Deploy labels do not move.",
        responses: badRequest,
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, input, scope, actor, key }, project) => {
        const { saved } = await app.restoreVersion({
          projectId: scope.id,
          evaluatorId: input.evaluatorId,
          version: input.version,
          commitMessage: input.commitMessage,
          caller: evaluatorCallerOf({ actor, key }),
        });

        return {
          saved,
          restoredVersion: input.version,
          evaluator: evaluatorWire({
            app,
            projectSlug: project.projectSlug,
            evaluator: await readEvaluator({
              app,
              idOrSlug: input.evaluatorId,
              projectId: scope.id,
            }),
          }),
        };
      })

      .put("/:evaluatorId/labels/:label", "putApiEvaluatorsLabel")
      .keepsRecords()
      .withAudit("evaluators.assignLabel")
      .withParams(evaluatorLabelRestParamsSchema)
      .withInput(evaluatorLabelRestBodySchema)
      .withCredential("project", { key: true })
      .withPermission("evaluators:deploy")
      // Online evaluations that run the label run the version it points at.
      .spends()
      .confirmsSpending(labelSpends)
      .withOutput(evaluatorLabelResponseSchema)
      .withDocs({
        description: "Point a deploy label, such as production, at one of the evaluator's versions",
        responses: badRequest,
      })
      .handle(async ({ app, input, scope, actor, key }) => {
        const label = await app.assignLabel({
          projectId: scope.id,
          evaluatorId: input.evaluatorId,
          label: input.label,
          version: input.version,
          caller: evaluatorCallerOf({ actor, key }),
        });

        return { label: label.label, version: label.version, versionId: label.versionId };
      })

      .delete("/:evaluatorId/labels/:label", "deleteApiEvaluatorsLabel")
      .withAudit("evaluators.removeLabel")
      .withParams(evaluatorLabelRestParamsSchema)
      .withPermission("evaluators:deploy")
      .withConfirmation({
        resource: "evaluator deploy label",
        action: "delete",
        idParam: "label",
        name: async () => null,
      })
      .withOutput(evaluatorLabelRemovedSchema)
      .withDocs({ description: "Remove a deploy label from an evaluator", responses: notFound })
      .handle(async ({ app, input, scope }) => {
        await app.removeLabel({
          projectId: scope.id,
          evaluatorId: input.evaluatorId,
          label: input.label,
        });

        return { label: input.label, removed: true as const };
      })
      .build()
  );
}
