/**
 * The `/api/triggers` family: the project's automations, over an API key.
 * Every rule about one is {@link AutomationApi}'s; this family owns its wire
 * shape: credentials as the placeholder, the rule apart from the delivery.
 */
import {
  badRequestSchema,
  defineMiddlewareContext,
  defineRestRouter,
  MANAGEMENT_API_VERSION,
  nameUnlessMissing,
  projectRequestContext,
  type RestConfirmation,
  type RestDoorCredential,
  type RestTransportDeclaration,
} from "@langwatch/api/rest";
import {
  AutomationApi,
  automationRestCreateInputSchema,
  automationRestDeletedSchema,
  automationRestFirePageSchema,
  automationRestFiresQuerySchema,
  automationRestIdParamsSchema,
  automationRestNoBodySchema,
  automationRestQueryCheckInputSchema,
  automationRestQueryCheckSchema,
  automationRestResponseSchema,
  automationRestStoredSlackTemplateTypeSchema,
  automationRestTestFireSchema,
  automationRestUpdateInputSchema,
  encodeTriggerFireCursor,
  findGraphAlertFromTriggerRow,
  findReportFromTriggerRow,
  graphAlertActionParamsSchema,
  reportActionParamsSchema,
  type AutomationRestFirePage,
  type AutomationRestQueryCheck,
  type AutomationRestResponse,
  type Trigger,
  type TriggerFirePage,
  triggerKindForShape,
  type TriggerQueryCheck,
  TriggerNotFoundError,
  parseValueAlertRule,
} from "@langwatch/automation-contract";
import { createLogger } from "@langwatch/observability";
import { Temporal } from "@langwatch/time";
import { z } from "zod";

import {
  replaceCredentialsWithPlaceholder,
  splitStoredRuleFromDelivery,
} from "../rules/trigger-redaction.rules.ts";
import { setsWebhookDelivery } from "../rules/webhook-delivery.rules.ts";

const logger = createLogger("langwatch:api:triggers");

/** The key a save came on: a query it saves may read only what that key may. */
export const automationRestCredential = defineMiddlewareContext(
  "automationRestCredential",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("apiKey"),
      apiKeyId: z.string(),
      userId: z.string().nullable(),
      organizationId: z.string(),
      projectId: z.string(),
      teamId: z.string(),
      isLangySessionKey: z.boolean().optional(),
      isStaffAccessKey: z.boolean().optional(),
    }),
    z.object({
      kind: z.literal("cliAccessToken"),
      userId: z.string(),
      organizationId: z.string(),
      projectId: z.string(),
      teamId: z.string(),
    }),
    z.object({ kind: z.literal("legacyProjectKey") }),
  ]),
);

/**
 * One automation on the wire. Every verb answers through here, so the
 * placeholder is applied once for the whole surface; the rule an automation
 * fires by is handed over apart from the delivery, as a save states it.
 */
function automationWire(params: {
  app: AutomationApi;
  projectSlug: string;
  /** The trigger with whether the evaluation it follows up on is paused right now. */
  trigger: Trigger & { pausedWithEvaluation: boolean };
}): AutomationRestResponse {
  const { trigger } = params;
  const { delivery } = splitStoredRuleFromDelivery(
    replaceCredentialsWithPlaceholder({ action: trigger.action, params: trigger.actionParams }),
  );
  const graphAlert = graphAlertActionParamsSchema.safeParse(
    findGraphAlertFromTriggerRow(trigger.actionParams),
  );
  const report = reportActionParamsSchema.safeParse(findReportFromTriggerRow(trigger.actionParams));

  return {
    id: trigger.id,
    name: trigger.name,
    action: trigger.action,
    actionParams: delivery,
    graphAlert: graphAlert.success ? graphAlert.data : null,
    report: report.success ? report.data : null,
    valueAlert:
      trigger.matchPlan?.shape === "value"
        ? (parseValueAlertRule(trigger.actionParams) ?? null)
        : null,
    filters: trigger.filters,
    filterQuery: trigger.filterQuery,
    query: trigger.query ?? null,
    monitorId: trigger.monitorId ?? null,
    pausedWithEvaluation: trigger.pausedWithEvaluation,
    kind: trigger.triggerKind,
    customGraphId: trigger.customGraphId,
    notificationCadence: trigger.notificationCadence,
    traceDebounceMs: trigger.traceDebounceMs,
    templates: {
      slackTemplateType: automationRestStoredSlackTemplateTypeSchema.parse(
        trigger.templates.slackTemplateType,
      ),
      slackTemplate: trigger.templates.slackTemplate,
      emailSubjectTemplate: trigger.templates.emailSubjectTemplate,
      emailBodyTemplate: trigger.templates.emailBodyTemplate,
    },
    active: trigger.active,
    message: trigger.message,
    alertType: trigger.alertType,
    createdAt: trigger.createdAt.toISOString(),
    updatedAt: trigger.updatedAt.toISOString(),
    platformUrl: params.app.platformUrl({
      projectSlug: params.projectSlug,
      path: `/automations?drawer.open=automation&drawer.automationId=${trigger.id}`,
    }),
  };
}

/** One page of fires: metadata only, the cursor opaque. */
function firePageWire(page: TriggerFirePage): AutomationRestFirePage {
  return {
    fires: page.fires.map((fire) => ({
      id: fire.id,
      triggerId: fire.triggerId,
      customGraphId: fire.customGraphId,
      firedAt: fire.createdAt.toISOString(),
      resolvedAt: fire.resolvedAt ? fire.resolvedAt.toISOString() : null,
    })),
    nextCursor: page.nextCursor ? encodeTriggerFireCursor(page.nextCursor) : null,
  };
}

const isoOf = (epochMs: number): string =>
  Temporal.Instant.fromEpochMilliseconds(epochMs).toString();

/** A checked query on the wire: its issues, or what it reads and the traces it matched. */
function queryCheckWire(check: TriggerQueryCheck): AutomationRestQueryCheck {
  if (!check.valid) return check;
  const { plan, selections, matches } = check;
  const { subject } = plan;
  const checked = {
    valid: true as const,
    kind: triggerKindForShape(plan.shape),
    subject,
    selections,
  };
  if (matches.status === "ready") {
    const { window, traceIds, hasMore } = matches;
    return {
      ...checked,
      matches: { from: isoOf(window.from), to: isoOf(window.to), traceIds, hasMore },
      matchesUnavailable: null,
    };
  }
  const { reason } = matches;
  return {
    ...checked,
    matches: null,
    matchesUnavailable: reason === "invalid" ? null : reason,
  };
}

/** The click an automation route asks a Langy key for, named from the automation itself. */
function automationConfirmation({
  action,
  when,
}: {
  action: "delete" | "disable";
  when?: RestConfirmation<AutomationApi>["when"];
}): RestConfirmation<AutomationApi> {
  return {
    resource: "automation",
    action,
    idParam: "triggerId",
    ...(when ? { when } : {}),
    name: ({ app, projectId, id }) =>
      nameUnlessMissing({
        read: app.getPublicTrigger({ triggerId: id, projectId }),
        missing: TriggerNotFoundError,
        nameOf: (trigger) => trigger.name,
      }),
  };
}

/** The `/api/triggers` endpoints; each also answers under `/api/v1/triggers`. */
export function createAutomationRest(): Readonly<{
  protocol: "rest";
  namespace: string;
  router: () => RestTransportDeclaration<
    AutomationApi,
    RestDoorCredential,
    typeof projectRequestContext | typeof automationRestCredential
  >;
}> {
  return (
    defineRestRouter(AutomationApi)
      .withNamespace("triggers")
      .withVersion(MANAGEMENT_API_VERSION)

      .get("/", "getApiTriggers")
      .withPermission("triggers:view")
      .withOutput(z.array(automationRestResponseSchema))
      .withDocs({
        tags: ["Triggers"],
        description:
          "List the project's automations, newest first. Paused automations are included.",
      })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, scope }, project) => {
        logger.info({ projectId: scope.id }, "Listing triggers");
        const triggers = await app.listAutomations({ projectId: scope.id });
        return triggers.map((trigger) =>
          automationWire({
            app,
            projectSlug: project.projectSlug,
            trigger,
          }),
        );
      })

      .get("/:triggerId", "getApiTriggersById")
      .withParams(automationRestIdParamsSchema)
      .withPermission("triggers:view")
      .responds({ 200: automationRestResponseSchema, 404: badRequestSchema })
      .withDocs({ tags: ["Triggers"], description: "Get a trigger by its ID" })
      .withMiddlewareContext(projectRequestContext)
      .handle(async ({ app, input, scope }, project) => {
        logger.info({ projectId: scope.id, triggerId: input.triggerId }, "Getting trigger");
        const trigger = await app.getPublicTrigger({
          triggerId: input.triggerId,
          projectId: scope.id,
        });
        return {
          status: 200 as const,
          body: automationWire({
            app,
            projectSlug: project.projectSlug,
            trigger,
          }),
        };
      })

      .get("/:triggerId/fires", "getApiTriggersByIdFires")
      .withParams(automationRestIdParamsSchema)
      .withQuery(automationRestFiresQuerySchema)
      .withPermission("triggers:view")
      .responds({ 200: automationRestFirePageSchema, 404: badRequestSchema })
      .withDocs({
        tags: ["Triggers"],
        description:
          "What this automation has done: its fires, newest first. Metadata only (no trace ids " +
          "and no trace content). Send `nextCursor` back as `cursor` to read the page after this one.",
      })
      .handle(async ({ app, input, scope }) => ({
        status: 200 as const,
        body: firePageWire(
          await app.getFireHistory({
            projectId: scope.id,
            triggerId: input.triggerId,
            limit: input.limit,
            cursor: input.cursor ?? null,
          }),
        ),
      }))

      // Creating asks for `triggers:create`; `:manage` still implies it, so no
      // existing caller changes and a viewer is declined as before.
      .post("/", "postApiTriggers")
      .keepsRecords()
      .withAudit("automation.create")
      .withInput(automationRestCreateInputSchema)
      .withPermission("triggers:create")
      .sendsToUrl({ when: (input) => input.action === "SEND_WEBHOOK" })
      .withOutput(automationRestResponseSchema)
      .withStatus(201)
      .withDocs({
        tags: ["Triggers"],
        description:
          "Create an automation. Send `customGraphId` + `graphAlert` for an alert on a metric, " +
          "`report` for a scheduled report, or conditions for a trace automation. The delivery " +
          "channel is fixed at creation.",
      })
      .withMiddlewareContext(projectRequestContext, automationRestCredential)
      .handle(async ({ app, input, scope, actor }, project, credential) => {
        logger.info({ projectId: scope.id }, "Creating trigger");
        const trigger = await app.createPublicTrigger({
          projectId: scope.id,
          // The key's user, else the project's service actor (slack-trigger.rest.ts precedent).
          actorId: actor?.type === "user" ? actor.id : `svc_${scope.id}`,
          saver: { credential },
          input,
        });
        return automationWire({
          app,
          projectSlug: project.projectSlug,
          trigger,
        });
      })

      .post("/check-query", "postApiTriggersCheckQuery")
      .keepsRecords()
      .withoutAudit("read sent as a POST")
      .withInput(automationRestQueryCheckInputSchema)
      .withPermission(["triggers:view", "traces:view"])
      .withOutput(automationRestQueryCheckSchema)
      .withDocs({
        tags: ["Triggers"],
        summary: "Check an automation's query",
        description:
          "Check a query before an automation is saved with it: whether a save would accept it, " +
          "what it reads, and the ids of the newest 5 traces it matched in the last 7 days. A " +
          "query a save would refuse answers 200 with `valid: false` and its issues. Listing the " +
          "traces also needs `analytics:view`, and `evaluations:view` for a query on evaluations: " +
          "without them `matches` is null and `matchesUnavailable` is `permission`. How many " +
          "automations the project may have is asked only at the save. No trace content is " +
          "returned, nothing is saved and no automation fires. It runs as the API key and " +
          "counts against the project's LangWatchQL rate limit.",
      })
      .withMiddlewareContext(automationRestCredential)
      .handle(async ({ app, input, scope }, credential) =>
        queryCheckWire(
          await app.checkTriggerQueryForKey({
            projectId: scope.id,
            query: input.query,
            monitorId: input.monitorId ?? null,
            by: { credential },
          }),
        ),
      )

      .patch("/:triggerId", "patchApiTriggersById")
      .withAudit("automation.upsert")
      .withParams(automationRestIdParamsSchema)
      .withInput(automationRestUpdateInputSchema)
      .withPermission("triggers:update")
      .sendsToUrl({ when: setsWebhookDelivery })
      // An update that pauses the automation is a disable, and the disable route's click covers it.
      .withConfirmation(
        automationConfirmation({ action: "disable", when: (input) => input.active === false }),
      )
      .responds({ 200: automationRestResponseSchema, 404: badRequestSchema })
      .withDocs({
        tags: ["Triggers"],
        description:
          "Update an automation. Every field is optional and what is left out is left alone, " +
          "except `actionParams`, which replaces the delivery configuration as a whole. The " +
          "delivery channel and an alert's graph cannot be changed.",
      })
      .withMiddlewareContext(projectRequestContext, automationRestCredential)
      .handle(async ({ app, input, scope, actor }, project, credential) => {
        const { triggerId, ...body } = input;
        logger.info({ projectId: scope.id, triggerId }, "Updating trigger");
        const trigger = await app.updatePublicTrigger({
          projectId: scope.id,
          triggerId,
          // The key's user, else the project's service actor (slack-trigger.rest.ts precedent).
          actorId: actor?.type === "user" ? actor.id : `svc_${scope.id}`,
          saver: { credential },
          input: body,
        });
        return {
          status: 200 as const,
          body: automationWire({
            app,
            projectSlug: project.projectSlug,
            trigger,
          }),
        };
      })

      // Both verbs answer with the automation, so a caller sees the state it is in.
      .post("/:triggerId/enable", "postApiTriggersByIdEnable")
      .keepsRecords()
      .withAudit("automation.toggleTrigger")
      .withParams(automationRestIdParamsSchema)
      .withInput(automationRestNoBodySchema)
      .withPermission("triggers:update")
      .responds({ 200: automationRestResponseSchema, 404: badRequestSchema })
      .withDocs({
        tags: ["Triggers"],
        description:
          "Resume a paused automation. A report goes back on its schedule; the pause record is cleared.",
      })
      .withMiddlewareContext(projectRequestContext, automationRestCredential)
      .handle(async ({ app, input, scope }, project, credential) => ({
        status: 200 as const,
        body: automationWire({
          app,
          projectSlug: project.projectSlug,
          trigger: await app.setPublicTriggerActive({
            triggerId: input.triggerId,
            projectId: scope.id,
            active: true,
            saver: { credential },
          }),
        }),
      }))

      .post("/:triggerId/disable", "postApiTriggersByIdDisable")
      .withAudit("automation.toggleTrigger")
      .withParams(automationRestIdParamsSchema)
      .withInput(automationRestNoBodySchema)
      .withPermission("triggers:update")
      .withConfirmation(automationConfirmation({ action: "disable" }))
      .responds({ 200: automationRestResponseSchema, 404: badRequestSchema })
      .withDocs({
        tags: ["Triggers"],
        description: "Pause an automation. A report stops claiming its schedule.",
      })
      .withMiddlewareContext(projectRequestContext, automationRestCredential)
      .handle(async ({ app, input, scope }, project, credential) => ({
        status: 200 as const,
        body: automationWire({
          app,
          projectSlug: project.projectSlug,
          trigger: await app.setPublicTriggerActive({
            triggerId: input.triggerId,
            projectId: scope.id,
            active: false,
            saver: { credential },
          }),
        }),
      }))

      // The destination is the automation's own saved one: a test fire proves
      // a configured automation delivers; it is no way to send anywhere.
      .post("/:triggerId/test-fire", "postApiTriggersByIdTestFire")
      .keepsRecords()
      .withAudit("automation.testFireTemplate")
      .withParams(automationRestIdParamsSchema)
      .withInput(automationRestNoBodySchema)
      .withPermission("triggers:update")
      .responds({ 200: automationRestTestFireSchema, 404: badRequestSchema })
      .withDocs({
        tags: ["Triggers"],
        description:
          "Send this automation's message to the destination it is configured with, so you can " +
          "confirm it arrives. Nothing is recorded as a fire.",
      })
      .handle(async ({ app, input, scope }) => {
        logger.info({ projectId: scope.id, triggerId: input.triggerId }, "Test-firing trigger");
        return {
          status: 200 as const,
          body: await app.testFireStoredTrigger({
            projectId: scope.id,
            triggerId: input.triggerId,
          }),
        };
      })

      .delete("/:triggerId", "deleteApiTriggersById")
      .withAudit("automation.deleteById")
      .withParams(automationRestIdParamsSchema)
      .withPermission("triggers:delete")
      .withConfirmation(automationConfirmation({ action: "delete" }))
      .responds({ 200: automationRestDeletedSchema, 404: badRequestSchema })
      .withDocs({ tags: ["Triggers"], description: "Delete (soft-delete) a trigger" })
      .handle(async ({ app, input, scope }) => {
        logger.info({ projectId: scope.id, triggerId: input.triggerId }, "Deleting trigger");
        await app.deletePublicTrigger({ triggerId: input.triggerId, projectId: scope.id });
        return { status: 200 as const, body: { id: input.triggerId, deleted: true } };
      })
      .build()
  );
}
