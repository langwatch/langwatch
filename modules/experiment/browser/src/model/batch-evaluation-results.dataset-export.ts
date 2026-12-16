/**
 * Result rows as dataset rows: the dataset inputs, each target's outputs and each evaluator's
 * score, pass and label, under column names a dataset can hold.
 */
import type { DatasetColumnType } from "@langwatch/dataset-contract";

import { evaluatorOutcomeOf, type ViewRow } from "./batch-evaluation-results.row-view.ts";

export type ResultExportSource = {
  datasetColumns: { name: string }[];
  targetColumns: { id: string; name: string; displayName?: string; outputFields: string[] }[];
  evaluatorNames: Record<string, string>;
  rows: ViewRow[];
};

export type ResultDatasetColumn = { name: string; type: DatasetColumnType };

export type ResultDatasetExport = {
  columns: ResultDatasetColumn[];
  records: Record<string, unknown>[];
};

type ColumnPlan = { name: string; read: (row: ViewRow) => unknown };

const normalised = (name: string) => name.trim().toLowerCase().replace(/\s+/g, "_");

const isChatMessages = (value: unknown) =>
  Array.isArray(value) &&
  value.length > 0 &&
  typeof value[0] === "object" &&
  value[0] !== null &&
  "role" in value[0];

/** A column's type from its first value that is set. */
export const columnTypeOf = (values: unknown[]): DatasetColumnType => {
  const value = values.find((v) => v !== null && v !== undefined && v !== "");
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (isChatMessages(value)) return "chat_messages";
  if (typeof value === "object" && value !== null) return "json";
  return "string";
};

const outputFieldOf = (output: unknown, field: string): unknown =>
  output !== null && typeof output === "object" && !Array.isArray(output)
    ? (output as Record<string, unknown>)[field]
    : undefined;

const targetPlans = (source: ResultExportSource): ColumnPlan[] => {
  const single = source.targetColumns.length === 1;
  const inputNames = new Set(source.datasetColumns.map((c) => normalised(c.name)));
  return source.targetColumns.flatMap((target) => {
    const targetName = target.displayName ?? target.name;
    const prefix = single ? "" : `${targetName}_`;
    const outputs: ColumnPlan[] =
      target.outputFields.length > 0
        ? target.outputFields.map((field) => ({
            name: `${prefix}${field}`,
            read: (row) => outputFieldOf(row.targets[target.id]?.output, field),
          }))
        : [{ name: `${prefix}output`, read: (row) => row.targets[target.id]?.output }];
    const named = outputs.map((plan) => ({
      ...plan,
      name: inputNames.has(normalised(plan.name)) ? `${targetName}_${plan.name}` : plan.name,
    }));
    return [...named, ...evaluatorPlans({ source, targetId: target.id, prefix })];
  });
};

const evaluatorPlans = ({
  source,
  targetId,
  prefix,
}: {
  source: ResultExportSource;
  targetId: string;
  prefix: string;
}): ColumnPlan[] => {
  const evaluatorIds = new Set(
    source.rows.flatMap(
      (row) => row.targets[targetId]?.evaluatorResults.map((r) => r.evaluatorId) ?? [],
    ),
  );
  return [...evaluatorIds].flatMap((evaluatorId) => {
    const resultOf = (row: ViewRow) =>
      row.targets[targetId]?.evaluatorResults.find((r) => r.evaluatorId === evaluatorId);
    const name =
      source.evaluatorNames[`${targetId}:${evaluatorId}`] ??
      source.evaluatorNames[evaluatorId] ??
      source.rows.map(resultOf).find(Boolean)?.evaluatorName ??
      evaluatorId;
    return [
      { name: `${prefix}${name}_score`, read: (row: ViewRow) => resultOf(row)?.score },
      {
        name: `${prefix}${name}_passed`,
        read: (row: ViewRow) => passedOf(evaluatorOutcomeOf(resultOf(row))),
      },
      { name: `${prefix}${name}_label`, read: (row: ViewRow) => resultOf(row)?.label },
    ];
  });
};

/** Pass as a dataset stores it; errored, skipped and unscored checks leave it empty. */
const passedOf = (outcome: string | null): boolean | undefined => {
  if (outcome === "passed") return true;
  if (outcome === "failed") return false;
  return undefined;
};

const uniqueNames = (plans: ColumnPlan[]): ColumnPlan[] => {
  const seen = new Map<string, number>();
  return plans.map((plan) => {
    const count = (seen.get(plan.name) ?? 0) + 1;
    seen.set(plan.name, count);
    return count === 1 ? plan : { ...plan, name: `${plan.name}_${count}` };
  });
};

/** The result rows as a dataset; generated columns that are empty on every row are left out. */
export const resultsAsDataset = (source: ResultExportSource): ResultDatasetExport => {
  const inputs: ColumnPlan[] = source.datasetColumns.map((col) => ({
    name: col.name,
    read: (row) => row.datasetEntry[col.name],
  }));
  const generated = targetPlans(source)
    .map((plan) => ({ ...plan, name: normalised(plan.name) }))
    .filter((plan) =>
      source.rows.some((row) => {
        const value = plan.read(row);
        return value !== null && value !== undefined && value !== "";
      }),
    );
  const plans = uniqueNames([...inputs, ...generated]);
  const records = source.rows.map((row) =>
    Object.fromEntries(plans.map((plan) => [plan.name, plan.read(row) ?? null])),
  );
  const columns = plans.map((plan) => ({
    name: plan.name,
    type: columnTypeOf(records.map((record) => record[plan.name])),
  }));
  return { columns, records };
};

const looseName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Which result column fills each dataset column: the same name, else the same name ignoring
 * case and punctuation, else nothing. Values are result column names, "" for none.
 */
export const autoMapColumns = ({
  datasetColumns,
  resultColumns,
}: {
  datasetColumns: { name: string }[];
  resultColumns: { name: string }[];
}): Record<string, string> =>
  Object.fromEntries(
    datasetColumns.map((column) => {
      const exact = resultColumns.find((r) => r.name === column.name);
      const loose = resultColumns.find((r) => looseName(r.name) === looseName(column.name));
      return [column.name, (exact ?? loose)?.name ?? ""];
    }),
  );

const parseJson = (value: string): unknown => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

/** A value as a dataset column of `type` stores it. */
export const valueForColumn = ({
  value,
  type,
}: {
  value: unknown;
  type: DatasetColumnType;
}): unknown => {
  if (value === null || value === undefined) return type === "string" ? "" : null;
  if (type === "string") return typeof value === "string" ? value : JSON.stringify(value);
  if (type === "number") return numberOf(value);
  if (type === "boolean") return booleanOf(value);
  return typeof value === "string" ? parseJson(value) : value;
};

const numberOf = (value: unknown): number | null => {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
};

const booleanOf = (value: unknown): boolean | null => {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "false") return value === "true";
  return null;
};

/** The result records reshaped onto an existing dataset's columns through the chosen mapping. */
export const recordsForDataset = ({
  records,
  mapping,
  columnTypes,
}: {
  records: Record<string, unknown>[];
  mapping: Record<string, string>;
  columnTypes: ResultDatasetColumn[];
}): Record<string, unknown>[] =>
  records.map((record) =>
    Object.fromEntries(
      columnTypes.map((column) => {
        const source = mapping[column.name];
        return [
          column.name,
          valueForColumn({ value: source ? record[source] : undefined, type: column.type }),
        ];
      }),
    ),
  );
