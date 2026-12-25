/** Asks for a yes to the price before PII detection is switched on; anything else goes ahead. */

import { useState } from "react";

/** What is asked about: a switch on, or the price of one that is on already. */
type PiiPriceQuestion = {
  run: () => void;
  isOn?: boolean | undefined;
  /** A guardrail that is off now, which the dialog says checks nothing. */
  isOffGuardrail?: boolean | undefined;
};

export function usePiiPriceConfirm() {
  const [pending, setPending] = useState<PiiPriceQuestion | null>(null);
  return {
    pending,
    ask: ({ isPii, ...question }: PiiPriceQuestion & { isPii: boolean }) => {
      if (isPii) setPending(question);
      else question.run();
    },
    confirm: () => {
      setPending(null);
      pending?.run();
    },
    close: () => setPending(null),
  };
}

/** The switch of one evaluation, asking for the yes where that starts PII detection or keeps it. */
export function pricedSwitchOf({
  monitor,
  isPii,
  ask,
  setEnabled,
}: {
  monitor: { enabled: boolean; executionMode: string } | undefined;
  isPii: boolean;
  ask: ReturnType<typeof usePiiPriceConfirm>["ask"];
  setEnabled: (change: { id: string; enabled: boolean; confirmsPiiPrice?: true }) => void;
}) {
  return (change: { id: string; enabled: boolean }) => {
    const asks = change.enabled && isPii;
    ask({
      isPii: asks,
      isOn: monitor?.enabled,
      isOffGuardrail: monitor?.enabled === false && monitor.executionMode === "AS_GUARDRAIL",
      run: () => setEnabled({ ...change, ...(asks ? { confirmsPiiPrice: true as const } : {}) }),
    });
  };
}
