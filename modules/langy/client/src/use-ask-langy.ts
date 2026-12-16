import { useOptionalUiHostServices } from "@langwatch/browser-host/capabilities";
import { useLentHooks, useLentOperations } from "@langwatch/browser-host/lent";
import type { LangyAskRequest } from "@langwatch/langy-contract";

import {
  type LangyAsk,
  type LangyAskGate,
  LangyAskGateToken,
  LangyAskToken,
} from "./langy-ask-token.ts";

/** Opens Langy on a question or draft with its context; `canAsk` false hides the control. */
export type AskLangy = {
  canAsk: boolean;
  ask: (request: LangyAskRequest) => void;
};

/** Where Langy is not installed, nobody is offered to ask it. */
const NO_LANGY_GATE: LangyAskGate = { useCanAsk: () => false };

/**
 * Open Langy from another module's screen with a prefilled question and attached context.
 * Spec: modules/langy/specs/langy-ask-launch.feature
 */
export function useAskLangy(): AskLangy {
  const services = useOptionalUiHostServices();
  const lent: (() => Promise<LangyAsk>) | undefined = useLentOperations(LangyAskToken);
  const gate = useLentHooks(LangyAskGateToken) ?? NO_LANGY_GATE;
  const allowed = gate.useCanAsk();

  const ask = (request: LangyAskRequest) => {
    if (!lent) return;
    // A failed load reports itself; the control stays, so asking again retries the load.
    lent()
      .then((langy) => langy.ask(request))
      .catch((error: unknown) =>
        services?.feedback.failed({ error, fallbackTitle: "Couldn't open Langy" }),
      );
  };

  return { canAsk: allowed && lent !== void 0, ask };
}
