/**
 * The router when the browser brought no classification: the model decides.
 * Spec: specs/traces-v2/search.feature
 */
import { AiQueryProviderError } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import {
  TraceSearchRouterService,
  type TraceSearchRouterDeps,
} from "../trace-search-router.service.ts";
import {
  deps,
  input,
  NoModel,
  PROOF,
  PROTECTIONS,
  ProviderDisabled,
  RANGE,
} from "./trace-search-router.harness.ts";

const router = (deps: TraceSearchRouterDeps) => TraceSearchRouterService.create(deps);

describe("given no classification", () => {
  describe("when the model routes", () => {
    /** @scenario "Without the classifier the model decides and builds in one call" */
    it("uses the model's decision and merges explicit terms into its filter", async () => {
      const d = deps({
        routeWithModel: vi.fn(async () => ({
          route: "filter" as const,
          query: "status:error OR status:warning",
        })),
      });

      const result = await router(d).route(
        input({ text: "failing calls model:gpt-5-mini", isInstantEvalAvailable: true }),
      );

      expect(result).toEqual({
        kind: "filter",
        query: "model:gpt-5-mini AND (status:error OR status:warning)",
        decidedBy: "model",
      });
      expect(d.routeWithModel).toHaveBeenCalledWith({
        projectId: "project-1",
        authorization: PROOF,
        protections: PROTECTIONS,
        text: "failing calls",
        timeRange: RANGE,
        target: "traces",
        known: { evaluators: ["ragas/faithfulness"], events: ["thumbs_up_down"] },
        isLangyAvailable: true,
        isInstantEvalAvailable: true,
      });
    });

    it("returns the model's judge question on instant_eval", async () => {
      const d = deps({
        routeWithModel: vi.fn(async () => ({
          route: "instant_eval" as const,
          instructions: "Is the user annoyed?",
          criteria: ["yes", "no"] as [string, string],
        })),
      });

      const result = await router(d).route(input({ isInstantEvalAvailable: true }));

      expect(result).toMatchObject({
        kind: "instant_eval",
        question: { instructions: "Is the user annoyed?", criteria: ["yes", "no"] },
        fallbackQuery: '"annoyed users"',
        decidedBy: "model",
      });
    });

    it("returns langy on langy", async () => {
      const d = deps({ routeWithModel: vi.fn(async () => ({ route: "langy" as const })) });

      const result = await router(d).route(input());

      expect(result).toEqual({
        kind: "langy",
        question: "annoyed users",
        decidedBy: "model",
      });
    });
  });

  describe("when there is no model either", () => {
    /** @scenario "Without a classifier or a model the words are searched as a phrase" */
    it("searches the phrase and says a model is missing", async () => {
      const d = deps({
        routeWithModel: vi.fn(async () => {
          throw new NoModel();
        }),
      });

      const result = await router(d).route(input());

      expect(result).toEqual({
        kind: "free_text",
        query: '"annoyed users"',
        decidedBy: "fallback",
        fellBackFrom: "routing",
        modelTrouble: "no_model",
      });
    });
  });

  describe("when the only model belongs to a disabled provider", () => {
    /** @scenario "A model whose provider is disabled counts as no model" */
    it("searches the phrase and says no model is connected", async () => {
      const d = deps({
        routeWithModel: vi.fn(async () => {
          throw new ProviderDisabled();
        }),
      });

      const result = await router(d).route(input());

      expect(result).toEqual({
        kind: "free_text",
        query: '"annoyed users"',
        decidedBy: "fallback",
        fellBackFrom: "routing",
        modelTrouble: "no_model",
      });
    });
  });

  describe("when the model fails", () => {
    /** @scenario "A model failure is a phrase search, not an error" */
    it("searches the phrase and names the model as the failure", async () => {
      const d = deps({
        routeWithModel: vi.fn(async () => {
          throw new Error("502 from the provider");
        }),
      });

      const result = await router(d).route(input());

      expect(result).toEqual({
        kind: "free_text",
        query: '"annoyed users"',
        decidedBy: "fallback",
        fellBackFrom: "routing",
        modelTrouble: "model_failed",
      });
    });
  });

  describe("when the provider refuses the key", () => {
    /** @scenario "The router tells a refused key from other provider failures" */
    it.each([401, 403])("names a refused key on a %i", async (httpStatus) => {
      const d = deps({
        routeWithModel: vi.fn(async () => {
          throw new AiQueryProviderError({ httpStatus, keyRefused: true });
        }),
      });

      const result = await router(d).route(input());

      expect(result).toMatchObject({
        kind: "free_text",
        modelTrouble: "key_refused",
        modelErrorCode: "ai_query_provider_error",
      });
    });

    it("leaves a rate limit as a plain model failure", async () => {
      const d = deps({
        routeWithModel: vi.fn(async () => {
          throw new AiQueryProviderError({ httpStatus: 429 });
        }),
      });

      const result = await router(d).route(input());

      expect(result).toMatchObject({ modelTrouble: "model_failed" });
    });
  });

  describe("when the known signals cannot be listed", () => {
    it("routes without them", async () => {
      const d = deps({
        listKnownSignals: vi.fn(async () => {
          throw new Error("facets down");
        }),
      });

      const result = await router(d).route(input());

      expect(result).toMatchObject({ kind: "free_text" });
      expect(d.routeWithModel).toHaveBeenCalledWith(
        expect.objectContaining({ known: { evaluators: [], events: [] } }),
      );
    });
  });
});
