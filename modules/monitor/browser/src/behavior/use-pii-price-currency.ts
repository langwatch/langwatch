/**
 * The currency PII detection's price is quoted in: the subscription's, else the reader's, as the
 * plans page detects it.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import {
  needsDetectedCurrency,
  usageCurrencyOf,
  type UsageCurrencyReading,
} from "@langwatch/enterprise-billing-contract";

import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

export function usePiiPriceCurrency(): {
  currency: UsageCurrencyReading;
  readAgain: () => void;
} {
  const host = useMonitorHost();
  const { organizationId } = host.scope();
  const mayReadPlan = !!organizationId && host.hasPermission("organization:view");
  const plan = monitorApi.plan.getActivePlan.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: mayReadPlan },
  );
  const isDetected = needsDetectedCurrency({ mayReadPlan, plan });
  const detected = monitorApi.currency.detectCurrency.useQuery({}, { enabled: isDetected });
  return {
    currency: usageCurrencyOf({ mayReadPlan, plan, detected }),
    readAgain: () => void (isDetected ? detected.refetch() : plan.refetch()),
  };
}
