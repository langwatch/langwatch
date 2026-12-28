import { useEffect, useRef } from "react";

import type { RunStatus } from "../../model/experiments/experiment-list-run-status.ts";

/**
 * When the clock turns a Running row into Stopped (five minutes without a touch), asks for its
 * runs once through the slots: a run touched since stays Running, and the answer decides the rest.
 * Nothing is asked while it stays Running, finishes, or already read Stopped.
 */
export function useRefreshWhenStopped({
  status,
  requeue,
}: {
  status: RunStatus;
  requeue: () => unknown;
}) {
  const before = useRef(status);
  const latest = useRef(requeue);
  latest.current = requeue;
  useEffect(() => {
    const was = before.current;
    before.current = status;
    if (was === "running" && status === "stopped") void latest.current();
  }, [status]);
}
