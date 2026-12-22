import { DatasetRecordIdTakenError, type DatasetRecord } from "@langwatch/dataset-contract";

/** A skipped id this dataset's read-back lacks is a row of another dataset. */
export function assertNoneHeldElsewhere({
  entries,
  records,
}: {
  entries: readonly { id: string }[];
  records: readonly Pick<DatasetRecord, "id">[];
}): void {
  const held = new Set(records.map((record) => record.id));
  const elsewhere = [...new Set(entries.map((entry) => entry.id))].filter((id) => !held.has(id));
  if (elsewhere.length > 0) throw new DatasetRecordIdTakenError(elsewhere);
}

/** The entries whose id `held` lacks, in the order given. */
export function withoutHeldIds<T extends { id: string }>({
  entries,
  held,
}: {
  entries: readonly T[];
  held: ReadonlySet<string>;
}): T[] {
  return entries.filter((entry) => !held.has(entry.id));
}
