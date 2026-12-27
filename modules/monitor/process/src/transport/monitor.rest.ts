/**
 * The `/api/monitors` family: the online evaluations a project runs over its
 * live traffic. Every rule about a monitor is {@link MonitorApi}'s; this
 * family owns only its own wire shape and status codes.
 */
import {
  badRequestSchema,
  defineRestRouter,
  documentedResponses,
  MANAGEMENT_API_VERSION,
  projectRequestContext,
  type RestConfirmation,
  type RestDoorCredential,
  type RestSpendingConfirmation,
  type RestTransportDeclaration,
} from "@langwatch/api/rest";
import {
  MonitorApi,
  monitorAppliedTemplatesSchema,
  monitorApplyTemplatesInputSchema,
  monitorDescribeQueryInputSchema,
  monitorQueryDefaultsSchema,
  monitorQueryDescriptionSchema,
  monitorTemplateSpanNamesSchema,
  monitorRestCreateInputSchema,
  monitorRestDefaultsQuerySchema,
  monitorRestDeletedSchema,
  monitorRestIdParamsSchema,
  monitorRestResponseSchema,
  monitorRestToggledSchema,
  monitorRestToggleInputSchema,
  monitorRestUpdateInputSchema,
  type Monitor,
  type MonitorCreateInput,
  type MonitorRestResponse,
} from "@langwatch/monitor-contract";
import { z } from "zod";

import { monitorWriterOf } from "../rules/monitor-actor.rules.ts";
import { monitorPath } from "../rules/monitor-platform-url.rules.ts";
import {
  dailyLimitSentence,
  templatesCost,
  templatesTitle,
} from "../rules/monitor-spending-card.rules.ts";

const notFound = documentedResponses({ 404: badRequestSchema });

/**
 * The click a monitor route asks a Langy key for, named from the monitor itself. A disable asks
 * only when the call turns the monitor off; turning it on removes nothing.
 */
function monitorConfirmation(action: "delete" | "disable"): RestConfirmation<MonitorApi> {
  return {
    resource: "monitor",
    action,
    idParam: "id",
    ...(action === "disable" ? { when: (input) => input.enabled === false } : {}),
    name: async ({ app, projectId, id }) => (await app.findById({ id, projectId }))?.name,
  };
}

/** A create as the application takes it. */
function createInputOf({
  input,
  projectId,
}: {
  input: z.infer<typeof monitorRestCreateInputSchema>;
  projectId: string;
}): MonitorCreateInput {
  return {
    projectId,
    name: input.name,
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    checkType: input.checkType,
    executionMode: input.executionMode,
    preconditions: input.preconditions,
    parameters: input.parameters,
    mappings: input.mappings,
    sample: input.sample,
    ...(input.evaluatorId === undefined ? {} : { evaluatorId: input.evaluatorId }),
    level: input.level,
    ...(input.threadIdleTimeout === undefined
      ? {}
      : { threadIdleTimeout: input.threadIdleTimeout }),
    ...(input.evaluatorLabel === undefined ? {} : { evaluatorLabel: input.evaluatorLabel }),
    ...(input.query === undefined ? {} : { query: input.query }),
    ...(input.endRule === undefined ? {} : { endRule: input.endRule }),
    ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
    ...(input.dailyCapUsd === undefined ? {} : { dailyCapUsd: input.dailyCapUsd }),
  };
}

/** Asks before a create that would be saved and switched on. */
const createSpends: RestSpendingConfirmation<MonitorApi> = {
  resource: "monitor",
  action: "create",
  starts: async ({ app, projectId, input }) => {
    const { name, starts, dailyCapUsd } = await app.previewCreate(
      createInputOf({ input: monitorRestCreateInputSchema.parse(input), projectId }),
    );
    return starts ? { name, cost: dailyLimitSentence(dailyCapUsd) } : null;
  },
};

const applyTemplatesBodySchema = monitorApplyTemplatesInputSchema.omit({ projectId: true });

const applyTemplatesSpends: RestSpendingConfirmation<MonitorApi> = {
  resource: "templates",
  action: "enable",
  starts: async ({ app, projectId, input }) => {
    const { names, dailyCapUsd } = await app.previewTemplates({
      ...applyTemplatesBodySchema.parse(input),
      projectId,
    });
    return {
      ...(names.length === 1 ? { resource: "template" } : {}),
      name: templatesTitle(names),
      ...templatesCost({ count: names.length, dailyCapUsd }),
    };
  },
};

/** Asks only when the call turns on a monitor that is off, with the cap it would then have. */
function enableSpends(call: "update" | "toggle"): RestSpendingConfirmation<MonitorApi> {
  return {
    resource: "monitor",
    action: "enable",
    starts: async ({ app, projectId, input }) => {
      if (input.enabled !== true) return null;
      const { id } = monitorRestIdParamsSchema.parse(input);
      const { name, starts, dailyCapUsd } = await app.previewEnable({
        id,
        projectId,
        // A toggle saves nothing else, so only switching on can be refused.
        ...(call === "update" ? { changes: monitorRestUpdateInputSchema.parse(input) } : {}),
      });
      return starts ? { name, recordId: id, cost: dailyLimitSentence(dailyCapUsd) } : null;
    },
  };
}

/** Where an online evaluation opens in the platform. */
function monitorWire(params: {
  app: MonitorApi;
  projectSlug: string;
  monitor: Monitor;
}): MonitorRestResponse {
  const { monitor } = params;

  return {
    id: monitor.id,
    name: monitor.name,
    slug: monitor.slug,
    checkType: monitor.checkType,
    enabled: monitor.enabled,
    executionMode: monitor.executionMode,
    sample: monitor.sample,
    level: monitor.level,
    evaluatorId: monitor.evaluatorId,
    preconditions: monitor.preconditions,
    parameters: monitor.parameters,
    mappings: monitor.mappings,
    threadIdleTimeout: monitor.threadIdleTimeout,
    createdAt: monitor.createdAt.toISOString(),
    updatedAt: monitor.updatedAt.toISOString(),
    autoPausedAt: monitor.autoPausedAt ? monitor.autoPausedAt.toISOString() : null,
    autoPausedReason: monitor.autoPausedReason ?? null,
    autoPausedCause: monitor.autoPausedCause ?? null,
    evaluatorLabel: monitor.evaluatorLabel ?? null,
    createdById: monitor.createdById ?? null,
    updatedById: monitor.updatedById ?? null,
    platformUrl: params.app.platformUrl({
      projectSlug: params.projectSlug,
      path: monitorPath(monitor),
    }),
    // Present only where the project has the query fields; the read left them out otherwise.
    ...(monitor.query === undefined ? {} : { query: monitor.query }),
    ...(monitor.endRule === undefined ? {} : { endRule: monitor.endRule }),
    ...(monitor.schedule === undefined ? {} : { schedule: monitor.schedule }),
    ...(monitor.dailyCapUsd === undefined ? {} : { dailyCapUsd: monitor.dailyCapUsd }),
    ...(monitor.cappedUntil === undefined
      ? {}
      : { cappedUntil: monitor.cappedUntil ? monitor.cappedUntil.toISOString() : null }),
    ...(monitor.matchPlan === undefined ? {} : { matchPlan: monitor.matchPlan }),
  };
}

/** The `/api/monitors` collection, item, toggle and delete endpoints. */
export function createMonitorsRest(): Readonly<{
  protocol: "rest";
  namespace: string;
  router: () => RestTransportDeclaration<
    MonitorApi,
    RestDoorCredential,
    typeof projectRequestContext
  >;
}> {
  return (
    defineRestRouter(MonitorApi)
      .withNamespace("monitors")
      .withVersion(MANAGEMENT_API_VERSION)

      .get("/", "getApiMonitors")
      .withPermission("evaluations:view")
      .withOutput(z.array(monitorRestResponseSchema))
      .withDocs({
        tags: ["Monitors"],
        description: "List all online evaluation monitors for the project",
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, scope }, project) =>
        (await app.listForReaders({ projectId: scope.id })).map((monitor) =>
          monitorWire({ app, projectSlug: project.projectSlug, monitor }),
        ),
      )

      .get("/template-span-names", "getApiMonitorsTemplateSpanNames")
      .withPermission("evaluations:view")
      .withOutput(monitorTemplateSpanNamesSchema)
      .withDocs({
        tags: ["Monitors"],
        summary: "List template span names",
        description:
          "List the tool span names the project sent in the last 7 days, most sent first, to fill a template that reads a span.",
      })
      .handle(({ app, scope }) => app.findTemplateSpanNames({ projectId: scope.id }))

      .get("/defaults", "getApiMonitorsDefaults")
      .withQuery(monitorRestDefaultsQuerySchema)
      .withPermission("evaluations:view")
      .withOutput(monitorQueryDefaultsSchema)
      .withDocs({
        tags: ["Monitors"],
        summary: "Get the default query",
        description:
          "Get the query and end rule the online evaluation editor starts with at a level: the live application's traffic only, without simulations, experiments or other tests. Create does not apply them by itself: send `query` (and `endRule` at level conversation) to use them. With `evaluatorId` the answer also carries the evaluator's checkType and the names it reads from the query.",
        responses: notFound,
      })
      .handle(({ app, input, scope }) =>
        app.getQueryDefaults({
          projectId: scope.id,
          level: input.level,
          evaluatorId: input.evaluatorId,
        }),
      )

      .post("/describe-query", "postApiMonitorsDescribeQuery")
      .keepsRecords()
      .withInput(monitorDescribeQueryInputSchema.omit({ projectId: true }))
      .withPermission("evaluations:view")
      .withoutAudit("read sent as a POST")
      .withOutput(monitorQueryDescriptionSchema)
      .withDocs({
        tags: ["Monitors"],
        summary: "Check a query",
        description:
          "Check a query before saving it: whether an online evaluation at this level can run it, where each condition is decided and which variables it gives the judge. An invalid query answers 200 with `valid: false` and every issue, with the line and column when known. Nothing is saved or run. Count what it matches with POST /api/v1/monitors/estimate.",
      })
      .handle(({ app, input, scope }) => app.describeQuery({ ...input, projectId: scope.id }))

      .post("/templates/apply", "postApiMonitorsTemplatesApply")
      .spends()
      .runsCode()
      .keepsRecords()
      .confirmsSpending(applyTemplatesSpends)
      .withAudit("monitors.applyTemplates")
      .withInput(applyTemplatesBodySchema)
      .withPermission("evaluations:create")
      .withOutput(monitorAppliedTemplatesSchema)
      .withStatus(201)
      .withDocs({
        tags: ["Monitors"],
        summary: "Turn on templates",
        description:
          "Turn evaluator templates on: each becomes an evaluator and an online evaluation running on every match with a 1 USD daily cap. Every template is checked first, so a refusal in the checks creates nothing; a refusal while creating tries to remove what the request already turned on, best effort, and logs anything left. A template that reads a span needs `span`; without it the request answers 422 monitor_template_needs_span.",
      })
      .handle(({ app, input, scope, actor }) =>
        app.applyTemplates({ ...input, projectId: scope.id, ...monitorWriterOf(actor) }),
      )

      .get("/:id", "getApiMonitorsById")
      .withParams(monitorRestIdParamsSchema)
      .withPermission("evaluations:view")
      .withOutput(monitorRestResponseSchema)
      .withDocs({
        tags: ["Monitors"],
        description: "Get a monitor by its ID",
        responses: notFound,
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, input, scope }, project) =>
        monitorWire({
          app,
          projectSlug: project.projectSlug,
          monitor: await app.getForReaders({ id: input.id, projectId: scope.id }),
        }),
      )

      // `:create`, matching the tRPC twin the platform's own "create monitor"
      // button calls. `:manage` still satisfies this through the permission
      // hierarchy, so no existing caller loses access.
      .post("/", "postApiMonitors")
      .spends()
      .runsCode()
      .keepsRecords()
      .confirmsSpending(createSpends)
      .withAudit("monitors.create")
      .withInput(monitorRestCreateInputSchema)
      .withPermission("evaluations:create")
      .withOutput(monitorRestResponseSchema)
      .withStatus(201)
      .withDocs({
        tags: ["Monitors"],
        description:
          "Create a new online evaluation monitor. A checkType no evaluator has, or parameters its settings refuse, is refused.",
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, input, scope, actor }, project) =>
        monitorWire({
          app,
          projectSlug: project.projectSlug,
          monitor: await app.create({
            ...createInputOf({ input, projectId: scope.id }),
            ...monitorWriterOf(actor),
          }),
        }),
      )

      .patch("/:id", "patchApiMonitorsById")
      .spends()
      .runsCode()
      .withAudit("monitors.update")
      .withParams(monitorRestIdParamsSchema)
      .withInput(monitorRestUpdateInputSchema)
      .withPermission("evaluations:update")
      // An update that switches the monitor off is a disable, and the toggle's click covers it.
      .withConfirmation(monitorConfirmation("disable"))
      .confirmsSpending(enableSpends("update"))
      .withOutput(monitorRestResponseSchema)
      .withDocs({
        tags: ["Monitors"],
        description: "Update a monitor (name, enabled state, settings, etc.)",
        responses: notFound,
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, input, scope, actor }, project) => {
        const { id, ...changes } = input;

        return monitorWire({
          app,
          projectSlug: project.projectSlug,
          monitor: await app.patch({ id, projectId: scope.id, changes, ...monitorWriterOf(actor) }),
        });
      })

      // Enabling or disabling changes the monitor that already exists — an `:update`.
      .post("/:id/toggle", "postApiMonitorsByIdToggle")
      .spends()
      .runsCode()
      .withAudit("monitors.toggle")
      .withParams(monitorRestIdParamsSchema)
      .withInput(monitorRestToggleInputSchema)
      .withPermission("evaluations:update")
      .withConfirmation(monitorConfirmation("disable"))
      .confirmsSpending(enableSpends("toggle"))
      .withOutput(monitorRestToggledSchema)
      .withDocs({
        tags: ["Monitors"],
        description: "Enable or disable a monitor",
        responses: notFound,
      })
      .handle(async ({ app, input, scope }) => {
        await app.toggle({ id: input.id, projectId: scope.id, enabled: input.enabled });

        return { id: input.id, enabled: input.enabled };
      })

      .delete("/:id", "deleteApiMonitorsById")
      .withAudit("monitors.delete")
      .withParams(monitorRestIdParamsSchema)
      .withPermission("evaluations:delete")
      .withConfirmation(monitorConfirmation("delete"))
      .withOutput(monitorRestDeletedSchema)
      .withDocs({
        tags: ["Monitors"],
        description: "Delete a monitor",
        responses: notFound,
      })
      .handle(async ({ app, input, scope }) => {
        await app.delete({ id: input.id, projectId: scope.id });

        return { id: input.id, deleted: true };
      })
      .build()
  );
}
