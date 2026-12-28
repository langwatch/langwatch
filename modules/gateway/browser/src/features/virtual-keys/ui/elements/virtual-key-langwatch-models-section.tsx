import { Checkbox } from "@langwatch/design-system/checkbox";
import { FieldInfoTooltip } from "@langwatch/design-system/field-info-tooltip";
import { HStack, Separator, Text, VStack } from "@langwatch/design-system/primitives";
import { SmallLabel } from "@langwatch/design-system/small-label";

/**
 * One checkbox: may this key call LangWatch models, off by default (ADR-270). Drawn only where
 * the organisation has LangWatch models (`offered`).
 */
export function VirtualKeyLangwatchModelsSection({
  offered,
  value,
  onChange,
}: {
  offered: boolean;
  value: boolean;
  onChange: (next: boolean) => void;
}) {
  if (!offered) return null;
  return (
    <>
      <Separator />
      <VStack align="start" width="full" gap={1.5}>
        <HStack gap={1} alignItems="center">
          <SmallLabel>LangWatch models</SmallLabel>
          <FieldInfoTooltip
            description="Lets this key call LangWatch's own models on System One and Decisions. Each call counts against this key's budget; your organisation's credits or monthly bill pay for it. PII checks stay on LangWatch API keys."
            docHref="/ai-gateway/virtual-keys#langwatch-models"
            testId="vk-langwatch-models-info"
          />
        </HStack>
        <Checkbox
          size="sm"
          checked={value}
          onCheckedChange={(d: { checked: unknown }) => onChange(d.checked === true)}
          data-testid="vk-langwatch-models"
        >
          Let this key call LangWatch models
        </Checkbox>
        <Text fontSize="xs" color="fg.muted">
          System One and Decisions, held to this key&apos;s budget. Your organisation&apos;s credits
          or monthly bill pay. PII stays on LangWatch API keys.
        </Text>
      </VStack>
    </>
  );
}
