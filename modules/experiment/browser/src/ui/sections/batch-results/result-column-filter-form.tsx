/** The filter half of a results column's control: a form applied with Apply, cleared with Clear. */
import { Button, HStack, VStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  type ColumnFilterDraft,
  type DraftErrors,
  draftOf,
  EMPTY_EVALUATOR_DRAFT,
  evaluatorColumnOf,
  resolveDraft,
  resolveEvaluatorDraft,
} from "../../../model/batch-evaluation-results.column-filter-draft.ts";
import {
  filterTypesOf,
  outcomeOptionsOf,
  type ResultColumn,
} from "../../../model/batch-evaluation-results.row-view.ts";
import {
  type ColumnEvaluator,
  EvaluatorFields,
  FieldLabel,
  JsonPathFields,
  Select,
  TextFields,
} from "./result-column-fields.tsx";

const RATING_OUTCOMES = outcomeOptionsOf({ kind: "rating", targetId: "" });

/** Clears a column's filters, with its rating's and its evaluators' when it is a target. */
const clearColumnFilters = ({
  rowView,
  column,
  evaluators,
}: {
  rowView: ResultRowViewControls;
  column: ResultColumn;
  evaluators: ColumnEvaluator[];
}) => {
  rowView.clearColumn(column);
  if (column.kind !== "target") return;
  rowView.clearColumn({ kind: "rating", targetId: column.targetId });
  for (const evaluator of evaluators) {
    rowView.clearColumn({
      kind: "evaluator",
      targetId: column.targetId,
      evaluatorId: evaluator.evaluatorId,
    });
  }
};

/** The fields that filter the column's own cells: text, JSON path, result and rating. */
const ColumnFields = ({
  label,
  column,
  rated,
  draft,
  pathError,
  update,
}: {
  label: string;
  column: ResultColumn;
  rated: boolean;
  draft: ColumnFilterDraft;
  pathError: string | undefined;
  update: (next: Partial<ColumnFilterDraft>) => void;
}) => {
  const types = filterTypesOf(column);
  const outcomes = outcomeOptionsOf(column);
  return (
    <>
      {types.includes("contains") && <TextFields label={label} draft={draft} onChange={update} />}
      {types.includes("jsonPath") && (
        <JsonPathFields label={label} draft={draft} error={pathError} onChange={update} />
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
    </>
  );
};

const FormButtons = ({ onClear }: { onClear: () => void }) => (
  <HStack justify="flex-end" gap={2}>
    <Button size="xs" variant="ghost" onClick={onClear}>
      Clear
    </Button>
    <Button size="xs" colorPalette="blue" type="submit">
      Apply
    </Button>
  </HStack>
);

/** One evaluator's outcome, score and label, as the "+ Filter" flow offers it on its own. */
export const EvaluatorFilterForm = ({
  targetId,
  evaluator,
  rowView,
  onDone,
}: {
  targetId: string;
  evaluator: ColumnEvaluator;
  rowView: ResultRowViewControls;
  onDone: () => void;
}) => {
  const target: ResultColumn = { kind: "target", targetId };
  const column = evaluatorColumnOf(target, evaluator.evaluatorId);
  const [draft, setDraft] = useState(
    () =>
      draftOf({ view: rowView.view, column: target, evaluatorIds: [evaluator.evaluatorId] })
        .evaluators[evaluator.evaluatorId] ?? EMPTY_EVALUATOR_DRAFT,
  );
  const [error, setError] = useState<string | undefined>();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const result = resolveEvaluatorDraft({ evaluator: column, draft });
        if (result.error) {
          setError(result.error);
          return;
        }
        for (const key of result.clear) rowView.clearFilter(key);
        for (const filter of result.set) rowView.setFilter(filter);
        onDone();
      }}
    >
      <VStack align="stretch" gap={3}>
        <EvaluatorFields evaluator={evaluator} draft={draft} error={error} onChange={setDraft} />
        <FormButtons
          onClear={() => {
            rowView.clearColumn(column);
            onDone();
          }}
        />
      </VStack>
    </form>
  );
};

export const FilterForm = ({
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
    draftOf({ view: rowView.view, column, evaluatorIds: evaluators.map((e) => e.evaluatorId) }),
  );
  const [errors, setErrors] = useState<DraftErrors>({});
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

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <VStack align="stretch" gap={3}>
        <ColumnFields
          label={label}
          column={column}
          rated={rated}
          draft={draft}
          pathError={errors.path}
          update={update}
        />
        {evaluators.map((evaluator) => (
          <EvaluatorFields
            key={evaluator.evaluatorId}
            evaluator={evaluator}
            draft={draft.evaluators[evaluator.evaluatorId] ?? EMPTY_EVALUATOR_DRAFT}
            error={errors.score?.[evaluator.evaluatorId]}
            onChange={(next) =>
              setDraft((prev) => ({
                ...prev,
                evaluators: { ...prev.evaluators, [evaluator.evaluatorId]: next },
              }))
            }
          />
        ))}
        <FormButtons
          onClear={() => {
            clearColumnFilters({ rowView, column, evaluators });
            onDone();
          }}
        />
      </VStack>
    </form>
  );
};
