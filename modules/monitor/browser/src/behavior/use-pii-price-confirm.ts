/** Asks for a yes to the price before PII detection is switched on; anything else goes ahead. */
import type { PiiPriceAnswer } from "@langwatch/monitor-client";
import { useState } from "react";

/** What is asked about: a switch on, or the price of one that is on already. */
type PiiPriceQuestion = {
  run: (answer: PiiPriceAnswer) => void;
  isOn?: boolean | undefined;
};

export function usePiiPriceConfirm() {
  const [pending, setPending] = useState<PiiPriceQuestion | null>(null);
  return {
    pending,
    ask: ({ isPii, ...question }: PiiPriceQuestion & { isPii: boolean }) => {
      if (isPii) setPending(question);
      else question.run({});
    },
    confirm: (answer: PiiPriceAnswer) => {
      setPending(null);
      pending?.run(answer);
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
  monitor: { enabled: boolean } | undefined;
  isPii: boolean;
  ask: ReturnType<typeof usePiiPriceConfirm>["ask"];
  setEnabled: (change: { id: string; enabled: boolean } & PiiPriceAnswer) => void;
}) {
  return (change: { id: string; enabled: boolean }) => {
    ask({
      isPii: change.enabled && isPii,
      isOn: monitor?.enabled,
      run: (answer) => setEnabled({ ...change, ...answer }),
    });
  };
}
