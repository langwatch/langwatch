/**
 * The most an online evaluation spends in a UTC day, typed as text and checked on save (ADR-241).
 * It sits on the cost strip, right after the estimated cost.
 */
import { InputGroup } from "@langwatch/design-system/input-group";
import { Field, Input } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";

export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
}>;

export function DailyCap({ cap }: { cap: DailyCapField }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto" flexShrink={0} gap={0.5}>
      <Field.Label textStyle="2xs" fontWeight="normal" color="fg.muted" lineHeight="1.4">
        Daily cap
      </Field.Label>
      <Tooltip content="Once it spends this much in a day, it pauses until midnight UTC.">
        <InputGroup startElement="$" width="96px">
          <Input
            size="xs"
            height={6}
            fontWeight="semibold"
            fontVariantNumeric="tabular-nums"
            inputMode="decimal"
            placeholder="No cap"
            value={cap.value}
            onChange={(event) => cap.onChange(event.target.value)}
            data-testid="daily-cap"
          />
        </InputGroup>
      </Tooltip>
      {cap.error && (
        <Field.ErrorText marginTop={0} whiteSpace="nowrap">
          {cap.error}
        </Field.ErrorText>
      )}
    </Field.Root>
  );
}
