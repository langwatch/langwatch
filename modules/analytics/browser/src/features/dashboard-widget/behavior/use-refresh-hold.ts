/**
 * The inputs a widget runs with: the live ones, or, while it is paused after memory refusals, the
 * ones it last ran with, so nothing tells it of a later refresh
 * (`model/dashboard-widget/widget-refresh-pause.ts`).
 */

import { useState } from "react";

export function useRefreshHold<T>({ live }: { live: T }) {
  const [held, setHeld] = useState<T | null>(null);

  /** Holds the live inputs when the widget pauses and lets go when it resumes. */
  const sync = ({ paused }: { paused: boolean }) => {
    if (paused && held === null) setHeld(live);
    if (!paused && held !== null) setHeld(null);
  };

  return { followed: held ?? live, sync };
}
