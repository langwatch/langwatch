import { toaster } from "@langwatch/design-system/toaster";
import type { ExplorerSearchClassification } from "@langwatch/instant-eval-contract";
import {
  combineQueries,
  hasInstantEvalChipUnderOr,
  isRouteKind,
  type ModelTrouble,
  queryWithoutInstantEvalChip,
  requoteBareTerms,
  resolveInstantEvalChips,
  type RouteSearchInput,
  type RouteSearchResult,
  splitBareWords,
} from "@langwatch/trace-contract";
import { type RefObject, useCallback, useRef } from "react";

import { useFilterStore } from "../../../../behavior/explorer.store.ts";
import { type SearchNotice } from "../../../../behavior/query.slice.ts";
import { api } from "../../../../behavior/trace-api.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";
import {
  unmarkNewlyTyped,
  useInstantEvalRunStore,
} from "../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import type { InstantEvalRoutePayload } from "../../../../model/instant-eval-route.ts";
import {
  isSurelyInstantEvalChip,
  typedQuestionKey,
  UNJUDGEABLE_NOT_COPY,
} from "../../../../model/surely-instant-eval-chip.ts";
import { explainAnyError } from "../../errors/index.ts";

interface UseSubmitSearchOptions {
  /** Whether the Langy route is open to this user. */
  isLangyAvailable: boolean;
  /**
   * Whether Instant Evals are open to this project. Off, a typed `eval` chip
   * still shows up in the bar but starts no run — {@link onInstantEval} gets
   * called with it purely so the refusal popover can be shown.
   */
  isInstantEvalAvailable: boolean;
  /** The access read offers a paid plan, so a marked search gets the payment strip. */
  isInstantEvalPaymentRequired?: boolean;
  /** Sample data is client fixtures; a routed search has nothing to run on. */
  isSamplePreview: boolean;
  /** Hands the sentence to Langy as a question. */
  onLangy: (question: string) => void;
  onInstantEval: (payload: InstantEvalRoutePayload) => void;
  /**
   * Drops an Instant Eval estimate or start still in flight. Run at the head
   * of every submit: another route would otherwise leave the previous estimate
   * free to come back and charge for a run nobody is looking at.
   */
  onSupersede: () => void;
}

/** What the toast adds when the router itself could not be reached. */
const PHRASE_INSTEAD_NOTE = "The words were searched as a phrase instead.";

interface RoutedSubmit {
  result: RouteSearchResult;
  text: string;
  projectId: string;
  timeRange: { from: number; to: number };
}

/**
 * The model problem a route reported, in the shape its reader keeps it. Both
 * fields are absent on a route that had no model trouble, so they travel together.
 */
function modelFailureOf(result: { modelTrouble?: ModelTrouble; modelErrorCode?: string }): {
  modelTrouble?: ModelTrouble;
  modelErrorCode?: string;
} {
  return {
    ...(result.modelTrouble ? { modelTrouble: result.modelTrouble } : {}),
    ...(result.modelErrorCode ? { modelErrorCode: result.modelErrorCode } : {}),
  };
}

/**
 * The strip a phrase search gets, or null. A phrase the classifier picked says
 * nothing further; one left over from another route gets the strip, so the
 * quotes around the words are explained rather than just appearing.
 */
function phraseNotice({
  result,
  projectId,
}: {
  result: Extract<RouteSearchResult, { kind: "free_text" }>;
  projectId: string;
}): SearchNotice | null {
  if (!result.fellBackFrom || !result.modelTrouble) return null;
  return {
    projectId,
    query: useFilterStore.getState().queryText,
    interpretedAs: "free_text",
    modelTrouble: result.modelTrouble,
    ...(result.modelErrorCode ? { modelErrorCode: result.modelErrorCode } : {}),
  };
}

/**
 * What trace's router is handed from Instant Eval's answer: the label only when
 * it names a route trace offers, and the availability as Instant Eval read it.
 */
function classificationOf(
  answer: ExplorerSearchClassification,
): Pick<RouteSearchInput, "classified" | "isInstantEvalAvailable"> {
  return {
    ...(isRouteKind(answer.classified) ? { classified: answer.classified } : {}),
    isInstantEvalAvailable: answer.isInstantEvalAvailable,
  };
}

/** Puts one router answer on screen: chips, a phrase, a question, or a run. */
/** The route without the "Instant Evals unavailable" marker, for a search not to be judged. */
function withoutUnavailableMarker(result: RouteSearchResult): RouteSearchResult {
  if (!("instantEvalUnavailable" in result)) return result;
  const { instantEvalUnavailable: _off, ...rest } = result;
  return rest;
}

function useApplyRoute({
  onLangy,
  onInstantEval,
  isInstantEvalPaymentRequired = false,
}: Pick<UseSubmitSearchOptions, "onLangy" | "onInstantEval" | "isInstantEvalPaymentRequired">): (
  submit: RoutedSubmit,
) => void {
  const applyQueryText = useFilterStore((s) => s.applyQueryText);
  const recordAiTranslation = useFilterStore((s) => s.recordAiTranslation);
  const recordSearchNotice = useFilterStore((s) => s.recordSearchNotice);
  const recordInstantEvalPaymentNotice = useFilterStore((s) => s.recordInstantEvalPaymentNotice);
  // After the apply, against the text the store settled on, as the other strips are.
  const noteInstantEvalUnavailable = useCallback(
    ({ result, projectId }: { result: { instantEvalUnavailable?: true }; projectId: string }) => {
      // An unmarked search supersedes the last notice, even when it lands on the same query.
      recordInstantEvalPaymentNotice(
        result.instantEvalUnavailable
          ? { projectId, query: useFilterStore.getState().queryText }
          : null,
      );
    },
    [recordInstantEvalPaymentNotice],
  );
  return useCallback(
    ({ result, text, projectId, timeRange }: RoutedSubmit) => {
      switch (result.kind) {
        case "filter":
          applyQueryText(result.query);
          // Recorded after the apply, which clears the previous translation:
          // the notice under the bar reads this to say what was searched and
          // to offer the sentence back as a phrase.
          recordAiTranslation({ projectId, prompt: text, query: result.query });
          noteInstantEvalUnavailable({ result, projectId });
          return;
        case "free_text": {
          applyQueryText(result.query);
          // After the apply, against the text the store settled on: the strip
          // shows while the bar still holds the query it is about.
          // The payment strip says why itself, and replaces the phrase strip it would contradict;
          // where no payment strip can show, the phrase strip still names a missing model.
          const paymentSaysWhy = !!result.instantEvalUnavailable && isInstantEvalPaymentRequired;
          const notice = paymentSaysWhy ? null : phraseNotice({ result, projectId });
          if (notice) recordSearchNotice(notice);
          if (paymentSaysWhy) recordSearchNotice(null);
          noteInstantEvalUnavailable({ result, projectId });
          return;
        }
        case "langy":
          onLangy(result.question);
          return;
        case "instant_eval":
          onInstantEval({
            projectId,
            sentence: splitBareWords(text).sentence,
            question: result.question,
            target: result.target,
            otherQuery: result.otherQuery,
            fallbackQuery: result.fallbackQuery,
            timeRange,
            ...modelFailureOf(result),
          });
          return;
      }
    },
    [
      applyQueryText,
      recordAiTranslation,
      recordSearchNotice,
      noteInstantEvalUnavailable,
      onInstantEval,
      onLangy,
      isInstantEvalPaymentRequired,
    ],
  );
}

/** What a submit's eval chips ask for, before the submit path is chosen. */
interface TypedEvalRun {
  run: InstantEvalRoutePayload | "unjudgeable" | null;
  /** The questions the submit records as Instant Evals, on a path that judges or refuses them. */
  typedQuestions: string[];
}

/**
 * The run a typed eval chip asks for, or null when every chip has one; the question is judged as
 * written. An Instant Eval chip a `NOT` reaches from above an `OR` or a group is unjudgeable; a
 * bare one never run, submitted here, or judged by this submit is left out, as an evaluator name.
 */
function typedEvalRunOf({
  queryText,
  projectId,
}: {
  queryText: string;
  projectId: string;
}): TypedEvalRun {
  // Read from the store at submit time, not from the debounced copy: the chip
  // just typed is matched against the window and lens the search will run in.
  const {
    activeLensId,
    timeRange,
    evalRuns,
    projectId: shownProjectId,
  } = useFilterStore.getState();
  const runsByKey = evalRuns ?? {};
  const { chips } = resolveInstantEvalChips({
    queryText,
    lensId: activeLensId,
    window: {
      from: timeRange.from,
      to: timeRange.to,
      ...(timeRange.presetId ? { presetId: timeRange.presetId } : {}),
    },
    runsByKey,
  });
  const judgeable = chips.filter((chip) => !chip.isUnjudgeable);
  const typed = judgeable.map((chip) => chip.question);
  // This submit's own judgeable chips count as marked: a run they start would mark them anyway.
  const marked = { ...useInstantEvalRunStore.getState().typedQuestions };
  for (const question of typed) {
    marked[typedQuestionKey({ projectId: shownProjectId ?? "", question })] = true;
  }
  const isUnjudgeable = chips.some(
    (chip) =>
      chip.isUnjudgeable &&
      isSurelyInstantEvalChip({
        chip,
        projectId: shownProjectId ?? "",
        typedQuestions: marked,
        runsByKey,
      }),
  );
  if (isUnjudgeable) return { run: "unjudgeable", typedQuestions: [] };
  const pending = judgeable.find((chip) => chip.runId === null);
  if (!pending) return { run: null, typedQuestions: typed };
  const chip = { queryText, field: pending.field, question: pending.question };
  return {
    run: {
      projectId,
      sentence: pending.question,
      question: { instructions: pending.question },
      target: pending.target,
      otherQuery: queryWithoutInstantEvalChip({
        queryText,
        field: pending.field,
        question: pending.question,
      }),
      fallbackQuery: queryText,
      ...(hasInstantEvalChipUnderOr(chip) ? {} : { typedQuery: queryText }),
      timeRange: { from: timeRange.from, to: timeRange.to },
    },
    typedQuestions: typed,
  };
}

/**
 * Records a submit's chips as Instant Evals, so their rows read as not judged while no run answers
 * them, rather than as an evaluator name. Keyed by the project the explorer shows, as the table
 * reads it. The run carries the questions that had no mark before this submit.
 */
function markTypedQuestions<Run extends InstantEvalRoutePayload | null>({
  questions,
  run,
}: {
  questions: readonly string[];
  run: Run;
}): Run {
  const projectId = useFilterStore.getState().projectId ?? "";
  const { markTyped, typedQuestions } = useInstantEvalRunStore.getState();
  const newlyTyped = [
    ...new Set(
      questions.filter((question) => !typedQuestions[typedQuestionKey({ projectId, question })]),
    ),
  ];
  for (const question of questions) markTyped({ projectId, question });
  if (run === null || newlyTyped.length === 0) return run;
  return { ...run, newlyTypedQuestions: newlyTyped };
}

/**
 * What routeSearch's answer does: the route is applied, or a failure searches the words and says
 * so, since a quoted phrase with nothing said about it reads as the search having worked.
 */
function routeCallbacks({
  isCurrent,
  onRoute,
  onPhrase,
}: {
  isCurrent: () => boolean;
  onRoute: (result: RouteSearchResult) => void;
  onPhrase: () => void;
}): { onSuccess: (result: RouteSearchResult) => void; onError: (error: unknown) => void } {
  return {
    onSuccess: (result) => {
      if (isCurrent()) onRoute(result);
    },
    onError: (error) => {
      if (!isCurrent()) return;
      onPhrase();
      const { title, description } = explainAnyError(error);
      toaster.create({
        title,
        description: [description, PHRASE_INSTEAD_NOTE].filter(Boolean).join(" "),
        type: "warning",
      });
    },
  };
}

/**
 * Asks Instant Eval to classify a sentence, then the router to route it, and
 * applies the route. A classification that fails routes with none (T2 D3).
 */
function useRouteSubmit({
  isLangyAvailable,
  onLangy,
  onInstantEval,
  isInstantEvalPaymentRequired,
  submitSeqRef,
}: Pick<
  UseSubmitSearchOptions,
  "isLangyAvailable" | "onLangy" | "onInstantEval" | "isInstantEvalPaymentRequired"
> & {
  submitSeqRef: RefObject<number>;
}): {
  route: (args: {
    text: string;
    seq: number;
    projectId: string;
    withoutInstantEval?: boolean;
  }) => void;
  isRouting: boolean;
} {
  const applyQueryText = useFilterStore((s) => s.applyQueryText);
  const classifySearch = api.instantEval.classifySearch.useMutation();
  const routeSearch = api.traces.routeSearch.useMutation();
  const applyRoute = useApplyRoute({ onLangy, onInstantEval, isInstantEvalPaymentRequired });

  const route = useCallback(
    ({
      text,
      seq,
      projectId,
      withoutInstantEval = false,
    }: {
      text: string;
      seq: number;
      projectId: string;
      withoutInstantEval?: boolean;
    }) => {
      // Read at submit time: the range the user sees is the one the search
      // runs in, not the debounced copy a pending timer may still hold.
      const { timeRange, queryText } = useFilterStore.getState();
      const range = { from: timeRange.from, to: timeRange.to };
      const search = {
        projectId,
        text,
        timeRange: range,
        activeQuery: queryText,
        lensId: useFilterStore.getState().activeLensId,
        isLangyAvailable,
      };
      const routeWith = (
        classification: Pick<RouteSearchInput, "classified" | "isInstantEvalAvailable"> = {},
      ) =>
        routeSearch.mutate(
          { ...search, ...classification },
          routeCallbacks({
            isCurrent: () => seq === submitSeqRef.current,
            // After a Skip the eval was closed by the member, not by a missing paid plan.
            onRoute: (result) =>
              applyRoute({
                result: withoutInstantEval ? withoutUnavailableMarker(result) : result,
                text,
                projectId,
                timeRange: range,
              }),
            onPhrase: () => applyQueryText(requoteBareTerms(text)),
          }),
        );
      // After a refused judgement the eval option is closed, so the classifier is not asked.
      if (withoutInstantEval) {
        routeWith({ isInstantEvalAvailable: false });
        return;
      }
      classifySearch.mutate(search, {
        onSuccess: (answer) => {
          if (seq !== submitSeqRef.current) return;
          routeWith(classificationOf(answer));
        },
        onError: () => {
          if (seq !== submitSeqRef.current) return;
          routeWith();
        },
      });
    },
    [applyQueryText, applyRoute, classifySearch, isLangyAvailable, routeSearch, submitSeqRef],
  );

  return { route, isRouting: classifySearch.isPending || routeSearch.isPending };
}

/** Where a submit goes, once the typed-eval run and the sentence are known. */
type SubmitPath =
  | { kind: "unjudgeable" }
  | { kind: "refuse"; run: InstantEvalRoutePayload }
  | { kind: "filter"; run: InstantEvalRoutePayload | null }
  | { kind: "requote" }
  | { kind: "route"; projectId: string };

/**
 * The routing decision for a non-empty submit, in the order a reader checks by hand: a typed chip
 * no run can answer is refused first, then one the deployment cannot run; a text with no bare
 * words is a filter; a bare-word text with no project is requoted; anything left routes.
 */
function submitPathOf({
  trimmed,
  projectId,
  run,
  isInstantEvalAvailable,
}: {
  trimmed: string;
  projectId: string | null;
  run: InstantEvalRoutePayload | "unjudgeable" | null;
  isInstantEvalAvailable: boolean;
}): SubmitPath {
  if (run === "unjudgeable") return { kind: "unjudgeable" };
  if (run && !isInstantEvalAvailable) return { kind: "refuse", run };
  const { sentence } = splitBareWords(trimmed);
  if (!sentence) return { kind: "filter", run };
  if (!projectId) return { kind: "requote" };
  return { kind: "route", projectId };
}

/**
 * What Enter does with the typed text: a filter is applied as typed, a
 * sentence goes to `traces.routeSearch`, and a failure on the way is searched
 * as one phrase rather than shown as an error. @see ADR-144
 */
export function useSubmitSearch({
  isLangyAvailable,
  isInstantEvalAvailable,
  isInstantEvalPaymentRequired,
  isSamplePreview,
  onLangy,
  onInstantEval,
  onSupersede,
}: UseSubmitSearchOptions): {
  submitSearch: (text: string) => void;
  /** Routes a refused judgement's words again, with the eval option left out (Skip). */
  submitWithoutInstantEval: (payload: InstantEvalRoutePayload) => void;
  isRouting: boolean;
} {
  const { project } = useOrganizationTeamProject();
  const applyQueryText = useFilterStore((s) => s.applyQueryText);
  // A second Enter before the first answer arrives supersedes it: only the
  // latest submit may touch the store.
  const submitSeqRef = useRef(0);
  const { route, isRouting } = useRouteSubmit({
    isLangyAvailable,
    onLangy,
    onInstantEval,
    isInstantEvalPaymentRequired,
    submitSeqRef,
  });

  // A query of explicit terms is applied as typed and needs no router, with
  // one exception: an `eval` chip filters on the verdicts of a run, so a chip
  // typed by hand filters on nothing until a run has answered it. Enter starts
  // that run, under the same estimate and cost rule a routed sentence gets.
  const recordInstantEvalPaymentNotice = useFilterStore((s) => s.recordInstantEvalPaymentNotice);
  const applyFilter = useCallback(
    ({ queryText, run }: { queryText: string; run: InstantEvalRoutePayload | null }) => {
      applyQueryText(queryText);
      // A filter typed as it is was never a would-be Instant Eval, even on the same query.
      recordInstantEvalPaymentNotice(null);
      if (run) onInstantEval(run);
    },
    [applyQueryText, onInstantEval, recordInstantEvalPaymentNotice],
  );

  const submitSearch = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      const seq = ++submitSeqRef.current;
      // Before anything else, including the early returns: an empty bar or a
      // plain filter supersedes a pending run just as a routed sentence does.
      onSupersede();
      if (!trimmed) {
        applyQueryText("");
        return;
      }
      // The sample preview has no project to search or judge in.
      const projectId = isSamplePreview ? null : (project?.id ?? null);
      const typed = projectId ? typedEvalRunOf({ queryText: trimmed, projectId }) : null;
      const path = submitPathOf({
        trimmed,
        projectId,
        run: typed?.run ?? null,
        isInstantEvalAvailable,
      });
      switch (path.kind) {
        case "unjudgeable":
          // Nothing is searched or started: any rebuild would change what was typed.
          toaster.create({ ...UNJUDGEABLE_NOT_COPY, type: "warning" });
          return;
        case "refuse":
          // Nothing is searched: the typed chip stays in the bar under the
          // popover that says why the run did not start.
          onInstantEval(
            markTypedQuestions({ questions: typed?.typedQuestions ?? [], run: path.run }),
          );
          return;
        case "filter":
          applyFilter({
            queryText: trimmed,
            run: markTypedQuestions({ questions: typed?.typedQuestions ?? [], run: path.run }),
          });
          return;
        case "requote":
          applyQueryText(requoteBareTerms(trimmed));
          return;
        case "route":
          route({ text: trimmed, seq, projectId: path.projectId });
          return;
      }
    },
    [
      applyFilter,
      applyQueryText,
      isInstantEvalAvailable,
      isSamplePreview,
      onInstantEval,
      onSupersede,
      project?.id,
      route,
    ],
  );

  const submitWithoutInstantEval = useCallback(
    (payload: InstantEvalRoutePayload) => {
      const seq = ++submitSeqRef.current;
      onSupersede();
      // The words were no Instant Eval: the marks this submit made go, ones made earlier stay.
      unmarkNewlyTyped({
        projectId: useFilterStore.getState().projectId ?? "",
        questions: payload.newlyTypedQuestions,
      });
      const text = combineQueries({ base: payload.otherQuery, addition: payload.sentence });
      if (!splitBareWords(text).sentence || isSamplePreview) {
        applyQueryText(requoteBareTerms(text));
        return;
      }
      route({ text, seq, projectId: payload.projectId, withoutInstantEval: true });
    },
    [applyQueryText, isSamplePreview, onSupersede, route],
  );

  return { submitSearch, submitWithoutInstantEval, isRouting };
}
