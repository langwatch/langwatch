/** What a row of the online evaluations list asks for by monitor id: replicate, pause, delete. */

import { useState } from "react";

import { engineBadgeOf } from "../model/online-evaluation-results-words.ts";

type MonitorRef = { id: string; name: string };

export function useMonitorRowActions({
  monitorById,
  setEnabled,
  askPrice,
}: {
  monitorById: ReadonlyMap<
    string,
    { id: string; name: string; enabled: boolean } & Parameters<typeof engineBadgeOf>[0]
  >;
  /** Runs the switch at once, or after a yes to the price where it is PII detection. */
  askPrice: (input: { isPii: boolean; run: () => void }) => void;
  setEnabled: (args: { id: string; enabled: boolean }) => void;
}) {
  const [copyMonitor, setCopyMonitor] = useState<MonitorRef | null>(null);
  const [monitorToDelete, setMonitorToDelete] = useState<MonitorRef | null>(null);

  const refOf = (monitorId: string): MonitorRef | null => {
    const monitor = monitorById.get(monitorId);
    return monitor ? { id: monitor.id, name: monitor.name } : null;
  };

  return {
    copyMonitor,
    closeCopy: () => setCopyMonitor(null),
    monitorToDelete,
    closeDelete: () => setMonitorToDelete(null),
    replicate: (monitorId: string) => setCopyMonitor(refOf(monitorId)),
    confirmDelete: (monitorId: string) => setMonitorToDelete(refOf(monitorId)),
    toggle: (monitorId: string) => {
      const monitor = monitorById.get(monitorId);
      if (!monitor) return;
      askPrice({
        isPii: !monitor.enabled && engineBadgeOf(monitor)?.kind === "pii",
        run: () => setEnabled({ id: monitor.id, enabled: !monitor.enabled }),
      });
    },
  };
}
