/**
 * Keeps the yes to the PII price on each check it was given for, once the version it runs is
 * written and every label is moved to it: until then a check at a label does not run PII detection.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { useEffect, useState } from "react";

import { useMonitorHost } from "../model/monitor-host.ts";
import type { useGatewayGuardrails } from "./use-gateway-guardrails.ts";
import { useToggleMonitor } from "./use-toggle-monitor.ts";

/** The checks a save starts PII detection in, by id. */
export type PriceConfirmations = Readonly<{
  monitors: readonly string[];
  guardrails: readonly string[];
}>;

export function useKeptPriceConfirmations({
  projectId,
  gateway,
  isSaved,
}: {
  projectId: string;
  gateway: Pick<ReturnType<typeof useGatewayGuardrails>, "confirmPiiPrice">;
  /** Whether nothing of the last save is left to write. */
  isSaved: boolean;
}): (given: PriceConfirmations | undefined) => void {
  const host = useMonitorHost();
  const { confirmPiiPrice } = useToggleMonitor({
    projectId,
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't confirm the price" }),
  });
  const [given, setGiven] = useState<PriceConfirmations | undefined>(undefined);
  useEffect(() => {
    if (!given || !isSaved) return;
    setGiven(undefined);
    for (const id of given.monitors) confirmPiiPrice(id);
    for (const id of given.guardrails) gateway.confirmPiiPrice(id);
  }, [given, isSaved, confirmPiiPrice, gateway]);
  return setGiven;
}
