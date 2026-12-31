/**
 * Every `monitors.*` procedure, declared once. The names are the browser's
 * cache keys, so they are the wire names the surface has always called.
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  monitorDescribeQueryInputSchema,
  monitorQueryDescriptionSchema,
  monitorQueryRewriteSchema,
  monitorRewriteQueryInputSchema,
} from "./monitor-query.ts";
import {
  monitorApplyTemplatesInputSchema,
  monitorAppliedTemplatesSchema,
  monitorEvaluatorSuggestionsSchema,
  monitorTemplateSpanNamesSchema,
} from "./monitor-template.ts";
import {
  monitorApiCopyInputSchema,
  monitorApiCreateInputSchema,
  monitorApiMonitorInputSchema,
  monitorApiNameAvailabilityInputSchema,
  monitorApiPatchInputSchema,
  monitorApiProjectInputSchema,
  monitorApiToggleInputSchema,
  monitorApiUpdateInputSchema,
  monitorNameAvailabilitySchema,
  monitorPiiCheckTermsSchema,
  monitorWriteAcknowledgedSchema,
} from "./monitor-trpc.schemas.ts";
import { monitorSchema, monitorWithEvaluatorSchema } from "./monitor.ts";

export const monitorTrpc = defineTrpcContract("monitors")
  .query("getAllForProject")
  .withInput(monitorApiProjectInputSchema)
  .withOutput(monitorWithEvaluatorSchema.array())

  .query("getById")
  .withInput(monitorApiMonitorInputSchema)
  .withOutput(monitorWithEvaluatorSchema)

  // A mutation since the wizard first called it, and the browser's cache key
  // is the kind as much as the name: making it a query moves the call.
  .mutation("isNameAvailable")
  .withInput(monitorApiNameAvailabilityInputSchema)
  .withOutput(monitorNameAvailabilitySchema)

  .mutation("create")
  .withInput(monitorApiCreateInputSchema)
  .withOutput(monitorSchema)

  .mutation("update")
  .withInput(monitorApiUpdateInputSchema)
  .withOutput(monitorSchema)

  /** Writes the query fields it names and keeps the rest; refuses a monitor written since. */
  .mutation("patch")
  .withInput(monitorApiPatchInputSchema)
  .withOutput(monitorSchema)

  .mutation("toggle")
  .withInput(monitorApiToggleInputSchema)
  .withOutput(monitorWriteAcknowledgedSchema)

  .mutation("delete")
  .withInput(monitorApiMonitorInputSchema)
  .withOutput(monitorWriteAcknowledgedSchema)

  /**
   * Replicates a monitor — and, when it is backed by one, its evaluator and
   * that evaluator's workflow — into another project the caller administers.
   * @see specs/monitors/replicate-monitor-to-project.feature
   */
  .mutation("copy")
  .withInput(monitorApiCopyInputSchema)
  .withOutput(monitorSchema)

  /** Parses a draft query on each edit: no ClickHouse, no write (ADR-235). */
  .query("describeQuery")
  .withInput(monitorDescribeQueryInputSchema)
  .withOutput(monitorQueryDescriptionSchema)

  /** Langy's change to a draft query, on the project's own model; checked, never saved. */
  .mutation("rewriteQuery")
  .withInput(monitorRewriteQueryInputSchema)
  .withOutput(monitorQueryRewriteSchema)

  /** Turns evaluator templates on: an evaluator and an online evaluation each (ADR-265). */
  .mutation("applyTemplates")
  .withInput(monitorApplyTemplatesInputSchema)
  .withOutput(monitorAppliedTemplatesSchema)

  /** The tool span names the project sent lately, most sent first, for a template's span. */
  .query("templateSpanNames")
  .withInput(monitorApiProjectInputSchema)
  .withOutput(monitorTemplateSpanNamesSchema)

  /** What to build an evaluator for, written by a model from the project's latest traces. */
  .query("evaluatorSuggestions")
  .withInput(monitorApiProjectInputSchema)
  .withOutput(monitorEvaluatorSuggestionsSchema)

  .query("getPiiCheckTerms")
  .withInput(monitorApiProjectInputSchema)
  .withOutput(monitorPiiCheckTermsSchema)

  /** An organization admin's yes to the price of PII checks, for the whole organization. */
  .mutation("acceptPiiChecksPrice")
  .withInput(monitorApiProjectInputSchema)
  .withOutput(monitorWriteAcknowledgedSchema)
  .build();
