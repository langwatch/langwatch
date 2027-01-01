/**
 * The Explorer's handler for the `instant_eval` route: a known run is reused,
 * else an estimate decides between an auto-start and the dialog, a started run
 * becomes an `eval` chip, and a refusal is a popover over the chip; only Skip searches another way.
 * @see specs/traces-v2/instant-eval-search.feature
 */

import { toaster } from "@langwatch/design-system/toaster";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import {
  type ExplorerInstantEvalEstimate,
  type ExplorerInstantEvalOptInAccess,
  combineQueries,
  instantEvalChipText,
  instantEvalChipsOf,
  instantEvalRunKey,
  queryWithInstantEvalChipRetargeted,
  queryWithoutInstantEvalChips,
} from "@langwatch/trace-contract";
import { type RefObject, useCallback, useRef, useState } from "react";

import { useFilterStore, useViewStore } from "../../../../behavior/explorer.store.ts";
import { api } from "../../../../behavior/trace-api.ts";
import { unmarkNewlyTyped } from "../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import type { InstantEvalRoutePayload } from "../../../../model/instant-eval-route.ts";
import { explainAnyError } from "../../errors/index.ts";
import type { InstantEvalConfirmation } from "../instant-eval-confirm-dialog.tsx";
import { type InstantEvalRefusal, isSelfHostedRefusal } from "../instant-eval-refusal-popover.tsx";

/**
 * Under this estimate a run starts on its own; at or over it, the dialog
 * asks first. In United States dollars.
 */
const INSTANT_EVAL_AUTO_RUN_USD = 0.5;

/**
 * The refusals that get a popover of their own rather than the registry's copy. A submit made
 * while the flag read is in flight can come back `not_enabled`, which is the model popover too.
 */
function refusalOf({ error }: { error: unknown }): InstantEvalRefusal | null {
  const handled = readHandledError(error);
  if (!handled) return null;
  if (handled.code === "instant_eval_free_budget_exhausted") {
    const { isMonthly, budgetUsd } = handled.meta;
    const isMaximum = isMonthly === true && typeof budgetUsd === "number";
    return { kind: "budget", ...(isMaximum ? { monthlyMaximumUsd: budgetUsd } : {}) };
  }
  if (
    handled.code === "instant_eval_not_enabled" ||
    handled.code === "instant_eval_classifier_not_configured" ||
    handled.code === "instant_eval_classifier_unavailable"
  ) {
    return { kind: "model" };
  }
  return null;
}

interface InstantEvalRouteState {
  onInstantEvalRoute: (payload: InstantEvalRoutePayload) => void;
  /**
   * Drops an estimate or a start still in flight, and closes the dialog and the popover with
   * it. Called at the head of every submit, so an estimate from the search before cannot come
   * back and put its chip over the new one.
   */
  abandonPendingRun: () => void;
  /** The dialog's content while the cost rule asks, or null. */
  confirmation: InstantEvalConfirmation | null;
  confirmRun: () => void;
  /** The phrase search, from the dialog. */
  searchWordsInstead: () => void;
  /** The popover's content while a refusal is shown, or null. */
  refusal: InstantEvalRefusal | null;
  /** Closes the popover and leaves the eval chip in the bar. */
  dismissRefusal: () => void;
  /** Closes the popover and hands back the refused payload, for the caller to route again. */
  skipRefusal: () => InstantEvalRoutePayload | null;
  /** Throws the organization's switch, then routes the held submit. */
  enableInstantEvals: () => void;
  isEnabling: boolean;
  /** Saves a decision model as the project's Instant Evals default, then routes the held submit. */
  pickDecisionModel: (model: string) => void;
  /** The model being saved, or null. */
  pickingDecisionModel: string | null;
  isEstimating: boolean;
  isStarting: boolean;
}

/** The payload the open dialog or popover is about. */
interface PendingRoute {
  payload: InstantEvalRoutePayload;
  key: string;
  /** The maximum the estimate showed, which the run is held to; absent where it showed none. */
  confirmedMaxPriceUsd?: number;
}

/**
 * The run request the estimate and the start both send. The eval chips
 * already in the bar are left out of the scope: a second question judges the
 * rows the first one did, and the two chips intersect when the list is read.
 */
function runInput(payload: InstantEvalRoutePayload) {
  return {
    projectId: payload.projectId,
    target: payload.target,
    filter: queryWithoutInstantEvalChips(payload.otherQuery),
    window: { from: payload.timeRange.from, to: payload.timeRange.to },
    question: {
      instructions: payload.question.instructions,
      ...(payload.question.criteria ? { criteria: payload.question.criteria } : {}),
    },
  };
}

/** The key a route's run is registered under, with the window's preset. */
function routeRunKey({
  payload,
  presetId,
}: {
  payload: InstantEvalRoutePayload;
  presetId: string | undefined;
}): string {
  return instantEvalRunKey({
    question: payload.question.instructions,
    target: payload.target,
    otherQuery: queryWithoutInstantEvalChips(payload.otherQuery),
    window: {
      from: payload.timeRange.from,
      to: payload.timeRange.to,
      ...(presetId ? { presetId } : {}),
    },
  });
}

/**
 * The typed text, its chip re-spelled for the run's target when a lens switch
 * since Enter would read it as another one; undefined when no chip reads so.
 */
function typedQueryForLens({
  payload,
  lensId,
}: {
  payload: InstantEvalRoutePayload;
  lensId: string | undefined;
}): string | undefined {
  const { typedQuery, target } = payload;
  if (typedQuery === undefined) return undefined;
  const question = payload.question.instructions;
  const wanted = question.replace(/\s+/g, " ").trim();
  const readsAsTarget = (queryText: string) =>
    instantEvalChipsOf({ queryText, lensId }).some(
      (chip) => chip.target === target && chip.question.replace(/\s+/g, " ").trim() === wanted,
    );
  if (readsAsTarget(typedQuery)) return typedQuery;
  const respelled = queryWithInstantEvalChipRetargeted({
    queryText: typedQuery,
    question,
    target,
    lensId,
  });
  return readsAsTarget(respelled) ? respelled : undefined;
}

/** The bar's query with the route's eval chip in it: what a refusal leaves for the reader. */
function pendingChipQuery(payload: InstantEvalRoutePayload): string {
  if (payload.typedQuery !== undefined) return payload.typedQuery;
  return combineQueries({
    base: payload.otherQuery,
    addition: instantEvalChipText({
      question: payload.question.instructions,
      target: payload.target,
      lensId: useViewStore.getState().activeLensId,
    }),
  });
}

/** The maximum an estimate showed, as the start sends it; nothing for a typical price. */
function confirmedMaximumOf({
  isPriceMaximum,
  priceUsd,
}: Pick<ExplorerInstantEvalEstimate, "isPriceMaximum" | "priceUsd">): Pick<
  PendingRoute,
  "confirmedMaxPriceUsd"
> {
  return isPriceMaximum ? { confirmedMaxPriceUsd: priceUsd } : {};
}

/** What the dialog shows when the estimate is at or over the auto-run line. */
function confirmationOf({
  payload,
  estimate,
}: {
  payload: InstantEvalRoutePayload;
  estimate: {
    rows: number;
    isRowsCapped: boolean;
    priceUsd: number;
    isPriceMaximum?: boolean;
    freeBudgetRemainingUsd?: number;
    isFreeBudgetMonthly?: boolean;
  };
}): InstantEvalConfirmation {
  return {
    question: payload.question.instructions,
    ...(payload.question.criteria ? { criteria: payload.question.criteria } : {}),
    rows: estimate.rows,
    isRowsCapped: estimate.isRowsCapped,
    priceUsd: estimate.priceUsd,
    ...(estimate.isPriceMaximum ? { isPriceMaximum: true } : {}),
    ...(estimate.freeBudgetRemainingUsd === undefined
      ? {}
      : { freeBudgetRemainingUsd: estimate.freeBudgetRemainingUsd }),
    ...(estimate.isFreeBudgetMonthly ? { isFreeBudgetMonthly: true } : {}),
  };
}

/** The dialog and the popover: what is shown, and the way out of both. */
function useInstantEvalOutcome(): {
  confirmation: InstantEvalConfirmation | null;
  setConfirmation: (value: InstantEvalConfirmation | null) => void;
  refusal: InstantEvalRefusal | null;
  setRefusal: (value: InstantEvalRefusal | null) => void;
  pendingRef: RefObject<PendingRoute | null>;
  refusedRef: RefObject<InstantEvalRoutePayload | null>;
  holdRefused: (payload: InstantEvalRoutePayload) => void;
  searchWordsInstead: () => void;
  refuse: (args: { error: unknown }) => void;
} {
  const applyQueryText = useFilterStore((s) => s.applyQueryText);
  const [confirmation, setConfirmation] = useState<InstantEvalConfirmation | null>(null);
  const [refusal, setRefusal] = useState<InstantEvalRefusal | null>(null);
  // A later Enter supersedes the open dialog or popover rather than racing it.
  const pendingRef = useRef<PendingRoute | null>(null);
  // The payload the open popover refused, kept for Skip to route again.
  const refusedRef = useRef<InstantEvalRoutePayload | null>(null);

  // The chip stays in the bar under the popover; nothing is searched until Skip.
  const holdRefused = useCallback(
    (payload: InstantEvalRoutePayload) => {
      refusedRef.current = payload;
      applyQueryText(pendingChipQuery(payload));
    },
    [applyQueryText],
  );

  const searchWordsInstead = useCallback(() => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setConfirmation(null);
    setRefusal(null);
    if (!pending) return;
    // Declined or closed, as Skip: a mark this submit made goes, one made earlier stays.
    unmarkNewlyTyped({
      projectId: useFilterStore.getState().projectId ?? "",
      questions: pending.payload.newlyTypedQuestions,
    });
    applyQueryText(pending.payload.fallbackQuery);
  }, [applyQueryText]);

  const refuse = useCallback(
    ({ error }: { error: unknown }) => {
      setConfirmation(null);
      const popover = refusalOf({ error });
      if (popover) {
        const pending = pendingRef.current;
        pendingRef.current = null;
        if (pending) holdRefused(pending.payload);
        setRefusal(popover);
        return;
      }
      // Any other refusal: the registry's words, and the phrase search.
      const { title, description } = explainAnyError(error);
      toaster.create({
        title,
        ...(description ? { description } : {}),
        type: "warning",
      });
      searchWordsInstead();
    },
    [holdRefused, searchWordsInstead],
  );

  return {
    confirmation,
    setConfirmation,
    refusal,
    setRefusal,
    pendingRef,
    refusedRef,
    holdRefused,
    searchWordsInstead,
    refuse,
  };
}

/** Starts a run and, when it is accepted, puts its chip in the bar. */
function useInstantEvalStarter({
  outcome,
  seqRef,
}: {
  outcome: ReturnType<typeof useInstantEvalOutcome>;
  seqRef: RefObject<number>;
}): {
  isStarting: boolean;
  applyChip: (args: PendingRoute & { runId: string }) => void;
  startRun: (args: PendingRoute & { seq: number }) => void;
} {
  const start = api.instantEval.start.useMutation();
  const applyQueryText = useFilterStore((s) => s.applyQueryText);
  const registerEvalRun = useFilterStore((s) => s.registerEvalRun);
  const recordSearchNotice = useFilterStore((s) => s.recordSearchNotice);
  const { pendingRef, setConfirmation, refuse } = outcome;

  const applyChip = useCallback(
    ({ payload, key, runId }: PendingRoute & { runId: string }) => {
      const lensId = useViewStore.getState().activeLensId;
      registerEvalRun({ key, runId });
      // A chip typed by hand goes back as typed, so a `NOT` in front of it stays.
      applyQueryText(
        typedQueryForLens({ payload, lensId }) ??
          combineQueries({
            base: payload.otherQuery,
            addition: instantEvalChipText({
              question: payload.question.instructions,
              target: payload.target,
              lensId,
            }),
          }),
      );
      if (!payload.modelTrouble) return;
      // Against the text the store settled on: the strip shows while the bar holds it.
      recordSearchNotice({
        projectId: payload.projectId,
        query: useFilterStore.getState().queryText,
        interpretedAs: "instant_eval",
        modelTrouble: payload.modelTrouble,
        ...(payload.modelErrorCode ? { modelErrorCode: payload.modelErrorCode } : {}),
      });
    },
    [applyQueryText, recordSearchNotice, registerEvalRun],
  );

  const startRun = useCallback(
    ({ payload, key, seq, confirmedMaxPriceUsd }: PendingRoute & { seq: number }) => {
      const confirmed = confirmedMaxPriceUsd === undefined ? {} : { confirmedMaxPriceUsd };
      start.mutate(
        { ...runInput(payload), ...confirmed },
        {
          onSuccess: (run) => {
            if (seq !== seqRef.current) return;
            pendingRef.current = null;
            setConfirmation(null);
            applyChip({ payload, key, runId: run.id });
          },
          onError: (error) => {
            if (seq !== seqRef.current) return;
            refuse({ error });
          },
        },
      );
    },
    [applyChip, pendingRef, refuse, seqRef, setConfirmation, start],
  );

  return { isStarting: start.isPending, applyChip, startRun };
}

/** A switch or a pick landed: drop the popover and route the held submit, unless dismissed. */
function resumeHeld({
  seq,
  seqRef,
  held,
  heldRef,
  setRefusal,
  route,
}: {
  seq: number;
  seqRef: RefObject<number>;
  held: InstantEvalRoutePayload;
  heldRef: RefObject<InstantEvalRoutePayload | null>;
  setRefusal: (refusal: InstantEvalRefusal | null) => void;
  route: (args: { payload: InstantEvalRoutePayload; seq: number }) => void;
}): void {
  if (seq !== seqRef.current) return;
  heldRef.current = null;
  setRefusal(null);
  route({ payload: held, seq });
}

/** A refused switch or pick is a warning and the popover stays, unless dismissed since. */
function warnIfCurrent({
  seq,
  seqRef,
  error,
}: {
  seq: number;
  seqRef: RefObject<number>;
  error: unknown;
}): void {
  if (seq !== seqRef.current) return;
  const { title, description } = explainAnyError(error);
  toaster.create({ title, ...(description ? { description } : {}), type: "warning" });
}

/**
 * The organization's switch from the `opt_in` popover: on success the access read is primed and
 * the held submit is routed; a refusal is a warning and the popover stays. Dismissing drops the
 * held submit and bumps the sequence, so a late answer to the switch routes nothing.
 */
function useInstantEvalSwitch({
  heldRef,
  seqRef,
  route,
  outcome,
}: {
  heldRef: RefObject<InstantEvalRoutePayload | null>;
  seqRef: RefObject<number>;
  route: (args: { payload: InstantEvalRoutePayload; seq: number }) => void;
  outcome: Pick<
    ReturnType<typeof useInstantEvalOutcome>,
    "refusal" | "setRefusal" | "pendingRef" | "refusedRef"
  >;
}): {
  enableInstantEvals: () => void;
  pickDecisionModel: (model: string) => void;
  pickingDecisionModel: string | null;
  dismissRefusal: () => void;
  skipRefusal: () => InstantEvalRoutePayload | null;
  isEnabling: boolean;
} {
  const enable = api.instantEval.enable.useMutation();
  const assign = api.modelProvider.setRoleAssignmentForScope.useMutation();
  const utils = api.useUtils();
  const { refusal, setRefusal, pendingRef, refusedRef } = outcome;

  const pickDecisionModel = useCallback(
    (model: string) => {
      const held = heldRef.current;
      if (!held || refusal?.kind !== "unreleased") return;
      const seq = ++seqRef.current;
      assign.mutate(
        { scopeType: "PROJECT", scopeId: held.projectId, role: "INSTANT_EVALS", model },
        {
          onSuccess: () => {
            void utils.instantEval.access.invalidate();
            resumeHeld({ seq, seqRef, held, heldRef, setRefusal, route });
          },
          onError: (error) => warnIfCurrent({ seq, seqRef, error }),
        },
      );
    },
    [assign, heldRef, refusal, route, seqRef, setRefusal, utils],
  );

  // The switch answers the opt-in popover only; the picker answers the unreleased one.
  const enableInstantEvals = useCallback(() => {
    const held = heldRef.current;
    if (!held || refusal?.kind !== "opt_in") return;
    const seq = ++seqRef.current;
    enable.mutate(
      { projectId: held.projectId },
      {
        onSuccess: (access) => {
          utils.instantEval.access.setData({ projectId: held.projectId }, access);
          void utils.instantEval.access.invalidate();
          resumeHeld({ seq, seqRef, held, heldRef, setRefusal, route });
        },
        onError: (error) => {
          // The cached offer may be stale (the hosted switch went off since the page loaded).
          void utils.instantEval.access.invalidate();
          warnIfCurrent({ seq, seqRef, error });
          if (seq !== seqRef.current) return;
          // No switch is offered any more: the popover asks for an own decision model instead.
          if (readHandledError(error)?.code === "instant_eval_opt_in_not_offered") {
            setRefusal({ kind: "unreleased" });
          }
        },
      },
    );
  }, [enable, heldRef, refusal, route, seqRef, setRefusal, utils]);

  const skipRefusal = useCallback(() => {
    seqRef.current += 1;
    heldRef.current = null;
    pendingRef.current = null;
    setRefusal(null);
    const refused = refusedRef.current;
    refusedRef.current = null;
    return refused;
  }, [heldRef, pendingRef, refusedRef, seqRef, setRefusal]);

  // Closed, as Skip or a decline: a mark this submit made goes, one made earlier stays.
  const dismissRefusal = useCallback(() => {
    const refused = skipRefusal();
    unmarkNewlyTyped({
      projectId: useFilterStore.getState().projectId ?? "",
      questions: refused?.newlyTypedQuestions,
    });
  }, [skipRefusal]);

  return {
    enableInstantEvals,
    pickDecisionModel,
    pickingDecisionModel: assign.isPending ? (assign.variables?.model ?? null) : null,
    dismissRefusal,
    skipRefusal,
    isEnabling: enable.isPending,
  };
}

/** The refusal an organization without Instant Evals meets; a self-hosted install, its reason. */
function unreleasedRefusalOf(
  optInOffer: ExplorerInstantEvalOptInAccess["offer"] | undefined,
): InstantEvalRefusal {
  if (optInOffer === "enable") return { kind: "opt_in" };
  if (optInOffer === "ask_admin") return { kind: "ask_admin" };
  if (isSelfHostedRefusal(optInOffer)) return { kind: optInOffer };
  return { kind: "unreleased" };
}

/**
 * Refused before any estimate goes out; with nothing pending, closing only closes. Only the switch
 * and the decision model picker have a submit to run afterwards, so only they hold the payload.
 */
function refuseUnreleased({
  payload,
  optInOffer,
  heldRef,
  outcome,
}: {
  payload: InstantEvalRoutePayload;
  optInOffer: ExplorerInstantEvalOptInAccess["offer"] | undefined;
  heldRef: RefObject<InstantEvalRoutePayload | null>;
  outcome: Pick<
    ReturnType<typeof useInstantEvalOutcome>,
    "pendingRef" | "setConfirmation" | "setRefusal" | "holdRefused"
  >;
}): void {
  outcome.pendingRef.current = null;
  outcome.setConfirmation(null);
  const refusal = unreleasedRefusalOf(optInOffer);
  const resumes = refusal.kind === "opt_in" || refusal.kind === "unreleased";
  heldRef.current = resumes ? payload : null;
  outcome.holdRefused(payload);
  outcome.setRefusal(refusal);
}

export function useInstantEvalRoute({
  isInstantEvalAvailable,
  optInOffer,
}: {
  isInstantEvalAvailable: boolean;
  /** What the access read offers a refused reader; absent while it loads. */
  optInOffer?: ExplorerInstantEvalOptInAccess["offer"] | undefined;
}): InstantEvalRouteState {
  const estimate = api.instantEval.estimate.useMutation();
  const outcome = useInstantEvalOutcome();
  const { pendingRef, setConfirmation, setRefusal, refuse, holdRefused } = outcome;
  const seqRef = useRef(0);
  const { isStarting, applyChip, startRun } = useInstantEvalStarter({ outcome, seqRef });

  const confirmRun = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    startRun({ ...pending, seq: seqRef.current });
  }, [pendingRef, startRun]);

  const { refusedRef } = outcome;
  // A later Enter drops this submit's marks; a resubmit marks them again.
  const abandonPendingRun = useCallback(() => {
    seqRef.current += 1;
    const projectId = useFilterStore.getState().projectId ?? "";
    unmarkNewlyTyped({ projectId, questions: pendingRef.current?.payload.newlyTypedQuestions });
    unmarkNewlyTyped({ projectId, questions: refusedRef.current?.newlyTypedQuestions });
    pendingRef.current = null;
    refusedRef.current = null;
    setConfirmation(null);
    setRefusal(null);
  }, [pendingRef, refusedRef, setConfirmation, setRefusal]);

  // Under the auto-run line the run starts; at or over it the dialog asks.
  const answerEstimate = useCallback(
    ({
      payload,
      key,
      seq,
      estimate: result,
    }: PendingRoute & { seq: number; estimate: ExplorerInstantEvalEstimate }) => {
      if (seq !== seqRef.current) return;
      const pending: PendingRoute = { payload, key, ...confirmedMaximumOf(result) };
      pendingRef.current = pending;
      if (result.priceUsd < INSTANT_EVAL_AUTO_RUN_USD) {
        startRun({ ...pending, seq });
        return;
      }
      setConfirmation(confirmationOf({ payload, estimate: result }));
    },
    [pendingRef, setConfirmation, startRun],
  );

  const askForEstimate = useCallback(
    ({ payload, key, seq }: PendingRoute & { seq: number }) => {
      estimate.mutate(runInput(payload), {
        onSuccess: (result) => answerEstimate({ payload, key, seq, estimate: result }),
        onError: (error) => {
          if (seq !== seqRef.current) return;
          refuse({ error });
        },
      });
    },
    [answerEstimate, estimate, refuse],
  );

  const heldRef = useRef<InstantEvalRoutePayload | null>(null);

  const route = useCallback(
    ({ payload, seq }: { payload: InstantEvalRoutePayload; seq: number }) => {
      const { timeRange, evalRuns } = useFilterStore.getState();
      const key = routeRunKey({ payload, presetId: timeRange.presetId });
      pendingRef.current = { payload, key };
      setConfirmation(null);
      setRefusal(null);

      // A run already judged this scope: the chip is enough.
      const known = evalRuns[key];
      if (known) {
        pendingRef.current = null;
        applyChip({ payload, key, runId: known });
        return;
      }
      askForEstimate({ payload, key, seq });
    },
    [applyChip, askForEstimate, pendingRef, setConfirmation, setRefusal],
  );

  const onInstantEvalRoute = useCallback(
    (payload: InstantEvalRoutePayload) => {
      const seq = ++seqRef.current;
      if (isInstantEvalAvailable) route({ payload, seq });
      else {
        const stable = { pendingRef, setConfirmation, setRefusal, holdRefused };
        refuseUnreleased({ payload, optInOffer, heldRef, outcome: stable });
      }
    },
    [
      holdRefused,
      isInstantEvalAvailable,
      optInOffer,
      pendingRef,
      route,
      setConfirmation,
      setRefusal,
    ],
  );

  const {
    enableInstantEvals,
    pickDecisionModel,
    pickingDecisionModel,
    dismissRefusal,
    skipRefusal,
    isEnabling,
  } = useInstantEvalSwitch({
    heldRef,
    seqRef,
    route,
    outcome,
  });

  return {
    onInstantEvalRoute,
    abandonPendingRun,
    confirmation: outcome.confirmation,
    confirmRun,
    searchWordsInstead: outcome.searchWordsInstead,
    refusal: outcome.refusal,
    dismissRefusal,
    skipRefusal,
    enableInstantEvals,
    isEnabling,
    pickDecisionModel,
    pickingDecisionModel,
    isEstimating: estimate.isPending,
    isStarting,
  };
}
