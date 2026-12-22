/**
 * The most an online evaluation spends in a UTC day, typed as text and checked on save (ADR-241).
 * It sits next to the follow-up actions in "When it runs and what happens".
 */
import { InputGroup } from "@langwatch/design-system/input-group";
import { Field, HStack, Input, Text } from "@langwatch/design-system/primitives";

export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
}>;

export function DailyCap({ cap }: { cap: DailyCapField }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto">
      <HStack gap={3}>
        <InputGroup startElement="$" width="104px">
          <Input
            size="xs"
            fontWeight="semibold"
            fontVariantNumeric="tabular-nums"
            inputMode="decimal"
            aria-label="Daily cap"
            placeholder="No cap"
            value={cap.value}
            onChange={(event) => cap.onChange(event.target.value)}
            data-testid="daily-cap"
          />
        </InputGroup>
        <Text textStyle="xs" color="fg.muted">
          Once it spends this much in a day, it pauses until midnight UTC.
        </Text>
      </HStack>
      {cap.error && <Field.ErrorText>{cap.error}</Field.ErrorText>}
    </Field.Root>
  );
}
