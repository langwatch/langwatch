/** PII detection that is on without a yes to its price: opens the price again. */
import { Button } from "@langwatch/design-system/primitives";

export function ConfirmPiiPrice({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  return (
    <Button
      size="2xs"
      variant="outline"
      colorPalette="orange"
      aria-label={`Confirm the price of ${name}`}
      data-testid="pii-confirm-price"
      onClick={onConfirm}
    >
      Confirm price
    </Button>
  );
}
