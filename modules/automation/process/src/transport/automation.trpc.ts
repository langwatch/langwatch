/**
 * The server half of `automation.*`: the permission each procedure is
 * answered behind, and one call into the application.
 * ADR-026, ADR-031, ADR-040, ADR-041, ADR-043, ADR-044.
 */
import {
  defineMiddlewareContext,
  defineTrpcRouter,
  type TrpcRouterDeclaration,
} from "@langwatch/api/trpc";
import { AutomationApi, automationTrpc } from "@langwatch/automation-contract";
import { z } from "zod";

import {
  carriesWebhookDestination,
  savesWebhookFollowUp,
  setsWebhookDelivery,
} from "../rules/webhook-delivery.rules.ts";

/**
 * The address a test fire is delivered to, resolved by the PROCESS for
 * the caller -- middleware context, not part of the actor: ADR-031 says a test fire
 * is not an open relay, so nothing a client sends can stand in for it.
 */
export const automationCallerEmailContext = defineMiddlewareContext(
  "callerEmail",
  z.string().nullable(),
);

export const automationTrpcTransport: TrpcRouterDeclaration<AutomationApi, typeof automationTrpc> =
  defineTrpcRouter(AutomationApi, automationTrpc)
    // Creating asks for `:create`; `:manage` still implies it, so no existing
    // caller changes and a viewer is declined as before.
    .procedure("create")
    .withPermission("triggers:create")
    .handle(({ app, input, actor }) => app.createAutomation(input, { id: actor.id }))

    /**
     * Removal is one operation on the application: soft delete, scheduled-
     * report retirement, and dispatch-cache invalidation. Splitting it here
     * left REST free to do only two of the three, which it did.
     */
    .procedure("deleteById")
    .withPermission("triggers:delete")
    .handle(async ({ app, input }) => {
      await app.delete({ triggerId: input.triggerId, projectId: input.projectId });

      return { success: true };
    })

    .procedure("getTriggers")
    .withPermission("triggers:view")
    .handle(({ app, input }) => app.listAutomations({ projectId: input.projectId }))

    .procedure("getDailyCap")
    .withPermission("triggers:view")
    .handle(async ({ app, input }) => ({
      cap: await app.resolvePersistDailyCap(input.projectId),
    }))

    .procedure("getDailyCapStatus")
    .withPermission("triggers:view")
    .handle(({ app, input }) => app.readDailyCapStatus({ projectId: input.projectId }))

    .procedure("getTriggerStats")
    .withPermission("triggers:view")
    .handle(({ app, input }) => app.getFireStats({ projectId: input.projectId }))

    .procedure("getRecentFires")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.getRecentFires({
        projectId: input.projectId,
        triggerId: input.triggerId,
        limit: input.limit,
      }),
    )

    .procedure("getWebhookDeliveries")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.getRecentWebhookDeliveries({
        projectId: input.projectId,
        triggerId: input.triggerId,
        limit: input.limit,
      }),
    )

    .procedure("getFireHistory")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.listFireHistoryPage({
        projectId: input.projectId,
        triggerId: input.triggerId,
        limit: input.limit,
        cursor: input.cursor ?? null,
      }),
    )

    // Main's wire is nullable; the operation answers zero or one row.
    .procedure("getLatestEvaluation")
    .withPermission("triggers:view")
    .handle(async ({ app, input }) => {
      const [latest] = await app.findLatestEvaluation({
        projectId: input.projectId,
        triggerId: input.triggerId,
      });
      return latest ?? null;
    })

    .procedure("getNextFiring")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.getNextFiring({ projectId: input.projectId, triggerId: input.triggerId }),
    )

    .procedure("getRecentActivity")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.getRecentFires({ projectId: input.projectId, limit: input.limit }),
    )

    .procedure("getReportSchedules")
    .withPermission("triggers:view")
    .handle(({ app, input }) => app.getReportSchedules({ projectId: input.projectId }))

    .procedure("toggleTrigger")
    .withPermission("triggers:update")
    .handle(({ app, input, actor }) => app.setAutomationActive(input, { id: actor.id }))

    .procedure("getTriggerById")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.findRedactedById({ triggerId: input.triggerId, projectId: input.projectId }),
    )

    .procedure("listSlackChannels")
    .withPermission("triggers:update")
    .handle(({ app, input }) => app.listSlackChannels(input))

    .procedure("updateTriggerFilters")
    .withPermission("triggers:update")
    .handle(({ app, input, actor }) => app.replaceAutomationFilters(input, { id: actor.id }))

    .procedure("testFireTemplate")
    .sendsToUrl({ when: carriesWebhookDestination })
    .withMiddlewareContext(automationCallerEmailContext)
    .withPermission("triggers:update")
    .handle(({ app, input, actor }, email) => app.sendTestFire(input, { id: actor.id, email }))

    .procedure("previewTriggerEmail")
    .withPermission("triggers:update")
    .handle(({ app, input }) => app.previewTriggerEmail(input))

    .procedure("previewMatchedEmail")
    .withoutAudit("a preview drawn from trace text: it saves and sends nothing")
    .withPermission("triggers:update")
    .handle(({ app, input }) => app.previewTriggerEmail(input))

    .procedure("upsert")
    .sendsToUrl({ when: setsWebhookDelivery })
    .withPermission("triggers:update")
    .handle(({ app, input, actor }) => app.saveAutomation(input, { id: actor.id }))

    .procedure("describeQuery")
    .withPermission("triggers:view")
    .handle(({ app, input, actor }) =>
      app.describeTriggerQuery(
        {
          projectId: input.projectId,
          query: input.query,
          monitorId: input.monitorId ?? null,
        },
        { id: actor.id },
      ),
    )

    .procedure("previewQueryMatches")
    .withPermission(["triggers:view", "traces:view"])
    .handle(({ app, input, actor }) => app.previewTriggerQueryMatches(input, { id: actor.id }))

    .procedure("findFollowUpActions")
    .withPermission("triggers:view")
    .handle(({ app, input }) =>
      app.findFollowUpActions({ projectId: input.projectId, monitorId: input.monitorId }),
    )

    .procedure("countFollowUpActions")
    .withPermission("triggers:view")
    .handle(async ({ app, input }) => ({
      count: await app.countFollowUpActions({
        projectId: input.projectId,
        monitorId: input.monitorId,
      }),
    }))

    .procedure("getFollowUpPrivacy")
    .withPermission("triggers:view")
    .handle(({ app, input }) => app.getFollowUpPrivacy({ projectId: input.projectId }))

    // The save removes every live action left out of the set, so it asks delete beside update.
    .procedure("saveFollowUpActions")
    .sendsToUrl({ when: savesWebhookFollowUp })
    .withPermission(["triggers:update", "triggers:delete"])
    .handle(({ app, input, actor }) => app.saveFollowUpActions(input, { id: actor.id }))
    .build();
