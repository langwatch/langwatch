/**
 * How to judge for the deterministic engine: the query's own column is the result, read as
 * Matched or No match or as a score, with no model call (ADR-247).
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Alert,
  Box,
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
import { EditorRow, RowField } from "../elements/editor-row.tsx";

/** One of the two results a Matched or No match column gives; red when it counts as a fail. */
function ResultChip({ label, isFail, testId }: { label: string; isFail: boolean; testId: string }) {
  return (
    <Box
      as="span"
      height="28px"
      display="inline-flex"
      alignItems="center"
      paddingX={3}
      borderRadius="full"
      textStyle="sm"
      fontWeight="medium"
      bg={isFail ? "red.subtle" : "bg.muted"}
      color={isFail ? "red.fg" : "fg.muted"}
      data-fail={isFail}
      data-testid={testId}
    >
      {label}
    </Box>
  );
}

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
            No model is called. The query's SELECT computes the result in its column{" "}
            <Box
              as="code"
              textStyle="xs"
              fontFamily="mono"
              paddingX={1}
              borderRadius="sm"
              bg="orange.subtle"
              color="orange.fg"
            >
              {judge.column}
            </Box>
            . Free to run, checked once a minute.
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
            <ResultChip label="Matched" isFail={judge.failOnMatch} testId="query-result-matched" />
            <ResultChip
              label="No match"
              isFail={!judge.failOnMatch}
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
              <Text textStyle="sm" color="fg.muted">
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
        {error ? (
          <Field.ErrorText id={errorId}>{error}</Field.ErrorText>
        ) : (
          <Field.HelperText>
            {judge.resultType === "matched"
              ? "true or 1 reads as Matched, false or 0 as No match, an empty value skips the trace."
              : "The column's number is the score; an empty value skips the trace."}
          </Field.HelperText>
        )}
      </RowField>
    </VStack>
  );
}
