/**
 * PII checks stopped at the monthly maximum: how much of it was used, in the currency the
 * organization pays in, and until when nothing is checked.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Text } from "@langwatch/design-system/primitives";

import { usePiiPriceCurrency } from "../../behavior/use-pii-price-currency.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { piiPausedTextOf } from "../../model/pii-price-words.ts";

export function PiiPausedText({
  testId,
  ...paused
}: Omit<Parameters<typeof piiPausedTextOf>[0], "timeZone" | "currency"> & { testId: string }) {
  const host = useMonitorHost();
  const { organizationCurrency: currency } = usePiiPriceCurrency();
  return (
    <Text textStyle="sm" color="fg.muted" data-testid={testId}>
      {piiPausedTextOf({ ...paused, currency, timeZone: host.timeZone() })}
    </Text>
  );
}
