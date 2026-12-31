/**
 * The currency PII detection's price is quoted in: the subscription's, else the reader's, as the
 * plans page detects it.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import {
  needsBilledCurrency,
  needsDetectedCurrency,
  usageCurrencyOf,
  type UsageCurrencyReading,
} from "@langwatch/enterprise-billing-contract";

import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

/** A billed currency practically never changes, and each read may ask Stripe. */
const BILLED_CURRENCY_STALE_MS = 60 * 60 * 1000;

export function usePiiPriceCurrency(): {
  currency: UsageCurrencyReading;
  /** What the organization pays in; "unknown" where only the reader's currency is detected. */
  organizationCurrency: UsageCurrencyReading;
  readAgain: () => void;
} {
  const host = useMonitorHost();
  const { organizationId } = host.scope();
  const mayReadPlan = !!organizationId && host.hasPermission("organization:view");
  const plan = monitorApi.plan.getActivePlan.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: mayReadPlan },
  );
  const asksBilled = needsBilledCurrency({ mayReadPlan, plan });
  const billed = monitorApi.currency.billedCurrency.useQuery(
    { organizationId: organizationId ?? "" },
    { enabled: asksBilled, staleTime: BILLED_CURRENCY_STALE_MS },
  );
  const reads = { mayReadPlan, plan, billed };
  const asksDetected = needsDetectedCurrency(reads);
  const detected = monitorApi.currency.detectCurrency.useQuery({}, { enabled: asksDetected });
  const subscription = asksBilled ? billed : plan;
  const currency = usageCurrencyOf({ ...reads, detected });
  return {
    currency,
    organizationCurrency: asksDetected ? "unknown" : currency,
    readAgain: () => void (asksDetected ? detected : subscription).refetch(),
  };
}
