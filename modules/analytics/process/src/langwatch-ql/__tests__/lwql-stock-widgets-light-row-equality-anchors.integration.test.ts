/**
 * @vitest-environment node
 * A trace whose anchor moved inside or into the period counts once, as on main's FINAL views.
 * @see specs/lwql/stock-widgets-read-no-map.feature
 */
import { describe, expect, it } from "vitest";

import {
  IN_WINDOW_DATED,
  ON_TRACE_EVALUATIONS,
  stockWidgetsLight,
} from "./lwql-stock-widgets-light-fixture.ts";
import { COST_COUNTED_ONCE } from "./stock-cost-counted-once.ts";

describe("given traces, spans and evaluations of each source that the stock queries read", () => {
  const stock = stockWidgetsLight({ suite: "stock-widgets-light-anchors" });
  const { differing, moveAnchor } = stock;

  /** @scenario "A trace with a second trace_metrics row later in the period counts once" */
  it("returns main's rows when a trace's second trace_metrics row lands later in the period", async () => {
    await moveAnchor({ trace: "a2", day: 3.75 });
    await moveAnchor({ trace: "a1", day: 1.2 });

    // Main's form of the tasks#1125 cost queries adds each moved trace's cost twice.
    expect((await differing(["application"])).toSorted()).toEqual(COST_COUNTED_ONCE.toSorted());
    expect(await differing(["langy"])).toEqual([]);
  }, 180_000);

  /** @scenario "A sent outcome whose trace moved into the period counts in the period" */
  it("counts a trace moved into the period in the queries dated inside the window", async () => {
    await moveAnchor({ trace: "before1", day: 0.5 });

    // `differing` skips the queries on the trace evaluations; the other suite moves a trace in.
    // The tasks#1125 cost queries count before1 in the period before, as a1 and a2 once.
    expect((await differing(["application"])).toSorted()).toEqual(
      [
        ...IN_WINDOW_DATED.filter((label) => !ON_TRACE_EVALUATIONS.has(label)),
        ...COST_COUNTED_ONCE,
      ].toSorted(),
    );
  });
});
