/**
 * @vitest-environment node
 * Every stock query, on the shipped views, returns the rows main's form returned on the FINAL
 * views.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import { describe, expect, it } from "vitest";

import { readingFinalTwins } from "./lwql-final-twins.ts";
import {
  COUNTED_EVERY_SOURCE,
  LISTS,
  MAIN,
  MAIN_CAP,
  MOVED_OFF_ROLLUPS,
  OFF_ROLLUPS,
  REWRITTEN,
  STOCK,
  UNCAPPED,
  mainForm,
  stockWidgetsLight,
} from "./lwql-stock-widgets-light-fixture.ts";

describe("given traces, spans and evaluations of each source that the stock queries read", () => {
  const stock = stockWidgetsLight({ suite: "stock-widgets-light-rows" });
  const { run, mainOver, provisionListRollup, differing } = stock;

  /** @scenario "Each of the 39 rewritten stock queries returns the rows main's form returned" */
  it.each(LISTS)("returns main's rows for every query under $list", async ({ list }) => {
    expect(MAIN.map(({ label }) => label).toSorted()).toEqual([...STOCK.keys()].toSorted());
    expect(REWRITTEN).toHaveLength(39);
    expect(await differing(list)).toEqual([]);
  });

  /** @scenario "The queries moved off the rollups return main's rows over the list's own traces" */
  it("compares the queries moved off the rollups over a rollup of every source too", async () => {
    expect([...OFF_ROLLUPS].toSorted()).toEqual(MOVED_OFF_ROLLUPS);
    const everySource = await provisionListRollup(["application", "langy", "simulation"]);
    const list = ["application"];
    const compared = await Promise.all(
      MAIN.filter(({ label }) => OFF_ROLLUPS.has(label)).map(async (query) => ({
        label: query.label,
        now: await run({ sql: STOCK.get(query.label) ?? "", list }),
        unfiltered: await run({ sql: mainOver({ query, list, rollup: everySource }), list }),
      })),
    );
    const changed = compared.filter(({ now, unfiltered }) => now.rows !== unfiltered.rows);

    // Main counted Langy's and the simulation's traces in these; the list now leaves them out.
    expect(changed.map(({ label }) => label).toSorted()).toEqual(COUNTED_EVERY_SOURCE);
  });

  /** @scenario "The loops queries are compared with main's loops query without its arbitrary cap" */
  it.each(LISTS)("returns main's uncapped loop and retry rows under $list", async ({ list }) => {
    for (const label of UNCAPPED) {
      const main = MAIN.find((query) => query.label === label);
      expect(main?.sql.split(MAIN_CAP)).toHaveLength(3);
      expect(STOCK.get(label)).not.toContain("LIMIT 10000");
      const now = await run({ sql: STOCK.get(label) ?? "", list });
      const before = await run({
        sql: readingFinalTwins({ sql: main ? mainForm(main) : "", database: stock.finalTwins }),
        list,
      });
      expect(now.error, `${label} now`).toBeUndefined();
      expect(now.rows, label).toBe(before.rows);
    }
  });
});
