import { describe, expect, it } from "vitest";

import { filterChipsOf, neverMatchingValuesOf } from "../filter-chips.ts";

describe("filterChipsOf", () => {
  describe("given a keyed field stored nested under its key", () => {
    /** @scenario "A keyed filter chip names its key" */
    it("names the key beside the field", () => {
      expect(filterChipsOf({ "metadata.value": { plan: ["true"] } })).toEqual([
        {
          kind: "condition",
          id: "metadata.value:plan",
          label: "Metadata",
          keys: ["plan"],
          value: "true",
        },
      ]);
    });

    it("names the key and subkey of a doubly keyed field", () => {
      const [chip] = filterChipsOf({
        "events.metrics.value": { thumbs: { vote: ["1"] } },
      });
      expect(chip).toMatchObject({ keys: ["thumbs", "vote"], value: "1" });
    });
  });

  describe("given a keyed field stored as a bare list", () => {
    /** @scenario "A keyed filter stored without its key is flagged as never matching" */
    it("marks it unkeyed and shows the nested shape it needed", () => {
      expect(filterChipsOf({ "evaluations.passed": ["false"] })).toEqual([
        {
          kind: "unkeyed",
          id: "evaluations.passed",
          label: "Evaluation Passed",
          keyNoun: "monitor",
          example: '{"evaluations.passed":{"<monitorId>":["false"]}}',
        },
      ]);
    });
  });

  describe("given a stored condition no result can hold", () => {
    /** @scenario "A stored condition that can never match is flagged in the list and the view" */
    it("marks an unknown evaluation state and a reversed score range as unmatchable", () => {
      const chips = filterChipsOf({
        "evaluations.state": { "monitor-1": ["Error_Message", "error"] },
        "evaluations.score": { "monitor-1": { score: ["0.8", "0.2"] } },
      });
      expect(chips).toMatchObject([
        {
          keys: ["monitor-1"],
          value: "Error_Message, error",
          unmatchable: "Error_Message",
          othersMatch: true,
        },
        { keys: ["monitor-1", "score"], unmatchable: "0.8, 0.2", othersMatch: false },
      ]);
    });

    /** @scenario "A stored condition that can never match is flagged in the list and the view" */
    it("names an empty stored state as (empty), and leaves a condition with a live state out of the list warning", () => {
      expect(filterChipsOf({ "evaluations.state": { "monitor-1": [""] } })).toMatchObject([
        { unmatchable: "(empty)", othersMatch: false },
      ]);
      expect(
        neverMatchingValuesOf({ "evaluations.state": { "monitor-1": ["Error_Message", "error"] } }),
      ).toEqual([]);
      expect(neverMatchingValuesOf({ "evaluations.state": { "monitor-1": [""] } })).toEqual([
        "(empty)",
      ]);
    });

    it("leaves a canonical state and a range that holds unmarked", () => {
      const chips = filterChipsOf({
        "evaluations.state": { "monitor-1": ["error"] },
        "evaluations.score": { "monitor-1": { score: ["0.2", "0.8"] } },
      });
      expect(chips.map((chip) => "unmatchable" in chip)).toEqual([false, false]);
    });
  });

  describe("given an unkeyed field", () => {
    it("shows its registry name and values", () => {
      expect(filterChipsOf('{"spans.model":["gpt-5","gpt-5-mini"]}')).toEqual([
        {
          kind: "condition",
          id: "spans.model",
          label: "Model",
          keys: [],
          value: "gpt-5, gpt-5-mini",
        },
      ]);
    });
  });

  describe("given empty lists or malformed JSON", () => {
    it("shows no chip", () => {
      expect(filterChipsOf({ "spans.model": [] })).toEqual([]);
      expect(filterChipsOf("{not json")).toEqual([]);
    });
  });
});
