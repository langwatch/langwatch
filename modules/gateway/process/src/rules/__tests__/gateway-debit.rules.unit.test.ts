/**
 * Which online evaluation's day one spend outcome is charged to.
 * @see modules/gateway/specs/online-evaluation-budget-check.feature
 */
import {
  type OnlineEvaluationSpendReference,
  onlineEvaluationBudgetId,
} from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

import { confirmSpendCommandDataSchema } from "../../eventing/gateway-spend-commands.process.ts";
import { attributionOfOutcome, debitOfOutcome, isDebitedOutcome } from "../gateway-debit.rules.ts";
import { pricedSpendCommandData } from "../gateway-spend-command.rules.ts";

const EVALUATION = { id: "eval-1", name: "Tone of voice" };

type OutcomeInput = {
  onlineEvaluation?: OnlineEvaluationSpendReference;
  virtualKeyId?: string;
  metadata?: string;
  requestType?: string;
};

function outcomeOf({
  onlineEvaluation,
  virtualKeyId = "",
  metadata,
  requestType = "instant_eval",
}: OutcomeInput) {
  const command = confirmSpendCommandDataSchema.parse({
    ...pricedSpendCommandData({
      requestId: "req-1",
      occurredAt: 1_700_000_000_000,
      projectId: "project-1",
      organizationId: "org-1",
      teamId: "team-1",
      model: "judge-model",
      inputTokens: 12,
      rateVersion: "v7",
      requestType,
      costNanoUsd: 42,
      ...(onlineEvaluation ? { onlineEvaluation } : {}),
    }),
    virtual_key_id: virtualKeyId,
    ...(metadata === undefined ? {} : { metadata }),
  });
  return { status: "confirmed", data: command } as const;
}

function debitOf(input: OutcomeInput) {
  const outcome = outcomeOf(input);
  return debitOfOutcome({
    attribution: attributionOfOutcome(outcome),
    projectId: "project-1",
    outcome,
  });
}

describe("the online evaluation a debit is charged to", () => {
  it("is the one the judge call was made for", () => {
    expect(debitOf({ onlineEvaluation: EVALUATION }).online_evaluation_id).toBe("eval-1");
    expect(debitOf({}).online_evaluation_id).toBe("");
  });

  /** @scenario A backfill's calls are charged to the budgets but not to the evaluation's day */
  it("is none for a backfill's call, which still names its organization", () => {
    const debit = debitOf({ onlineEvaluation: { ...EVALUATION, backfillId: "backfill-1" } });

    expect(debit).toMatchObject({ online_evaluation_id: "", organization_id: "org-1" });
  });

  /** @scenario A virtual key's request cannot charge an evaluation's day */
  it("is none for a virtual key's request, whatever its metadata says", () => {
    const metadata = JSON.stringify({ online_evaluation_id: "eval-1" });

    expect(debitOf({ virtualKeyId: "vk-1", metadata }).online_evaluation_id).toBe("");
  });

  it("never shares a ledger id with a real budget", () => {
    expect(onlineEvaluationBudgetId("eval-1")).toBe("online_evaluation:eval-1");
  });
});

describe("a PII redaction call", () => {
  /** @scenario A PII evaluator's calls are charged, and redacting a trace still charges no budget */
  it("is charged only when an online evaluation made it", () => {
    const requestType = "pii_redaction";
    const metadata = JSON.stringify({ online_evaluation_id: "eval-1" });

    expect(isDebitedOutcome(outcomeOf({ requestType, onlineEvaluation: EVALUATION }))).toBe(true);
    expect(isDebitedOutcome(outcomeOf({ requestType }))).toBe(false);
    expect(isDebitedOutcome(outcomeOf({ requestType, virtualKeyId: "vk-1", metadata }))).toBe(
      false,
    );
  });
});
