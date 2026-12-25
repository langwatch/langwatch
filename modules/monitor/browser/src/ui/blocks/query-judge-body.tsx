/**
 * How to judge for the deterministic engine: the query's own column is the result, read as
 * Matched or No match or as a score, with no model call (ADR-247).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Alert,
  Field,
  HStack,
  NativeSelect,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import type { QueryResultType } from "@langwatch/evaluator-contract";
import { Sigma } from "lucide-react";
import { useId } from "react";

import {
  QUERY_RESULT_TYPE_CHOICES,
  type QueryJudge,
} from "../../model/online-evaluation-deterministic.ts";
import { AnswerChip } from "../elements/answer-chip.tsx";
import { EditorRow, RowField } from "../elements/editor-row.tsx";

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
    <VStack align="stretch" gap={3} data-testid="query-judge-body">
      <Alert.Root status="info" size="sm">
        <Alert.Indicator>
          <Sigma />
        </Alert.Indicator>
        <Alert.Content>
          <Alert.Description>
            No model is called, so it is free to run. Results come once a minute.
          </Alert.Description>
        </Alert.Content>
      </Alert.Root>

      <EditorRow label="Result">
        <SegmentedControl
          size="xs"
          aria-label="Result type"
          items={[...QUERY_RESULT_TYPE_CHOICES]}
          value={judge.resultType}
          onValueChange={({ value }) =>
            onChange({ ...judge, resultType: (value ?? "matched") as QueryResultType })
          }
        />
        {judge.resultType === "matched" && (
          <HStack gap={2} flexWrap="wrap">
            <AnswerChip
              label="Matched"
              tone={judge.failOnMatch ? "fail" : "neutral"}
              testId="query-result-matched"
            />
            <AnswerChip
              label="No match"
              tone={judge.failOnMatch ? "neutral" : "fail"}
              testId="query-result-no-match"
            />
            <Checkbox
              size="sm"
              checked={judge.failOnMatch}
              onCheckedChange={({ checked }) =>
                onChange({ ...judge, failOnMatch: checked === true })
              }
              data-testid="query-fail-on-match"
            >
              <Text textStyle="xs" color="fg.muted">
                Matched counts as a fail
              </Text>
            </Checkbox>
          </HStack>
        )}
      </EditorRow>

      <RowField label="Column" invalid={!!error}>
        <NativeSelect.Root size="sm" maxWidth="264px">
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
        {error && <Field.ErrorText id={errorId}>{error}</Field.ErrorText>}
      </RowField>
    </VStack>
  );
}
