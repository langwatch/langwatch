/** Where a member gets the plan or licence PII detection needs, or whom to ask for it. */
import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import {
  ASK_ADMIN_TO_ACTIVATE,
  ASK_ADMIN_TO_UPGRADE,
  LICENSE_SETTINGS_HREF,
} from "@langwatch/browser-host/enterprise-lock";

import { PLAN_AND_BILLING_HREF } from "../model/auto-paused-words.ts";
import { useMonitorHost } from "../model/monitor-host.ts";

export type PlanUpgrade = Readonly<{
  label: string;
  /** How a title over it begins: "Upgrade your plan to use PII detection". */
  titled: string;
  href: string;
  /** Said instead of the button to a member who may not change it. */
  askAdmin: string | undefined;
}>;

export function usePlanUpgrade(): PlanUpgrade {
  const host = useMonitorHost();
  const { isSaaS } = useUiDeployment();
  if (isSaaS) {
    return {
      label: "Upgrade plan",
      titled: "Upgrade your plan",
      href: PLAN_AND_BILLING_HREF,
      askAdmin: host.hasPermission("subscription:manage") ? undefined : ASK_ADMIN_TO_UPGRADE,
    };
  }
  return {
    label: "Activate a license",
    titled: "Activate a license",
    href: LICENSE_SETTINGS_HREF,
    askAdmin: host.hasPermission("organization:manage") ? undefined : ASK_ADMIN_TO_ACTIVATE,
  };
}
