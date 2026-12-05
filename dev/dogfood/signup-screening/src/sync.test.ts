import { describe, expect, it } from "vitest";

import { parseRow, toDatasetEntry, type DatasetEntry, type SignUpRow } from "./rows.ts";
import { applyChanges, CREATE_BATCH, type DatasetWriter } from "./sync-apply.ts";
import { diffDataset, missingColumnsOf, type SyncChange } from "./sync-diff.ts";

function rowOf(rowId: string, extra: object = {}): SignUpRow {
  return parseRow({
    value: {
      rowId,
      expect: "allow",
      source: "synthetic: test",
      door: "email",
      email: `${rowId}@example.com`,
      ...extra,
    },
    where: rowId,
  });
}

describe("diffDataset", () => {
  it("leaves a matching record alone, reading absent, null and blank cells as one", () => {
    const row = rowOf("a");
    const entry = { ...toDatasetEntry(row), name: "", companyName: undefined };
    expect(diffDataset({ rows: [row], records: [{ id: "rec_1", entry }] })).toEqual({
      changes: [{ kind: "unchanged", recordId: "rec_1", rowId: "a" }],
      foreign: [],
    });
  });

  it("creates, updates on the differing columns only, and deletes a row gone from the files", () => {
    const kept = rowOf("kept", { name: "New Name" });
    const added = rowOf("added");
    const records = [
      { id: "rec_kept", entry: { ...toDatasetEntry(kept), name: "Old Name" } },
      { id: "rec_gone", entry: toDatasetEntry(rowOf("gone")) },
    ];
    expect(diffDataset({ rows: [kept, added], records }).changes).toEqual([
      {
        kind: "update",
        recordId: "rec_kept",
        row: kept,
        fields: ["name"],
        stored: records[0]?.entry,
      },
      { kind: "create", row: added },
      { kind: "delete", recordId: "rec_gone", rowId: "gone" },
    ]);
  });

  it("leaves a record with no rowId alone and reports it", () => {
    const diff = diffDataset({ rows: [], records: [{ id: "rec_x", entry: { email: "x" } }] });
    expect(diff).toEqual({ changes: [], foreign: ["rec_x"] });
  });

  it("stops on a row id two records hold", () => {
    const entry = toDatasetEntry(rowOf("a"));
    expect(() =>
      diffDataset({
        rows: [rowOf("a")],
        records: [
          { id: "rec_1", entry },
          { id: "rec_2", entry },
        ],
      }),
    ).toThrow("a (rec_1, rec_2)");
  });
});

describe("missingColumnsOf", () => {
  it("names the columns a dataset still needs, since records keep only declared ones", () => {
    expect(missingColumnsOf({ columnTypes: [{ name: "rowId" }, { name: "email" }] })).toEqual([
      "expect",
      "source",
      "door",
      "name",
      "companyName",
    ]);
  });
});

function recordingWriter(): { writer: DatasetWriter; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    writer: {
      createRecords: async ({ entries }: { entries: DatasetEntry[] }) => {
        calls.push(`create ${entries.length}`);
      },
      updateRecord: async ({ recordId }) => {
        calls.push(`update ${recordId}`);
      },
      deleteRecords: async ({ recordIds }) => {
        calls.push(`delete ${recordIds.join(",")}`);
      },
    },
  };
}

describe("applyChanges", () => {
  const kept = rowOf("kept");
  const changes: SyncChange[] = [
    { kind: "create", row: rowOf("new") },
    { kind: "update", recordId: "rec_kept", row: kept, fields: ["name"], stored: {} },
    { kind: "delete", recordId: "rec_gone", rowId: "gone" },
    { kind: "unchanged", recordId: "rec_same", rowId: "same" },
  ];

  it("keeps a column the sync does not own when it updates a record", async () => {
    const renamed = rowOf("kept", { name: "New Name" });
    const stored = { ...toDatasetEntry(kept), name: "Old Name", notes: "checked by hand" };
    const sent: Record<string, unknown>[] = [];
    const { writer } = recordingWriter();
    const update: SyncChange = {
      kind: "update",
      recordId: "rec_kept",
      row: renamed,
      fields: ["name"],
      stored,
    };

    await applyChanges({
      changes: [update],
      writer: { ...writer, updateRecord: async ({ entry }) => void sent.push(entry) },
      dryRun: false,
      log: () => {},
    });

    expect(sent).toEqual([{ ...toDatasetEntry(renamed), notes: "checked by hand" }]);
  });

  it("writes nothing on a dry run, and prints every change", async () => {
    const { writer, calls } = recordingWriter();
    const lines: string[] = [];
    const counts = await applyChanges({ changes, writer, dryRun: true, log: (l) => lines.push(l) });
    expect(calls).toEqual([]);
    expect(lines).toEqual(["  + new", "  ~ kept: name", "  - gone"]);
    expect(counts).toEqual({ created: 1, updated: 1, deleted: 1, unchanged: 1 });
  });

  it("writes each change, creates in batches and deletes in one call", async () => {
    const { writer, calls } = recordingWriter();
    const many = Array.from({ length: CREATE_BATCH + 1 }, (_, n) => ({
      kind: "create" as const,
      row: rowOf(`n${n}`),
    }));
    await applyChanges({ changes: [...changes, ...many], writer, dryRun: false, log: () => {} });
    expect(calls).toEqual([
      "update rec_kept",
      `create ${CREATE_BATCH}`,
      "create 2",
      "delete rec_gone",
    ]);
  });
});
