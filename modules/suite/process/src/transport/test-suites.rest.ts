import {
  defineRestRouter,
  documentedResponses,
  MANAGEMENT_API_VERSION,
  projectRequestContext,
  type RestDoorCredential,
  type RestTransportDeclaration,
  nameUnlessMissing,
} from "@langwatch/api/rest";
/**
 * The `/api/v1/test-suites` REST family: the suites scenarios are filed into,
 * and the runs they start. Addressed only under `/api/v1`, like run plans.
 */
import { generate } from "@langwatch/ksuid";
import { deriveRunActor, type ScenarioTestSuite } from "@langwatch/scenario-contract";
import {
  appliedSuiteTemplateSchema,
  applySuiteTemplateBodySchema,
  SuiteApi,
  SuiteNotFoundError,
  suiteTemplateIdParamsSchema,
  suiteTemplateSchema,
  testSuiteIdParamsSchema,
  testSuiteListQuerySchema,
  testSuiteArchiveResultSchema,
  testSuiteNotFoundWireSchema,
} from "@langwatch/suite-contract";
import { z } from "zod";

import {
  runPlanRunResultSchema,
  suiteRunOrigin,
  testSuiteCreateInputSchema,
  testSuiteDetailWireSchema,
  testSuiteRunInputSchema,
  testSuiteUpdateInputSchema,
  testSuiteWireSchema,
  toRunItemsWire,
} from "../rules/suite-wire-v1.rules.ts";

const notFound = documentedResponses({ 404: testSuiteNotFoundWireSchema });

/** What a route knows about the project and the person behind the credential. */
type ProjectContext = z.output<typeof projectRequestContext.schema>;

function suiteWire(params: {
  app: SuiteApi;
  projectSlug: string;
  suite: ScenarioTestSuite;
}): z.infer<typeof testSuiteWireSchema> {
  const { suite } = params;

  return {
    id: suite.id,
    name: suite.name,
    slug: suite.slug,
    scenarioIds: suite.scenarioIds,
    scenarioCount: suite.scenarioIds.length,
    fields: suite.fields,
    evaluators: suite.evaluators,
    archivedAt: suite.archivedAt?.toISOString() ?? null,
    createdAt: suite.createdAt.toISOString(),
    updatedAt: suite.updatedAt.toISOString(),
    platformUrl: params.app.platformUrl({
      projectSlug: params.projectSlug,
      path: `/simulations/run-plans/${suite.slug}`,
    }),
  };
}

/** The row this id names, refusing a run plan id the same way a missing one is. */
async function readTestSuite(params: {
  app: SuiteApi;
  id: string;
  projectId: string;
}): Promise<ScenarioTestSuite> {
  const found = await params.app.getByIdOrTestSuite({ id: params.id, projectId: params.projectId });
  if (found.kind !== "test_suite") throw new SuiteNotFoundError("Test suite not found");

  return found.testSuite;
}

/** Where the run plan a run was filed under opens in the platform. */
async function resolvedPlanUrl(params: {
  app: SuiteApi;
  projectId: string;
  projectSlug: string;
  planId: string;
}): Promise<string> {
  const found = await params.app.getByIdOrTestSuite({
    id: params.planId,
    projectId: params.projectId,
  });
  if (found.kind !== "suite") throw new SuiteNotFoundError("Run plan not found");

  return params.app.platformUrl({
    projectSlug: params.projectSlug,
    path: `/simulations/run-plans/${found.suite.slug}`,
  });
}

/** One test suite with the scenarios filed in it, named. */
async function readTestSuiteDetail(params: {
  app: SuiteApi;
  id: string;
  projectId: string;
  projectSlug: string;
}): Promise<z.infer<typeof testSuiteDetailWireSchema>> {
  const suite = await readTestSuite(params);
  const scenarios = await params.app.resolveActiveScenarioNames({
    scenarioIds: suite.scenarioIds,
    projectId: params.projectId,
  });

  return {
    ...suiteWire({ app: params.app, projectSlug: params.projectSlug, suite }),
    scenarios,
  };
}

/**
 * Edits the suite this id names, refusing a run plan id as a miss. Send only
 * what changes: the slug is kept, so links and run history stay where they
 * are.
 */
async function updateTestSuite(params: {
  app: SuiteApi;
  input: z.infer<typeof testSuiteIdParamsSchema> & z.infer<typeof testSuiteUpdateInputSchema>;
  projectId: string;
  projectSlug: string;
}): Promise<z.infer<typeof testSuiteWireSchema>> {
  await readTestSuite({
    app: params.app,
    id: params.input.id,
    projectId: params.projectId,
  });
  const suite = await params.app.updateTestSuite({
    testSuiteId: params.input.id,
    projectId: params.projectId,
    ...(params.input.name !== undefined && { name: params.input.name }),
    ...(params.input.fields !== undefined && { fields: params.input.fields }),
    ...(params.input.evaluators !== undefined && { evaluators: params.input.evaluators }),
  });

  return suiteWire({ app: params.app, projectSlug: params.projectSlug, suite });
}

/** Archives the suite this id names, and the scenarios filed in it. */
async function archiveTestSuite(params: {
  app: SuiteApi;
  id: string;
  projectId: string;
}): Promise<z.infer<typeof testSuiteArchiveResultSchema>> {
  await readTestSuite(params);
  await params.app.archiveTestSuite({ testSuiteId: params.id, projectId: params.projectId });

  return { id: params.id, archived: true };
}

/**
 * Runs every scenario filed in the suite against the targets sent with the
 * request. Filed under the run plan the scope resolves: a test suite's own
 * runs live in the same run-plan history as every other run of it.
 */
async function runTestSuite(params: {
  app: SuiteApi;
  input: z.infer<typeof testSuiteIdParamsSchema> & z.infer<typeof testSuiteRunInputSchema>;
  projectId: string;
  project: ProjectContext;
  surface: string | null;
  callerKey: string | null;
}): Promise<z.infer<typeof runPlanRunResultSchema>> {
  const { app, input, projectId } = params;
  await readTestSuite({ app, id: input.id, projectId });
  const actor = deriveRunActor({
    userId: params.project.viewerUserId,
    surfaceHeader: params.surface,
    apiKeyId: params.callerKey,
  });
  const result = await app.runPlan({
    projectId,
    ...(input.name !== undefined && { name: input.name }),
    config: {
      scope: { mode: "test_suites", testSuiteIds: [input.id] },
      targets: input.targets,
      ...(input.repeatCount !== undefined && { repeatCount: input.repeatCount }),
      ...(input.simulatorModel !== undefined && { simulatorModel: input.simulatorModel }),
      ...(input.judgeModel !== undefined && { judgeModel: input.judgeModel }),
      ...(input.traceQuietPeriodMs !== undefined && {
        traceQuietPeriodMs: input.traceQuietPeriodMs,
      }),
      ...(input.traceWaitTimeoutMs !== undefined && {
        traceWaitTimeoutMs: input.traceWaitTimeoutMs,
      }),
    },
    idempotencyKey: input.idempotencyKey ?? `api-${generate("suite").toString()}`,
    ...(input.parameters !== undefined && { parameters: input.parameters }),
    ...(input.note !== undefined && { note: input.note }),
    ...(input.maxParallel !== undefined && { maxParallel: input.maxParallel }),
    ...(actor !== undefined && { actor }),
  });

  return {
    scheduled: true,
    batchRunId: result.batchRunId,
    setId: result.setId,
    jobCount: result.jobCount,
    skippedArchived: result.skippedArchived,
    items: toRunItemsWire(result.items),
    runPlanId: result.suiteId,
    planName: result.planName,
    created: result.created,
    platformUrl: await resolvedPlanUrl({
      app,
      projectId,
      projectSlug: params.project.projectSlug,
      planId: result.suiteId,
    }),
    shadowedEvaluators: result.shadowedEvaluators,
  };
}

/** The `/api/v1/test-suites` collection, item and run endpoints. */
export function createTestSuitesRest(): Readonly<{
  protocol: "rest";
  namespace: string;
  router: () => RestTransportDeclaration<
    SuiteApi,
    RestDoorCredential,
    typeof projectRequestContext | typeof suiteRunOrigin
  >;
}> {
  return defineRestRouter(SuiteApi)
    .withNamespace("test-suites")
    .withVersion(MANAGEMENT_API_VERSION)
    .withAddressing("v1-only")

    .get("/", "listTestSuites")
    .withQuery(testSuiteListQuerySchema)
    .withPermission("scenarios:view")
    .withOutput(z.array(testSuiteWireSchema))
    .withDocs({
      tags: ["Test Suites"],
      description:
        "List the project's test suites. Archived suites are left out unless includeArchived is set. Run plans are not test suites and are listed by the run plans family.",
    })
    .withMiddlewareContext(projectRequestContext)
    .handle(async ({ app, input, scope }, project) =>
      (
        await app.listTestSuites({ projectId: scope.id, includeArchived: input.includeArchived })
      ).map((suite) => suiteWire({ app, projectSlug: project.projectSlug, suite })),
    )

    .post("/", "createTestSuite")
    .keepsRecords()
    .withInput(testSuiteCreateInputSchema)
    .withPermission("scenarios:create")
    .withAudit("suites.testSuites.create")
    .withOutput(testSuiteWireSchema)
    .withStatus(201)
    .withDocs({
      tags: ["Test Suites"],
      description:
        "Create a test suite. It starts empty: scenarios join it by being filed into it, and the targets a run goes against are sent with the run. It may declare fields and attach evaluators from the start.",
    })
    .withMiddlewareContext(projectRequestContext)
    .handle(async ({ app, input, scope }, project) =>
      suiteWire({
        app,
        projectSlug: project.projectSlug,
        suite: await app.createTestSuite({
          projectId: scope.id,
          name: input.name,
          ...(input.fields !== undefined && { fields: input.fields }),
          ...(input.evaluators !== undefined && { evaluators: input.evaluators }),
        }),
      }),
    )

    .get("/templates", "listSuiteTemplates")
    .withPermission("scenarios:view")
    .withOutput(z.array(suiteTemplateSchema))
    .withDocs({
      tags: ["Test Suites"],
      summary: "List suite templates",
      description:
        "List the suite templates that ship with LangWatch: archetypes of everyday behaviour tests and red team packs such as the OWASP Top 10 lists. Each carries its full scenario data, so a caller can preview what applying it creates.",
    })
    .handle(({ app, scope }) => app.listTemplates({ projectId: scope.id }))

    .post("/templates/:templateId/apply", "applySuiteTemplate")
    .keepsRecords()
    .withParams(suiteTemplateIdParamsSchema)
    .withInput(applySuiteTemplateBodySchema)
    .withPermission("scenarios:manage")
    .withAudit("suites.testSuites.applyTemplate")
    .withOutput(appliedSuiteTemplateSchema)
    .withStatus(201)
    .withDocs({
      tags: ["Test Suites"],
      summary: "Apply a suite template",
      description:
        "Create a test suite from a template, with one scenario per template scenario filled from the fit: the agent's name, its tools and what it must never do. The suite name defaults to the template title. An unknown template id answers 404 suite_template_not_found.",
      responses: notFound,
    })
    .withMiddlewareContext(projectRequestContext, suiteRunOrigin)
    .handle(({ app, input, scope }, project, origin) =>
      app.applyTemplate(
        {
          projectId: scope.id,
          templateId: input.templateId,
          fit: input.fit,
          ...(input.name !== undefined && { name: input.name }),
        },
        {
          id: project.actorId,
          label: origin.surface?.toLowerCase() === "cli" ? "cli" : "api",
        },
        // A key with no person behind it writes no author: its id is no `User` row.
        {
          userId: project.viewerUserId,
          label: origin.surface?.toLowerCase() === "cli" ? "cli" : "api",
        },
      ),
    )

    .get("/:id", "getTestSuite")
    .withParams(testSuiteIdParamsSchema)
    .withPermission("scenarios:view")
    .withOutput(testSuiteDetailWireSchema)
    .withDocs({
      tags: ["Test Suites"],
      summary: "Read one test suite",
      description:
        "Read one test suite with the scenarios filed in it, named. An id the project does not hold, and a run plan id, both answer 404 suite_not_found.",
      responses: notFound,
    })
    .withMiddlewareContext(projectRequestContext)
    .handle(({ app, input, scope }, project) =>
      readTestSuiteDetail({
        app,
        id: input.id,
        projectId: scope.id,
        projectSlug: project.projectSlug,
      }),
    )

    .patch("/:id", "updateTestSuite")
    .keepsRecords()
    .withParams(testSuiteIdParamsSchema)
    .withInput(testSuiteUpdateInputSchema)
    .withPermission("scenarios:update")
    .withAudit("suites.testSuites.update")
    .withOutput(testSuiteWireSchema)
    .withDocs({
      tags: ["Test Suites"],
      description:
        "Edit a test suite: its name, the fields it declares, the evaluators attached to it. Send only what changes. The slug is kept on a rename, so links and run history stay where they are.",
      responses: notFound,
    })
    .withMiddlewareContext(projectRequestContext)
    .handle(({ app, input, scope }, project) =>
      updateTestSuite({
        app,
        input,
        projectId: scope.id,
        projectSlug: project.projectSlug,
      }),
    )

    .delete("/:id", "archiveTestSuite")
    .withParams(testSuiteIdParamsSchema)
    .withPermission("scenarios:manage")
    .withAudit("suites.testSuites.archive")
    .withConfirmation({
      resource: "test suite",
      action: "delete",
      idParam: "id",
      name: ({ app, projectId, id }) =>
        nameUnlessMissing({
          read: app.getByIdOrTestSuite({ id, projectId }),
          missing: SuiteNotFoundError,
          nameOf: (found) => (found.kind === "suite" ? found.suite.name : found.testSuite.name),
        }),
    })
    .withOutput(testSuiteArchiveResultSchema)
    .withDocs({
      tags: ["Test Suites"],
      description:
        "Archive a test suite. The scenarios filed in it are archived with it, in one step, because the suite is where they live.",
      responses: notFound,
    })
    .handle(({ app, input, scope }) => archiveTestSuite({ app, id: input.id, projectId: scope.id }))

    .post("/:id/run", "runTestSuite")
    .spends()
    .runsCode()
    .keepsRecords()
    .withParams(testSuiteIdParamsSchema)
    .withInput(testSuiteRunInputSchema)
    .withPermission("scenarios:create")
    .withoutAudit("run, not a change")
    .withOutput(runPlanRunResultSchema)
    .withDocs({
      tags: ["Test Suites"],
      summary: "Run a test suite",
      description:
        "Run every scenario filed in the test suite against the targets sent with the request. The run is filed under a run plan named after the suite and its targets unless a name is sent. A request that names no target answers 422 suite_targets_required.",
      responses: notFound,
    })
    .withMiddlewareContext(projectRequestContext, suiteRunOrigin)
    .handle(({ app, input, scope }, project, origin) =>
      runTestSuite({
        app,
        input,
        projectId: scope.id,
        project,
        surface: origin.surface,
        callerKey: origin.callerKey,
      }),
    )
    .build();
}
