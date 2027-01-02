/**
 * Every `automation.*` procedure, declared once. The names are the browser's
 * cache keys, so they are the wire names the automations page has always
 * called, in the order the authoring drawer and the list reach them.
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  automationDailyCapSchema,
  automationDailyCapStatusSchema,
  automationDeletedSchema,
  automationListRowSchema,
  slackChannelListingSchema,
} from "./automation.responses.ts";
import {
  automationApiPreviewQueryMatchesInputSchema,
  automationApiCreateInputSchema,
  automationApiFireHistoryTrpcInputSchema,
  automationApiListSlackChannelsInputSchema,
  automationApiPreviewEmailInputSchema,
  automationApiPreviewMatchedEmailInputSchema,
  automationApiProjectScopeSchema,
  automationApiRecentActivityInputSchema,
  automationApiRecentFiresInputSchema,
  automationApiTestFireInputSchema,
  automationApiToggleTriggerInputSchema,
  automationApiTriggerScopeSchema,
  automationApiUpdateTriggerFiltersInputSchema,
  automationApiUpsertInputSchema,
  automationApiWebhookDeliveriesInputSchema,
  automationEmailPreviewSchema,
  nextFiringSchema,
  triggerFirePageSchema,
  triggerLatestEvaluationSchema,
} from "./automation.trpc-schemas.ts";
import {
  automationApiDescribeQueryInputSchema,
  automationApiFollowUpScopeSchema,
  automationApiSaveFollowUpActionsInputSchema,
  automationFollowUpCountSchema,
  automationFollowUpPrivacySchema,
  triggerQueryDescriptionSchema,
} from "./follow-up-actions.ts";
import { testFireResultSchema } from "./test-fire.ts";
import {
  reportScheduleStatusSchema,
  triggerFireRowSchema,
  triggerFireStatsSchema,
  triggerMatchPreviewSchema,
} from "./trigger.queries.ts";
import { triggerSchema } from "./trigger.ts";
import { webhookDeliveryRowSchema } from "./webhook-delivery.ts";

export const automationTrpc = defineTrpcContract("automation")
  .mutation("create")
  .withInput(automationApiCreateInputSchema)
  .withOutput(triggerSchema)

  .mutation("deleteById")
  .withInput(automationApiTriggerScopeSchema)
  .withOutput(automationDeletedSchema)

  .query("getTriggers")
  .withInput(automationApiProjectScopeSchema)
  .withOutput(automationListRowSchema.array())

  /**
   * The plan's daily ceiling on persist actions, on its own. The authoring
   * drawer only advises against the ceiling and never reads a count, so it
   * takes this rather than the status below and skips a scan it would discard.
   */
  .query("getDailyCap")
  .withInput(automationApiProjectScopeSchema)
  .withOutput(automationDailyCapSchema)

  .query("getDailyCapStatus")
  .withInput(automationApiProjectScopeSchema)
  .withOutput(automationDailyCapStatusSchema)

  .query("getTriggerStats")
  .withInput(automationApiProjectScopeSchema)
  .withOutput(triggerFireStatsSchema.array())

  .query("getRecentFires")
  .withInput(automationApiRecentFiresInputSchema)
  .withOutput(triggerFireRowSchema.array())

  /** ADR-040 §6: the per-attempt webhook delivery log for one automation. */
  .query("getWebhookDeliveries")
  .withInput(automationApiWebhookDeliveriesInputSchema)
  .withOutput(webhookDeliveryRowSchema.array())

  /** One page of an automation's whole fire history, newest first; metadata only. */
  .query("getFireHistory")
  .withInput(automationApiFireHistoryTrpcInputSchema)
  .withOutput(triggerFirePageSchema)

  /** The alert's most recent check; null when it has never been evaluated. */
  .query("getLatestEvaluation")
  .withInput(automationApiTriggerScopeSchema)
  .withOutput(triggerLatestEvaluationSchema.nullable())

  /** When this automation acts next. */
  .query("getNextFiring")
  .withInput(automationApiTriggerScopeSchema)
  .withOutput(nextFiringSchema)

  .query("getRecentActivity")
  .withInput(automationApiRecentActivityInputSchema)
  .withOutput(triggerFireRowSchema.array())

  /**
   * When each report next runs and last ran. The cron on the trigger only
   * DESCRIBES the schedule - the scheduler owns the actual instants.
   */
  .query("getReportSchedules")
  .withInput(automationApiProjectScopeSchema)
  .withOutput(reportScheduleStatusSchema.array())

  .mutation("toggleTrigger")
  .withInput(automationApiToggleTriggerInputSchema)
  .withOutput(triggerSchema)

  .query("getTriggerById")
  .withInput(automationApiTriggerScopeSchema)
  .withOutput(triggerSchema.nullable())

  /** The Slack channels a bot token can see, for the channel picker (ADR-041). */
  .mutation("listSlackChannels")
  .withInput(automationApiListSlackChannelsInputSchema)
  .withOutput(slackChannelListingSchema)

  .mutation("updateTriggerFilters")
  .withInput(automationApiUpdateTriggerFiltersInputSchema)
  .withOutput(triggerSchema)

  .mutation("testFireTemplate")
  .withInput(automationApiTestFireInputSchema)
  .withOutput(testFireResultSchema)

  /** The email an authoring draft would send, rendered on the server. */
  .query("previewTriggerEmail")
  .withInput(automationApiPreviewEmailInputSchema)
  .withOutput(automationEmailPreviewSchema)

  /** The same email built from real matches: a mutation, so no trace text stands in a URL. */
  .mutation("previewMatchedEmail")
  .withInput(automationApiPreviewMatchedEmailInputSchema)
  .withOutput(automationEmailPreviewSchema)

  .mutation("upsert")
  .withInput(automationApiUpsertInputSchema)
  .withOutput(triggerSchema)

  /** A statement the editor describes while the author types: parse only, never run. */
  .query("describeQuery")
  .withInput(automationApiDescribeQueryInputSchema)
  .withOutput(triggerQueryDescriptionSchema)

  /** The recent traces an unsaved statement matched, as ids the traces list then reads. */
  .query("previewQueryMatches")
  .withInput(automationApiPreviewQueryMatchesInputSchema)
  .withOutput(triggerMatchPreviewSchema)

  /** An online evaluation's live follow-up actions, redacted, oldest first. */
  .query("findFollowUpActions")
  .withInput(automationApiFollowUpScopeSchema)
  .withOutput(triggerSchema.array())

  /** How many live follow-up actions an online evaluation has, for its delete prompt. */
  .query("countFollowUpActions")
  .withInput(automationApiFollowUpScopeSchema)
  .withOutput(automationFollowUpCountSchema)

  /** Whether a privacy rule leaves the evaluation's variables out of a follow-up's dataset rows. */
  .query("getFollowUpPrivacy")
  .withInput(automationApiProjectScopeSchema)
  .withOutput(automationFollowUpPrivacySchema)

  /** Replaces an online evaluation's follow-up actions with the set sent; answers the live set. */
  .mutation("saveFollowUpActions")
  .withInput(automationApiSaveFollowUpActionsInputSchema)
  .withOutput(triggerSchema.array())
  .build();
