/**
 * @vitest-environment node
 * att-change/change dates each version as main's form did, whatever source wrote its rows.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import { describe, it } from "vitest";

import { type TraceSeed, stockWidgetsLight } from "./lwql-stock-widgets-light-fixture.ts";

describe("given traces, spans and evaluations of each source that the stock queries read", () => {
  const stock = stockWidgetsLight({ suite: "stock-widgets-light-versions" });
  const {
    writeTrace,
    writeVersion,
    changeForms,
    changeRows,
    expectChangeMatchesMain,
    expectChange,
  } = stock;

  // These add traces the seed does not hold. Each asserts only on versions it wrote, dated after
  // the seed's and each earlier case's, so each also runs alone.
  /** @scenario "A trace whose newest trace_metrics row changed its version reads the newest version" */
  it("reads a trace's version and time from its newest row, as traces does", async () => {
    // Reading U's older row, or its newer version at the older row's time, makes pv-u-prev newest.
    const u: TraceSeed = { trace: "u", day: 5.05, origin: "application", metadata: {} };
    await writeTrace({ seed: { ...u, promptVersion: "pv-u-old" }, updated: 5.05 });
    await writeVersion({ trace: "u-prev", day: 5.1, promptVersion: "pv-u-prev" });
    await writeTrace({ seed: { ...u, day: 5.2, promptVersion: "pv-u-new" }, updated: 5.25 });

    await expectChangeMatchesMain();
    const { floored } = changeForms();
    expectChange({
      rows: await changeRows({ sql: floored, list: ["application"] }),
      version: "pv-u-new",
      previous: "pv-u-prev",
      day: 5.2,
    });
  });

  /** @scenario "A version first used 200 days ago keeps the first-seen time it had" */
  it("dates a version first used 200 days ago from its first use inside the window", async () => {
    await writeVersion({ trace: "ancient", day: -200, promptVersion: "pv-200" });
    await writeVersion({ trace: "p200-prev", day: 5.3, promptVersion: "pv-200-prev" });
    await writeVersion({ trace: "a7", day: 5.4, promptVersion: "pv-200" });

    await expectChangeMatchesMain();
    // Its first use in the window, day 5.4, makes it the newest; all history would make it the
    // oldest.
    const { floored } = changeForms();
    expectChange({
      rows: await changeRows({ sql: floored, list: ["application"] }),
      version: "pv-200",
      previous: "pv-200-prev",
      day: 5.4,
    });
  });

  /** @scenario "A trace whose newest row anchored before the window counts with its in-window version" */
  it("counts a trace whose newest row fell before the window with its in-window version", async () => {
    const t: TraceSeed = { trace: "t", day: 5.6, origin: "application", metadata: {} };
    await writeVersion({ trace: "t-prev", day: 5.5, promptVersion: "pv-t-prev" });
    await writeTrace({ seed: { ...t, promptVersion: "pv-t-in-window" }, updated: 5.6 });
    await writeTrace({
      seed: { ...t, day: -10, promptVersion: "pv-t-before-window" },
      updated: 5.65,
    });

    await expectChangeMatchesMain();
    const { floored } = changeForms();
    expectChange({
      rows: await changeRows({ sql: floored, list: ["application"] }),
      version: "pv-t-in-window",
      previous: "pv-t-prev",
      day: 5.6,
    });
  });

  /**
   * Under application `traces` leaves out a trace with any row from another source
   * (stock-query-sources.ts:186-198), and so does the per-trace HAVING. Under langy both count
   * S with its newest row, the langy one.
   * @scenario "A trace with a row from a source not in the list is left out under the application list"
   */
  it("returns main's rows for a trace whose newest row is from another source", async () => {
    await writeVersion({ trace: "s-app-prev", day: 5.7, promptVersion: "pv-s-app-prev" });
    await writeVersion({ trace: "s-app", day: 5.75, promptVersion: "pv-s-app" });
    await writeVersion({
      trace: "s-langy-prev",
      day: 5.8,
      origin: "langy",
      promptVersion: "pv-s-langy-prev",
    });
    const s: TraceSeed = { trace: "s", day: 6.8, origin: "application", metadata: {} };
    await writeTrace({ seed: { ...s, promptVersion: "pv-s-old" }, updated: 6.8 });
    await writeTrace({
      seed: { ...s, day: 6.9, origin: "langy", promptVersion: "pv-s-new" },
      updated: 6.9,
    });

    await expectChangeMatchesMain();
    const { written, floored } = changeForms();
    for (const sql of [written, floored]) {
      expectChange({
        rows: await changeRows({ sql, list: ["application"] }),
        version: "pv-s-app",
        previous: "pv-s-app-prev",
        day: 5.75,
      });
      expectChange({
        rows: await changeRows({ sql, list: ["langy"] }),
        version: "pv-s-new",
        previous: "pv-s-langy-prev",
        day: 6.9,
      });
    }
  });

  /**
   * S2's newest row is from application and would be the newest version if S2 counted: under
   * application it stays out, because its older row is from langy.
   * @scenario "A trace with a row from a source not in the list is left out under the application list"
   */
  it("leaves out under application a trace that also has a row from another source", async () => {
    await writeVersion({ trace: "s2-app-prev", day: 5.85, promptVersion: "pv-s2-app-prev" });
    await writeVersion({ trace: "s2-app", day: 5.9, promptVersion: "pv-s2-app" });
    const s2: TraceSeed = { trace: "s2", day: 6.85, origin: "langy", metadata: {} };
    await writeTrace({ seed: { ...s2, promptVersion: "pv-s2-langy" }, updated: 6.85 });
    await writeTrace({
      seed: { ...s2, day: 6.95, origin: "application", promptVersion: "pv-s2-application" },
      updated: 6.95,
    });

    await expectChangeMatchesMain();
    const { written, floored, main } = changeForms();
    for (const sql of [main, written, floored]) {
      expectChange({
        rows: await changeRows({ sql, list: ["application"] }),
        version: "pv-s2-app",
        previous: "pv-s2-app-prev",
        day: 5.9,
      });
    }
  });

  /**
   * `traces` looks sources up one window and a day back (stock-query-sources.ts lookupBound): E's
   * langy row on day -7.5 sits in that extra day, before the window before the period (day -7).
   * @scenario "A trace with a row from a source not in the list is left out under the application list"
   */
  it("leaves out under application a trace whose other source's row is in the day before the window", async () => {
    await writeVersion({ trace: "e-app-prev", day: 6, promptVersion: "pv-e-app-prev" });
    await writeVersion({ trace: "e-app", day: 6.05, promptVersion: "pv-e-app" });
    const e: TraceSeed = { trace: "e", day: -7.5, origin: "langy", metadata: {} };
    await writeTrace({ seed: { ...e, promptVersion: "pv-e-langy" }, updated: -7.5 });
    await writeTrace({
      seed: { ...e, day: 6.97, origin: "application", promptVersion: "pv-e-application" },
      updated: 6.97,
    });

    await expectChangeMatchesMain();
    const { written, floored, main } = changeForms();
    for (const sql of [main, written, floored]) {
      expectChange({
        rows: await changeRows({ sql, list: ["application"] }),
        version: "pv-e-app",
        previous: "pv-e-app-prev",
        day: 6.05,
      });
    }
  });
});
