/**
 * @vitest-environment jsdom
 * The fallback a new judge starts with, read from the real access, flag and provider reads.
 */
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import { DEFAULT_MODEL } from "@langwatch/model-provider-contract";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useNewJudgeFallbackModel } from "../use-new-judge-fallback-model.ts";

type Read<T> = { data: T | undefined; isLoading: boolean; isError: boolean };

const reads = vi.hoisted(() => ({
  access: { data: undefined, isLoading: false, isError: false } as Read<{
    hostedReleased: boolean;
  }>,
  providers: { data: undefined, isLoading: false, isError: false } as Read<
    { provider: string; enabled: boolean; disabledAt: string | null }[]
  >,
  routed: true,
}));

vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "p1" }, organization: { id: "o1" } }),
}));
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: reads.routed, isLoading: false }),
}));
vi.mock("../evaluator-api.ts", () => ({
  evaluatorApi: {
    instantEval: { access: { useQuery: () => reads.access } },
    modelProvider: {
      listDecisionModelsForProject: {
        useQuery: () => ({ data: [], isLoading: false, isError: false }),
      },
      listAllForProjectForFrontend: { useQuery: () => reads.providers },
    },
  },
}));

const fallbackFor = (evaluatorType: string) =>
  renderHook(() => useNewJudgeFallbackModel({ evaluatorType })).result.current;

describe("useNewJudgeFallbackModel", () => {
  beforeEach(() => {
    reads.access = { data: { hostedReleased: true }, isLoading: false, isError: false };
    reads.providers = { data: [], isLoading: false, isError: false };
    reads.routed = true;
  });

  describe("given LangWatch Evals (preview) is released and the project has no provider", () => {
    /** @scenario A new project's LLM judge defaults to LangWatch Evals (preview) where it is released */
    it("falls back to LangWatch Evals (preview)", () => {
      expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(INSTANT_EVAL_JUDGE_MODEL_ID);
    });

    it("keeps today's default for an evaluator the hosted judge does not answer", () => {
      expect(fallbackFor("ragas/faithfulness").fallbackModel).toBe(DEFAULT_MODEL);
    });
  });

  /** @scenario A project with its own provider keeps today's default */
  it("keeps today's default when the project has an enabled chat provider", () => {
    reads.providers = {
      data: [{ provider: "openai", enabled: true, disabledAt: null }],
      isLoading: false,
      isError: false,
    };

    expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(DEFAULT_MODEL);
  });

  it("falls back to LangWatch Evals (preview) when the only provider is switched off", () => {
    reads.providers = {
      data: [{ provider: "openai", enabled: true, disabledAt: "2026-12-01T00:00:00Z" }],
      isLoading: false,
      isError: false,
    };

    expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(INSTANT_EVAL_JUDGE_MODEL_ID);
  });

  it("falls back to LangWatch Evals (preview) when the only provider serves no chat models", () => {
    reads.providers = {
      data: [{ provider: "typesafe", enabled: true, disabledAt: null }],
      isLoading: false,
      isError: false,
    };

    expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(INSTANT_EVAL_JUDGE_MODEL_ID);
  });

  it("does not wait on the provider list for an evaluator the hosted judge does not answer", () => {
    reads.providers = { data: undefined, isLoading: true, isError: false };

    expect(fallbackFor("ragas/faithfulness").isLoading).toBe(false);
  });

  it("keeps today's default when the provider list cannot be read", () => {
    reads.providers = { data: undefined, isLoading: false, isError: true };

    expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(DEFAULT_MODEL);
  });

  /** @scenario Where LangWatch Evals (preview) is not released the default is unchanged */
  it("keeps today's default when the hosted judge is not released or not named Evals", () => {
    reads.access = { data: { hostedReleased: false }, isLoading: false, isError: false };
    expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(DEFAULT_MODEL);

    reads.access = { data: { hostedReleased: true }, isLoading: false, isError: false };
    reads.routed = false;
    expect(fallbackFor("langevals/llm_boolean").fallbackModel).toBe(DEFAULT_MODEL);
  });

  it("reports loading while the provider list is read", () => {
    reads.providers = { data: undefined, isLoading: true, isError: false };

    expect(fallbackFor("langevals/llm_boolean").isLoading).toBe(true);
  });
});
