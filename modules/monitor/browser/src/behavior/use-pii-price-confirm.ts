/** Asks for a yes to the price before PII detection is switched on; anything else goes ahead. */
import type { PiiPriceAnswer } from "@langwatch/monitor-client";
import { useState } from "react";

/** What is asked about: a switch on, or the price of one that is on already. */
type PiiPriceQuestion = {
  run: (answer: PiiPriceAnswer) => void;
  isOn?: boolean | undefined;
  /** Whether `run` can write the check switched off, for a member who may not accept the price. */
  offersOff?: boolean | undefined;
  /** Whether it is older than the price, so `run` also works on the simple check, unpaid. */
  isOlder?: boolean | undefined;
};

export function usePiiPriceConfirm() {
  const [pending, setPending] = useState<PiiPriceQuestion | null>(null);
  return {
    pending,
    ask: ({ isPii, ...question }: Omit<PiiPriceQuestion, "isOn"> & { isPii: boolean }) => {
      if (isPii) setPending(question);
      else question.run({});
    },
    /** Offers the price of one that is on already, where nothing is left to write after it. */
    offer: () => setPending({ isOn: true, run: () => {} }),
    confirm: (answer: PiiPriceAnswer) => {
      setPending(null);
      pending?.run(answer);
    },
    close: () => setPending(null),
  };
}

/** The switch of one evaluation, asking for the price where that switches PII detection on. */
export function pricedSwitchOf({
  isPii,
  isOlder,
  ask,
  setEnabled,
}: {
  isPii: boolean;
  isOlder: boolean;
  ask: ReturnType<typeof usePiiPriceConfirm>["ask"];
  setEnabled: (change: { id: string; enabled: boolean }) => void;
}) {
  return (change: { id: string; enabled: boolean }) => {
    ask({ isPii: change.enabled && isPii, isOlder, run: () => setEnabled(change) });
  };
}
