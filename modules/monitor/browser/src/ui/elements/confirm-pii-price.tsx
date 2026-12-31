/** PII detection that is on without a yes to its price, or without the plan: asks again. */
import { Button } from "@langwatch/design-system/primitives";

export function ConfirmPiiPrice({
  name,
  needsPlan = false,
  onConfirm,
}: {
  name: string;
  /** Whether only another plan lets anyone accept the price. */
  needsPlan?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Button
      size="2xs"
      variant="outline"
      colorPalette="orange"
      aria-label={needsPlan ? `Upgrade plan for ${name}` : `Confirm the price of ${name}`}
      data-testid="pii-confirm-price"
      onClick={onConfirm}
    >
      {needsPlan ? "Upgrade plan" : "Confirm price"}
    </Button>
  );
}
