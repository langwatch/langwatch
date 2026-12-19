/**
 * Every `insights.*` procedure, declared once. Reads refetch on any insight event in the
 * project, so a filing or the owner's own act in another tab shows up without a timer. The
 * hint carries no data: the refetch answers only what the caller may read.
 */

import { defineTrpcContract } from "@langwatch/module";
import { z } from "zod";

import {
  configureInsightDailyRunInputSchema,
  insightBoardDailyRunSchema,
  insightBoardDailyRunScopeSchema,
  insightDailyRunRequestedSchema,
  insightDailyRunSettingSchema,
  runInsightDailyRunNowInputSchema,
  turnOffInsightDailyRunInputSchema,
} from "./insight-daily-run.ts";
import {
  INSIGHT_DAILY_RUN_SETTING_EVENT_TYPES,
  INSIGHT_PROCESSING_EVENT_TYPES,
  INSIGHT_REACTION_EVENT_TYPES,
} from "./insight.constants.ts";
import {
  commentOnInsightInputSchema,
  fileInsightInputSchema,
  getInsightReactionsInputSchema,
  insightActionRunSchema,
  insightCommentSentSchema,
  insightEntrySchema,
  insightProjectScopeSchema,
  insightReactionsSchema,
  insightScopeSchema,
  markInsightsSeenInputSchema,
  postponeInsightInputSchema,
  runInsightActionInputSchema,
} from "./insight.ts";

export const insightTrpc = defineTrpcContract("insights")
  .query("getAll", { invalidatedBy: INSIGHT_PROCESSING_EVENT_TYPES })
  .withInput(insightProjectScopeSchema)
  .withOutput(insightEntrySchema.array())

  // The project's team feed, each with the caller's own state; refetched as the inbox is.
  .query("getTeam", { invalidatedBy: INSIGHT_PROCESSING_EVENT_TYPES })
  .withInput(insightProjectScopeSchema)
  .withOutput(insightEntrySchema.array())

  .mutation("file")
  .withInput(fileInsightInputSchema)
  .withOutput(insightEntrySchema)

  .mutation("markSeen")
  .withInput(markInsightsSeenInputSchema)
  .withOutput(z.void())

  .mutation("archive")
  .withInput(insightScopeSchema)
  .withOutput(z.void())

  .mutation("keep")
  .withInput(insightScopeSchema)
  .withOutput(z.void())

  // A card's actions: ids go up, the module reads the stored prompt and posts it to Langy.
  .mutation("runAction")
  .withInput(runInsightActionInputSchema)
  .withOutput(insightActionRunSchema)

  .mutation("comment")
  .withInput(commentOnInsightInputSchema)
  .withOutput(insightCommentSentSchema)

  .mutation("postpone")
  .withInput(postponeInsightInputSchema)
  .withOutput(z.void())

  // Each member's reactions to team insights; refetched on a filing, an act or a press.
  .query("getReactions", { invalidatedBy: INSIGHT_REACTION_EVENT_TYPES })
  .withInput(getInsightReactionsInputSchema)
  .withOutput(insightReactionsSchema.array())

  // The caller's own daily run on one board; refetched when it is set, or a run starts or settles.
  .query("getBoardDailyRun", { invalidatedBy: INSIGHT_DAILY_RUN_SETTING_EVENT_TYPES })
  .withInput(insightBoardDailyRunScopeSchema)
  .withOutput(insightDailyRunSettingSchema)

  // The caller's own daily run on every board they have one on: the inbox names a failed run.
  .query("getDailyRuns", { invalidatedBy: INSIGHT_DAILY_RUN_SETTING_EVENT_TYPES })
  .withInput(insightProjectScopeSchema)
  .withOutput(insightBoardDailyRunSchema.array())

  .mutation("configureBoardDailyRun")
  .withInput(configureInsightDailyRunInputSchema)
  .withOutput(z.void())

  .mutation("turnOffBoardDailyRun")
  .withInput(turnOffInsightDailyRunInputSchema)
  .withOutput(z.void())

  .mutation("runBoardDailyRunNow")
  .withInput(runInsightDailyRunNowInputSchema)
  .withOutput(insightDailyRunRequestedSchema)
  .build();
