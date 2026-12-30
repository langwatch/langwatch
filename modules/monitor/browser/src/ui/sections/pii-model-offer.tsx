/**
 * PII detection that is on without the PII model: what it does now, and the way to the model.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { Button, HStack, Text } from "@langwatch/design-system/primitives";

import { useMayAcceptPiiPrice } from "../../behavior/use-pii-check-terms.ts";
import { usePiiPriceCurrency } from "../../behavior/use-pii-price-currency.ts";
import { usePlanUpgrade } from "../../behavior/use-plan-upgrade.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { piiCannotRunTextOf, piiDetectionPriceOf } from "../../model/pii-price-words.ts";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { UpgradePlanButton } from "../elements/upgrade-plan-button.tsx";

/** The model needs a plan, a licence or a word with us. */
export function PiiUnavailableOffer({
  testId,
  ...state
}: Parameters<typeof piiCannotRunTextOf>[0] & { testId: string }) {
  const host = useMonitorHost();
  const { askAdmin, ...upgrade } = usePlanUpgrade();
  const { upgrade: isUpgrade, link } = state.unavailable;
  const text = piiCannotRunTextOf(state);
  return (
    <HStack gap={3} wrap="wrap" data-testid={testId}>
      <Text textStyle="sm" color="fg.muted">
        {isUpgrade && askAdmin ? `${text} ${askAdmin}` : text}
      </Text>
      {isUpgrade && !askAdmin && (
        <UpgradePlanButton {...upgrade} size="xs" onNavigate={(to) => host.navigate(to)} />
      )}
      {link && (
        <MonitorLink href={link.href} color="fg.link">
          {link.label}
        </MonitorLink>
      )}
    </HStack>
  );
}

/** The model needs an admin's yes to its price, which the button asks for. */
export function PiiPriceOffer({
  text,
  onConfirm,
  testId,
}: {
  /** What the checks do until then. */
  text: string;
  onConfirm: () => void;
  testId: string;
}) {
  const mayAccept = useMayAcceptPiiPrice();
  const { currency } = usePiiPriceCurrency();
  const isKnown = currency !== "unknown" && currency !== "loading";
  const parts = [
    text,
    isKnown && piiDetectionPriceOf(currency),
    !mayAccept && "Ask an organization admin to switch it on.",
  ];
  return (
    <HStack gap={3} wrap="wrap" data-testid={testId}>
      <Text textStyle="sm" color="fg.muted">
        {parts.filter(Boolean).join(" ")}
      </Text>
      {mayAccept && (
        <Button size="xs" colorPalette="orange" data-testid="pii-confirm-price" onClick={onConfirm}>
          Use the PII model
        </Button>
      )}
    </HStack>
  );
}
