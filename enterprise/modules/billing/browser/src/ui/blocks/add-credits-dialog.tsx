/**
 * Add credits: a preset or a custom amount, priced in the page's currency, then checkout.
 * A custom amount outside the limits is said inline; the button stays enabled (ADR-018).
 * Spec: enterprise/modules/billing/specs/credits-screens.feature
 */

import { Banner } from "@langwatch/design-system/banner";
import { Card } from "@langwatch/design-system/card";
import { Dialog } from "@langwatch/design-system/dialog";
import { Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { CREDIT_PRESET_USD, type Currency } from "@langwatch/enterprise-billing-contract";
import { Clock } from "lucide-react";
import { useState } from "react";

import {
  CREDITS_EXPIRY_NOTE,
  CREDITS_STRICT_AFTER_PAYMENT,
  customAmountError,
  euroRateNote,
  creditLimitsNote,
  formatCreditCharge,
  formatCreditUsd,
  parseCustomAmount,
} from "../../model/credits-box.ts";

const CUSTOM = "custom";
const DEFAULT_PRESET = 25;

export function AddCreditsDialog({
  open,
  onClose,
  currency,
  strictAfterPayment,
  onContinue,
  isLoading,
}: {
  open: boolean;
  onClose: () => void;
  currency: Currency;
  /** Opened from the Turn on Strict dialog: Strict turns on once the payment lands. */
  strictAfterPayment: boolean;
  onContinue: (amountUsd: number) => void;
  isLoading: boolean;
}) {
  const [choice, setChoice] = useState<string>(String(DEFAULT_PRESET));
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const isCustom = choice === CUSTOM;
  const amountUsd = isCustom ? parseCustomAmount(typed) : Number(choice);
  const error = isCustom ? customAmountError(amountUsd) : null;
  const rateNote = euroRateNote(currency);

  const submit = () => {
    setTried(true);
    if (error !== null || amountUsd === null) return;
    onContinue(amountUsd);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add credits"
      busy={isLoading}
      data-testid="add-credits-dialog"
      primaryAction={{
        label: "Continue to checkout",
        onClick: submit,
        loading: isLoading,
      }}
    >
      <VStack align="stretch" gap={4}>
        {strictAfterPayment && (
          <Banner status="info" data-testid="credits-strict-after-payment">
            {CREDITS_STRICT_AFTER_PAYMENT}
          </Banner>
        )}
        <VStack align="stretch" gap={2}>
          <Text textStyle="label">Amount</Text>
          <SegmentedControl
            size="sm"
            value={choice}
            onValueChange={({ value }) => {
              if (value) setChoice(value);
            }}
            items={[
              ...CREDIT_PRESET_USD.map((usd) => ({
                value: String(usd),
                label: formatCreditCharge({ amountUsd: usd, currency }).replace(/\.00$/, ""),
              })),
              { value: CUSTOM, label: "Custom" },
            ]}
            data-testid="add-credits-amounts"
          />
        </VStack>
        {isCustom && (
          <Field.Root invalid={tried && error !== null}>
            <Field.Label>Amount in US dollars</Field.Label>
            <Input
              inputMode="decimal"
              placeholder="10"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              data-testid="add-credits-custom"
            />
            {tried && error !== null ? (
              <Field.ErrorText data-testid="add-credits-error">{error}</Field.ErrorText>
            ) : (
              <Field.HelperText>{creditLimitsNote()}.</Field.HelperText>
            )}
          </Field.Root>
        )}
        {amountUsd !== null && error === null && (
          <Card variant="nested" padding="sm" data-testid="add-credits-total">
            <VStack align="stretch" gap={1}>
              <HStack justify="space-between">
                <Text textStyle="label">Total</Text>
                <Text textStyle="bodySm" fontWeight={600} fontVariantNumeric="tabular-nums">
                  {formatCreditCharge({ amountUsd, currency })}{" "}
                  <Text as="span" color="fg.muted" fontWeight="normal">
                    excl. VAT
                  </Text>
                </Text>
              </HStack>
              <Text textStyle="bodySm" color="fg.muted">
                Adds {formatCreditUsd(amountUsd)} to your balance. Charged once, VAT added at
                checkout, receipt by email.
              </Text>
            </VStack>
          </Card>
        )}
        {rateNote && (
          <Text textStyle="bodySm" color="fg.muted" data-testid="add-credits-rate">
            {rateNote}.
          </Text>
        )}
        <HStack gap={2} color="fg.muted">
          <Clock size={14} aria-hidden />
          <Text textStyle="bodySm">{CREDITS_EXPIRY_NOTE}</Text>
        </HStack>
      </VStack>
    </Dialog>
  );
}
