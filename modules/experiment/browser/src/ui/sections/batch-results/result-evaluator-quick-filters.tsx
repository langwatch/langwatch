/**
 * "Sort or filter by this evaluator" at the foot of an evaluator result's popover in a cell. It
 * opens a submenu that filters the table to this outcome, score or label, or sorts by the score;
 * each sets one filter or the sort in the shared row view, so its chip shows above the table.
 */
import { SortIcon } from "@langwatch/design-system/column-header";
import { Box, Button, VStack } from "@langwatch/design-system/primitives";
import { ChevronDown, ChevronRight, ListFilter } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ResultRowViewControls } from "../../../behavior/batch-evaluation-results/use-result-row-view.ts";
import {
  evaluatorOutcomeOf,
  outcomeOptionsOf,
  type ResultColumn,
  type ResultFilter,
  type ResultSort,
} from "../../../model/batch-evaluation-results.row-view.ts";
import type { BatchEvaluatorResult } from "../batch-evaluation-results.types.ts";

const QuickAction = ({
  icon,
  children,
  onClick,
  testId,
}: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  testId: string;
}) => (
  <Button
    size="2xs"
    variant="ghost"
    justifyContent="flex-start"
    onClick={onClick}
    data-testid={testId}
  >
    {icon}
    {children}
  </Button>
);

const formatScore = (score: number) => String(Number(score.toFixed(4)));

export const EvaluatorQuickFilters = ({
  rowView,
  targetId,
  result,
}: {
  rowView: ResultRowViewControls;
  targetId: string;
  result: BatchEvaluatorResult;
}) => {
  const column: ResultColumn = { kind: "evaluator", targetId, evaluatorId: result.evaluatorId };
  const outcome = evaluatorOutcomeOf(result);
  const outcomeLabel = outcomeOptionsOf(column).find((option) => option.value === outcome)?.label;
  const score = typeof result.score === "number" ? result.score : null;
  const filter = (next: ResultFilter) => rowView.setFilter(next);
  const sort = (direction: ResultSort["direction"]) =>
    rowView.setSort({ column, field: "score", direction });
  const icon = <ListFilter size={12} />;
  const [open, setOpen] = useState(false);
  if (!outcomeLabel && score === null && !result.label) return null;

  return (
    <VStack align="stretch" gap={0} data-testid={`evaluator-quick-filters-${result.evaluatorId}`}>
      <Button
        size="2xs"
        variant="ghost"
        justifyContent="space-between"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="quick-filters-toggle"
      >
        Sort or filter by this evaluator
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </Button>
      {open && (
        <SubmenuItems>
          {outcome && outcomeLabel && (
            <QuickAction
              icon={icon}
              testId="quick-filter-outcome"
              onClick={() => filter({ column, type: "outcome", outcome })}
            >
              Only {outcomeLabel.toLowerCase()}
            </QuickAction>
          )}
          {score !== null && (
            <>
              <QuickAction
                icon={icon}
                testId="quick-filter-score-below"
                onClick={() =>
                  filter({ column, type: "score", min: null, max: score, maxExclusive: true })
                }
              >
                Score below {formatScore(score)}
              </QuickAction>
              <QuickAction
                icon={icon}
                testId="quick-filter-score-at-least"
                onClick={() => filter({ column, type: "score", min: score, max: null })}
              >
                Score at least {formatScore(score)}
              </QuickAction>
            </>
          )}
          {result.label && (
            <QuickAction
              icon={icon}
              testId="quick-filter-label"
              onClick={() => filter({ column, type: "label", label: result.label ?? "" })}
            >
              Label is {result.label}
            </QuickAction>
          )}
          {score !== null && (
            <>
              <QuickAction
                icon={<SortIcon direction="asc" size={12} />}
                testId="quick-sort-score-asc"
                onClick={() => sort("asc")}
              >
                Sort by score, lowest first
              </QuickAction>
              <QuickAction
                icon={<SortIcon direction="desc" size={12} />}
                testId="quick-sort-score-desc"
                onClick={() => sort("desc")}
              >
                Sort by score, highest first
              </QuickAction>
            </>
          )}
        </SubmenuItems>
      )}
    </VStack>
  );
};

const SubmenuItems = ({ children }: { children: ReactNode }) => (
  <Box
    display="flex"
    flexDirection="column"
    marginLeft={2}
    paddingLeft={1}
    borderLeftWidth="1px"
    borderColor="border.muted"
  >
    {children}
  </Box>
);
