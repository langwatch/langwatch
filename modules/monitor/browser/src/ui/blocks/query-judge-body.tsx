/**
 * How to judge for the deterministic engine: the query's own column is the result, read as
 * Matched or No match or as a score, with no model call (ADR-247).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import { Field, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { QueryResultType } from "@langwatch/evaluator-contract";
import { useId } from "react";

import {
  QUERY_RESULT_TYPE_CHOICES,
  type QueryJudge,
} from "../../model/online-evaluation-deterministic.ts";

export function QueryJudgeBody({
  judge,
  onChange,
  variables,
  error,
}: {
  judge: QueryJudge;
  onChange: (judge: QueryJudge) => void;
  variables: readonly string[];
  error?: string | undefined;
}) {
  const errorId = useId();
  const columns = variables.includes(judge.column) ? variables : [judge.column, ...variables];
  return (
    <VStack align="stretch" gap={4} data-testid="query-judge-body">
      <Text textStyle="sm" color="fg.muted">
        Each row the query returns is one result, read from a column it selects. No model is called,
        so it costs nothing and runs in the one-minute micro-batch.
      </Text>

      <Field.Root>
        <Field.Label>Result type</Field.Label>
        <SegmentedControl
          size="sm"
          aria-label="Result type"
          items={[...QUERY_RESULT_TYPE_CHOICES]}
          value={judge.resultType}
          onValueChange={({ value }) =>
            onChange({ ...judge, resultType: (value ?? "matched") as QueryResultType })
          }
        />
      </Field.Root>

      <Field.Root invalid={!!error}>
        <Field.Label>Column</Field.Label>
        <NativeSelect.Root size="sm" maxWidth="320px">
          <NativeSelect.Field
            aria-label="Result column"
            aria-describedby={error ? errorId : undefined}
            value={judge.column}
            onChange={(event) => onChange({ ...judge, column: event.target.value })}
            data-testid="query-column"
          >
            {columns.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        {error ? (
          <Field.ErrorText id={errorId}>{error}</Field.ErrorText>
        ) : (
          <Field.HelperText>
            {judge.resultType === "matched"
              ? "true or 1 reads as Matched, false or 0 as No match, an empty value skips the trace."
              : "The column's number is the score; an empty value skips the trace."}
          </Field.HelperText>
        )}
      </Field.Root>

      {judge.resultType === "matched" && (
        <Checkbox
          checked={judge.failOnMatch}
          onCheckedChange={({ checked }) => onChange({ ...judge, failOnMatch: checked === true })}
          data-testid="query-fail-on-match"
        >
          A match counts as a fail
        </Checkbox>
      )}
    </VStack>
  );
}
