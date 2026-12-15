/**
 * Add credits: a preset or a custom amount in the page's currency, then checkout; offered, an
 * unticked Auto top-up box turns it on with the purchase (ADR-253). Values out of range are said
 * inline; the button stays enabled (ADR-018). Spec: billing/specs/credits-screens.feature
 */

import { Banner } from "@langwatch/design-system/banner";
import { Card } from "@langwatch/design-system/card";
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Dialog } from "@langwatch/design-system/dialog";
import { InputGroup } from "@langwatch/design-system/input-group";
import { Field, HStack, Input, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import {
  AUTO_TOP_UP_THRESHOLD_MIN_USD,
  type AutoTopUpRequest,
  CREDIT_PRESET_USD,
  type Currency,
} from "@langwatch/enterprise-billing-contract";
import { Clock } from "lucide-react";
import { useState } from "react";

import {
  AUTO_TOP_UP_LABEL,
  type AutoTopUpDraft,
  autoTopUpDraftOf,
  creditsChargeNote,
} from "../../model/credits-auto-top-up.ts";
import {
  CREDITS_EXPIRY_NOTE,
  CREDITS_STRICT_AFTER_PAYMENT,
  customAmountError,
  euroRateNote,
  creditLimitsNote,
  formatCreditCharge,
  parseCustomAmount,
} from "../../model/credits-box.ts";

const CUSTOM = "custom";
const DEFAULT_PRESET = 25;
const PREFILLED_THRESHOLD = String(AUTO_TOP_UP_THRESHOLD_MIN_USD);

function DollarField({
  label,
  value,
  onChange,
  error,
  testId,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Shown once the buyer has tried to continue. */
  error: string | null;
  testId: string;
}) {
  return (
    <Field.Root invalid={error !== null}>
      <Field.Label>{label}</Field.Label>
      <InputGroup startElement="$">
        <Input
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          data-testid={testId}
        />
      </InputGroup>
      {error !== null && <Field.ErrorText data-testid={`${testId}-error`}>{error}</Field.ErrorText>}
    </Field.Root>
  );
}

/** The box, and once ticked its terms, threshold and monthly limit. */
function AutoTopUpFields({
  ticked,
  onTickedChange,
  draft,
  threshold,
  onThresholdChange,
  onLimitChange,
  tried,
}: {
  ticked: boolean;
  onTickedChange: (ticked: boolean) => void;
  draft: AutoTopUpDraft;
  threshold: string;
  onThresholdChange: (value: string) => void;
  onLimitChange: (value: string) => void;
  tried: boolean;
}) {
  return (
    <VStack align="stretch" gap={3} data-testid="add-credits-auto-top-up">
      <Checkbox
        checked={ticked}
        onCheckedChange={({ checked }) => onTickedChange(checked === true)}
      >
        {AUTO_TOP_UP_LABEL}
      </Checkbox>
      {ticked && draft.terms && (
        <Text textStyle="bodySm" color="fg.muted" data-testid="add-credits-auto-top-up-terms">
          {draft.terms}
        </Text>
      )}
      {ticked && (
        <HStack align="start" gap={3}>
          <DollarField
            label="When the balance falls below"
            value={threshold}
            onChange={onThresholdChange}
            error={tried ? draft.errors.threshold : null}
            testId="add-credits-auto-top-up-threshold"
          />
          <DollarField
            label="Monthly limit"
            value={draft.monthlyLimit}
            onChange={onLimitChange}
            error={tried ? draft.errors.monthlyLimit : null}
            testId="add-credits-auto-top-up-limit"
          />
        </HStack>
      )}
    </VStack>
  );
}

function CreditsTotal({
  amountUsd,
  currency,
  autoTopUp,
}: {
  amountUsd: number;
  currency: Currency;
  autoTopUp: boolean;
}) {
  return (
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
          {creditsChargeNote({ amountUsd, autoTopUp })}
        </Text>
      </VStack>
    </Card>
  );
}

export function AddCreditsDialog({
  open,
  onClose,
  currency,
  strictAfterPayment,
  autoTopUpOffered,
  onContinue,
  isLoading,
}: {
  open: boolean;
  onClose: () => void;
  currency: Currency;
  /** Opened from the Turn on Strict dialog: Strict turns on once the payment lands. */
  strictAfterPayment: boolean;
  /** release_credits_auto_topup is on: the Auto top-up box is offered, unticked. */
  autoTopUpOffered: boolean;
  onContinue: (purchase: { amountUsd: number; autoTopUp?: AutoTopUpRequest }) => void;
  isLoading: boolean;
}) {
  const [choice, setChoice] = useState<string>(String(DEFAULT_PRESET));
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const [ticked, setTicked] = useState(false);
  const [threshold, setThreshold] = useState(PREFILLED_THRESHOLD);
  const [typedLimit, setTypedLimit] = useState<string | null>(null);
  const isCustom = choice === CUSTOM;
  const amountUsd = isCustom ? parseCustomAmount(typed) : Number(choice);
  const error = isCustom ? customAmountError(amountUsd) : null;
  const rateNote = euroRateNote(currency);
  const validAmount = error === null ? amountUsd : null;
  const autoTopUpOn = autoTopUpOffered && ticked;
  const draft = autoTopUpDraftOf({ amountUsd: validAmount, currency, threshold, typedLimit });
  const terms = autoTopUpOn ? draft.terms : null;

  /** Closing forgets the box, so it opens unticked again. */
  const close = () => {
    setTicked(false);
    setThreshold(PREFILLED_THRESHOLD);
    setTypedLimit(null);
    setTried(false);
    onClose();
  };

  const submit = () => {
    setTried(true);
    if (validAmount === null) return;
    if (!autoTopUpOn) return onContinue({ amountUsd: validAmount });
    if (draft.request) onContinue({ amountUsd: validAmount, autoTopUp: draft.request });
  };

  return (
    <Dialog
      open={open}
      onClose={close}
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
        {autoTopUpOffered && (
          <AutoTopUpFields
            ticked={ticked}
            onTickedChange={setTicked}
            draft={draft}
            threshold={threshold}
            onThresholdChange={setThreshold}
            onLimitChange={setTypedLimit}
            tried={tried}
          />
        )}
        {validAmount !== null && (
          <CreditsTotal amountUsd={validAmount} currency={currency} autoTopUp={autoTopUpOn} />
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
        {terms && (
          <Text textStyle="bodySm" data-testid="add-credits-terms-above-pay">
            {terms}
          </Text>
        )}
      </VStack>
    </Dialog>
  );
}
