import { useEffect, useRef } from "react";

/**
 * Brings a row's cached runs up to what the list reports, once per change (its run count or its
 * newest run). The row goes back through the slots, at the head of the line when it is open.
 */
export function useRefetchWhenStale({
  active,
  stamp,
  requeue,
}: {
  /** The row's cached runs no longer match the list. */
  active: boolean;
  /** Identifies what the list says now: acts once per distinct stamp. */
  stamp: string;
  requeue: () => unknown;
}) {
  const handled = useRef<string | undefined>(undefined);
  const latest = useRef(requeue);
  latest.current = requeue;
  useEffect(() => {
    if (!active || handled.current === stamp) return;
    handled.current = stamp;
    void latest.current();
  }, [active, stamp]);
}
