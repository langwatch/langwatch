import type { DatasetColumns, DatasetRecordInput } from "@langwatch/dataset-contract";
import { describe, expect, it } from "vitest";

import {
  convertDatasetRecordsToColumnTypes,
  serializeEditorRecord,
} from "../convert-record-values.ts";

const columns: DatasetColumns = [
  { name: "number", type: "number" },
  { name: "boolean", type: "boolean" },
  { name: "date", type: "date" },
  { name: "json", type: "json" },
  { name: "image", type: "image" },
];

describe("convertDatasetRecordsToColumnTypes", () => {
  /** @scenario "Impossible calendar dates retain the input" */
  it("preserves impossible ISO dates instead of rolling them forward", () => {
    const records = [
      { id: "impossible", date: "2025-02-29T12:00:00Z" },
      { id: "leap-day", date: "2024-02-29T12:00:00Z" },
    ];
    expect(convertDatasetRecordsToColumnTypes(records, columns)).toEqual([
      records[0],
      { id: "leap-day", date: "2024-02-29" },
    ]);
  });
  it("converts CSV values according to their Dataset column types", () => {
    const records: DatasetRecordInput[] = [
      {
        id: "record-1",
        number: "12.5",
        boolean: "yes",
        date: "2026-08-25T12:00:00.000Z",
        json: '{"answer": 42}',
        image: "https://example.com/image.png",
      },
    ];

    expect(convertDatasetRecordsToColumnTypes(records, columns)).toEqual([
      {
        id: "record-1",
        number: 12.5,
        boolean: true,
        date: "2026-08-25",
        json: { answer: 42 },
        image: "https://example.com/image.png",
      },
    ]);
  });

  it("keeps malformed JSON and unrecognised booleans unchanged", () => {
    const records: DatasetRecordInput[] = [{ id: "record-1", boolean: "maybe", json: "not-json" }];

    expect(convertDatasetRecordsToColumnTypes(records, columns)).toEqual(records);
  });

  it("turns empty numeric values into null", () => {
    const records: DatasetRecordInput[] = [{ id: "record-1", number: "" }];

    expect(convertDatasetRecordsToColumnTypes(records, columns)).toEqual([
      { id: "record-1", number: null },
    ]);
  });

  /** @scenario "Dataset conversion preserves zero and distinguishes blank inputs" */
  it("preserves a numeric zero and does not treat whitespace as zero", () => {
    const records: DatasetRecordInput[] = [
      { id: "already-typed", number: 0 },
      { id: "numeric-text", number: "0" },
      { id: "empty-text", number: "  " },
    ];

    expect(convertDatasetRecordsToColumnTypes(records, columns)).toEqual([
      { id: "already-typed", number: 0 },
      { id: "numeric-text", number: 0 },
      { id: "empty-text", number: null },
    ]);
  });
});

/** @scenario "Autosave preserves stored types in edited records" */
it("preserves unmodified stored values and converts the edited cells", () => {
  const original = { number: 0, boolean: false, date: "2024-02-29T12:00:00Z", json: "42" };
  const edited = { id: "r1", number: "0", boolean: "yes", date: original.date, json: "42" };
  expect(serializeEditorRecord(edited, columns, original)).toEqual({
    id: "r1",
    ...original,
    boolean: true,
  });
  expect(serializeEditorRecord({ ...edited, json: '["updated"]' }, columns, original).json).toEqual(
    ["updated"],
  );
});
