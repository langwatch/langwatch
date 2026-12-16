/** The fields of a results column's filter form: labels, selects, evaluator and JSON path rows. */
import { HStack, Input, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";

import type {
  EvaluatorDraft,
  ColumnFilterDraft,
} from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  type JsonPathOperator,
  outcomeOptionsOf,
} from "../../../model/batch-evaluation-results.row-view.ts";

export type ColumnEvaluator = { evaluatorId: string; name: string; labels: string[] };

const OPERATOR_LABELS: Record<JsonPathOperator, string> = {
  exists: "exists",
  equals: "equals",
  contains: "contains",
};

const EVALUATOR_OUTCOMES = outcomeOptionsOf({ kind: "evaluator", targetId: "", evaluatorId: "" });

export const FieldLabel = ({ children }: { children: React.ReactNode }) => (
  <Text textStyle="xs" color="fg.muted" fontWeight="medium">
    {children}
  </Text>
);

export const Select = ({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  ariaLabel: string;
}) => (
  <NativeSelect.Root size="xs">
    <NativeSelect.Field
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </NativeSelect.Field>
    <NativeSelect.Indicator />
  </NativeSelect.Root>
);

export const EvaluatorFields = ({
  evaluator,
  draft,
  error,
  onChange,
}: {
  evaluator: ColumnEvaluator;
  draft: EvaluatorDraft;
  error?: string;
  onChange: (next: EvaluatorDraft) => void;
}) => (
  <VStack
    align="stretch"
    gap={1.5}
    data-testid={`column-filter-evaluator-${evaluator.evaluatorId}`}
  >
    <FieldLabel>{evaluator.name}</FieldLabel>
    <Select
      ariaLabel={`${evaluator.name} outcome`}
      value={draft.outcome}
      onChange={(outcome) => onChange({ ...draft, outcome })}
      options={[{ value: "", label: "Any outcome" }, ...EVALUATOR_OUTCOMES]}
    />
    <HStack gap={1}>
      <Input
        size="xs"
        inputMode="decimal"
        placeholder="Lowest score"
        aria-label={`${evaluator.name} lowest score`}
        value={draft.min}
        onChange={(e) => onChange({ ...draft, min: e.target.value })}
      />
      <Input
        size="xs"
        inputMode="decimal"
        placeholder="Highest score"
        aria-label={`${evaluator.name} highest score`}
        value={draft.max}
        onChange={(e) => onChange({ ...draft, max: e.target.value })}
      />
    </HStack>
    {error && (
      <Text textStyle="xs" color="red.fg" role="alert">
        {error}
      </Text>
    )}
    {evaluator.labels.length > 0 && (
      <Select
        ariaLabel={`${evaluator.name} label`}
        value={draft.label}
        onChange={(label) => onChange({ ...draft, label })}
        options={[
          { value: "", label: "Any label" },
          ...evaluator.labels.map((l) => ({ value: l, label: l })),
        ]}
      />
    )}
  </VStack>
);

export const JsonPathFields = ({
  label,
  draft,
  error,
  onChange,
}: {
  label: string;
  draft: ColumnFilterDraft;
  error?: string;
  onChange: (next: Partial<ColumnFilterDraft>) => void;
}) => (
  <VStack align="stretch" gap={1.5}>
    <FieldLabel>JSON path</FieldLabel>
    <Input
      size="xs"
      fontFamily="mono"
      placeholder="$.answer.score"
      aria-label={`${label} JSON path`}
      aria-invalid={!!error}
      value={draft.path}
      onChange={(e) => onChange({ path: e.target.value })}
    />
    {error && (
      <Text textStyle="xs" color="red.fg" role="alert">
        {error}
      </Text>
    )}
    <HStack gap={1}>
      <Select
        ariaLabel={`${label} JSON path match`}
        value={draft.operator}
        onChange={(operator) => onChange({ operator: operator as JsonPathOperator })}
        options={(Object.keys(OPERATOR_LABELS) as JsonPathOperator[]).map((value) => ({
          value,
          label: OPERATOR_LABELS[value],
        }))}
      />
      {draft.operator !== "exists" && (
        <Input
          size="xs"
          placeholder="Value"
          aria-label={`${label} JSON path value`}
          value={draft.pathValue}
          onChange={(e) => onChange({ pathValue: e.target.value })}
        />
      )}
    </HStack>
  </VStack>
);
