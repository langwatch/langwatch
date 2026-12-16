/**
 * The sort and filter button of a results column header. It shows while the header is hovered or
 * focused, and stays shown, tinted, while the column sorts or filters the table.
 */
import {
  PopoverArrow,
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from "@langwatch/design-system/popover";
import {
  Button,
  HStack,
  IconButton,
  Input,
  NativeSelect,
  Separator,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, ListFilter } from "lucide-react";
import { useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  belongsToColumn,
  type ColumnFilterDraft,
  columnHasFilter,
  type DraftErrors,
  draftOf,
  type EvaluatorDraft,
  resolveDraft,
} from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  columnKeyOf,
  filterTypesOf,
  type JsonPathOperator,
  outcomeOptionsOf,
  type ResultColumn,
  type ResultSortField,
} from "../../../model/batch-evaluation-results.row-view.ts";

export type ColumnEvaluator = { evaluatorId: string; name: string; labels: string[] };

type ResultColumnControlProps = {
  /** The column's name, for the button's accessible name. */
  label: string;
  column: ResultColumn;
  evaluators?: ColumnEvaluator[];
  /** Whether people's thumbs on this target's outputs can be sorted and filtered here. */
  rated?: boolean;
  rowView: ResultRowViewControls;
};

const OPERATOR_LABELS: Record<JsonPathOperator, string> = {
  exists: "exists",
  equals: "equals",
  contains: "contains",
};

const EVALUATOR_OUTCOMES = outcomeOptionsOf({ kind: "evaluator", targetId: "", evaluatorId: "" });

const RATING_OUTCOMES = outcomeOptionsOf({ kind: "rating", targetId: "" });

const SORT_FIELD_LABELS: Record<Exclude<ResultSortField, "score">, string> = {
  value: "Output",
  cost: "Cost",
  duration: "Duration",
};

type SortChoice = { key: string; label: string; column: ResultColumn; field: ResultSortField };

const sortChoicesOf = ({
  column,
  evaluators,
  rated,
}: {
  column: ResultColumn;
  evaluators: ColumnEvaluator[];
  rated: boolean;
}): SortChoice[] => {
  if (column.kind !== "target") return [{ key: "value", label: "Value", column, field: "value" }];
  const rating: SortChoice[] = rated
    ? [
        {
          key: "rating",
          label: "Rating",
          column: { kind: "rating", targetId: column.targetId },
          field: "value",
        },
      ]
    : [];
  return [
    ...(["value", "cost", "duration"] as const).map((field) => ({
      key: field,
      label: SORT_FIELD_LABELS[field],
      column,
      field,
    })),
    ...evaluators.map((evaluator) => ({
      key: `score:${evaluator.evaluatorId}`,
      label: `${evaluator.name} score`,
      column: {
        kind: "evaluator" as const,
        targetId: column.targetId,
        evaluatorId: evaluator.evaluatorId,
      },
      field: "score" as const,
    })),
    ...rating,
  ];
};

const FieldLabel = ({ children }: { children: React.ReactNode }) => (
  <Text textStyle="xs" color="fg.muted" fontWeight="medium">
    {children}
  </Text>
);

const Select = ({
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

const SortSection = ({
  label,
  column,
  evaluators,
  rated,
  rowView,
}: {
  label: string;
  column: ResultColumn;
  evaluators: ColumnEvaluator[];
  rated: boolean;
  rowView: ResultRowViewControls;
}) => {
  const choices = sortChoicesOf({ column, evaluators, rated });
  const sort = rowView.view.sort;
  const activeChoice =
    sort && belongsToColumn({ column, other: sort.column })
      ? choices.find(
          (c) => columnKeyOf(c.column) === columnKeyOf(sort.column) && c.field === sort.field,
        )
      : undefined;
  const [choiceKey, setChoiceKey] = useState(activeChoice?.key ?? choices[0]?.key ?? "value");
  const choice = choices.find((c) => c.key === choiceKey) ?? choices[0];
  const isActive = (direction: "asc" | "desc") =>
    !!activeChoice && activeChoice.key === choice?.key && sort?.direction === direction;
  const sortBy = (direction: "asc" | "desc") => {
    if (!choice) return;
    rowView.setSort(
      isActive(direction) ? null : { column: choice.column, field: choice.field, direction },
    );
  };

  return (
    <VStack align="stretch" gap={1.5}>
      <FieldLabel>Sort</FieldLabel>
      {choices.length > 1 && (
        <Select
          ariaLabel={`Sort ${label} by`}
          value={choiceKey}
          onChange={setChoiceKey}
          options={choices.map((c) => ({ value: c.key, label: c.label }))}
        />
      )}
      <HStack gap={1}>
        <Button
          size="xs"
          flex={1}
          variant={isActive("asc") ? "solid" : "outline"}
          onClick={() => sortBy("asc")}
          aria-pressed={isActive("asc")}
        >
          <ArrowUpNarrowWide size={14} /> Ascending
        </Button>
        <Button
          size="xs"
          flex={1}
          variant={isActive("desc") ? "solid" : "outline"}
          onClick={() => sortBy("desc")}
          aria-pressed={isActive("desc")}
        >
          <ArrowDownWideNarrow size={14} /> Descending
        </Button>
      </HStack>
    </VStack>
  );
};

const EvaluatorFields = ({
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

const JsonPathFields = ({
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

const FilterForm = ({
  label,
  column,
  evaluators,
  rated,
  rowView,
  onDone,
}: {
  label: string;
  column: ResultColumn;
  evaluators: ColumnEvaluator[];
  rated: boolean;
  rowView: ResultRowViewControls;
  onDone: () => void;
}) => {
  const [draft, setDraft] = useState<ColumnFilterDraft>(() =>
    draftOf({
      view: rowView.view,
      column,
      evaluatorIds: evaluators.map((e) => e.evaluatorId),
    }),
  );
  const [errors, setErrors] = useState<DraftErrors>({});
  const types = filterTypesOf(column);
  const outcomes = outcomeOptionsOf(column);
  const update = (next: Partial<ColumnFilterDraft>) => setDraft((prev) => ({ ...prev, ...next }));

  const apply = () => {
    const result = resolveDraft({ column, draft });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    for (const key of result.clear) rowView.clearFilter(key);
    for (const filter of result.set) rowView.setFilter(filter);
    onDone();
  };

  const clear = () => {
    rowView.clearColumn(column);
    if (column.kind === "target")
      rowView.clearColumn({ kind: "rating", targetId: column.targetId });
    for (const evaluator of evaluators) {
      rowView.clearColumn({
        kind: "evaluator",
        targetId: column.kind === "target" ? column.targetId : "",
        evaluatorId: evaluator.evaluatorId,
      });
    }
    onDone();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <VStack align="stretch" gap={3}>
        {types.includes("contains") && (
          <VStack align="stretch" gap={1.5}>
            <FieldLabel>Contains</FieldLabel>
            <Input
              size="xs"
              placeholder="Text in the cell"
              aria-label={`${label} contains`}
              value={draft.contains}
              onChange={(e) => update({ contains: e.target.value })}
            />
          </VStack>
        )}
        {types.includes("jsonPath") && (
          <JsonPathFields label={label} draft={draft} error={errors.path} onChange={update} />
        )}
        {types.includes("outcome") && outcomes.length > 0 && (
          <VStack align="stretch" gap={1.5}>
            <FieldLabel>Result</FieldLabel>
            <Select
              ariaLabel={`${label} result`}
              value={draft.outcome}
              onChange={(outcome) => update({ outcome })}
              options={[{ value: "", label: "Any result" }, ...outcomes]}
            />
          </VStack>
        )}
        {rated && (
          <VStack align="stretch" gap={1.5}>
            <FieldLabel>Rating</FieldLabel>
            <Select
              ariaLabel={`${label} rating`}
              value={draft.rating}
              onChange={(rating) => update({ rating })}
              options={[{ value: "", label: "Any rating" }, ...RATING_OUTCOMES]}
            />
          </VStack>
        )}
        {evaluators.map((evaluator) => {
          const evaluatorDraft = draft.evaluators[evaluator.evaluatorId];
          if (!evaluatorDraft) return null;
          return (
            <EvaluatorFields
              key={evaluator.evaluatorId}
              evaluator={evaluator}
              draft={evaluatorDraft}
              error={errors.score?.[evaluator.evaluatorId]}
              onChange={(next) =>
                setDraft((prev) => ({
                  ...prev,
                  evaluators: { ...prev.evaluators, [evaluator.evaluatorId]: next },
                }))
              }
            />
          );
        })}
        <HStack justify="flex-end" gap={2}>
          <Button size="xs" variant="ghost" onClick={clear}>
            Clear
          </Button>
          <Button size="xs" colorPalette="blue" type="submit">
            Apply
          </Button>
        </HStack>
      </VStack>
    </form>
  );
};

export const ResultColumnControl = ({
  label,
  column,
  evaluators = [],
  rated = false,
  rowView,
}: ResultColumnControlProps) => {
  const [open, setOpen] = useState(false);
  const sort = rowView.view.sort;
  const sorted = !!sort && belongsToColumn({ column, other: sort.column });
  const filtered = columnHasFilter({ view: rowView.view, column });
  const active = sorted || filtered;
  const sortIcon = sort?.direction === "asc" ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  const Icon = sorted ? sortIcon : ListFilter;
  const state = [sorted ? "sorted" : null, filtered ? "filtered" : null].filter(Boolean);

  return (
    <PopoverRoot
      open={open}
      onOpenChange={(details: { open: boolean }) => setOpen(details.open)}
      lazyMount
      unmountOnExit
    >
      <PopoverTrigger asChild>
        <IconButton
          className="column-control"
          data-active={active ? "true" : undefined}
          data-testid={`column-control-${columnKeyOf(column)}`}
          aria-label={`Sort and filter ${label}${state.length > 0 ? ` (${state.join(", ")})` : ""}`}
          size="2xs"
          variant={active ? "subtle" : "ghost"}
          colorPalette={active ? "blue" : "gray"}
          flexShrink={0}
          onClick={(e) => e.stopPropagation()}
        >
          <Icon size={13} />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent width="280px" data-testid="column-control-popover">
        <PopoverArrow />
        <PopoverBody padding={3}>
          <VStack align="stretch" gap={3}>
            <SortSection
              label={label}
              column={column}
              evaluators={evaluators}
              rated={rated}
              rowView={rowView}
            />
            <Separator />
            <FilterForm
              label={label}
              column={column}
              evaluators={evaluators}
              rated={rated}
              rowView={rowView}
              onDone={() => setOpen(false)}
            />
          </VStack>
        </PopoverBody>
      </PopoverContent>
    </PopoverRoot>
  );
};
