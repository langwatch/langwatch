import { readFileSync } from "node:fs";

import type { EvaluatorTestRow, TestEvaluatorBody } from "@/client-sdk/services/evaluators";

import { versionSelectorOf } from "../../utils/versionCommands";
import { refuseFlag } from "../monitors/queryFlags";
import { readJudge, readTestLimits } from "../monitors/testFlags";

const MAX_ROWS = 50;
const ROW_SHAPE = '{"variables":{"input":"..."},"expected":"true"}';

export interface EvaluatorTestFlags {
  label?: string;
  version?: string;
  type?: string;
  settings?: string;
  row?: string[];
  rowsFile?: string;
  limitUsd?: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const refuseRow = (from: string, fields: string[]): never =>
  refuseFlag(`${from} must be a JSON object such as ${ROW_SHAPE}`, fields);

/** One row as JSON; the platform checks its fields, so only its shape is checked here. */
const rowOf = ({ value, from, fields }: { value: unknown; from: string; fields: string[] }) => {
  if (!isObject(value) || !isObject(value.variables)) return refuseRow(from, fields);
  return value as unknown as EvaluatorTestRow;
};

const parseRow = ({ text, from, fields }: { text: string; from: string; fields: string[] }) => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return refuseRow(from, fields);
  }
};

const readText = (path: string): string => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return refuseFlag(`Could not read the rows file "${path}"`, ["rowsFile"]);
  }
};

/** A JSON array of rows, or one row a line. */
const readRowsFile = (path: string): EvaluatorTestRow[] => {
  const text = readText(path);
  const fields = ["rowsFile"];
  const values = text.startsWith("[")
    ? (parseRow({ text, from: `Each row of "${path}"`, fields }) as unknown[])
    : text
        .split("\n")
        .filter((line) => line.trim())
        .map((line, index) =>
          parseRow({ text: line, from: `Line ${index + 1} of "${path}"`, fields }),
        );
  return values.map((value, index) =>
    rowOf({ value, from: `Row ${index + 1} of "${path}"`, fields }),
  );
};

/** The rows of `--row` and `--rows-file`, in that order. */
const readRows = ({ row, rowsFile }: EvaluatorTestFlags): EvaluatorTestRow[] => {
  const typed = (row ?? []).map((text) => {
    const at = { from: "--row", fields: ["row"] };
    return rowOf({ value: parseRow({ text, ...at }), ...at });
  });
  const rows = [...typed, ...(rowsFile === undefined ? [] : readRowsFile(rowsFile))];
  if (rows.length === 0) refuseFlag(`Pass --row '${ROW_SHAPE}' or --rows-file <path>`, ["row"]);
  if (rows.length > MAX_ROWS) {
    refuseFlag(`One test judges at most ${MAX_ROWS} rows, not ${rows.length}`, ["row", "rowsFile"]);
  }
  return rows;
};

/** Refuses a command that names no evaluator, or two. */
const refuseUnclearEvaluator = ({
  reference,
  flags: { type, label, version },
}: {
  reference: string | undefined;
  flags: EvaluatorTestFlags;
}): void => {
  if (reference === undefined && type === undefined) {
    refuseFlag("Name a saved evaluator, or pass --type and --settings", ["type"]);
  }
  if (reference !== undefined && type !== undefined) {
    refuseFlag("Name a saved evaluator or pass --type, not both", ["type"]);
  }
  if (reference === undefined && (label !== undefined || version !== undefined)) {
    refuseFlag("--label and --version need a saved evaluator", ["label", "version"]);
  }
  if (label !== undefined && version !== undefined) {
    refuseFlag("Pass --label or --version, not both", ["label", "version"]);
  }
};

/** The request without the saved evaluator's id. A wrong flag fails before any request. */
export const readEvaluatorTest = ({
  reference,
  flags,
}: {
  reference: string | undefined;
  flags: EvaluatorTestFlags;
}): Omit<TestEvaluatorBody, "evaluatorId"> => {
  refuseUnclearEvaluator({ reference, flags });
  const { label, version } = versionSelectorOf(flags);
  const { evaluator } = readJudge({ evaluatorType: flags.type, settings: flags.settings });
  return {
    ...(label === undefined ? {} : { evaluatorLabel: label }),
    ...(version === undefined ? {} : { evaluatorVersion: version }),
    ...(evaluator === undefined ? {} : { evaluator }),
    rows: readRows(flags),
    ...readTestLimits({ limitUsd: flags.limitUsd }),
  };
};
