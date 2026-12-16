import type { DatasetColumns, DatasetRecordInput } from "@langwatch/dataset-contract";

const TRUE_VALUES = new Set(["true", "1", "yes", "y", "on", "ok"]);
const FALSE_VALUES = new Set(["false", "0", "null", "undefined", "nan", "inf", "no", "n", "off"]);

type CellValue = DatasetRecordInput[string];

/** A conversion, or null when the cell keeps the value it already carries. */
type Converted = { value: CellValue } | null;

function toNumber(value: CellValue): Converted {
  if (value === 0) return { value };
  if (typeof value === "string" && value.trim() === "") return { value: null };
  if (!value) return { value: null };

  const isNumeric = !Number.isNaN(Number(value));
  if (!isNumeric) return null;

  return { value: Number(value) };
}

function cellText(value: CellValue): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function toBoolean(value: CellValue): Converted {
  const normalizedValue = cellText(value).toLowerCase();
  if (TRUE_VALUES.has(normalizedValue)) return { value: true };
  if (FALSE_VALUES.has(normalizedValue)) return { value: false };

  return null;
}

function toDate(value: CellValue): Converted {
  const text = String(value);
  // Date rolls some impossible ISO dates forward into the following month.
  // Validate the calendar date separately from any timestamp offset.
  const isoDate = /^\d{4}-\d{2}-\d{2}(?=$|T| )/.exec(text)?.[0];
  if (isoDate) {
    const midnight = new Date(`${isoDate}T00:00:00Z`);
    if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(isoDate)) {
      return null;
    }
  }
  const dateAttempt = new Date(text);
  const isRealDate = !Number.isNaN(dateAttempt.getTime());
  if (!isRealDate) return null;

  return { value: dateAttempt.toISOString().split("T")[0] ?? null };
}

export function stringifyCellValue(value: unknown): string {
  if (value == null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function serializeEditorRecord(
  record: { id: string } & Record<string, string>,
  columns: DatasetColumns,
  original: Record<string, unknown> | undefined,
): { id: string } & Record<string, unknown> {
  const result: { id: string } & Record<string, unknown> = { ...record };
  for (const { name, type } of columns) {
    const text = record[name];
    const prior = original?.[name];
    if (prior !== undefined && stringifyCellValue(prior) === text) {
      result[name] = prior;
      continue;
    }
    const converted = converterFor(type)?.(text);
    if (converted) result[name] = converted.value;
  }
  return result;
}

/** Anything else declared: a JSON payload, with malformed text left as it was. */
function toJson(value: CellValue): Converted {
  if (typeof value !== "string") return null;

  try {
    return { value: JSON.parse(value) };
  } catch {
    return null;
  }
}

const CONVERTERS: Record<string, (value: CellValue) => Converted> = {
  number: toNumber,
  boolean: toBoolean,
  date: toDate,
  // Image values are URLs and should remain strings.
  image: (value) => ({ value }),
};

function converterFor(type: string | undefined): ((value: CellValue) => Converted) | undefined {
  if (type === "string") return undefined;

  return CONVERTERS[type ?? ""] ?? toJson;
}

/** Converts CSV-style record values to the types declared by Dataset columns. */
export function convertDatasetRecordsToColumnTypes(
  datasetRecords: DatasetRecordInput[],
  columnTypes: DatasetColumns,
): DatasetRecordInput[] {
  const typeForColumn = Object.fromEntries(columnTypes.map((column) => [column.name, column.type]));

  return datasetRecords.map((record) => {
    const convertedRecord = { ...record };

    for (const [key, value] of Object.entries(record)) {
      const convert = converterFor(typeForColumn[key]);
      if (!convert) continue;

      const converted = convert(value);
      if (converted) convertedRecord[key] = converted.value;
    }

    return convertedRecord;
  });
}
