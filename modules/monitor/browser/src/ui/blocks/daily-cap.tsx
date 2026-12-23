/**
 * The most an online evaluation spends in a UTC day, typed as text and checked on save (ADR-275).
 * It sits on the cost strip, right after the estimated cost.
 */
import { InputGroup } from "@langwatch/design-system/input-group";
import { Field, HStack, Input } from "@langwatch/design-system/primitives";

import { DailyCapHelp } from "../elements/daily-cap-help.tsx";

export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
  /** The evaluator is a workflow, whose inner evaluators the cap does not count. */
  isWorkflow?: boolean | undefined;
}>;

export function DailyCap({ cap }: { cap: DailyCapField }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto" flexShrink={0} gap={0.5}>
      <Field.Label textStyle="2xs" fontWeight="normal" color="fg.muted" lineHeight="1.4">
        Daily cap
      </Field.Label>
      <HStack gap={0.5}>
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
        <DailyCapHelp isWorkflow={cap.isWorkflow} />
      </HStack>
      {cap.error && (
        <Field.ErrorText marginTop={0} whiteSpace="nowrap">
          {cap.error}
        </Field.ErrorText>
      )}
    </Field.Root>
  );
}
