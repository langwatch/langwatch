import { Card } from "@langwatch/design-system/card";
import {
  Badge,
  Button,
  Collapsible,
  Grid,
  HStack,
  List,
  RadioCard,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { StatusChip } from "@langwatch/design-system/settings-card";
import { SettingsSection } from "@langwatch/design-system/settings-section";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

import {
  ESSENTIAL_FINDS,
  ESSENTIAL_MISSES,
  type OrganizationPiiLevel,
  PII_REDACTION_MODEL_NAME,
  type PiiRedactionModel,
  stoppedUntilOf,
  STRICT_ACCEPTANCE_NOTE,
  STRICT_BILLED_NOTE,
  STRICT_GAPS,
  STRICT_RULE_BASED_BADGE,
  STRICT_RULES_KEPT_NOTE,
  SWITCH_TO_MODEL_LABEL,
} from "../../model/pii-redaction-level-offer.ts";
import {
  type FreeAllowanceView,
  STRICT_FREE_ALLOWANCE_FOOTNOTE,
} from "../../model/pii-strict-free-allowance.ts";
import { PiiRedactionExample } from "../elements/pii-redaction-example.tsx";
import { PiiRedactionModelPrice } from "../elements/pii-redaction-model-price.tsx";
import { StrictFreeAllowanceLine } from "../elements/strict-free-allowance-line.tsx";

const LEVEL_LABELS: Record<OrganizationPiiLevel, string> = {
  essential: "Essential",
  strict: "Strict",
};

function isOrganizationPiiLevel(value: string | null): value is OrganizationPiiLevel {
  return value === "essential" || value === "strict";
}

/** What Strict can still miss, folded under the example. */
function StrictGaps() {
  return (
    <Collapsible.Root>
      <Collapsible.Trigger
        display="flex"
        alignItems="center"
        gap={1}
        fontSize="xs"
        fontWeight="600"
        color="fg.muted"
        cursor="pointer"
        _hover={{ color: "fg" }}
        css={{ "&[data-state=open] > svg": { transform: "rotate(90deg)" } }}
      >
        <ChevronRight size={14} />
        What it can still miss
      </Collapsible.Trigger>
      <Collapsible.Content>
        <Text fontSize="xs" color="fg.muted" paddingTop={2} paddingLeft={5}>
          {STRICT_GAPS}
        </Text>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

/** One level as a radio card: its name, what sits beside it, a subtitle and what it does. */
function LevelCard({
  value,
  titleBadge,
  aside,
  subtitle,
  price,
  action,
  points,
}: {
  value: OrganizationPiiLevel;
  /** Beside the name: what the level runs today, when that is not what the card offers. */
  titleBadge?: ReactNode;
  aside: ReactNode;
  subtitle: string;
  price?: ReactNode;
  /** Under the price: the one step that changes what the level runs. */
  action?: ReactNode;
  points: string[];
}) {
  return (
    <RadioCard.Item value={value}>
      <RadioCard.ItemHiddenInput />
      <RadioCard.ItemControl>
        <RadioCard.ItemContent>
          <HStack width="full">
            <RadioCard.ItemText>{LEVEL_LABELS[value]}</RadioCard.ItemText>
            {titleBadge}
            <Spacer />
            {aside}
          </HStack>
          <Text fontSize="xs" color="fg.muted">
            {subtitle}
          </Text>
          {price}
          {action}
          <List.Root paddingLeft={4} fontSize="sm" color="fg.muted" gap={0.5}>
            {points.map((point) => (
              <List.Item key={point}>{point}</List.Item>
            ))}
          </List.Root>
        </RadioCard.ItemContent>
        <RadioCard.ItemIndicator />
      </RadioCard.ItemControl>
    </RadioCard.Item>
  );
}

/**
 * The switch to the model on a rule-based Strict card. A button inside the card's label would
 * also pick the card, so the click stops here.
 */
function SwitchToModelButton({ disabled, onSwitch }: { disabled: boolean; onSwitch: () => void }) {
  return (
    <Button
      size="xs"
      variant="outline"
      alignSelf="start"
      disabled={disabled}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onSwitch();
      }}
    >
      {SWITCH_TO_MODEL_LABEL}
    </Button>
  );
}

/** Rule-based until accepted or while credits ran out; else who pays, while credits do. */
function StrictTitleBadge({
  ruleBased,
  creditsChip,
}: {
  ruleBased: boolean;
  creditsChip: string | null;
}) {
  if (ruleBased) {
    return (
      <Badge size="sm" variant="outline" colorPalette="gray">
        {STRICT_RULE_BASED_BADGE}
      </Badge>
    );
  }
  if (!creditsChip) return null;
  return <StatusChip label={creditsChip} tone="good" data-testid="strict-credits-chip" />;
}

/**
 * Essential and Strict side by side; Strict carries the model, its price and the New badge, and
 * while it is rule-based until an admin accepts the price, says so and offers the switch.
 */
function LevelCards({
  model,
  ruleBased,
  creditsChip,
  isSaving,
  onSwitchToModel,
  freeAllowance,
}: {
  model: PiiRedactionModel;
  ruleBased: boolean;
  freeAllowance: FreeAllowanceView;
  creditsChip: string | null;
  isSaving: boolean;
  onSwitchToModel?: (() => void) | undefined;
}) {
  return (
    <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={3}>
      <LevelCard
        value="essential"
        aside={
          <Text fontSize="xs" color="fg.muted">
            Included
          </Text>
        }
        subtitle="Standard detection"
        points={[ESSENTIAL_FINDS, ESSENTIAL_MISSES, "Instant"]}
      />
      <LevelCard
        value="strict"
        titleBadge={<StrictTitleBadge ruleBased={ruleBased} creditsChip={creditsChip} />}
        aside={
          <Badge size="sm" variant="solid" colorPalette="orange">
            New
          </Badge>
        }
        subtitle={PII_REDACTION_MODEL_NAME}
        price={
          <>
            <PiiRedactionModelPrice model={model} />
            <StrictFreeAllowanceLine view={freeAllowance} />
          </>
        }
        action={
          ruleBased && onSwitchToModel ? (
            <SwitchToModelButton disabled={isSaving} onSwitch={onSwitchToModel} />
          ) : undefined
        }
        points={[
          "Names and full street addresses in 8 languages",
          "Plus everything Essential finds",
          "Adds a few seconds before a trace shows redacted",
        ]}
      />
    </Grid>
  );
}

/** The note under Strict: the acceptance it waits on, the free allowance, or its billing. */
function strictNoteOf({
  awaitingAcceptance,
  freeAllowance,
}: {
  awaitingAcceptance: boolean;
  freeAllowance: FreeAllowanceView;
}): string {
  if (awaitingAcceptance) return STRICT_ACCEPTANCE_NOTE;
  if (freeAllowance.kind === "used") return STRICT_RULES_KEPT_NOTE;
  if (freeAllowance.kind === "counting") {
    return `${STRICT_FREE_ALLOWANCE_FOOTNOTE} ${STRICT_RULES_KEPT_NOTE}`;
  }
  return STRICT_BILLED_NOTE;
}

/** What the picked level stores, with what Strict can still miss. */
function LevelExample({
  level,
  stoppedUntil,
}: {
  level: OrganizationPiiLevel;
  /** Strict is stopped until this day, so the example is what it stores after. */
  stoppedUntil: string | undefined;
}) {
  const from = level === "strict" && stoppedUntil ? ` from ${stoppedUntil}` : "";
  return (
    <Card variant="nested" padding="md">
      <VStack align="stretch" gap={3}>
        <Text fontSize="xs" fontWeight="600" color="fg.muted">
          {`What ${LEVEL_LABELS[level]} stores${from}, on a synthetic span`}
        </Text>
        <PiiRedactionExample level={level} />
        <StrictGaps />
      </VStack>
    </Card>
  );
}

/**
 * A click the picker does not apply yet (it asks first) still checks the native radio; this puts
 * the radios assistive tech reads back on the shown level once the question is settled.
 */
function useNativeRadiosAt({
  level,
  pendingLevel,
}: {
  level: OrganizationPiiLevel | null;
  pendingLevel: OrganizationPiiLevel | null;
}) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pendingLevel) return;
    for (const radio of container.current?.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]',
    ) ?? []) {
      radio.checked = radio.value === level;
    }
  }, [level, pendingLevel]);
  return container;
}

/**
 * The organization's PII level, Essential or Strict, with the example of what the shown level
 * stores. `level` null means the organization is on Off or Custom, named by `otherLevelLabel`.
 * `pendingLevel` is a pick awaiting confirmation; the radios keep showing `level` meanwhile.
 */
export function OrganizationPiiLevelPicker({
  level,
  pendingLevel,
  otherLevelLabel,
  model,
  awaitingAcceptance = false,
  creditsChip = null,
  creditsRanOut = false,
  strictRuleShown = false,
  canWrite,
  isSaving,
  onPick,
  onSwitchToModel,
  freeAllowance = { kind: "none" },
}: {
  level: OrganizationPiiLevel | null;
  pendingLevel: OrganizationPiiLevel | null;
  otherLevelLabel: string;
  /** Strict's model: its price in the subscription's currency, or why it is included. */
  model: PiiRedactionModel;
  /** Strict is rule-based, at no charge, until an organization admin accepts the price. */
  awaitingAcceptance?: boolean;
  /** "Paid from credits, $X left" while prepaid credits pay for Strict (ADR-250). */
  creditsChip?: string | null;
  /** Credits ran out with nobody else to pay: Strict is on the rule-based check meanwhile. */
  creditsRanOut?: boolean;
  /** A team or project rule sets Strict, so Strict is in use with the organization on Essential. */
  strictRuleShown?: boolean;
  canWrite: boolean;
  isSaving: boolean;
  onPick: (level: OrganizationPiiLevel) => void;
  /** Present only for a reader who may accept the price. */
  onSwitchToModel?: (() => void) | undefined;
  /** What a free organization is told about Strict's first $1.00 (ADR 002). */
  freeAllowance?: FreeAllowanceView;
}) {
  const allowanceUsed = freeAllowance.kind === "used";
  const ruleBased = level === "strict" && (awaitingAcceptance || allowanceUsed);
  // Any Strict the page shows offers the switch: an admin has no other place to accept it.
  const strictRuleBased =
    allowanceUsed ||
    (awaitingAcceptance && (level === "strict" || strictRuleShown)) ||
    creditsRanOut;
  const currentLabel = level
    ? `${LEVEL_LABELS[level]}${ruleBased ? " (rule-based)" : ""}`
    : otherLevelLabel;
  const radios = useNativeRadiosAt({ level, pendingLevel });
  return (
    <SettingsSection
      divided={false}
      title="PII redaction level for this organization"
      badge={
        <StatusChip
          tone={level === "strict" ? "good" : "neutral"}
          label={`Organization on ${currentLabel}`}
        />
      }
      hint={
        level
          ? "Rules inherit this unless they set their own level."
          : `Rules inherit ${currentLabel} unless they set their own level. Pick Essential or Strict to replace it.`
      }
    >
      <VStack align="stretch" gap={3} width="full" ref={radios}>
        <RadioCard.Root
          variant="outline"
          colorPalette="orange"
          value={level}
          disabled={!canWrite || isSaving}
          aria-label="PII redaction level for this organization"
          onValueChange={(details) => {
            if (isOrganizationPiiLevel(details.value) && details.value !== level) {
              onPick(details.value);
            }
          }}
        >
          <LevelCards
            model={model}
            ruleBased={strictRuleBased}
            creditsChip={creditsChip}
            isSaving={isSaving}
            onSwitchToModel={awaitingAcceptance ? onSwitchToModel : undefined}
            freeAllowance={freeAllowance}
          />
        </RadioCard.Root>
        {level && <LevelExample level={level} stoppedUntil={stoppedUntilOf(model)} />}
        {level === "strict" && !model.free && (
          <Text fontSize="xs" color="fg.muted">
            {strictNoteOf({ awaitingAcceptance, freeAllowance })}
          </Text>
        )}
      </VStack>
    </SettingsSection>
  );
}
