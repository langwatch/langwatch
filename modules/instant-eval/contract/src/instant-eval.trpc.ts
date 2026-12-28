/**
 * Every `instantEval.*` procedure: an Instant Eval as the Explorer drives it,
 * priced, started, stopped and read back (round 36 D4: the namespace moved with its owner),
 * and the search bar's sentence classified before trace routes it (T2 D3).
 * @see specs/traces-v2/instant-eval-search.feature
 */
import { INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE } from "@langwatch/instant-eval-judge-contract";
import { defineTrpcContract } from "@langwatch/module";
import { z } from "zod";

import { INSTANT_EVAL_EVENT_TYPES } from "./instant-eval-event.constants.ts";
import {
  explorerInstantEvalProgressSchema,
  explorerInstantEvalProjectSchema,
  explorerInstantEvalRunIdSchema,
  explorerInstantEvalRunSchema,
  explorerSearchClassificationInputSchema,
  explorerSearchClassificationSchema,
} from "./instant-eval-explorer.schemas.ts";
import {
  instantEvalEstimateSchema,
  instantEvalFreeAllowanceSchema,
  instantEvalOptInAccessSchema,
} from "./instant-eval.schemas.ts";

export const instantEvalTrpc = defineTrpcContract("instantEval")
  .mutation("estimate")
  .withInput(explorerInstantEvalRunSchema)
  .withOutput(instantEvalEstimateSchema)

  .mutation("start")
  .withInput(explorerInstantEvalRunSchema)
  .withOutput(explorerInstantEvalProgressSchema)

  .mutation("cancel")
  .withInput(explorerInstantEvalRunIdSchema)
  .withOutput(explorerInstantEvalProgressSchema)

  .query("get", {
    invalidatedBy: [
      INSTANT_EVAL_EVENT_TYPES.PAGE_JUDGED,
      INSTANT_EVAL_EVENT_TYPES.FINISHED,
      INSTANT_EVAL_EVENT_TYPES.LATE_PAGE_BILLED,
      INSTANT_EVAL_EVENT_TYPES.SPEND_BESIDE_BILLED,
    ],
  })
  .withInput(explorerInstantEvalRunIdSchema)
  .withOutput(explorerInstantEvalProgressSchema)

  .query("access")
  .withInput(explorerInstantEvalProjectSchema)
  .withOutput(instantEvalOptInAccessSchema)

  // A priced judge call is what spends the allowance. Taking and releasing a hold is no event,
  // so the figure still waits for the next hint or a tab shown again for those.
  .query("freeAllowance", {
    invalidatedBy: [{ event: INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE, scope: "organizationId" }],
  })
  .withInput(z.object({ organizationId: z.string() }))
  .withOutput(instantEvalFreeAllowanceSchema)

  .mutation("enable")
  .withInput(explorerInstantEvalProjectSchema)
  .withOutput(instantEvalOptInAccessSchema)

  // The switch thrown back from Settings > Model providers.
  .mutation("disable")
  .withInput(explorerInstantEvalProjectSchema)
  .withOutput(instantEvalOptInAccessSchema)

  .mutation("classifySearch")
  .withInput(explorerSearchClassificationInputSchema)
  .withOutput(explorerSearchClassificationSchema)
  .build();
