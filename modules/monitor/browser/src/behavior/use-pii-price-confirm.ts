/** Asks for a yes to the price before PII detection is switched on; anything else goes ahead. */

import { useState } from "react";

export function usePiiPriceConfirm() {
  const [pending, setPending] = useState<{ run: () => void } | null>(null);
  return {
    isAsking: pending !== null,
    ask: ({ isPii, run }: { isPii: boolean; run: () => void }) => {
      if (isPii) setPending({ run });
      else run();
    },
    confirm: () => {
      setPending(null);
      pending?.run();
    },
    close: () => setPending(null),
  };
}
