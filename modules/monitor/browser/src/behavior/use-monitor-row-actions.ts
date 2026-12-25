/** What a row of the online evaluations list asks for by monitor id: replicate, pause, delete. */

import { useState } from "react";

import { engineBadgeOf } from "../model/online-evaluation-results-words.ts";
import { pricedSwitchOf } from "./use-pii-price-confirm.ts";

type MonitorRef = { id: string; name: string };

export function useMonitorRowActions({
  monitorById,
  setEnabled,
  askPrice,
}: {
  monitorById: ReadonlyMap<
    string,
    { id: string; name: string; enabled: boolean; executionMode: string } & Parameters<
      typeof engineBadgeOf
    >[0]
  >;
  /** Runs the switch at once, or after a yes to the price where it is PII detection. */
  askPrice: Parameters<typeof pricedSwitchOf>[0]["ask"];
  setEnabled: Parameters<typeof pricedSwitchOf>[0]["setEnabled"];
}) {
  const [copyMonitor, setCopyMonitor] = useState<MonitorRef | null>(null);
  const [monitorToDelete, setMonitorToDelete] = useState<MonitorRef | null>(null);

  const refOf = (monitorId: string): MonitorRef | null => {
    const monitor = monitorById.get(monitorId);
    return monitor ? { id: monitor.id, name: monitor.name } : null;
  };

  const switchTo = (monitorId: string, enabledFrom: (wasOn: boolean) => boolean) => {
    const monitor = monitorById.get(monitorId);
    if (!monitor) return;
    const isPii = engineBadgeOf(monitor)?.kind === "pii";
    pricedSwitchOf({ monitor, isPii, ask: askPrice, setEnabled })({
      id: monitor.id,
      enabled: enabledFrom(monitor.enabled),
    });
  };

  return {
    copyMonitor,
    closeCopy: () => setCopyMonitor(null),
    monitorToDelete,
    closeDelete: () => setMonitorToDelete(null),
    replicate: (monitorId: string) => setCopyMonitor(refOf(monitorId)),
    confirmDelete: (monitorId: string) => setMonitorToDelete(refOf(monitorId)),
    toggle: (monitorId: string) => switchTo(monitorId, (wasOn) => !wasOn),
    /** Leaves one that is on as it is, and saves the yes to its price. */
    confirmPrice: (monitorId: string) => switchTo(monitorId, () => true),
  };
}
