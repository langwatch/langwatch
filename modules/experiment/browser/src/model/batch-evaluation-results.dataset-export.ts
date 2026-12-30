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

const typeOfValue = (value: unknown): DatasetColumnType => {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (isChatMessages(value)) return "chat_messages";
  if (typeof value === "object" && value !== null) return "json";
  return "string";
};

/**
 * A column's type from the values that are set: their one type when they agree, JSON when they
 * are all JSON or chat messages, text when they mix anything else.
 */
export const columnTypeOf = (values: unknown[]): DatasetColumnType => {
  const types = new Set(
    values.filter((v) => v !== null && v !== undefined && v !== "").map(typeOfValue),
  );
  const [only] = types;
  if (types.size <= 1) return only ?? "string";
  return [...types].every((type) => type === "json" || type === "chat_messages")
    ? "json"
    : "string";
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

/** Names a dataset row keeps for itself, renamed with a "_" suffix as a file import does. */
const isReservedName = (name: string) => ["id", "selected"].includes(name.toLowerCase());

const freeNameOf = ({ name, taken }: { name: string; taken: Set<string> }): string => {
  const candidates = isReservedName(name) ? [`${name}_`] : [];
  for (const candidate of candidates) if (!taken.has(candidate)) return candidate;
  let count = 2;
  while (taken.has(`${name}_${count}`) || isReservedName(`${name}_${count}`)) count++;
  return `${name}_${count}`;
};

/**
 * One name per column: the first column to hold a name keeps it, a repeat or a reserved name
 * takes the next suffix no column holds, so "x", "x", "x_2" become "x", "x_3", "x_2".
 */
const uniqueNames = (plans: ColumnPlan[]): ColumnPlan[] => {
  const taken = new Set(plans.map((plan) => plan.name).filter((name) => !isReservedName(name)));
  const kept = new Set<string>();
  return plans.map((plan) => {
    if (!isReservedName(plan.name) && !kept.has(plan.name)) {
      kept.add(plan.name);
      return plan;
    }
    const name = freeNameOf({ name: plan.name, taken });
    taken.add(name);
    return { ...plan, name };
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
  const columns = plans.map((plan) => ({
    name: plan.name,
    type: columnTypeOf(source.rows.map((row) => plan.read(row))),
  }));
  // Each value stored as its column's type, so a mixed column holds text and never a stray object.
  const records = source.rows.map((row) =>
    Object.fromEntries(
      plans.map((plan, index) => {
        const value = plan.read(row);
        const type = columns[index]?.type ?? "string";
        return [
          plan.name,
          value === null || value === undefined ? null : valueForColumn({ value, type }),
        ];
      }),
    ),
  );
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

/** Numbers and numeric text; a blank, an object or other text leaves the cell empty. */
const numberOf = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const number = Number(value);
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
