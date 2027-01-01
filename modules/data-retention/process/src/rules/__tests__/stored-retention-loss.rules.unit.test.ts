/**
 * @vitest-environment node
 * When an update counts as checked for lost rows, and what it lost.
 * @see modules/data-retention/specs/stored-retention-repair.feature
 */
import { describe, expect, it } from "vitest";

import type { RepairUpdateEntry } from "../../repositories/stored-retention-repair.repository.ts";
import { updateCheckOf } from "../stored-retention-loss.rules.ts";

const VERSION = 9;
const parts = [
  { part: "202640_1_4_1", rewriteBytes: 1, rows: 100, blocks: { first: 1, last: 4 } },
  { part: "202640_5_5_0", rewriteBytes: 1, rows: 10, blocks: { first: 5, last: 5 } },
  { part: "202640_6_6_0", rewriteBytes: 1, rows: 0, blocks: { first: 6, last: 6 } },
];
const entry = (fields: Partial<RepairUpdateEntry> = {}): RepairUpdateEntry => ({
  replica: "a",
  part: "202640_1_4_1_9",
  blocks: { first: 1, last: 4 },
  version: VERSION,
  isMutation: true,
  source: "202640_1_4_1",
  readRows: 100,
  rows: 100,
  ...fields,
});
/** No row of it matched, which ClickHouse logs with no row count at all. */
const untouched = (fields: Partial<RepairUpdateEntry> = {}) =>
  entry({
    part: "202640_5_5_0_9",
    source: "202640_5_5_0",
    blocks: { first: 5, last: 5 },
    readRows: 0,
    rows: 0,
    ...fields,
  });
const check = (entries: RepairUpdateEntry[], { version = VERSION, replicas = 1 } = {}) =>
  updateCheckOf({ parts, log: { version, replicas, entries } });

describe("given the log of one replica", () => {
  it("takes a part with no matching row as kept", () => {
    expect(check([entry(), untouched()])).toEqual({ gaps: [], rowsBefore: 0, rowsAfter: 0 });
  });

  it("adds up what the parts with fewer rows held before and after", () => {
    expect(check([entry({ rows: 82 }), untouched({ readRows: 10 })])).toEqual({
      gaps: [],
      rowsBefore: 110,
      rowsAfter: 82,
    });
  });

  it("does not take the rows a subquery of the update read for lost ones", () => {
    expect(check([entry({ readRows: 5_000 }), untouched()])).toEqual({
      gaps: [],
      rowsBefore: 0,
      rowsAfter: 0,
    });
  });

  it("compares a part made from a merge that ended meanwhile with that merge's rows", () => {
    const merge = entry({
      part: "202640_1_5_2",
      source: "",
      blocks: { first: 1, last: 5 },
      version: 0,
      isMutation: false,
      rows: 108,
    });
    const made = entry({ ...merge, part: "202640_1_5_2_9", source: "202640_1_5_2" });
    const update = { ...made, version: VERSION, isMutation: true };

    expect(check([merge, update])).toMatchObject({ gaps: [], rowsBefore: 0 });
    expect(check([merge, { ...update, rows: 100 }])).toMatchObject({
      rowsBefore: 108,
      rowsAfter: 100,
    });
    expect(check([update]).gaps[0]).toContain("are not known, such as 202640_1_5_2");
  });

  it("does not count an earlier or a later update's rows", () => {
    const others = [entry({ version: 8, rows: 1 }), entry({ version: 10, rows: 1 })];

    expect(check([entry(), untouched(), ...others])).toMatchObject({ rowsBefore: 0 });
    expect(check(others).gaps[0]).toContain("has no entry for 2 parts, such as 202640_1_4_1");
  });

  it("misses an update the server no longer lists", () => {
    expect(check([], { version: 0 }).gaps[0]).toContain("no longer lists the update");
  });
});

describe("given two replicas", () => {
  const merged = entry({
    replica: "b",
    part: "202640_1_5_2_9",
    blocks: { first: 1, last: 5 },
    isMutation: false,
    source: "",
    readRows: 0,
    rows: 90,
  });

  /** @scenario "Every replica has to tell about an update" */
  it("needs an entry of both, and one that wrote each part itself", () => {
    const first = [entry(), untouched()];

    expect(check([...first, merged], { replicas: 2 })).toEqual({
      gaps: [],
      rowsBefore: 0,
      rowsAfter: 0,
    });
    expect(check(first, { replicas: 2 }).gaps).toEqual(["1 of 2 replicas logged the update"]);
    expect(check([merged, { ...merged, replica: "a" }], { replicas: 2 }).gaps[0]).toContain(
      "no entry for 2 parts",
    );
  });

  it("counts a part both wrote with a loss once", () => {
    const lossy = [entry({ rows: 60 }), untouched()];

    expect(
      check([...lossy, ...lossy.map((each) => ({ ...each, replica: "b" }))], { replicas: 2 }),
    ).toMatchObject({ rowsBefore: 100, rowsAfter: 60 });
  });
});
