import { describe, expect, it } from "vitest";

import {
  AGGREGATE_HISTORY_NOTE,
  emptyContent,
  emptyStateActions,
  finishedEmptyRunOf,
  skippedEmptyRunOf,
} from "../empty-filter-state.tsx";

describe("emptyContent", () => {
  describe("given an Instant Eval that is still judging", () => {
    describe("when the table has no rows yet", () => {
      /** @scenario "An empty table during a run says matches are still coming" */
      it("says no matches yet instead of claiming nothing matches", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: true,
          rangeHours: 24 * 7,
          isJudging: true,
        });
        expect(content.title).toBe("No matches yet");
        expect(content.description).toContain("still judging");
        expect(content.title).not.toContain("Nothing matches");
      });

      /** @scenario "An empty table during a run says matches are still coming" */
      it("says so on every lens, since the chip judges whatever the lens lists", () => {
        for (const activeLensId of ["errors", "conversations", "all-traces"]) {
          expect(
            emptyContent({
              activeLensId,
              hasFilters: true,
              rangeHours: 24,
              isJudging: true,
            }).title,
          ).toBe("No matches yet");
        }
      });
    });
  });

  describe("given an eval chip with no run for this window", () => {
    describe("when the table has no rows", () => {
      /** @scenario "An empty table under an unjudged chip says these results are not judged" */
      it("says the results are not judged instead of claiming nothing matches", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: true,
          rangeHours: 24,
          isJudging: false,
          hasUnjudgedEval: true,
        });
        expect(content.title).toBe("These results are not judged yet");
        expect(content.description).toContain("Judge these results");
        // A chip can arrive with no run at all, from a shared link or a saved
        // lens, so the sentence must not assert that one ran over another scope.
        expect(content.description).not.toContain("covered a different");
      });
    });
  });

  describe("given an eval chip whose run failed", () => {
    describe("when the table has no rows", () => {
      /** @scenario "An empty table under a failed run says the run failed" */
      it("says the eval did not finish, with the reason", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: true,
          rangeHours: 24,
          isJudging: false,
          failedEvalMessage: "Instant Evals could not reach LangWatch. Nothing was charged.",
        });
        expect(content.title).toBe("The Instant Eval did not finish");
        expect(content.description).toContain("could not reach LangWatch");
        expect(content.title).not.toContain("Nothing matches");
        expect(content.description).not.toContain("still judging");
      });

      /** @scenario "An empty table under a failed run says the run failed" */
      it("offers Retry first", () => {
        const retry = () => {};
        const actions = emptyStateActions({
          activeLensId: "all-traces",
          hasFilters: true,
          isJudging: false,
          rangeHours: 24 * 30,
          unjudgedChip: null,
          clearAll: () => {},
          selectLens: () => {},
          setTimeRange: () => {},
          judgeTheseResults: () => {},
          retryFailedEval: retry,
        });
        expect(actions[0]).toMatchObject({ label: "Retry", primary: true, onClick: retry });
        expect(actions.find((action) => action.label === "Clear filters")?.primary).toBe(false);
      });
    });
  });

  describe("given an eval chip whose run finished with no matches", () => {
    const empty = (finishedEmptyRun: { judged: number; priceUsd: number }) =>
      emptyContent({
        activeLensId: "all-traces",
        hasFilters: true,
        rangeHours: 24,
        isJudging: false,
        finishedEmptyRun,
      });

    /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
    it("says how many rows were judged, that none matched, and what it cost", () => {
      const content = empty({ judged: 1840, priceUsd: 0.37 });
      expect(content.title).toBe("The Instant Eval found no matches");
      expect(content.description).toContain("It judged 1,840 rows and none matched.");
      expect(content.description).toContain("It cost 0.37 USD.");
      expect(content.title).not.toContain("Nothing matches");
    });

    /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
    it("says nothing was charged for a run that cost nothing, and reads one row as a row", () => {
      const content = empty({ judged: 1, priceUsd: 0 });
      expect(content.description).toContain("It judged 1 row and none matched.");
      expect(content.description).toContain("Nothing was charged.");
    });

    /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
    it("says a charge under a cent is less than a cent, never zero", () => {
      const content = empty({ judged: 40, priceUsd: 0.0005 });
      expect(content.description).toContain("It cost less than 0.01 USD.");
      expect(content.description).not.toContain("0.00 USD");
    });

    /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
    it("lets a run still judging or one that failed speak first", () => {
      const base = { activeLensId: "all-traces", hasFilters: true, rangeHours: 24 };
      const finished = { judged: 5, priceUsd: 0.01 };
      expect(emptyContent({ ...base, isJudging: true, finishedEmptyRun: finished }).title).toBe(
        "No matches yet",
      );
      expect(
        emptyContent({
          ...base,
          isJudging: false,
          failedEvalMessage: "Nothing was charged.",
          finishedEmptyRun: finished,
        }).title,
      ).toBe("The Instant Eval did not finish");
    });
  });

  describe("given no run is judging", () => {
    describe("when a filter matches nothing", () => {
      it("says nothing matches these filters", () => {
        expect(
          emptyContent({
            activeLensId: "all-traces",
            hasFilters: true,
            rangeHours: 24 * 7,
            isJudging: false,
          }).title,
        ).toBe("Nothing matches these filters");
      });
    });
  });

  describe("given an aggregate project", () => {
    describe("when its trace list is empty", () => {
      /** @scenario "An empty aggregate says only a department rule starts at the join date" */
      it("adds a note that only a department aggregate starts at the join date", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: false,
          rangeHours: 24 * 30,
          isJudging: false,
          isAggregate: true,
        });
        expect(content.note).toBe(AGGREGATE_HISTORY_NOTE);
        expect(content.note).toContain("built from a department");
        expect(content.note).toContain("from the day that member joined it");
        expect(content.note).toContain("Older traces stay in the member project");
      });

      /** @scenario "An empty aggregate says only a department rule starts at the join date" */
      it("never claims every aggregate starts when it was created or joined", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: false,
          rangeHours: 24 * 30,
          isJudging: false,
          isAggregate: true,
        });
        const text = `${content.title} ${content.description} ${content.note}`;
        expect(text).not.toMatch(/since this aggregate was created/i);
        expect(text).not.toMatch(/this aggregate (only )?shows member traces from/i);
      });

      /** @scenario "An empty aggregate says only a department rule starts at the join date" */
      it("gives the note on every lens, with or without filters", () => {
        for (const activeLensId of ["errors", "conversations", "all-traces"]) {
          for (const hasFilters of [true, false]) {
            const content = emptyContent({
              activeLensId,
              hasFilters,
              rangeHours: 24,
              isJudging: false,
              isAggregate: true,
            });
            expect(content.note).toBe(AGGREGATE_HISTORY_NOTE);
          }
        }
      });

      /** @scenario "An empty aggregate says only a department rule starts at the join date" */
      it("keeps the lens's own title and the advice to widen the window", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: true,
          rangeHours: 24 * 7,
          isJudging: false,
          isAggregate: true,
        });
        expect(content.title).toBe("Nothing matches these filters");
        expect(content.description).toContain("Try widening the window");
      });
    });

    describe("when an Instant Eval is still judging", () => {
      it("leaves the judging message alone, since the run explains the empty table", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: true,
          rangeHours: 24,
          isJudging: true,
          isAggregate: true,
        });
        expect(content.title).toBe("No matches yet");
        expect(content.note).toBeUndefined();
      });
    });
  });

  describe("given a plain project", () => {
    describe("when its trace list is empty", () => {
      /** @scenario "An empty aggregate says only a department rule starts at the join date" */
      it("says nothing about aggregates", () => {
        const content = emptyContent({
          activeLensId: "all-traces",
          hasFilters: false,
          rangeHours: 24 * 30,
          isJudging: false,
        });
        expect(content.note).toBeUndefined();
        expect(`${content.title} ${content.description}`).not.toMatch(/aggregate/i);
      });
    });
  });
});

describe("finishedEmptyRunOf", () => {
  const chip = (runId: string | null, question = "q") => ({ runId, field: "eval", question });
  const run = (over: Record<string, unknown> = {}) =>
    ({
      id: "run-1",
      status: "finished",
      total: 1840,
      progress: 1840,
      matched: 0,
      failed: 0,
      skipped: 0,
      error: null,
      priceUsd: 0.31,
      finishedAtMs: 1,
      ...over,
    }) as Parameters<typeof finishedEmptyRunOf>[0]["runs"][string];
  const find = ({
    chips = [chip("run-1")],
    runs = { "run-1": run() },
    queryText = 'eval:"q"',
  }: Partial<Parameters<typeof finishedEmptyRunOf>[0]> = {}) =>
    finishedEmptyRunOf({ chips, runs, queryText });

  /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
  it("reads the judged rows and the charge of a finished run that matched none", () => {
    expect(find()).toEqual({ judged: 1840, priceUsd: 0.31 });
  });

  /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
  it("counts only rows that got a verdict, not skipped or failed ones", () => {
    expect(find({ runs: { "run-1": run({ progress: 100, failed: 10, skipped: 20 }) } })).toEqual({
      judged: 70,
      priceUsd: 0.31,
    });
    expect(find({ runs: { "run-1": run({ progress: 10, skipped: 10 }) } })).toBeNull();
  });

  /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
  it.each([
    ["a run that matched something", { matched: 3 }],
    ["a run that asked no yes/no question", { matched: null }],
    ["a run that judged nothing", { progress: 0 }],
    ["a run still going", { status: "running" }],
    ["a failed run", { status: "failed" }],
  ])("is null for %s", (_name, over) => {
    expect(find({ runs: { "run-1": run(over) } })).toBeNull();
  });

  /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
  it("skips a chip with no run, and takes the next chip's finished run", () => {
    expect(find({ chips: [chip(null), chip("run-1", "other")] })).toMatchObject({ judged: 1840 });
    expect(find({ chips: [chip(null)] })).toBeNull();
  });

  /** @scenario "An empty table after a run with no matches says what was judged and what it cost" */
  it("does not blame a chip under NOT, which keeps every row it matched none of", () => {
    expect(find({ queryText: 'NOT eval:"q"' })).toBeNull();
  });
});

describe("skippedEmptyRunOf", () => {
  const chip = (runId: string | null, question = "q") => ({ runId, field: "eval", question });
  const run = (over: Record<string, unknown> = {}) =>
    ({
      id: "run-1",
      status: "finished",
      total: 10,
      progress: 10,
      matched: 0,
      failed: 0,
      skipped: 10,
      error: null,
      priceUsd: 0,
      finishedAtMs: 1,
      ...over,
    }) as Parameters<typeof skippedEmptyRunOf>[0]["runs"][string];
  const find = ({
    chips = [chip("run-1")],
    runs = { "run-1": run() },
    queryText = 'eval:"q"',
  }: Partial<Parameters<typeof skippedEmptyRunOf>[0]> = {}) =>
    skippedEmptyRunOf({ chips, runs, queryText });

  /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
  it("names the chip of a finished run whose every row was skipped", () => {
    expect(find()).toEqual({ chip: chip("run-1"), priceUsd: 0 });
    expect(find({ runs: { "run-1": run({ failed: 2, skipped: 8 }) } })).not.toBeNull();
  });

  /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
  it.each([
    ["a run with one row judged", { skipped: 9 }],
    ["a run that sent nothing", { progress: 0, skipped: 0 }],
    ["a run that only failed", { failed: 10, skipped: 0 }],
    ["a run still going", { status: "running" }],
    ["a failed run", { status: "failed" }],
  ])("is null for %s", (_name, over) => {
    expect(find({ runs: { "run-1": run(over) } })).toBeNull();
  });

  /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
  it("does not blame a chip under NOT", () => {
    expect(find({ queryText: 'NOT eval:"q"' })).toBeNull();
  });
});

describe("emptyContent for a run that skipped every row", () => {
  /** @scenario "An empty table after a run that skipped every row says it judged nothing" */
  it("says the eval judged nothing and links to Model Providers, never that nothing matches", () => {
    const content = emptyContent({
      activeLensId: "all-traces",
      hasFilters: true,
      rangeHours: 24,
      isJudging: false,
      skippedEmptyRun: { priceUsd: 0 },
    });
    expect(content.title).toBe("The Instant Eval judged nothing");
    expect(content.description).toContain("The judge skipped every row");
    expect(content.description).toContain("Nothing was charged.");
    expect(content.link).toEqual({
      label: "Open Model Providers",
      href: "/settings/model-providers",
    });
  });
});
