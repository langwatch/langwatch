/** In a list row: PII detection that its price or its monthly maximum keeps from checking. */
import { Text } from "@langwatch/design-system/primitives";

import type { PiiStatus } from "../../model/online-evaluation-results-words.ts";
import { ConfirmPiiPrice } from "./confirm-pii-price.tsx";

export function PiiRowStatus({
  row,
  canManage,
  onConfirmPrice,
}: {
  row: { id: string; name: string; piiStatus?: PiiStatus };
  canManage: boolean;
  onConfirmPrice: () => void;
}) {
  if (row.piiStatus === "maximum_reached") {
    return (
      <Text textStyle="xs" color="orange.fg" data-testid={`pii-maximum-reached-${row.id}`}>
        Monthly maximum reached
      </Text>
    );
  }
  if (!canManage || row.piiStatus !== "price_unconfirmed") return null;
  return <ConfirmPiiPrice name={row.name} onConfirm={onConfirmPrice} />;
}
