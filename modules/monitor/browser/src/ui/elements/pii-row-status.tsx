/** In a list row: PII detection that its price, plan or monthly maximum keeps from the model. */
import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import { Text } from "@langwatch/design-system/primitives";

import type { PiiStatus } from "../../model/online-evaluation-results-words.ts";
import { ConfirmPiiPrice, type PiiPriceAsk } from "./confirm-pii-price.tsx";

const ASKS: Readonly<Partial<Record<NonNullable<PiiStatus>, PiiPriceAsk>>> = {
  price_unconfirmed: "price",
  plan_required: "plan",
  contact_required: "contact",
};

export function PiiRowStatus({
  row,
  canManage,
  onConfirmPrice,
}: {
  row: { id: string; name: string; piiStatus?: PiiStatus };
  canManage: boolean;
  onConfirmPrice: () => void;
}) {
  const { isSaaS } = useUiDeployment();
  if (row.piiStatus === "maximum_reached") {
    return (
      <Text textStyle="xs" color="orange.fg" data-testid={`pii-maximum-reached-${row.id}`}>
        Monthly maximum reached
      </Text>
    );
  }
  const asks = row.piiStatus ? ASKS[row.piiStatus] : undefined;
  if (!canManage || !asks) return null;
  const asked = asks === "plan" && !isSaaS ? "licence" : asks;
  return <ConfirmPiiPrice name={row.name} asks={asked} onConfirm={onConfirmPrice} />;
}
