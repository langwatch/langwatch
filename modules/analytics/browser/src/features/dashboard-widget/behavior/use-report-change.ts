/**
 * Tells a parent a value a widget frame worked out: at mount, and again only when the value
 * changes. A new callback with the same value reports nothing: a parent that makes one on each
 * render and stores what it hears would otherwise render without end.
 */

import { useEffect, useEffectEvent } from "react";

export function useReportChange<T>({
  value,
  onChange,
  atUnmount,
}: {
  value: T;
  /** The latest one is called; a first one that arrives after mount hears the value then. */
  onChange: ((value: T) => void) | undefined;
  /** What to say once the caller leaves, so a parent stops counting it; absent, nothing. */
  atUnmount?: T;
}): void {
  const isHeard = onChange !== undefined;
  const report = useEffectEvent((reported: T) => onChange?.(reported));

  useEffect(() => {
    if (isHeard) report(value);
  }, [isHeard, value]);

  useEffect(
    () => () => {
      if (atUnmount !== undefined) report(atUnmount);
    },
    [atUnmount],
  );
}
