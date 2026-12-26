/**
 * Asks before a write that would end LangWatch paying for the organization's PII redaction, and
 * answers once the reader did. Spec: modules/data-privacy/specs/pii-model-financing.feature
 */

import type { DataPrivacySnapshot } from "@langwatch/data-privacy-contract";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { DataPrivacyHostApi } from "../model/data-privacy-host.ts";
import {
  changesStoredPii,
  type PiiFinancingPurpose,
  type PiiFinancingQuestion,
  piiFinancingQuestion,
  type PrivacyRuleChange,
  refusedPiiAcceptance,
} from "../model/pii-financing-consent.ts";

/** `not-needed`: nothing to ask. `cancelled`: write nothing. */
type PiiFinancingAnswer = "not-needed" | "accepted" | "cancelled";

export type PiiFinancingConsent = {
  question: PiiFinancingQuestion | null;
  /** Resolves at once when the changes leave PII alone or LangWatch pays for none. */
  ask: (changes: readonly PrivacyRuleChange[]) => Promise<PiiFinancingAnswer>;
  /** Asks for the price on its own, with no change to save. */
  askToAccept: (purpose: "accept" | "restart") => Promise<PiiFinancingAnswer>;
  /** Tells the reader an acceptance could not be charged; false for any other failure. */
  tellRefused: (error: unknown) => boolean;
  confirm: () => void;
  cancel: () => void;
};

/** The price asked for, while LangWatch pays; null when nothing is asked. */
function askedQuestion({
  asking,
  financing,
  host,
}: {
  asking: PiiFinancingPurpose | null;
  financing: DataPrivacySnapshot["piiModelFinancing"];
  host: DataPrivacyHostApi;
}): PiiFinancingQuestion | null {
  if (!asking || financing?.kind !== "financed") return null;
  return piiFinancingQuestion({
    purpose: asking,
    financing,
    currency: host.billingCurrency(),
    credits: host.strictCredits(),
  });
}

export function usePiiFinancingConsent({
  snapshot,
  host,
}: {
  snapshot: DataPrivacySnapshot | undefined;
  host: DataPrivacyHostApi;
}): PiiFinancingConsent {
  const [asking, setAsking] = useState<PiiFinancingPurpose | null>(null);
  const [refused, setRefused] = useState<PiiFinancingQuestion | null>(null);
  const answer = useRef<((given: PiiFinancingAnswer) => void) | null>(null);
  const settle = (given: PiiFinancingAnswer) => {
    answer.current?.(given);
    answer.current = null;
    setAsking(null);
    setRefused(null);
  };

  const financing = snapshot?.piiModelFinancing;
  const financed = financing?.kind === "financed";
  // Another reader's acceptance closes the question, so the write waiting on it is given up.
  const giveUp = useEffectEvent(() => settle("cancelled"));
  useEffect(() => {
    if (asking && !financed) giveUp();
  }, [asking, financed]);

  const question = askedQuestion({ asking, financing, host });

  const open = (purpose: PiiFinancingPurpose): Promise<PiiFinancingAnswer> => {
    if (!financed) return Promise.resolve("not-needed");
    // A second question replaces the first, which then writes nothing.
    answer.current?.("cancelled");
    setRefused(null);
    setAsking(purpose);
    return new Promise((resolve) => {
      answer.current = resolve;
    });
  };

  return {
    question: question ?? refused,
    ask: (changes) =>
      changesStoredPii({ rules: snapshot?.rules ?? [], changes })
        ? open("change")
        : Promise.resolve("not-needed"),
    askToAccept: open,
    tellRefused: (error) => {
      const refusal = refusedPiiAcceptance(error);
      if (refusal) setRefused(refusal);
      return refusal !== null;
    },
    confirm: () => {
      // The question stays, and asks with the price once the plan answers.
      if (question?.kind === "read-price") return void host.refreshBillingCurrency();
      settle(question?.kind === "accept" ? "accepted" : "cancelled");
    },
    cancel: () => settle("cancelled"),
  };
}
