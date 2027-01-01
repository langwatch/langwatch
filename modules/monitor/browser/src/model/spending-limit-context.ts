/** The plan a used-up limit is worded by, handed to every badge that may show one. */
import { createContext, useContext } from "react";

import type { AutoPausedPlan } from "./auto-paused-words.ts";
import {
  type LimitedRun,
  type SpendingLimit,
  spendingLimitOf,
} from "./evaluation-spending-limit.ts";
import { useMonitorHost } from "./monitor-host.ts";

const SpendingPlanContext = createContext<AutoPausedPlan>("unread");

/** Without one the plan reads as "unread", so no paying organization is told to upgrade. */
export const SpendingPlanProvider = SpendingPlanContext.Provider;

/** The limit that stopped a run, in the words this member can act on. */
export function useSpendingLimit(run: LimitedRun): SpendingLimit | undefined {
  const host = useMonitorHost();
  const plan = useContext(SpendingPlanContext);
  return spendingLimitOf({
    run,
    plan,
    hasPermission: (permission) => host.hasPermission(permission),
  });
}
