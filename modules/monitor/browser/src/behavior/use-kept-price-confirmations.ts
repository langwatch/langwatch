/**
 * Keeps the yes to the PII price on each evaluation it was given for, once the version it runs is
 * written and every label is moved to it: until then one at a label does not run PII detection.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { useEffect, useState } from "react";

import { useMonitorHost } from "../model/monitor-host.ts";
import { useToggleMonitor } from "./use-toggle-monitor.ts";

export function useKeptPriceConfirmations({
  projectId,
  isSaved,
}: {
  projectId: string;
  /** Whether nothing of the last save is left to write. */
  isSaved: boolean;
}): (monitorIds: readonly string[]) => void {
  const host = useMonitorHost();
  const { confirmPiiPrice } = useToggleMonitor({
    projectId,
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't confirm the price" }),
  });
  const [given, setGiven] = useState<readonly string[]>([]);
  useEffect(() => {
    if (given.length === 0 || !isSaved) return;
    setGiven([]);
    for (const id of given) confirmPiiPrice(id);
  }, [given, isSaved, confirmPiiPrice]);
  return setGiven;
}
