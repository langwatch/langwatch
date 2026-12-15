/**
 * Moving the run dialog into a comparison and back, and editing its rows.
 * @see specs/features/agent-testing/comparison-mode.feature
 */

import { useCallback } from "react";

import type { DeclaredParameter } from "../../../../behavior/suites/use-run-suite.ts";
import { lineFromRows, rowsFromLine } from "../../../../model/agent-testing/run/parameter-rows.ts";
import type { RunDialogAgent } from "../run/run-target-picker.tsx";
import type { RunDialogFields } from "../run/use-run-dialog-form.ts";
import type { RunPlanFields } from "../run/use-run-plan-fields.ts";
import {
  addCompareRow,
  type CompareRow,
  hasDuplicateCompareRows,
  initialCompareRows,
  MAX_COMPARE_ROWS,
  type ParameterDefaults,
} from "./compare-rows.ts";

/** The two moves between the one-agent dialog and the comparison. */
function useCompareTransitions({
  fields,
  planFields,
  agents,
}: {
  fields: RunDialogFields;
  planFields: RunPlanFields;
  agents: readonly RunDialogAgent[];
}) {
  const { setCompareRows } = planFields;
  const { target, setTarget, showParams, parameterLine, parameterRows } = fields;
  const { setShowParams, setParameterLine, setParameterRows } = fields;
  const { setRowsRequested, setLineFollowsDeclarations, secretValues } = fields;

  /** Opens the rows on the agent and the line the dialog holds. */
  const enterCompare = useCallback(() => {
    let line = "";
    if (showParams) {
      line = parameterRows ? lineFromRows(parameterRows) : parameterLine;
    }
    const secretRows = (parameterRows ?? []).filter((row) => row.secret);
    setCompareRows(initialCompareRows({ target, parameterLine: line, agents }));
    // The rows hold the line now, so the block it comes back to holds the row's line.
    setLineFollowsDeclarations(false);
    setParameterLine("");
    setParameterRows(secretRows.length > 0 ? secretRows : null);
    setRowsRequested(secretRows.length > 0);
  }, [
    showParams,
    parameterRows,
    parameterLine,
    target,
    agents,
    setCompareRows,
    setLineFollowsDeclarations,
    setParameterLine,
    setParameterRows,
    setRowsRequested,
  ]);

  /** Puts one row back as the agent to be tested, with its line. */
  const leaveCompare = useCallback(
    (row: CompareRow) => {
      const secretRows = (parameterRows ?? []).filter((r) => r.secret);
      const line = row.parameterLine.trim();
      const hasTypedSecret = Object.values(secretValues).some((v) => v !== "");
      setTarget(row.target);
      setParameterLine(line);
      setParameterRows(secretRows.length > 0 ? [...rowsFromLine(line), ...secretRows] : null);
      setRowsRequested(secretRows.length > 0);
      setShowParams(line !== "" || secretRows.length > 0 || hasTypedSecret);
      setCompareRows([]);
    },
    [
      parameterRows,
      secretValues,
      setTarget,
      setParameterLine,
      setParameterRows,
      setRowsRequested,
      setShowParams,
      setCompareRows,
    ],
  );

  return { enterCompare, leaveCompare };
}

export function useCompareRows({
  fields,
  planFields,
  agents,
  defaults,
  definitions,
}: {
  fields: RunDialogFields;
  planFields: RunPlanFields;
  agents: readonly RunDialogAgent[];
  /** The declared defaults, which a typed value equal to does not override. */
  defaults: ParameterDefaults;
  /** The declarations in scope, for the type each value is read as. */
  definitions: readonly DeclaredParameter[];
}) {
  const { compareRows, setCompareRows } = planFields;
  const { setTarget, setParameterError } = fields;
  const { enterCompare, leaveCompare } = useCompareTransitions({
    fields,
    planFields,
    agents,
  });

  const removeComparison = useCallback(() => {
    const first = compareRows[0];
    if (first) leaveCompare(first);
  }, [compareRows, leaveCompare]);

  const updateCompareRow = useCallback(
    (index: number, patch: Partial<CompareRow>) => {
      setCompareRows(compareRows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
      setParameterError(null);
      // The first row is the agent the run is remembered under.
      if (index === 0 && patch.target) setTarget(patch.target);
    },
    [compareRows, setCompareRows, setTarget, setParameterError],
  );

  const addRow = useCallback(() => {
    setCompareRows(addCompareRow(compareRows));
  }, [compareRows, setCompareRows]);

  const removeCompareRow = useCallback(
    (index: number) => {
      const rest = compareRows.filter((_, at) => at !== index);
      const only = rest[0];
      if (rest.length <= 1 && only) {
        leaveCompare(only);
        return;
      }
      setCompareRows(rest);
    },
    [compareRows, setCompareRows, leaveCompare],
  );

  return {
    enterCompare,
    removeComparison,
    updateCompareRow,
    addCompareRow: addRow,
    removeCompareRow,
    canAddCompareRow: compareRows.length < MAX_COMPARE_ROWS,
    hasDuplicateCompareRows: hasDuplicateCompareRows({
      rows: compareRows,
      defaults,
      definitions,
    }),
  };
}
