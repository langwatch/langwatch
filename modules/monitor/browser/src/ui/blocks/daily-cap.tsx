/**
 * The most an online evaluation spends in a UTC day, typed as text and checked on save (ADR-275).
 * It sits on the cost strip, right after the estimated cost.
 */
import { InputGroup } from "@langwatch/design-system/input-group";
import { Field, HStack, Input } from "@langwatch/design-system/primitives";

import type { LangyMark } from "../../behavior/langy/langy-marks.ts";
import { DailyCapHelp } from "../elements/daily-cap-help.tsx";

export type DailyCapField = Readonly<{
  value: string;
  onChange: (value: string) => void;
  /** Why the typed cap cannot be saved, shown under it. */
  error?: string | undefined;
  /** The evaluator is a workflow, whose inner evaluators the cap does not count. */
  isWorkflow?: boolean | undefined;
  /** The judge's model has no price, from a cost rule or the catalogue: its calls count as 0. */
  isUnpriced?: boolean | undefined;
  /** Whether the cap is what Langy wrote, with its Keep and Undo. */
  mark: LangyMark;
}>;

export function DailyCap({ cap }: { cap: DailyCapField }) {
  return (
    <Field.Root invalid={!!cap.error} width="auto" flexShrink={0} gap={0.5}>
      <HStack gap={0.5}>
        <Field.Label textStyle="2xs" fontWeight="normal" color="fg.muted" lineHeight="1.4">
          Daily cap
        </Field.Label>
        <DailyCapHelp isWorkflow={cap.isWorkflow} />
      </HStack>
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
      {cap.error && (
        <Field.ErrorText marginTop={0} whiteSpace="nowrap">
          {cap.error}
        </Field.ErrorText>
      )}
      {!cap.error && cap.isUnpriced && cap.value.trim() !== "" && (
        <Field.HelperText
          marginTop={0}
          whiteSpace="nowrap"
          color="fg.warning"
          data-testid="daily-cap-unpriced"
        >
          This model has no price, so the cap can&apos;t count it
        </Field.HelperText>
      )}
    </Field.Root>
  );
}
