import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * @vitest-environment jsdom
 *
 * The refusals on the Explorer's `instant_eval` route: a popover over the chip, or a phrase.
 * @see specs/traces-v2/instant-eval-search.feature ("A refusal is a popover, never an error state")
 */
import { useFilterStore, useViewStore } from "../../../../../behavior/explorer.store.ts";
import { useInstantEvalRunStore } from "../../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import type { InstantEvalRoutePayload } from "../../../../../model/instant-eval-route.ts";
import { useInstantEvalRoute } from "../use-instant-eval-route.ts";

type MutateOptions = {
  onSuccess?: (result: unknown) => void;
  onError?: (error: unknown) => void;
};

const mutations = vi.hoisted(() => ({
  estimate: { mutate: vi.fn<(input: unknown, options: MutateOptions) => void>(), isPending: false },
  start: { mutate: vi.fn<(input: unknown, options: MutateOptions) => void>(), isPending: false },
  enable: { mutate: vi.fn<(input: unknown, options: MutateOptions) => void>(), isPending: false },
  assign: {
    mutate: vi.fn<(input: unknown, options: MutateOptions) => void>(),
    isPending: false,
    variables: undefined,
  },
  setAccess: vi.fn(),
  invalidateAccess: vi.fn(async () => undefined),
}));
vi.mock("../../../../../behavior/trace-api.ts", () => ({
  api: {
    instantEval: {
      estimate: { useMutation: () => mutations.estimate },
      start: { useMutation: () => mutations.start },
      enable: { useMutation: () => mutations.enable },
    },
    modelProvider: { setRoleAssignmentForScope: { useMutation: () => mutations.assign } },
    useUtils: () => ({
      instantEval: {
        access: { setData: mutations.setAccess, invalidate: mutations.invalidateAccess },
      },
    }),
  },
}));

const toast = vi.hoisted(() => vi.fn());
vi.mock("@langwatch/design-system/toaster", () => ({ toaster: { create: toast } }));

const payload: InstantEvalRoutePayload = {
  projectId: "project-1",
  sentence: "annoyed users",
  question: { instructions: "the user is annoyed" },
  target: "traces",
  otherQuery: "service:api",
  fallbackQuery: 'service:api AND "annoyed users"',
  timeRange: { from: 1_000, to: 2_000 },
};

/** The bar's query a refusal leaves: the route's chip beside the other terms. */
const CHIP_QUERY = 'service:api AND eval:"the user is annoyed"';

/** The last estimate request's callbacks. */
function estimateCallbacks(): MutateOptions {
  const call = mutations.estimate.mutate.mock.calls.at(-1);
  if (!call) throw new Error("the estimate was not requested");
  return call[1];
}

/** A tRPC client error carrying a handled payload, as the client reads it. */
function handledError({ code, meta = {} }: { code: string; meta?: Record<string, unknown> }) {
  return {
    message: code,
    data: { error: { code, meta, httpStatus: 402, fault: "customer", tips: [] } },
  };
}

beforeEach(() => {
  mutations.estimate.mutate.mockClear();
  mutations.start.mutate.mockClear();
  mutations.enable.mutate.mockClear();
  mutations.assign.mutate.mockClear();
  mutations.setAccess.mockClear();
  mutations.invalidateAccess.mockClear();
  toast.mockClear();
  useFilterStore.getState().clearAll();
});

describe("given the organization has spent its free budget", () => {
  /** @scenario "A spent free budget opens the budget popover and keeps the eval chip" */
  it("opens the budget popover over the eval chip, and closing it leaves the chip", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() =>
      estimateCallbacks().onError?.(
        handledError({
          code: "instant_eval_free_budget_exhausted",
          meta: { spentUsd: 1.04, budgetUsd: 1 },
        }),
      ),
    );

    expect(result.current.refusal).toEqual({ kind: "budget" });
    expect(useFilterStore.getState().queryText).toBe(CHIP_QUERY);

    act(() => result.current.dismissRefusal());

    expect(result.current.refusal).toBeNull();
    expect(useFilterStore.getState().queryText).toBe(CHIP_QUERY);
  });
});

describe("given the organization has used its monthly maximum", () => {
  it("opens the budget popover with the maximum the refusal carries", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() =>
      estimateCallbacks().onError?.(
        handledError({
          code: "instant_eval_free_budget_exhausted",
          meta: { spentUsd: 50.01, budgetUsd: 50, isMonthly: true },
        }),
      ),
    );

    expect(result.current.refusal).toEqual({ kind: "budget", monthlyMaximumUsd: 50 });
  });
});

describe("given the deployment has no classifier", () => {
  /** @scenario "A missing classifier opens the model popover and keeps the eval chip" */
  it.each([
    "instant_eval_classifier_unavailable",
    "instant_eval_classifier_not_configured",
    "instant_eval_not_enabled",
  ])("opens the model popover over the chip, with no phrase search (%s)", (code) => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => estimateCallbacks().onError?.(handledError({ code })));

    expect(result.current.refusal).toEqual({ kind: "model" });
    expect(useFilterStore.getState().queryText).toBe(CHIP_QUERY);

    act(() => result.current.dismissRefusal());

    expect(useFilterStore.getState().queryText).toBe(CHIP_QUERY);
  });
});

describe("given a refusal popover is open over a routed chip", () => {
  /** @scenario "Skip routes the words again with the eval option left out" */
  it("closes on Skip and hands the refused payload back for routing, once", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() =>
      estimateCallbacks().onError?.(handledError({ code: "instant_eval_classifier_unavailable" })),
    );

    let skipped: InstantEvalRoutePayload | null = null;
    act(() => {
      skipped = result.current.skipRefusal();
    });

    expect(result.current.refusal).toBeNull();
    expect(skipped).toEqual(payload);
    expect(result.current.skipRefusal()).toBeNull();
  });
});

describe("given the estimate fails for a reason the registry names", () => {
  /** @scenario "Any other refusal falls back to the phrase search" */
  it("shows the registry's copy and applies the phrase search", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() =>
      estimateCallbacks().onError?.(
        handledError({
          code: "instant_eval_row_cap_exceeded",
          meta: { requested: 200_000, cap: 10_000, plan: "free", maxCap: 100_000 },
        }),
      ),
    );

    expect(result.current.refusal).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "That's more rows than one run may judge",
        type: "warning",
      }),
    );
    expect(useFilterStore.getState().queryText).toBe(payload.fallbackQuery);
  });
});

describe("given the Instant Evals flag is off for the project", () => {
  /** @scenario "Instant Evals off for an enterprise organization open the contact-us popover" */
  it("opens the unreleased popover with no estimate, and dismissing it leaves the chip alone", () => {
    const typed = 'eval:"the user is annoyed"';
    useFilterStore.getState().applyQueryText(typed);
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: false }));

    act(() => result.current.onInstantEvalRoute(payload));

    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
    expect(result.current.refusal).toEqual({ kind: "unreleased" });

    act(() => result.current.dismissRefusal());

    expect(result.current.refusal).toBeNull();
    expect(useFilterStore.getState().queryText).toContain(typed);
  });
});

describe("given the Instant Evals flag read is still in flight", () => {
  /** @scenario "A flag read still in flight lets the submit reach the estimate" */
  it("lets the payload reach the estimate, opens nothing first, and a not_enabled refusal is the model popover", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));

    act(() => result.current.onInstantEvalRoute(payload));

    expect(mutations.estimate.mutate).toHaveBeenCalledTimes(1);
    expect(result.current.refusal).toBeNull();

    act(() => estimateCallbacks().onError?.(handledError({ code: "instant_eval_not_enabled" })));

    expect(result.current.refusal).toEqual({ kind: "model" });
  });
});

/** The last start request's callbacks. */
function startCallbacks(): MutateOptions {
  const call = mutations.start.mutate.mock.calls.at(-1);
  if (!call) throw new Error("no run was started");
  return call[1];
}

describe("given the router answered instant_eval", () => {
  /** @scenario "An Instant Eval route starts a run" */
  it("starts a run when the estimate is under the cost line and applies its eval chip", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => estimateCallbacks().onSuccess?.({ rows: 120, isRowsCapped: false, priceUsd: 0.1 }));

    expect(mutations.start.mutate).toHaveBeenCalledTimes(1);
    expect(result.current.confirmation).toBeNull();

    act(() => startCallbacks().onSuccess?.({ id: "run-1" }));

    const applied = useFilterStore.getState().queryText;
    expect(applied).toContain("service:api");
    expect(applied).toContain('eval:"the user is annoyed"');
  });

  /** @scenario "An Instant Eval route starts a run" */
  it("asks first instead of starting when the estimate is at or over the cost line", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() =>
      estimateCallbacks().onSuccess?.({ rows: 90_000, isRowsCapped: false, priceUsd: 0.5 }),
    );

    expect(mutations.start.mutate).not.toHaveBeenCalled();
    expect(result.current.confirmation).toMatchObject({ question: "the user is annoyed" });

    act(() => result.current.confirmRun());

    expect(mutations.start.mutate).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A run starts held to the maximum the dialog showed" */
  it("sends the maximum the estimate showed with the start, confirmed or started on its own", () => {
    for (const priceUsd of [0.1, 0.6249]) {
      mutations.start.mutate.mockClear();
      const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
      act(() => result.current.onInstantEvalRoute(payload));
      const estimate = { rows: 120, isRowsCapped: false, priceUsd, isPriceMaximum: true };
      act(() => estimateCallbacks().onSuccess?.(estimate));
      if (result.current.confirmation) act(() => result.current.confirmRun());

      expect(mutations.start.mutate.mock.calls[0]?.[0]).toMatchObject({
        confirmedMaxPriceUsd: priceUsd,
      });
    }
  });

  /** @scenario "A run starts held to the maximum the dialog showed" */
  it("sends no maximum for an estimate that showed a typical price", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => estimateCallbacks().onSuccess?.({ rows: 1, isRowsCapped: false, priceUsd: 0.5 }));
    act(() => result.current.confirmRun());

    expect(mutations.start.mutate.mock.calls.at(-1)?.[0]).not.toHaveProperty(
      "confirmedMaxPriceUsd",
    );
  });

  /** @scenario "An Instant Eval route starts a run" */
  it("still rebuilds the chip beside the other terms for a routed sentence", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => estimateCallbacks().onSuccess?.({ rows: 120, isRowsCapped: false, priceUsd: 0.1 }));
    act(() => startCallbacks().onSuccess?.({ id: "run-1" }));

    expect(useFilterStore.getState().queryText).toBe(CHIP_QUERY);
  });
});

describe("given a chip typed by hand under NOT", () => {
  const typed: InstantEvalRoutePayload = {
    ...payload,
    sentence: "the user is annoyed",
    otherQuery: "",
    fallbackQuery: 'NOT eval:"the user is annoyed"',
    typedQuery: 'NOT eval:"the user is annoyed"',
  };

  /** @scenario "A chip typed by hand starts its run on Enter" */
  it("keeps the NOT in the bar once the run starts", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(typed));
    act(() => estimateCallbacks().onSuccess?.({ rows: 120, isRowsCapped: false, priceUsd: 0.1 }));
    act(() => startCallbacks().onSuccess?.({ id: "run-1" }));

    expect(useFilterStore.getState().queryText).toBe('NOT eval:"the user is annoyed"');
  });

  /** @scenario "A chip typed by hand starts its run on Enter" */
  it("keeps the NOT under a refusal popover", () => {
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(typed));
    act(() =>
      estimateCallbacks().onError?.(handledError({ code: "instant_eval_classifier_unavailable" })),
    );

    expect(result.current.refusal).toEqual({ kind: "model" });
    expect(useFilterStore.getState().queryText).toBe('NOT eval:"the user is annoyed"');
  });

  /** @scenario "A pending chip under NOT is not judged yet" */
  it("drops the typed mark when the reader declines or closes the cost dialog", () => {
    useFilterStore.setState({ projectId: "project-1" });
    const mark = { projectId: "project-1", question: "the user is annoyed" };
    useInstantEvalRunStore.setState({ typedQuestions: {} });
    useInstantEvalRunStore.getState().markTyped(mark);
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() =>
      result.current.onInstantEvalRoute({ ...typed, newlyTypedQuestions: ["the user is annoyed"] }),
    );
    act(() =>
      estimateCallbacks().onSuccess?.({ rows: 90_000, isRowsCapped: false, priceUsd: 0.5 }),
    );
    // The dialog's Search-words button and its close both land on this one handler.
    act(() => result.current.searchWordsInstead());

    expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
    expect(useFilterStore.getState().queryText).toBe('NOT eval:"the user is annoyed"');
  });

  /** @scenario "A pending chip under NOT is not judged yet" */
  it("drops every mark the submit made on a declined dialog, not only the run's question", () => {
    useFilterStore.setState({ projectId: "project-1" });
    useInstantEvalRunStore.setState({ typedQuestions: {} });
    useInstantEvalRunStore.getState().markTyped({ projectId: "project-1", question: "b" });
    useInstantEvalRunStore
      .getState()
      .markTyped({ projectId: "project-1", question: typed.sentence });
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() =>
      result.current.onInstantEvalRoute({ ...typed, newlyTypedQuestions: [typed.sentence, "b"] }),
    );
    act(() =>
      estimateCallbacks().onSuccess?.({ rows: 90_000, isRowsCapped: false, priceUsd: 0.5 }),
    );
    act(() => result.current.searchWordsInstead());

    expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
  });

  /** @scenario "A pending chip under NOT is not judged yet" */
  it("drops the marks the submit made when the reader closes the refusal popover", () => {
    useFilterStore.setState({ projectId: "project-1" });
    useInstantEvalRunStore.setState({ typedQuestions: {} });
    useInstantEvalRunStore.getState().markTyped({ projectId: "project-1", question: "b" });
    useInstantEvalRunStore
      .getState()
      .markTyped({ projectId: "project-1", question: typed.sentence });
    // Instant Evals off: a legacy NOT eval:<evaluator name> meets the popover, no estimate.
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: false }));
    act(() =>
      result.current.onInstantEvalRoute({ ...typed, newlyTypedQuestions: [typed.sentence, "b"] }),
    );
    expect(result.current.refusal).not.toBeNull();

    act(() => result.current.dismissRefusal());

    expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
    expect(useFilterStore.getState().queryText).toBe('NOT eval:"the user is annoyed"');
  });

  /** @scenario "A pending chip under NOT is not judged yet" */
  it.each([
    ["the refusal popover", false],
    ["the cost dialog", true],
  ])("drops the marks the submit made when a later Enter supersedes %s", (_label, available) => {
    useFilterStore.setState({ projectId: "project-1" });
    useInstantEvalRunStore.setState({ typedQuestions: {} });
    useInstantEvalRunStore.getState().markTyped({ projectId: "project-1", question: "b" });
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: available }));
    act(() => result.current.onInstantEvalRoute({ ...typed, newlyTypedQuestions: ["b"] }));
    if (available) {
      act(() =>
        estimateCallbacks().onSuccess?.({ rows: 90_000, isRowsCapped: false, priceUsd: 0.5 }),
      );
    }

    act(() => result.current.abandonPendingRun());

    expect(useInstantEvalRunStore.getState().typedQuestions).toEqual({});
  });

  /** @scenario "A pending chip under NOT is not judged yet" */
  it("keeps a mark made before the submit when the reader closes the refusal popover", () => {
    useFilterStore.setState({ projectId: "project-1" });
    const mark = { projectId: "project-1", question: "the user is annoyed" };
    useInstantEvalRunStore.setState({ typedQuestions: {} });
    useInstantEvalRunStore.getState().markTyped(mark);
    const before = useInstantEvalRunStore.getState().typedQuestions;
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: false }));
    act(() => result.current.onInstantEvalRoute(typed));

    act(() => result.current.dismissRefusal());

    expect(useInstantEvalRunStore.getState().typedQuestions).toEqual(before);
  });

  /** @scenario "A pending chip under NOT is not judged yet" */
  it.each([
    ["a declined cost dialog", "decline"],
    ["a failed estimate", "error"],
  ])("keeps a mark made before the submit after %s", (_label, outcome) => {
    useFilterStore.setState({ projectId: "project-1" });
    const mark = { projectId: "project-1", question: "the user is annoyed" };
    useInstantEvalRunStore.setState({ typedQuestions: {} });
    useInstantEvalRunStore.getState().markTyped(mark);
    const before = useInstantEvalRunStore.getState().typedQuestions;
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    // A chip run on an earlier window, judged again on a new one: the submit added no mark.
    act(() => result.current.onInstantEvalRoute(typed));
    if (outcome === "decline") {
      act(() =>
        estimateCallbacks().onSuccess?.({ rows: 90_000, isRowsCapped: false, priceUsd: 0.5 }),
      );
      act(() => result.current.searchWordsInstead());
    } else {
      act(() => estimateCallbacks().onError?.(new Error("network")));
    }

    expect(useInstantEvalRunStore.getState().typedQuestions).toEqual(before);
  });

  /** @scenario "A chip typed by hand starts its run on Enter" */
  it("re-spells the chip in place, NOT kept, when the lens changed before the run started", () => {
    const lensId = useViewStore.getState().activeLensId;
    const { result } = renderHook(() => useInstantEvalRoute({ isInstantEvalAvailable: true }));
    act(() => result.current.onInstantEvalRoute(typed));
    act(() => estimateCallbacks().onSuccess?.({ rows: 120, isRowsCapped: false, priceUsd: 0.1 }));
    try {
      act(() => useViewStore.setState({ activeLensId: "conversations" }));
      act(() => startCallbacks().onSuccess?.({ id: "run-1" }));

      expect(useFilterStore.getState().queryText).toBe('NOT eval.trace:"the user is annoyed"');
    } finally {
      useViewStore.setState({ activeLensId: lensId });
    }
  });
});

/** The last request's input and callbacks on one mutation. */
function lastCall(mutation: { mutate: { mock: { calls: [unknown, MutateOptions][] } } }) {
  const call = mutation.mutate.mock.calls.at(-1);
  if (!call) throw new Error("the mutation was not requested");
  return { input: call[0], options: call[1] };
}

describe("given Instant Evals are off and the reader may not switch them on", () => {
  /** @scenario "A member who may not throw the switch is told to ask an admin" */
  it("opens the ask-admin popover, and Enable sends nothing", () => {
    const { result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "ask_admin" }),
    );
    act(() => result.current.onInstantEvalRoute(payload));

    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
    expect(result.current.refusal).toEqual({ kind: "ask_admin" });

    act(() => result.current.enableInstantEvals());
    expect(mutations.enable.mutate).not.toHaveBeenCalled();
  });

  /** @scenario "Instant Evals off for an enterprise organization open the contact-us popover" */
  it("opens the contact-us popover for an enterprise organization or an unknown offer", () => {
    for (const optInOffer of ["contact_us", undefined] as const) {
      const { result } = renderHook(() =>
        useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer }),
      );
      act(() => result.current.onInstantEvalRoute(payload));

      expect(result.current.refusal).toEqual({ kind: "unreleased" });
      act(() => result.current.enableInstantEvals());
    }
    expect(mutations.enable.mutate).not.toHaveBeenCalled();
  });
});

describe("given Instant Evals are off and the organization may run its own decision model", () => {
  let result: { readonly current: ReturnType<typeof useInstantEvalRoute> };

  beforeEach(() => {
    ({ result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "contact_us" }),
    ));
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => result.current.pickDecisionModel("azure/decisions:microsoft-decision-1"));
  });

  /** @scenario "The eval popover picks the project's own decision model in place" */
  it("pins the picked model on the project, closes the popover and estimates the held submit", () => {
    const assign = lastCall(mutations.assign);
    expect(assign.input).toEqual({
      scopeType: "PROJECT",
      scopeId: "project-1",
      role: "INSTANT_EVALS",
      model: "azure/decisions:microsoft-decision-1",
    });
    expect(mutations.enable.mutate).not.toHaveBeenCalled();

    act(() => assign.options.onSuccess?.({ ok: true }));

    expect(mutations.invalidateAccess).toHaveBeenCalledTimes(1);
    expect(result.current.refusal).toBeNull();
    expect(lastCall(mutations.estimate).input).toMatchObject({ projectId: "project-1" });
  });

  it("warns and keeps the popover when the server refuses the pick", () => {
    act(() => lastCall(mutations.assign).options.onError?.(new Error("forbidden")));

    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "warning" }));
    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
    expect(result.current.refusal).toEqual({ kind: "unreleased" });
  });
});

describe("given an eval chip refused on a self-hosted install", () => {
  /** @scenario "Each self-hosted refusal says what to do about it" */
  it.each(["not_in_license", "switched_off", "not_connected", "ask_operator"] as const)(
    "opens the %s popover, with no estimate and no switch",
    (offer) => {
      const { result } = renderHook(() =>
        useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: offer }),
      );
      act(() => result.current.onInstantEvalRoute(payload));

      expect(mutations.estimate.mutate).not.toHaveBeenCalled();
      expect(result.current.refusal).toEqual({ kind: offer });

      act(() => result.current.enableInstantEvals());
      expect(mutations.enable.mutate).not.toHaveBeenCalled();
    },
  );
});

describe("given Instant Evals are off for a self-serve organization", () => {
  /** @scenario "Instant Evals off for a self-serve organization open the enable popover" */
  it("opens the opt-in popover with no estimate, and dismissing it leaves the chip alone", () => {
    const typed = 'eval:"the user is annoyed"';
    useFilterStore.getState().applyQueryText(typed);
    const { result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "enable" }),
    );
    act(() => result.current.onInstantEvalRoute(payload));

    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
    expect(result.current.refusal).toEqual({ kind: "opt_in" });

    act(() => result.current.dismissRefusal());
    expect(result.current.refusal).toBeNull();
    expect(useFilterStore.getState().queryText).toContain(typed);
  });

  /** @scenario "Enable switches the organization on and the judgement goes ahead" */
  it("throws the switch, primes the access read, closes the popover and estimates the held submit", () => {
    const { result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "enable" }),
    );
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => result.current.enableInstantEvals());

    const enable = lastCall(mutations.enable);
    expect(enable.input).toEqual({ projectId: "project-1" });
    expect(mutations.estimate.mutate).not.toHaveBeenCalled();

    act(() =>
      enable.options.onSuccess?.({
        released: true,
        hostedReleased: true,
        offer: "enable",
        viaConnect: false,
      }),
    );

    expect(mutations.setAccess).toHaveBeenCalledWith(
      { projectId: "project-1" },
      { released: true, hostedReleased: true, offer: "enable", viaConnect: false },
    );
    expect(mutations.invalidateAccess).toHaveBeenCalledTimes(1);
    expect(result.current.refusal).toBeNull();
    expect(lastCall(mutations.estimate).input).toMatchObject({
      projectId: "project-1",
      question: { instructions: "the user is annoyed" },
    });
  });

  /** @scenario "A refused switch is a warning and the popover stays" */
  it("warns with the registry's words when the server refuses, and sends no estimate", () => {
    const { result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "enable" }),
    );
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => result.current.enableInstantEvals());
    act(() =>
      lastCall(mutations.enable).options.onError?.(handledError({ code: "permission_denied" })),
    );

    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "warning" }));
    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
    expect(result.current.refusal).toEqual({ kind: "opt_in" });
    expect(mutations.invalidateAccess).toHaveBeenCalled();
  });

  /** @scenario "A stale Enable says why the hosted model is off and stops offering Enable" */
  it("warns, asks access again and turns the popover into the own model one when not offered", () => {
    const { result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "enable" }),
    );
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => result.current.enableInstantEvals());
    act(() =>
      lastCall(mutations.enable).options.onError?.(
        handledError({
          code: "instant_eval_opt_in_not_offered",
          meta: { deployment: "hosted_off" },
        }),
      ),
    );

    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "LangWatch's hosted model is off for this organization",
      }),
    );
    expect(mutations.invalidateAccess).toHaveBeenCalled();
    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
    expect(result.current.refusal).toEqual({ kind: "unreleased" });
    expect(useFilterStore.getState().queryText).toBe(CHIP_QUERY);
  });

  /** @scenario "Enable switches the organization on and the judgement goes ahead" */
  it("drops a switch answered after the popover closed or a later submit, but keeps the access", () => {
    const { result } = renderHook(() =>
      useInstantEvalRoute({ isInstantEvalAvailable: false, optInOffer: "enable" }),
    );
    act(() => result.current.onInstantEvalRoute(payload));
    act(() => result.current.enableInstantEvals());
    const dismissed = lastCall(mutations.enable);
    act(() => result.current.dismissRefusal());
    act(() =>
      dismissed.options.onSuccess?.({
        released: true,
        hostedReleased: true,
        offer: "enable",
        viaConnect: false,
      }),
    );

    act(() => result.current.onInstantEvalRoute(payload));
    act(() => result.current.enableInstantEvals());
    const superseded = lastCall(mutations.enable);
    act(() => result.current.abandonPendingRun());
    act(() =>
      superseded.options.onSuccess?.({
        released: true,
        hostedReleased: true,
        offer: "enable",
        viaConnect: false,
      }),
    );

    expect(mutations.setAccess).toHaveBeenCalledTimes(2);
    expect(mutations.estimate.mutate).not.toHaveBeenCalled();
  });
});
