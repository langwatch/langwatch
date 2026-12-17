/**
 * The free allowance read is hinted when a judge call is priced, under the organization the
 * price was charged to. Spec: modules/instant-eval/specs/instant-eval-billing.feature.
 */
import {
  INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE,
  instantEvalJudgeSpendPricedEventDataSchema,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { instantEvalTrpc } from "../instant-eval.trpc.ts";

const pricedCall = {
  event: INSTANT_EVAL_JUDGE_SPEND_PRICED_EVENT_TYPE,
  scope: "organizationId",
};

describe("given an open page that shows the organization's free allowance", () => {
  /** @scenario "A priced judge call refreshes the free allowance of its organization" */
  it("hints the allowance read under the organization of a priced judge call", () => {
    expect(instantEvalTrpc.members.freeAllowance.invalidatedBy).toContainEqual(pricedCall);
  });

  /** @scenario "A priced judge call refreshes the free allowance of its organization" */
  it("scopes the hint by a field the priced event carries", () => {
    expect(Object.keys(instantEvalJudgeSpendPricedEventDataSchema.shape)).toContain(
      pricedCall.scope,
    );
  });
});
