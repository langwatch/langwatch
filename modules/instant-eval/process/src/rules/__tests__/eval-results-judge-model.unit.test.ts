/**
 * The judge model a kept row records and recall keys on, for LangWatch's judge routed or not:
 * two judges never share an id, and the unrouted one keeps the id its old rows were kept under.
 * @see modules/instant-eval/specs/instant-eval-results.feature
 */
import { instantEvalJudgeModelOf } from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_JUDGE_MODEL_ID,
  type InstantEvalJudgeRouteRequest,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import { evalResultsJudgeModelOf } from "../eval-results-key.rules.ts";

const LANGWATCH = { kind: "langwatch" } as const;

function recordedOf(route?: InstantEvalJudgeRouteRequest): string {
  return evalResultsJudgeModelOf(
    instantEvalJudgeModelOf({ resolution: LANGWATCH, ...(route ? { route } : {}) }),
  );
}

describe("evalResultsJudgeModelOf", () => {
  describe("given LangWatch's judge unrouted, and routed on the search and llm_judge routes", () => {
    describe("when the judge model is read", () => {
      /** @scenario "A routed LangWatch judge records its route, an unrouted one the id it always had" */
      it("keeps LangWatch's id for the unrouted judge and gives each route an id of its own", () => {
        const unrouted = recordedOf();
        const search = recordedOf({ job: "search" });
        const llmJudge = recordedOf({ job: "llm_judge" });

        expect(unrouted).toBe(INSTANT_EVAL_JUDGE_MODEL_ID);
        expect(search).toBe(`${INSTANT_EVAL_JUDGE_MODEL_ID}/routed?job=search`);
        expect(llmJudge).toBe(`${INSTANT_EVAL_JUDGE_MODEL_ID}/routed?job=llm_judge`);
        expect(new Set([unrouted, search, llmJudge]).size).toBe(3);
      });
    });
  });

  describe("given one route sent with and without a mode", () => {
    it("records the mode, so the two never recall each other", () => {
      expect(recordedOf({ job: "llm_judge", mode: "accurate" })).toBe(
        `${INSTANT_EVAL_JUDGE_MODEL_ID}/routed?job=llm_judge&mode=accurate`,
      );
      expect(recordedOf({ job: "llm_judge", mode: "accurate" })).not.toBe(
        recordedOf({ job: "llm_judge" }),
      );
    });
  });

  describe("given one route carrying a text's own views and token count", () => {
    it("records the same id as the bare route: a text never splits its judge", () => {
      const withViews: InstantEvalJudgeRouteRequest = {
        job: "search",
        views: { text: "the customer is annoyed" },
        tokens: 7,
      };

      expect(recordedOf(withViews)).toBe(recordedOf({ job: "search" }));
    });
  });
});

describe("instantEvalJudgeModelOf", () => {
  describe("given a project on its own decision model, asked on a route", () => {
    it("is the own model: an own model is never routed", () => {
      expect(
        instantEvalJudgeModelOf({
          resolution: { kind: "own", model: "openai/decisions:gpt-6-luna" },
          route: { job: "search" },
        }),
      ).toEqual({ kind: "own", model: "openai/decisions:gpt-6-luna" });
    });
  });

  describe("given a project whose own decision model is unavailable", () => {
    it("is still the own model by its id, never LangWatch's judge", () => {
      expect(
        instantEvalJudgeModelOf({
          resolution: { kind: "own_unavailable", model: "azure/decisions:gpt-6-luna" },
        }),
      ).toEqual({ kind: "own", model: "azure/decisions:gpt-6-luna" });
    });
  });
});
