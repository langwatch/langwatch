/**
 * The verdict one guardrail gives the Go data plane: allow, or a block naming the guardrail's id.
 * Pure, so the evaluation service only decides when a guardrail ran and reads the verdict here.
 */

import {
  type EvaluatorFailureCause,
  evaluatorResultFailureOf,
  hasNoVerdict,
} from "@langwatch/evaluation-contract";
import {
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { GuardrailWireDirection } from "@langwatch/gateway-contract";

type GuardrailDecision = "allow" | "block" | "modify";

export type GuardrailCheckVerdict = {
  decision: GuardrailDecision;
  reason: string | null;
  modified_content: Record<string, unknown> | null;
  policies_triggered: string[];
  /** On a block no guardrail decided: one that fails closed could not judge, so it is a 503. */
  no_verdict?: true | undefined;
  /** Beside no_verdict: every guardrail without one failed in a way that passes by itself. */
  retryable?: true | undefined;
  /** Guardrails that let the call through without a verdict, each with why. */
  failed_open: { id: string; reason: string }[];
};

/** An evaluator that failed for one of these may answer the same call the next time. */
const PASSING_CAUSES: ReadonlySet<EvaluatorFailureCause> = new Set<EvaluatorFailureCause>([
  "evaluator_timeout",
  "evaluator_rate_limited",
  "evaluator_provider_unavailable",
  "evaluator_internal_error",
  "evaluator_busy",
]);

/** The guardrail a verdict is for, as far as its verdict reads it. */
type GuardrailIdentity = {
  id: string;
  name: string;
  failureMode: string;
  usesMonitor: boolean;
};

export const GUARDRAIL_ALLOW: GuardrailCheckVerdict = {
  decision: "allow",
  reason: null,
  modified_content: null,
  policies_triggered: [],
  failed_open: [],
};

/**
 * An evaluator that cannot produce a verdict is not one that passed. FAIL_CLOSED, the default,
 * refuses the call, marked as no verdict. FAIL_OPEN lets the content through and keeps the
 * reason, which only an allow with no verdict carries.
 */
export function guardrailFailureVerdict({
  guardrail,
  reason,
  isRetryable = false,
}: {
  guardrail: Pick<GuardrailIdentity, "id" | "failureMode">;
  reason: string;
  isRetryable?: boolean;
}): GuardrailCheckVerdict {
  if (guardrail.failureMode === "FAIL_OPEN") {
    return { ...GUARDRAIL_ALLOW, reason, failed_open: [{ id: guardrail.id, reason }] };
  }

  return {
    decision: "block",
    no_verdict: true,
    ...(isRetryable && { retryable: true as const }),
    reason,
    modified_content: null,
    failed_open: [],
    // The id, not the name: names are user-editable and not unique, while
    // the data plane and the audit trail treat the id as the policy handle.
    policies_triggered: [guardrail.id],
  };
}

/**
 * PII detection skips only when it is not paid for or the server has no PII model. That never
 * blocks the traffic, whatever the failure mode, and the answer names the guardrail with why its
 * text was not checked.
 */
function piiNotCheckedVerdict({
  guardrail,
  result,
}: {
  guardrail: Pick<GuardrailIdentity, "id">;
  result: Extract<SingleEvaluationResult, { status: "skipped" }>;
}): GuardrailCheckVerdict {
  const reason = result.details ?? "PII detection was skipped";
  return { ...GUARDRAIL_ALLOW, reason, failed_open: [{ id: guardrail.id, reason }] };
}

/**
 * The verdict an evaluator's result gives: a failed run fails by the guardrail's mode. An
 * evaluator's own text can quote what it judged, so it stays only for a request, which the caller
 * wrote. On an answer it is dropped before any reason is written.
 */
export function guardrailVerdictOf({
  guardrail,
  checkType,
  direction,
  result: given,
}: {
  guardrail: GuardrailIdentity;
  checkType: string;
  direction: GuardrailWireDirection;
  result: SingleEvaluationResult;
}): GuardrailCheckVerdict {
  if (given.status === "error") {
    // The provider's message can quote the key it refused, so a block carries only the hint.
    const { cause, kind, hint } = evaluatorResultFailureOf(given);

    return guardrailFailureVerdict({
      guardrail,
      reason: `Guardrail "${guardrail.name}" could not run (${kind}). ${hint}`,
      isRetryable: PASSING_CAUSES.has(cause),
    });
  }

  // PII detection skips with a text of LangWatch's own.
  if (given.status === "skipped" && checkType === PII_DETECTION_EVALUATOR) {
    return piiNotCheckedVerdict({ guardrail, result: given });
  }

  const onRequest = direction === "request";
  const result = onRequest ? given : { ...given, details: undefined };
  if (result.status === "skipped") {
    // One made on a monitor keeps passing what its evaluator skipped.
    if (guardrail.usesMonitor) return GUARDRAIL_ALLOW;
    const why = result.details ? `: ${result.details}` : "";
    return guardrailFailureVerdict({
      guardrail,
      reason: `Guardrail "${guardrail.name}" did not judge the call${why}`,
    });
  }

  if (hasNoVerdict(result)) {
    return guardrailFailureVerdict({
      guardrail,
      reason: `Guardrail "${guardrail.name}" got no pass, fail, score or label from its evaluator`,
    });
  }

  if (result.passed === false) {
    const plain = onRequest
      ? `${guardrail.name} did not pass`
      : `Guardrail "${guardrail.name}" blocked the answer`;
    return {
      decision: "block",
      reason: result.details ?? plain,
      modified_content: null,
      policies_triggered: [guardrail.id],
      failed_open: [],
    };
  }

  return GUARDRAIL_ALLOW;
}
