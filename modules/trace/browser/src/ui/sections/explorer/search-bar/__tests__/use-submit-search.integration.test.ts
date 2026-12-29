import type { ExplorerSearchClassification } from "@langwatch/instant-eval-contract";
import {
  instantEvalRunKey,
  queryWithoutInstantEvalChips,
  type RouteSearchResult,
} from "@langwatch/trace-contract";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * @vitest-environment jsdom
 *
 * What Enter does: each router answer lands where it belongs, and every
 * failure on the way is a phrase search rather than an error state.
 */
import { useFilterStore } from "../../../../../behavior/explorer.store.ts";
import { useInstantEvalRunStore } from "../../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import { useHasPendingNegatedEval } from "../../../../../features/instant-eval/behavior/use-has-pending-negated-eval.ts";
import { UNJUDGEABLE_NOT_COPY } from "../../../../../model/surely-instant-eval-chip.ts";
import { useSubmitSearch } from "../use-submit-search.ts";

type MutateOptions = {
  onSuccess?: (result: RouteSearchResult) => void;
  onError?: (error: unknown) => void;
};

const mutation = {
  mutate: vi.fn<(input: unknown, options: MutateOptions) => void>(),
  isPending: false,
};
type ClassifyOptions = {
  onSuccess?: (answer: ExplorerSearchClassification) => void;
  onError?: (error: unknown) => void;
};

/** What instantEval.classifySearch answers at once, or that it fails. */
const classification: { answer: ExplorerSearchClassification | "fails" } = {
  answer: { classified: null, isInstantEvalAvailable: true },
};
const classifyMutation = {
  mutate: vi.fn<(input: unknown, options: ClassifyOptions) => void>((_input, options) => {
    if (classification.answer === "fails") options.onError?.(new Error("classifier down"));
    else options.onSuccess?.(classification.answer);
  }),
  isPending: false,
};
vi.mock("../../../../../behavior/trace-api.ts", () => ({
  api: {
    traces: { routeSearch: { useMutation: () => mutation } },
    instantEval: { classifySearch: { useMutation: () => classifyMutation } },
  },
}));

const project = { current: { id: "project-1" } as { id: string } | undefined };
vi.mock("../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: project.current }),
}));

const toast = vi.hoisted(() => vi.fn());
vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: toast } }));

const handlers = {
  onLangy: vi.fn(),
  onInstantEval: vi.fn(),
  onSupersede: vi.fn(),
};

/** Whether the table reads `NOT eval:"question"` as not judged yet, as it would once submitted. */
function readsAsNotJudged(question: string): boolean {
  useFilterStore.setState({ debouncedQueryText: `NOT eval:"${question}"`, evalRuns: {} });
  return renderHook(() => useHasPendingNegatedEval()).result.current;
}

function renderSubmit(overrides: Partial<Parameters<typeof useSubmitSearch>[0]> = {}) {
  return renderHook(() =>
    useSubmitSearch({
      isLangyAvailable: true,
      isSamplePreview: false,
      isInstantEvalAvailable: true,
      ...handlers,
      ...overrides,
    }),
  );
}

/** The last call's input and the callbacks to answer it with. */
function lastCall(): { input: Record<string, unknown>; options: MutateOptions } {
  const call = mutation.mutate.mock.calls.at(-1);
  if (!call) throw new Error("routeSearch was not called");
  return { input: call[0] as Record<string, unknown>, options: call[1] };
}

beforeEach(() => {
  mutation.mutate.mockClear();
  classifyMutation.mutate.mockClear();
  classification.answer = { classified: null, isInstantEvalAvailable: true };
  handlers.onLangy.mockClear();
  handlers.onInstantEval.mockClear();
  handlers.onSupersede.mockClear();
  toast.mockClear();
  project.current = { id: "project-1" };
  useFilterStore.getState().clearAll();
  useFilterStore.setState({ searchNotice: null, instantEvalPaymentNotice: null });
  useFilterStore.setState({ activeLensId: "all-traces" });
  useInstantEvalRunStore.setState({ typedQuestions: {} });
  useFilterStore.setState({ projectId: "project-1" });
});

describe("given the text has only field:value terms", () => {
  describe("when Enter is pressed", () => {
    /** @scenario "Pressing Enter applies the query" */
    it("applies the query without calling the router", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("status:error AND model:gpt-5-mini"));
      expect(useFilterStore.getState().queryText).toBe("status:error AND model:gpt-5-mini");
      expect(mutation.mutate).not.toHaveBeenCalled();
    });

    /** @scenario "Enter on empty input clears the AST" */
    it("clears the query on empty text", () => {
      useFilterStore.getState().applyQueryText("status:error");
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("   "));
      expect(useFilterStore.getState().queryText).toBe("");
      expect(mutation.mutate).not.toHaveBeenCalled();
    });

    it("surfaces a parse error for text that does not parse", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('status:"unclosed'));
      expect(useFilterStore.getState().parseError).not.toBeNull();
      expect(mutation.mutate).not.toHaveBeenCalled();
    });
  });
});

describe("given the text has bare words", () => {
  describe("when Enter is pressed", () => {
    /** @scenario "Enter on a sentence asks the router" */
    it("calls the router with the text, the visible range, the applied query and the lens", () => {
      useFilterStore.getState().applyQueryText("model:gpt-5-mini");
      useFilterStore.getState().setTimeRange({ from: 1000, to: 2000, label: "Custom" });
      useFilterStore.setState({ activeLensId: "conversations" });
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("annoyed users"));
      expect(lastCall().input).toEqual({
        projectId: "project-1",
        text: "annoyed users",
        timeRange: { from: 1000, to: 2000 },
        activeQuery: "model:gpt-5-mini",
        lensId: "conversations",
        isLangyAvailable: true,
        isInstantEvalAvailable: true,
      });
      // Nothing lands on the store until the router answers.
      expect(useFilterStore.getState().queryText).toBe("model:gpt-5-mini");
    });
  });

  describe("when Instant Eval classifies the sentence first", () => {
    /** @scenario "The search bar asks Instant Eval to classify, then trace to route" */
    it("asks classifySearch with the search context, then hands the router its route and availability", () => {
      classification.answer = { classified: "instant_eval", isInstantEvalAvailable: true };
      useFilterStore.getState().applyQueryText("model:gpt-5-mini");
      useFilterStore.getState().setTimeRange({ from: 1000, to: 2000, label: "Custom" });
      const { result } = renderSubmit({ isLangyAvailable: false });
      act(() => result.current.submitSearch("frustrated users"));
      const search = {
        projectId: "project-1",
        text: "frustrated users",
        timeRange: { from: 1000, to: 2000 },
        activeQuery: "model:gpt-5-mini",
        lensId: "all-traces",
        isLangyAvailable: false,
      };
      expect(classifyMutation.mutate.mock.calls.at(-1)?.[0]).toEqual(search);
      expect(lastCall().input).toEqual({
        ...search,
        classified: "instant_eval",
        isInstantEvalAvailable: true,
      });
    });

    it("hands the router no classification when the label names no route", () => {
      classification.answer = { classified: "weather", isInstantEvalAvailable: false };
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("frustrated users"));
      expect(lastCall().input).not.toHaveProperty("classified");
      expect(lastCall().input.isInstantEvalAvailable).toBe(false);
    });

    /** @scenario "A classification the browser could not get still routes the sentence" */
    it("routes with no classification and no availability when classifySearch fails", () => {
      classification.answer = "fails";
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("frustrated users"));
      expect(lastCall().input).not.toHaveProperty("classified");
      expect(lastCall().input).not.toHaveProperty("isInstantEvalAvailable");
      expect(toast).not.toHaveBeenCalled();
    });
  });

  describe("when the sentence is a plain-language question", () => {
    it.each([
      "where did a member ask about cover their plan doesn't include?",
      "where did a member ask about cover that is not in their plan?",
    ])("sends %j to the router whole, with no parse error", (question) => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch(question));
      expect(lastCall().input.text).toBe(question);
      expect(useFilterStore.getState().parseError).toBeNull();
    });
  });

  describe("when the router answers filter", () => {
    /** @scenario "A sentence the filter language can express becomes chips" */
    it("applies the query and records the sentence for the notice", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("errors from gpt-4"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "filter",
          query: "status:error AND model:gpt-4*",
          decidedBy: "classifier",
        }),
      );
      expect(useFilterStore.getState().queryText).toBe("status:error AND model:gpt-4*");
      expect(useFilterStore.getState().lastAiTranslation).toEqual({
        projectId: "project-1",
        prompt: "errors from gpt-4",
        query: "status:error AND model:gpt-4*",
      });
    });
  });

  describe("when the router answers free_text", () => {
    /** @scenario "A literal phrase is searched as one phrase" */
    it("applies the phrase query", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("cannot connect to database"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "free_text",
          query: '"cannot connect to database"',
          decidedBy: "classifier",
        }),
      );
      expect(useFilterStore.getState().queryText).toBe('"cannot connect to database"');
      // The classifier's own answer, so there is nothing to explain.
      expect(useFilterStore.getState().searchNotice).toBeNull();
    });

    /** @scenario "Without a classifier or a model the words are searched as a phrase" */
    it("applies the phrase and says why it is one", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("annoyed users"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "free_text",
          query: '"annoyed users"',
          decidedBy: "fallback",
          fellBackFrom: "routing",
          modelTrouble: "no_model",
        }),
      );
      expect(useFilterStore.getState().queryText).toBe('"annoyed users"');
      expect(useFilterStore.getState().searchNotice).toEqual({
        projectId: "project-1",
        query: '"annoyed users"',
        interpretedAs: "free_text",
        modelTrouble: "no_model",
      });
    });
  });

  describe("when the router answers langy", () => {
    /** @scenario "A question for the assistant goes to Langy with the view attached" */
    it("hands the question to the Langy handler and leaves the query alone", () => {
      useFilterStore.getState().applyQueryText("status:error");
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("why did errors spike"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "langy",
          question: "why did errors spike",
          decidedBy: "classifier",
        }),
      );
      expect(handlers.onLangy).toHaveBeenCalledWith("why did errors spike");
      expect(useFilterStore.getState().queryText).toBe("status:error");
    });
  });

  describe("when the router answers instant_eval", () => {
    /** @scenario "A sentence that needs a judgement becomes an Instant Eval question" */
    it("hands the typed payload to the Instant Eval handler", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("annoyed users status:error"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "instant_eval",
          question: {
            instructions: "Does the user sound annoyed?",
            criteria: ["Complains", "Stays neutral"],
          },
          target: "traces",
          otherQuery: "status:error",
          fallbackQuery: 'status:error AND "annoyed users"',
          decidedBy: "classifier",
        }),
      );
      expect(handlers.onInstantEval).toHaveBeenCalledWith({
        projectId: "project-1",
        sentence: "annoyed users",
        question: {
          instructions: "Does the user sound annoyed?",
          criteria: ["Complains", "Stays neutral"],
        },
        target: "traces",
        otherQuery: "status:error",
        fallbackQuery: 'status:error AND "annoyed users"',
        timeRange: expect.objectContaining({
          from: expect.any(Number),
          to: expect.any(Number),
        }),
      });
    });
  });

  describe("when the router call fails", () => {
    /** @scenario "A model failure is a phrase search, not an error" */
    /** @scenario "A router call that fails says the words were searched instead" */
    it("searches the words as one phrase and says so", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("annoyed users status:error"));
      act(() => lastCall().options.onError?.(new Error("network")));
      expect(useFilterStore.getState().queryText).toBe('status:error AND "annoyed users"');
      expect(useFilterStore.getState().parseError).toBeNull();
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          description: expect.stringContaining("The words were searched as a phrase instead."),
        }),
      );
    });
  });

  describe("when a second Enter comes before the first answer", () => {
    it("ignores the stale answer", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch("first sentence"));
      const first = lastCall().options;
      act(() => result.current.submitSearch("second sentence"));
      act(() =>
        first.onSuccess?.({
          kind: "filter",
          query: "status:error",
          decidedBy: "classifier",
        }),
      );
      expect(useFilterStore.getState().queryText).toBe("");
    });
  });

  describe("when the page shows sample data", () => {
    it("searches the phrase locally without calling the router", () => {
      const { result } = renderSubmit({ isSamplePreview: true });
      act(() => result.current.submitSearch("annoyed users"));
      expect(mutation.mutate).not.toHaveBeenCalled();
      expect(useFilterStore.getState().queryText).toBe('"annoyed users"');
    });
  });
});

describe("given the text is an eval chip typed by hand", () => {
  describe("when no run has answered it", () => {
    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("applies the chip and hands the question, as written, to the Instant Eval handler", () => {
      useFilterStore.getState().setTimeRange({ from: 1000, to: 2000, label: "Custom" });
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('status:error AND eval:"the user is annoyed"'));
      // The chip is on screen while the run is arranged, so the reader sees
      // what they typed rather than an empty bar.
      expect(useFilterStore.getState().queryText).toBe(
        'status:error AND eval:"the user is annoyed"',
      );
      // No router and no model between Enter and the estimate: the reader
      // wrote the question, and the fallback keeps the chip where it is.
      expect(mutation.mutate).not.toHaveBeenCalled();
      expect(handlers.onInstantEval).toHaveBeenCalledWith({
        projectId: "project-1",
        sentence: "the user is annoyed",
        question: { instructions: "the user is annoyed" },
        target: "traces",
        otherQuery: "status:error",
        fallbackQuery: 'status:error AND eval:"the user is annoyed"',
        typedQuery: 'status:error AND eval:"the user is annoyed"',
        newlyTypedQuestions: ["the user is annoyed"],
        timeRange: { from: 1000, to: 2000 },
      });
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("marks the chip as typed here, so its rows read as not judged until a run answers", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('NOT eval:"the user is annoyed"'));
      expect(readsAsNotJudged("the user is annoyed")).toBe(true);
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("marks every chip of the query as typed, not only the one whose run starts", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"a" AND NOT eval:"b"'));
      expect(readsAsNotJudged("a")).toBe(true);
      expect(readsAsNotJudged("b")).toBe(true);
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("drops the mark when the reader skips the refused judgement, so the words were no eval", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"faithfulness"'));
      const refused = handlers.onInstantEval.mock.calls.at(-1)?.[0];
      act(() => result.current.submitWithoutInstantEval(refused));
      expect(readsAsNotJudged("faithfulness")).toBe(false);
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("drops every mark the skipped submit made, not only the refused run's question", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"a" AND NOT eval:"b"'));
      const refused = handlers.onInstantEval.mock.calls.at(-1)?.[0];
      act(() => result.current.submitWithoutInstantEval(refused));
      expect(readsAsNotJudged("a")).toBe(false);
      expect(readsAsNotJudged("b")).toBe(false);
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("keeps a sibling's mark made before the skipped submit, dropping only the new ones", () => {
      useInstantEvalRunStore.getState().markTyped({ projectId: "project-1", question: "b" });
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"a" AND NOT eval:"b"'));
      const refused = handlers.onInstantEval.mock.calls.at(-1)?.[0];
      act(() => result.current.submitWithoutInstantEval(refused));
      expect(readsAsNotJudged("a")).toBe(false);
      expect(readsAsNotJudged("b")).toBe(true);
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("keeps a mark made before the submit when the reader skips, as a chip run earlier", () => {
      const mark = { projectId: "project-1", question: "faithfulness" };
      useInstantEvalRunStore.getState().markTyped(mark);
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"faithfulness"'));
      const refused = handlers.onInstantEval.mock.calls.at(-1)?.[0];
      act(() => result.current.submitWithoutInstantEval(refused));
      expect(readsAsNotJudged("faithfulness")).toBe(true);
    });

    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("hands over the text as typed, so a NOT in front of the chip is not lost", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('NOT eval:"the user is annoyed"'));
      expect(handlers.onInstantEval).toHaveBeenCalledWith(
        expect.objectContaining({
          otherQuery: "",
          typedQuery: 'NOT eval:"the user is annoyed"',
        }),
      );
    });

    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("leaves a chip under an OR to be rebuilt, since its run judges only the other terms", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('status:error OR eval:"the user is annoyed"'));
      const run = handlers.onInstantEval.mock.calls.at(-1)?.[0];
      expect(run).toMatchObject({ otherQuery: "status:error" });
      expect(run).not.toHaveProperty("typedQuery");
    });

    /** @scenario "A NOT the run of a typed chip cannot answer is refused" */
    it.each([
      ['NOT eval:"the user is annoyed" OR status:error', true],
      ['NOT eval:"the user is annoyed" OR status:error', false],
      ['NOT (eval:"the user is annoyed" AND status:error)', true],
      ['NOT (eval:"the user is annoyed" AND status:error)', false],
    ])(
      "refuses %s submitted here before with a warning, not a rebuild (on: %s)",
      (queryText, isOn) => {
        useInstantEvalRunStore
          .getState()
          .markTyped({ projectId: "project-1", question: "the user is annoyed" });
        useFilterStore.getState().applyQueryText("model:gpt-5-mini");
        const { result } = renderSubmit({ isInstantEvalAvailable: isOn });
        act(() => result.current.submitSearch(queryText));
        expect(handlers.onInstantEval).not.toHaveBeenCalled();
        expect(mutation.mutate).not.toHaveBeenCalled();
        expect(useFilterStore.getState().queryText).toBe("model:gpt-5-mini");
        expect(toast).toHaveBeenCalledWith(
          expect.objectContaining({ ...UNJUDGEABLE_NOT_COPY, type: "warning" }),
        );
      },
    );

    /** @scenario "A NOT the run of a typed chip cannot answer is refused" */
    it("refuses a chip whose spelling forces a target, never submitted here", () => {
      const { result } = renderSubmit();
      act(() =>
        result.current.submitSearch('NOT eval.trace:"the user is annoyed" OR status:error'),
      );
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "This NOT cannot be judged as typed" }),
      );
    });

    /** @scenario "A NOT the run of a typed chip cannot answer is refused" */
    it("refuses a bare NOT whose question a sibling chip of the same submit judges, before any run", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('(NOT eval:"q" OR status:error) AND eval:"q"'));
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
      expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "This NOT cannot be judged as typed" }),
      );
    });

    /** @scenario "A NOT the run of a typed chip cannot answer is refused" */
    it("searches a bare chip never submitted here as an evaluator name, with no run or mark", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch("NOT eval:my_evaluator OR status:error"));
      expect(toast).not.toHaveBeenCalled();
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
      expect(useFilterStore.getState().queryText).toBe("NOT eval:my_evaluator OR status:error");
      expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
    });

    /** @scenario "A pending chip under NOT is not judged yet" */
    it("marks nothing on a submit that routes its words rather than judging the chip", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('eval:"the user is annoyed" AND frustrated users'));
      expect(mutation.mutate).toHaveBeenCalled();
      expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
    });

    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("keeps the typed text when only another chip is under an OR", () => {
      const { result } = renderSubmit();
      const queryText = 'NOT eval:"b" AND (status:error OR eval:"a")';
      act(() => result.current.submitSearch(queryText));
      expect(handlers.onInstantEval).toHaveBeenCalledWith(
        expect.objectContaining({ question: { instructions: "b" }, typedQuery: queryText }),
      );
    });

    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("judges the unit a target spelling asked for, whatever the lens shows", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('eval.conversation:"the user is annoyed"'));
      expect(handlers.onInstantEval).toHaveBeenCalledWith(
        expect.objectContaining({ target: "threads", otherQuery: "" }),
      );
    });

    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("keeps the other eval chips beside the filter the run judges", () => {
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('eval.llm:"wrong tool" AND eval:"annoyed"'));
      // The llm chip is pending too, so it is the first one started; the
      // annoyed chip stays in the other terms and starts on the next Enter.
      expect(handlers.onInstantEval).toHaveBeenCalledTimes(1);
      expect(handlers.onInstantEval).toHaveBeenCalledWith(
        expect.objectContaining({
          question: { instructions: "wrong tool" },
          otherQuery: 'eval:"annoyed"',
        }),
      );
    });

    it("keeps the run out of the sample preview, which has nothing to judge", () => {
      const { result } = renderSubmit({ isSamplePreview: true });
      act(() => result.current.submitSearch('eval:"the user is annoyed"'));
      expect(mutation.mutate).not.toHaveBeenCalled();
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
    });
  });

  describe("when a run already answered it", () => {
    /** @scenario "A chip typed by hand starts its run on Enter" */
    it("applies the chip and calls nothing", () => {
      const { timeRange } = useFilterStore.getState();
      useFilterStore.getState().registerEvalRun({
        key: instantEvalRunKey({
          question: "the user is annoyed",
          target: "traces",
          otherQuery: "",
          window: {
            from: timeRange.from,
            to: timeRange.to,
            ...(timeRange.presetId ? { presetId: timeRange.presetId } : {}),
          },
        }),
        runId: "run-1",
      });
      const { result } = renderSubmit();
      act(() => result.current.submitSearch('eval:"the user is annoyed"'));
      expect(mutation.mutate).not.toHaveBeenCalled();
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
      expect(useFilterStore.getState().queryText).toBe('eval:"the user is annoyed"');
    });

    /** @scenario "A NOT the run of a typed chip cannot answer is refused" */
    it.each([
      'NOT eval:"the user is annoyed" OR status:error',
      'eval:"b" AND (NOT eval:"the user is annoyed" OR status:error)',
    ])("still refuses %s when a run is registered under its key", (queryText) => {
      const { timeRange } = useFilterStore.getState();
      useFilterStore.getState().registerEvalRun({
        key: instantEvalRunKey({
          question: "the user is annoyed",
          target: "traces",
          otherQuery: queryWithoutInstantEvalChips(queryText),
          window: {
            from: timeRange.from,
            to: timeRange.to,
            ...(timeRange.presetId ? { presetId: timeRange.presetId } : {}),
          },
        }),
        runId: "run-1",
      });
      useFilterStore.getState().applyQueryText("model:gpt-5-mini");
      const { result } = renderSubmit();
      act(() => result.current.submitSearch(queryText));
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
      expect(useFilterStore.getState().queryText).toBe("model:gpt-5-mini");
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "This NOT cannot be judged as typed" }),
      );
    });
  });

  describe("given the Instant Evals flag is off for the project", () => {
    /** @scenario "Instant Evals held back open the contact-us popover" */
    it("hands the question to the Instant Eval handler and leaves the typed query unsearched", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"the user is annoyed"'));
      expect(mutation.mutate).not.toHaveBeenCalled();
      expect(handlers.onInstantEval).toHaveBeenCalledWith(
        expect.objectContaining({
          question: { instructions: "the user is annoyed" },
        }),
      );
      // Nothing is searched: the popover the handler opens explains why,
      // and the typed chip stays exactly where the reader left it.
      expect(useFilterStore.getState().queryText).toBe("");
    });

    /** @scenario "Instant Evals held back open the contact-us popover" */
    it("refuses a chip typed alongside a bare word the same way, before any request", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch('eval:"the user is annoyed" urgent'));
      // A bare word beside the chip is what makes this a sentence to
      // `splitBareWords` — the router route a plain sentence would otherwise
      // take is never reached: the unreleased chip is caught first.
      expect(mutation.mutate).not.toHaveBeenCalled();
      expect(handlers.onInstantEval).toHaveBeenCalledTimes(1);
      expect(handlers.onInstantEval).toHaveBeenCalledWith(
        expect.objectContaining({
          question: { instructions: "the user is annoyed" },
          otherQuery: "urgent",
        }),
      );
      // Nothing applied over the typed text either.
      expect(useFilterStore.getState().queryText).toBe("");
    });
  });
});

describe("given an Instant Eval estimate is still in flight", () => {
  describe("when the next submit is not a judgement", () => {
    /** @scenario "A new search supersedes a pending Instant Eval" */
    it("supersedes it, whatever the new text turns out to be", () => {
      const { result } = renderSubmit();

      act(() => result.current.submitSearch("status:error"));
      expect(handlers.onSupersede).toHaveBeenCalledTimes(1);

      act(() => result.current.submitSearch(""));
      expect(handlers.onSupersede).toHaveBeenCalledTimes(2);

      act(() => result.current.submitSearch("annoyed users"));
      expect(handlers.onSupersede).toHaveBeenCalledTimes(3);
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "free_text",
          query: '"annoyed users"',
          decidedBy: "classifier",
        }),
      );
      expect(handlers.onInstantEval).not.toHaveBeenCalled();
    });
  });
});

describe("given the reader pressed Skip on a refused judgement", () => {
  /** @scenario "Skip routes the words again with the eval option left out" */
  it("routes the sentence and its terms again with Instant Evals unavailable and no classifier", () => {
    const { result } = renderSubmit();
    act(() =>
      result.current.submitWithoutInstantEval({
        projectId: "project-1",
        sentence: "frustrated users",
        question: { instructions: "the user is frustrated" },
        target: "traces",
        otherQuery: "service:api",
        fallbackQuery: 'service:api AND "frustrated users"',
        timeRange: { from: 1_000, to: 2_000 },
      }),
    );

    expect(classifyMutation.mutate).not.toHaveBeenCalled();
    expect(lastCall().input).toMatchObject({
      text: "service:api AND frustrated users",
      isInstantEvalAvailable: false,
    });

    act(() =>
      lastCall().options.onSuccess?.({
        kind: "filter",
        query: "service:api AND label:frustrated",
        decidedBy: "model",
      }),
    );

    expect(useFilterStore.getState().queryText).toBe("service:api AND label:frustrated");
    expect(handlers.onInstantEval).not.toHaveBeenCalled();
  });

  it("keeps an OR between the other terms grouped when the words join them", () => {
    const { result } = renderSubmit();
    act(() =>
      result.current.submitWithoutInstantEval({
        projectId: "project-1",
        sentence: "frustrated users",
        question: { instructions: "the user is frustrated" },
        target: "traces",
        otherQuery: "service:api OR status:error",
        fallbackQuery: '(service:api OR status:error) AND "frustrated users"',
        timeRange: { from: 1_000, to: 2_000 },
      }),
    );

    expect(lastCall().input).toMatchObject({
      text: "(service:api OR status:error) AND frustrated users",
      isInstantEvalAvailable: false,
    });
  });
});

describe("given Instant Evals are unavailable and the router marks a sentence that would have been one", () => {
  describe.each([
    [
      "a filter",
      {
        kind: "filter",
        query: "status:error",
        decidedBy: "classifier",
        instantEvalUnavailable: true,
      } as RouteSearchResult,
      "status:error",
    ],
    [
      "a phrase",
      {
        kind: "free_text",
        query: '"is the user annoyed"',
        decidedBy: "classifier",
        instantEvalUnavailable: true,
      } as RouteSearchResult,
      '"is the user annoyed"',
    ],
  ])("when it answers %s", (_case, answer, applied) => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("applies the search and records the strip against the query it is about", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch("is the user annoyed"));
      act(() => lastCall().options.onSuccess?.(answer));

      expect(useFilterStore.getState().queryText).toBe(applied);
      expect(useFilterStore.getState().instantEvalPaymentNotice).toEqual({
        projectId: "project-1",
        query: applied,
      });
    });
  });

  describe("when the route carries no mark", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("records no strip", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch("payment declined"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "free_text",
          query: '"payment declined"',
          decidedBy: "classifier",
        }),
      );

      expect(useFilterStore.getState().instantEvalPaymentNotice).toBeNull();
    });
  });

  const noModelFallback = {
    kind: "free_text",
    query: '"is the user annoyed"',
    decidedBy: "fallback",
    fellBackFrom: "routing",
    modelTrouble: "no_model",
  } as const;

  describe("when a marked phrase also fell back because the model could not route it", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("shows only the Instant Evals strip, clearing a phrase strip left on the same query", () => {
      const { result } = renderSubmit({
        isInstantEvalAvailable: false,
        isInstantEvalPaymentRequired: true,
      });
      act(() => result.current.submitSearch("is the user annoyed"));
      act(() => lastCall().options.onSuccess?.(noModelFallback));
      expect(useFilterStore.getState().searchNotice).not.toBeNull();
      act(() => result.current.submitSearch("is the user annoyed"));
      act(() =>
        lastCall().options.onSuccess?.({ ...noModelFallback, instantEvalUnavailable: true }),
      );

      expect(useFilterStore.getState().searchNotice).toBeNull();
      expect(useFilterStore.getState().instantEvalPaymentNotice).toEqual({
        projectId: "project-1",
        query: '"is the user annoyed"',
      });
    });
  });

  describe("when the project is not released, so no payment strip can show", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("keeps the phrase strip that names the missing model", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch("is the user annoyed"));
      act(() =>
        lastCall().options.onSuccess?.({ ...noModelFallback, instantEvalUnavailable: true }),
      );

      expect(useFilterStore.getState().searchNotice).not.toBeNull();
    });
  });

  describe("when the same query is then submitted as a typed filter", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("clears the strip, since a typed filter was never a would-be Instant Eval", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      act(() => result.current.submitSearch("is the user annoyed"));
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "filter",
          query: "status:error",
          decidedBy: "classifier",
          instantEvalUnavailable: true,
        }),
      );
      act(() => result.current.submitSearch("status:error"));

      expect(useFilterStore.getState().queryText).toBe("status:error");
      expect(useFilterStore.getState().instantEvalPaymentNotice).toBeNull();
    });
  });

  describe("when a later search lands on the same query without the mark", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("clears the strip, which spoke for the earlier search", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: false });
      const filter = { kind: "filter", query: "status:error", decidedBy: "classifier" } as const;
      act(() => result.current.submitSearch("is the user annoyed"));
      act(() => lastCall().options.onSuccess?.({ ...filter, instantEvalUnavailable: true }));
      act(() => result.current.submitSearch("errors"));
      act(() => lastCall().options.onSuccess?.(filter));

      expect(useFilterStore.getState().instantEvalPaymentNotice).toBeNull();
    });
  });

  describe("when the reader pressed Skip, so the eval was closed by them, not by payment", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("records no strip even if the route carries the mark", () => {
      const { result } = renderSubmit({ isInstantEvalAvailable: true });
      act(() =>
        result.current.submitWithoutInstantEval({
          projectId: "project-1",
          sentence: "is the user annoyed",
          question: { instructions: "the user is annoyed" },
          target: "traces",
          otherQuery: "",
          fallbackQuery: '"is the user annoyed"',
          timeRange: { from: 1_000, to: 2_000 },
        }),
      );
      act(() =>
        lastCall().options.onSuccess?.({
          kind: "free_text",
          query: '"is the user annoyed"',
          decidedBy: "classifier",
          instantEvalUnavailable: true,
        }),
      );

      expect(useFilterStore.getState().instantEvalPaymentNotice).toBeNull();
    });
  });
});
