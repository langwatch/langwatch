/**
 * Every `gatewayUsage.*` procedure, declared once. Organization-scoped like
 * the keys themselves: usage spans every project, because traces land in a
 * key's own destination rather than in the viewer's selected project.
 */

import { defineTrpcContract } from "@langwatch/module";
import { z } from "zod";

import {
  gatewayLangWatchModelsUsageSchema,
  gatewayUsageSummarySchema,
  gatewayVirtualKeyUsageSummarySchema,
} from "./gateway.responses.ts";
import {
  LANGWATCH_MODELS_USAGE_MAX_DAYS,
  readLangWatchModelsUsageWindow,
} from "./langwatch-models-usage-window.ts";

const usageSummaryInputSchema = z.object({
  organizationId: z.string(),
  fromDate: z.string().datetime(),
  toDate: z.string().datetime(),
});

const usageSummaryForVirtualKeyInputSchema = z.object({
  organizationId: z.string(),
  virtualKeyId: z.string(),
  fromDate: z.string().datetime(),
  toDate: z.string().datetime(),
  /** Narrows the recent-activity list, and nothing else, to one model. */
  model: z.string().min(1).max(256).optional(),
});

/** Whole UTC days, both ends inclusive, in order and at most as long as the ledger keeps. */
const langwatchModelsUsageInputSchema = z
  .object({
    organizationId: z.string(),
    fromDay: z.string(),
    toDay: z.string(),
  })
  .refine(
    (input) => {
      const window = readLangWatchModelsUsageWindow(input);
      return window.isValid && window.dayCount <= LANGWATCH_MODELS_USAGE_MAX_DAYS;
    },
    {
      message: `fromDay and toDay must be UTC days (YYYY-MM-DD), in order, at most ${LANGWATCH_MODELS_USAGE_MAX_DAYS} days apart`,
      path: ["fromDay"],
    },
  );

export const gatewayUsageTrpc = defineTrpcContract("gatewayUsage")
  .query("summary")
  .withInput(usageSummaryInputSchema)
  .withOutput(gatewayUsageSummarySchema)

  .query("summaryForVirtualKey")
  .withInput(usageSummaryForVirtualKeyInputSchema)
  .withOutput(gatewayVirtualKeyUsageSummarySchema)

  .query("langwatchModels")
  .withInput(langwatchModelsUsageInputSchema)
  .withOutput(gatewayLangWatchModelsUsageSchema)
  .build();
