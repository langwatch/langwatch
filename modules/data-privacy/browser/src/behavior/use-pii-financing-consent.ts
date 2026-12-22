/**
 * Asks before a write that would end LangWatch paying for the organization's PII redaction, and
 * answers once the reader did. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */

import type { DataPrivacySnapshot } from "@langwatch/data-privacy-contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { DataPrivacyHostApi } from "../model/data-privacy-host.ts";
import {
  changesStoredPii,
  type PiiFinancingQuestion,
  piiFinancingQuestion,
  type PrivacyRuleChange,
} from "../model/pii-financing-consent.ts";

/** `not-needed`: nothing to ask. `cancelled`: write nothing. */
type PiiFinancingAnswer = "not-needed" | "accepted" | "cancelled";

export type PiiFinancingConsent = {
  question: PiiFinancingQuestion | null;
  /** Resolves at once when the changes leave PII alone or LangWatch pays for none. */
  ask: (changes: readonly PrivacyRuleChange[]) => Promise<PiiFinancingAnswer>;
  confirm: () => void;
  cancel: () => void;
};

export function usePiiFinancingConsent({
  snapshot,
  host,
}: {
  snapshot: DataPrivacySnapshot | undefined;
  host: DataPrivacyHostApi;
}): PiiFinancingConsent {
  const [asking, setAsking] = useState(false);
  const answer = useRef<((given: PiiFinancingAnswer) => void) | null>(null);
  const settle = (given: PiiFinancingAnswer) => {
    answer.current?.(given);
    answer.current = null;
    setAsking(false);
  };

  const financing = snapshot?.piiModelFinancing;
  const financed = financing?.kind === "financed";
  // Another reader's acceptance closes the question, so the write waiting on it is given up.
  const giveUp = useEffectEvent(() => settle("cancelled"));
  useEffect(() => {
    if (asking && !financed) giveUp();
  }, [asking, financed]);

  const question =
    asking && financing?.kind === "financed"
      ? piiFinancingQuestion({
          financing,
          currency: host.billingCurrency(),
          credits: host.strictCredits(),
        })
      : null;

  return {
    question,
    ask: (changes) => {
      if (financing?.kind !== "financed") return Promise.resolve("not-needed");
      if (!changesStoredPii({ rules: snapshot?.rules ?? [], changes })) {
        return Promise.resolve("not-needed");
      }
      // A second question replaces the first, which then writes nothing.
      answer.current?.("cancelled");
      setAsking(true);
      return new Promise((resolve) => {
        answer.current = resolve;
      });
    },
    confirm: () => {
      // The question stays, and asks with the price once the plan answers.
      if (question?.kind === "read-price") return void host.refreshBillingCurrency();
      settle(question?.kind === "accept" ? "accepted" : "cancelled");
    },
    cancel: () => settle("cancelled"),
  };
}
