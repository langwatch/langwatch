import { SortIcon } from "@langwatch/design-system/column-header";
/** The sort half of a results column's control: what to sort by, and which way. */
import { Button, HStack, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import { belongsToColumn } from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  columnKeyOf,
  type ResultColumn,
  type ResultSortField,
} from "../../../model/batch-evaluation-results.row-view.ts";
import { type ColumnEvaluator, FieldLabel, Select } from "./result-column-fields.tsx";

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

export const SortSection = ({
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
          <SortIcon direction="asc" size={14} /> Ascending
        </Button>
        <Button
          size="xs"
          flex={1}
          variant={isActive("desc") ? "solid" : "outline"}
          onClick={() => sortBy("desc")}
          aria-pressed={isActive("desc")}
        >
          <SortIcon direction="desc" size={14} /> Descending
        </Button>
      </HStack>
    </VStack>
  );
};
