/** PII detection that is on without a yes to its price, or on a plan without it: asks again. */
import { Button } from "@langwatch/design-system/primitives";

/** What is missing: the yes to the price, a plan or licence with it, or a word with us. */
export type PiiPriceAsk = "price" | "plan" | "licence" | "contact";

const WORDS: Readonly<Record<PiiPriceAsk, { label: string; about: string }>> = {
  price: { label: "Confirm price", about: "Confirm the price of" },
  plan: { label: "Upgrade plan", about: "Upgrade plan for" },
  licence: { label: "Activate a license", about: "Activate a license for" },
  contact: { label: "Contact us", about: "Contact us about" },
};

export function ConfirmPiiPrice({
  name,
  asks = "price",
  onConfirm,
}: {
  name: string;
  asks?: PiiPriceAsk;
  onConfirm: () => void;
}) {
  return (
    <Button
      size="2xs"
      variant="outline"
      colorPalette="orange"
      aria-label={`${WORDS[asks].about} ${name}`}
      data-testid="pii-confirm-price"
      onClick={onConfirm}
    >
      {WORDS[asks].label}
    </Button>
  );
}
