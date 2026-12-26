import { Link as RoutedLink } from "@langwatch/browser-host/link";
import {
  Box,
  Button,
  Flex,
  Heading,
  HStack,
  Stack,
  Text,
} from "@langwatch/design-system/primitives";
import type { ExplorerInstantEvalProgress } from "@langwatch/instant-eval-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";
import { isInstantEvalChipNegated } from "@langwatch/trace-contract";
import type React from "react";

import { useExplorerStore } from "../../../../behavior/explorer.store.ts";
import { type TimeRange } from "../../../../behavior/query.slice.ts";
import {
  useDataPrivacySnapshot,
  useLeavesOutPrivateProjects,
} from "../../../../behavior/reads/use-project-reads.ts";
import { useOrganizationTeamProject } from "../../../../behavior/use-organization-team-project.ts";
import { useSearchSubmitRequestStore } from "../../../../features/explorer/behavior/search-submit-request.store.ts";
import { useExplorerCounts } from "../../../../features/explorer/behavior/use-explorer-counts.ts";
import {
  bannerInstantEvalChip,
  useInstantEvalRunStore,
} from "../../../../features/instant-eval/behavior/instant-eval-run.store.ts";
import { useHasUnjudgeableEval } from "../../../../features/instant-eval/behavior/use-has-unjudgeable-eval.ts";
import { useInstantEvalRuns } from "../../../../features/instant-eval/behavior/use-instant-eval-runs.ts";
import { useRetryInstantEval } from "../../../../features/instant-eval/behavior/use-retry-instant-eval.ts";
import {
  failedInstantEvalChip,
  instantEvalFailureMessage,
} from "../../../../model/instant-eval-failure.ts";
import { UNJUDGEABLE_NOT_COPY } from "../../../../model/surely-instant-eval-chip.ts";
import { PIIRedactionAlert } from "../../../blocks/pii-redaction-notice.tsx";
import { MODEL_PROVIDERS_HREF } from "../instant-eval-refusal-popover.tsx";
import { looksLikeEmail, redactsEmailAddresses } from "../utils/email-shaped-query.ts";
import { QueryBreakdownChips } from "./query-breakdown-chips.tsx";

const LangWatchMark: React.FC = () => (
  <Box color="fg.muted" opacity={0.55} css={{ filter: "grayscale(1)" }} aria-hidden="true">
    <svg width="44" height="60" viewBox="0 0 38 52" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M0 12.383V41.035C0 41.392 0.190002 41.723 0.500002 41.901L17.095 51.481C17.25 51.571 17.422 51.616 17.595 51.616C17.768 51.616 17.94 51.571 18.095 51.481L37.279 40.409C37.589 40.23 37.779 39.9 37.779 39.543V10.887C37.779 10.53 37.589 10.199 37.279 10.021L31.168 6.49498C31.014 6.40598 30.841 6.36098 30.669 6.36098C30.496 6.36098 30.323 6.40498 30.169 6.49498L27.295 8.15398V4.83698C27.295 4.47998 27.105 4.14898 26.795 3.97098L20.684 0.441982C20.529 0.352982 20.357 0.307983 20.184 0.307983C20.011 0.307983 19.839 0.352982 19.684 0.441982L13.781 3.85098C13.471 4.02998 13.281 4.35998 13.281 4.71698V12.157L12.921 12.365V11.872C12.921 11.515 12.731 11.185 12.421 11.006L7.405 8.10698C7.25 8.01798 7.077 7.97298 6.905 7.97298C6.733 7.97298 6.56 8.01798 6.405 8.10698L0.501001 11.517C0.191001 11.695 0 12.025 0 12.383ZM1.5 13.248L5.519 15.566V23.294C5.519 23.304 5.524 23.313 5.525 23.323C5.526 23.345 5.529 23.366 5.534 23.388C5.538 23.411 5.544 23.433 5.552 23.455C5.559 23.476 5.567 23.496 5.577 23.516C5.582 23.525 5.581 23.535 5.587 23.544C5.591 23.551 5.6 23.554 5.604 23.561C5.617 23.581 5.63 23.6 5.646 23.618C5.669 23.644 5.695 23.665 5.724 23.686C5.741 23.698 5.751 23.716 5.77 23.727L11.236 26.886C11.243 26.89 11.252 26.888 11.26 26.892C11.328 26.927 11.402 26.952 11.484 26.952C11.566 26.952 11.641 26.928 11.709 26.893C11.728 26.883 11.743 26.87 11.761 26.858C11.812 26.823 11.855 26.781 11.89 26.731C11.898 26.719 11.911 26.715 11.919 26.702C11.924 26.693 11.924 26.682 11.929 26.674C11.944 26.644 11.951 26.613 11.96 26.58C11.969 26.547 11.978 26.515 11.98 26.481C11.98 26.471 11.986 26.462 11.986 26.452V20.138V19.302L17.096 22.251V49.749L1.5 40.747V13.248ZM35.778 10.887L30.879 13.718L25.768 10.766L26.544 10.317L30.668 7.93698L35.778 10.887ZM25.293 4.83598L20.391 7.66498L15.281 4.71598L20.183 1.88398L25.293 4.83598ZM10.92 11.872L6.019 14.701L2.001 12.383L6.904 9.55098L10.92 11.872ZM20.956 16.51L24.268 14.601V18.788C24.268 18.809 24.278 18.827 24.28 18.848C24.284 18.883 24.29 18.917 24.301 18.95C24.311 18.98 24.325 19.007 24.342 19.034C24.358 19.061 24.373 19.088 24.395 19.112C24.417 19.138 24.444 19.159 24.471 19.18C24.489 19.193 24.499 19.21 24.518 19.221L29.878 22.314L23.998 25.708V18.557C23.998 18.547 23.993 18.538 23.992 18.528C23.991 18.506 23.988 18.485 23.984 18.463C23.979 18.44 23.973 18.418 23.965 18.396C23.958 18.375 23.95 18.355 23.941 18.336C23.936 18.327 23.937 18.316 23.931 18.308C23.925 18.299 23.917 18.294 23.911 18.286C23.898 18.267 23.886 18.251 23.871 18.234C23.855 18.216 23.84 18.2 23.822 18.185C23.805 18.17 23.788 18.157 23.769 18.144C23.76 18.138 23.756 18.129 23.747 18.124L20.956 16.51ZM25.268 11.633L30.379 14.585V21.448L25.268 18.499V13.736V11.633ZM12.486 18.437L17.389 15.604L22.498 18.556L17.595 21.385L12.486 18.437ZM10.985 25.587L7.019 23.295L10.985 21.005V25.587ZM12.42 14.385L14.28 13.311L16.822 14.777L12.42 17.32V14.385ZM14.78 5.58198L19.891 8.53098V15.394L14.78 12.445V5.58198Z"
        fill="currentColor"
      />
    </svg>
  </Box>
);

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MINUTES_PER_HOUR = 60;

/** A finished run that matched nothing: how many rows it judged and what that cost. */
interface FinishedEmptyRun {
  judged: number;
  priceUsd: number;
}

/**
 * The first eval chip's finished run that answered rows and matched none, or null. Rows the judge
 * skipped or failed got no verdict, so they are not counted as judged. A chip under NOT keeps every
 * row it matched none of, so its table is never empty on the eval's account.
 */
export function finishedEmptyRunOf({
  chips,
  runs,
  queryText,
}: {
  chips: readonly { runId: string | null; field: string; question: string }[];
  runs: Readonly<Record<string, ExplorerInstantEvalProgress>>;
  queryText: string;
}): FinishedEmptyRun | null {
  for (const chip of chips) {
    const run = chip.runId === null ? undefined : runs[chip.runId];
    if (run?.status !== "finished" || run.matched !== 0) continue;
    const judged = run.progress - run.failed - run.skipped;
    if (judged <= 0) continue;
    if (isInstantEvalChipNegated({ queryText, field: chip.field, question: chip.question })) {
      continue;
    }
    return { judged, priceUsd: run.priceUsd };
  }
  return null;
}

/**
 * The first eval chip's finished run that sent rows and got a verdict for none, every one skipped,
 * with that chip, or null. Its table is empty because nothing was judged, not because nothing
 * matched. A chip under NOT counts too: NOT keeps only judged "no" verdicts, never a skip.
 */
export function skippedEmptyRunOf<
  Chip extends { runId: string | null; field: string; question: string },
>({
  chips,
  runs,
}: {
  chips: readonly Chip[];
  runs: Readonly<Record<string, ExplorerInstantEvalProgress>>;
}): { chip: Chip; priceUsd: number } | null {
  for (const chip of chips) {
    const run = chip.runId === null ? undefined : runs[chip.runId];
    if (run?.status !== "finished" || run.skipped <= 0) continue;
    if (run.progress - run.failed - run.skipped > 0) continue;
    return { chip, priceUsd: run.priceUsd };
  }
  return null;
}

/** What a finished run cost, in words: a charge under a cent is never read as nothing. */
function chargeText(priceUsd: number): string {
  if (priceUsd <= 0) return "Nothing was charged so far.";
  if (priceUsd < 0.01) return "It cost less than 0.01 USD.";
  return `It cost ${priceUsd.toFixed(2)} USD.`;
}

export interface EmptyContent {
  title: string;
  description: string;
  /** A second line that explains what this kind of project can list at all. */
  note?: string;
  /** A page the reader fixes the cause on. */
  link?: { label: string; href: string };
}

/**
 * Only a department aggregate starts a member at its join date; the others read
 * the whole history (ADR-177 decision 3). The browser does not read the rule,
 * so the sentence holds whichever rule the aggregate has.
 */
export const AGGREGATE_HISTORY_NOTE =
  "An aggregate built from a department lists each member's traces from the day that member joined it. Older traces stay in the member project.";

/** An aggregate that leaves out personal projects closed to the reader (ADR-272). */
const PRIVATE_PROJECTS_COPY = {
  title: "Personal projects are private in this organization",
  description:
    "This view leaves out every personal project that isn't open to you. Traces from the other projects it covers appear here when there are some in this time range.",
} satisfies EmptyContent;

const FAILURE_SHOWN_ABOVE_COPY: EmptyContent = {
  title: "No judged results to show",
  description: "These results were not judged. Retry the Instant Eval above to judge them.",
};

/**
 * What an empty table says about the eval chip in the query, or null when no
 * chip explains it. A chip with no run for this scope matches no rows here, and
 * a run still judging has not reached them yet; neither is "nothing matches".
 */
function instantEvalEmptyContent({
  isJudging,
  hasUnjudgedEval,
  hasUnjudgeableEval,
  failedEvalMessage,
  failureShownAbove,
  finishedEmptyRun,
  skippedEmptyRun,
}: {
  isJudging: boolean;
  hasUnjudgedEval: boolean;
  hasUnjudgeableEval: boolean;
  failedEvalMessage: string | null;
  failureShownAbove: boolean;
  finishedEmptyRun: FinishedEmptyRun | null;
  skippedEmptyRun: { priceUsd: number } | null;
}): EmptyContent | null {
  // The bar over the table already says why and offers Retry, so the table does not repeat it.
  if (failureShownAbove) return { ...FAILURE_SHOWN_ABOVE_COPY };
  if (failedEvalMessage) {
    return { title: "The Instant Eval did not finish", description: failedEvalMessage };
  }
  if (hasUnjudgeableEval) return { ...UNJUDGEABLE_NOT_COPY };
  if (hasUnjudgedEval) {
    return {
      title: "These results are not judged yet",
      description:
        "No Instant Eval has judged this question over this window, lens and filter. Judge these results to see which ones match.",
    };
  }
  if (isJudging) {
    return {
      title: "No matches yet",
      description:
        "The Instant Eval is still judging. Matches appear here as each page of results finishes.",
    };
  }
  if (finishedEmptyRun) {
    const { judged, priceUsd } = finishedEmptyRun;
    const charge = chargeText(priceUsd);
    return {
      title: "The Instant Eval found no matches",
      description: `It judged ${judged.toLocaleString()} ${judged === 1 ? "row" : "rows"} and none matched. ${charge} Try widening the window or changing the question.`,
    };
  }
  if (skippedEmptyRun) {
    return {
      title: "The Instant Eval judged nothing",
      description: `The judge gave no verdict for any row, so none could match. ${chargeText(skippedEmptyRun.priceUsd)} Check the Instant Evals model in Model Providers, or retry in a few minutes.`,
      link: { label: "Open Model Providers", href: MODEL_PROVIDERS_HREF },
    };
  }
  return null;
}

/** What a window shorter than a day says about itself, or null when it is longer. */
function shortRangeEmptyContent(rangeHours: number): EmptyContent | null {
  if (rangeHours < 1) {
    const minutes = Math.round(rangeHours * MINUTES_PER_HOUR);
    return {
      title: "Quiet for the last few minutes",
      description: `The current range covers ${minutes} minute${minutes === 1 ? "" : "s"}. Try widening it.`,
    };
  }
  if (rangeHours < 24) {
    const hours = Math.round(rangeHours);
    return {
      title: "Nothing in this window",
      description: `The current range covers ${hours} hour${hours === 1 ? "" : "s"}.`,
    };
  }
  return null;
}

export function emptyContent({
  activeLensId,
  hasFilters,
  rangeHours,
  isJudging,
  hasUnjudgedEval = false,
  hasUnjudgeableEval = false,
  failedEvalMessage = null,
  failureShownAbove = false,
  finishedEmptyRun = null,
  skippedEmptyRun = null,
  isAggregate = false,
  leavesOutPrivateProjects = false,
}: {
  activeLensId: string;
  hasFilters: boolean;
  rangeHours: number;
  /** An Instant Eval behind one of the query's chips is still running. */
  isJudging: boolean;
  /** An eval chip has no run for this window, lens and filter. */
  hasUnjudgedEval?: boolean;
  /** An eval chip has a NOT no run can answer as typed. */
  hasUnjudgeableEval?: boolean;
  /** Why an eval chip's run failed, when one did. */
  failedEvalMessage?: string | null;
  /** The bar over the table shows a failed run with its reason and Retry. */
  failureShownAbove?: boolean;
  /** An eval chip's run finished and matched nothing: what it judged and what it cost. */
  finishedEmptyRun?: FinishedEmptyRun | null;
  /** An eval chip's run finished with every row skipped: what it cost. */
  skippedEmptyRun?: { priceUsd: number } | null;
  /** The open project is an aggregate, which reads its members' traces. */
  isAggregate?: boolean;
  /** Some of the aggregate's members are personal projects closed to the reader. */
  leavesOutPrivateProjects?: boolean;
}): EmptyContent {
  const judging = instantEvalEmptyContent({
    isJudging,
    hasUnjudgedEval,
    hasUnjudgeableEval,
    failedEvalMessage,
    failureShownAbove,
    finishedEmptyRun,
    skippedEmptyRun,
  });
  // A run still judging, or not started, explains the empty table on its own.
  if (judging) return judging;
  const content = lensEmptyContent({ activeLensId, hasFilters, rangeHours });
  if (!isAggregate) return content;
  if (!leavesOutPrivateProjects) return { ...content, note: AGGREGATE_HISTORY_NOTE };
  // A filter or a lens can empty the table by itself, so it keeps its own words.
  return hasFilters || activeLensId !== "all-traces"
    ? { ...content, note: `${PRIVATE_PROJECTS_COPY.title}. ${AGGREGATE_HISTORY_NOTE}` }
    : { ...PRIVATE_PROJECTS_COPY, note: AGGREGATE_HISTORY_NOTE };
}

function lensEmptyContent({
  activeLensId,
  hasFilters,
  rangeHours,
}: {
  activeLensId: string;
  hasFilters: boolean;
  rangeHours: number;
}): EmptyContent {
  if (activeLensId === "errors") {
    return {
      title: "No errors here, lucky you",
      description:
        "Not a single failure in this window. Either your stack is having a flawless day, or nothing's actually reporting errors yet, worth a glance at your integration to be sure it's wired up.",
    };
  }
  if (activeLensId === "conversations") {
    return {
      title: "No conversations to show",
      description:
        "A conversation gathers every trace of one exchange, so you can review a whole piece of work end to end instead of a trace at a time. They appear here once your traces carry a conversation identifier.",
    };
  }
  if (hasFilters) {
    return {
      title: "Nothing matches these filters",
      description:
        "Your query is valid, there's just nothing matching it in this window. Try widening the window, or clearing all filters.",
    };
  }
  const shortRange = shortRangeEmptyContent(rangeHours);
  if (shortRange) return shortRange;
  // Else branch: not errors/conversations lens, no filters, range is days-or-more. The
  // project has had traces at some point (otherwise the empty-state journey would have
  // intercepted via firstMessage= false) — there just aren't any in *this* window.
  return {
    title: "Nothing in this range",
    description:
      "Try a wider time window, or expand your query. Your traces might just be outside this view.",
  };
}

interface ActionButton {
  label: string;
  onClick: () => void;
  primary?: boolean;
}

/**
 * Why a search for an email address finds nothing. Shown only when the
 * effective privacy policy redacts addresses; an unreadable policy shows nothing.
 */
const EmailRedactionNotice: React.FC = () => {
  const { project } = useOrganizationTeamProject();
  const snapshot = useDataPrivacySnapshot({ projectId: project?.id });
  const pii = snapshot.data?.effective.pii;
  if (!pii || !redactsEmailAddresses(pii)) return null;
  return (
    <Box width="full" textAlign="left">
      <PIIRedactionAlert>
        Email addresses are redacted before a trace is stored by this project's privacy settings, so
        a search for one finds nothing. Search by a thread id, a trace id or a name instead.
      </PIIRedactionAlert>
    </Box>
  );
};

function rangePreset(days: number, label: string): TimeRange {
  const now = nowInstant().epochMilliseconds;
  return {
    from: now - days * MS_PER_DAY,
    to: now,
    label,
    presetId: `${days}d`,
  };
}

/** The wider windows offered when the current one is short. */
function widerRangeActions({
  rangeHours,
  setTimeRange,
}: {
  rangeHours: number;
  setTimeRange: (range: TimeRange) => void;
}): ActionButton[] {
  const preset = (days: number, label: string): ActionButton => ({
    label,
    onClick: () => setTimeRange(rangePreset(days, label)),
  });
  if (rangeHours < 24) {
    return [preset(1, "Last 24 hours"), preset(7, "Last 7 days")];
  }
  if (rangeHours < 24 * 7) {
    return [preset(7, "Last 7 days"), preset(30, "Last 30 days")];
  }
  return [];
}

/**
 * The buttons under the empty state, in the order they are offered. An unjudged
 * eval chip leads, because judging the results is what fills the table; every
 * other action widens what is searched.
 */
export function emptyStateActions({
  activeLensId,
  hasFilters,
  isJudging,
  rangeHours,
  unjudgedChip,
  clearAll,
  selectLens,
  setTimeRange,
  judgeTheseResults,
  retryFailedEval,
}: {
  activeLensId: string;
  hasFilters: boolean;
  isJudging: boolean;
  rangeHours: number;
  unjudgedChip: { question: string } | null;
  clearAll: () => void;
  selectLens: (lensId: string) => void;
  setTimeRange: (range: TimeRange) => void;
  judgeTheseResults: () => void;
  /** Starts a failed chip's eval again; null when no chip's run failed. */
  retryFailedEval: (() => void) | null;
}): ActionButton[] {
  const actions: ActionButton[] = [];
  if (retryFailedEval) actions.push({ label: "Retry", primary: true, onClick: retryFailedEval });
  // The query goes back through the search bar as it stands, so the chip's run
  // starts the way Enter on it does: the same estimate, cost rule and refusals,
  // with the question judged as written.
  if (unjudgedChip) {
    actions.push({ label: "Judge these results", primary: true, onClick: judgeTheseResults });
  }
  // While a run judges, the way out is Stop on the progress bar. Offering
  // "Clear filters" as the main action would throw the run's chip away.
  if (hasFilters && !isJudging) {
    actions.push({
      label: "Clear filters",
      onClick: clearAll,
      primary: !unjudgedChip && !retryFailedEval,
    });
  }
  if (activeLensId !== "all-traces") {
    actions.push({
      label: "All traces",
      onClick: () => selectLens("all-traces"),
      primary: !hasFilters,
    });
  }
  actions.push(...widerRangeActions({ rangeHours, setTimeRange }));
  return actions;
}

export const EmptyFilterState: React.FC = () => {
  const { project } = useOrganizationTeamProject();
  return isAggregateProjectKind(project?.kind) ? (
    <AggregateEmptyFilterState />
  ) : (
    <EmptyFilterStateOf isAggregate={false} leavesOutPrivateProjects={false} />
  );
};

function AggregateEmptyFilterState() {
  const { project, organization } = useOrganizationTeamProject();
  const leavesOutPrivateProjects = useLeavesOutPrivateProjects({
    organizationId: organization?.id,
    projectId: project?.id,
  });
  return <EmptyFilterStateOf isAggregate leavesOutPrivateProjects={leavesOutPrivateProjects} />;
}

function EmptyFilterStateOf({
  isAggregate,
  leavesOutPrivateProjects,
}: {
  isAggregate: boolean;
  leavesOutPrivateProjects: boolean;
}) {
  const clearAll = useExplorerStore((s) => s.clearAll);
  const queryText = useExplorerStore((s) => s.queryText);
  const timeRange = useExplorerStore((s) => s.timeRange);
  const setTimeRange = useExplorerStore((s) => s.setTimeRange);
  const activeLensId = useExplorerStore((s) => s.activeLensId);
  const selectLens = useExplorerStore((s) => s.selectLens);

  const { instantEval } = useExplorerCounts();
  const isJudging = instantEval !== null;
  const { chips: evalChips } = useInstantEvalRuns();
  // Judging a NOT no run can answer only ends in the refusal, so the action is withheld.
  const hasUnjudgeableEval = useHasUnjudgeableEval();
  const unjudgedChip = hasUnjudgeableEval
    ? undefined
    : evalChips.find((chip) => chip.runId === null);
  const requestSubmit = useSearchSubmitRequestStore((s) => s.requestSubmit);
  const runs = useInstantEvalRunStore((s) => s.runs);
  const stoppedByUser = useInstantEvalRunStore((s) => s.stoppedByUser);
  const settled = useInstantEvalRunStore((s) => s.settled);
  const retry = useRetryInstantEval();
  const failed = failedInstantEvalChip({ chips: evalChips, runs });
  const skipped = skippedEmptyRunOf({ chips: evalChips, runs });
  const failureShownAbove =
    bannerInstantEvalChip({ chips: evalChips, state: { runs, stoppedByUser, settled } })?.phase ===
    "failed";
  // A failed run, or one that skipped every row, is started again the same way; the
  // bar's own Retry covers a failure it shows.
  const retryChipKey = failureShownAbove ? null : (failed?.chip.key ?? skipped?.chip.key ?? null);

  const hasFilters = queryText.trim().length > 0;
  const rangeHours = (timeRange.to - timeRange.from) / MS_PER_HOUR;
  const content = emptyContent({
    activeLensId,
    hasFilters,
    rangeHours,
    isJudging,
    hasUnjudgedEval: Boolean(unjudgedChip),
    hasUnjudgeableEval,
    failedEvalMessage: failed ? instantEvalFailureMessage({ run: failed.run }) : null,
    failureShownAbove,
    finishedEmptyRun: finishedEmptyRunOf({ chips: evalChips, runs, queryText }),
    skippedEmptyRun: skipped,
    isAggregate,
    leavesOutPrivateProjects,
  });

  const actions = emptyStateActions({
    activeLensId,
    hasFilters,
    isJudging,
    rangeHours,
    unjudgedChip: unjudgedChip ?? null,
    clearAll,
    selectLens,
    setTimeRange,
    judgeTheseResults: () => {
      if (!unjudgedChip) return;
      requestSubmit({ text: queryText });
    },
    retryFailedEval: retryChipKey === null ? null : () => retry(retryChipKey),
  });

  return (
    <EmptyFilterStateView
      content={content}
      actions={actions}
      notice={hasFilters && looksLikeEmail(queryText) ? <EmailRedactionNotice /> : null}
      // Lets the user drop individual predicates of an active filter without retyping the query.
      footer={hasFilters ? <QueryBreakdownChips /> : null}
    />
  );
}

/** What the empty table shows, given its content and actions; reads no store or API. */
export function EmptyFilterStateView({
  content,
  actions,
  notice = null,
  footer = null,
}: {
  content: EmptyContent;
  actions: ReturnType<typeof emptyStateActions>;
  notice?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Flex align="center" justify="center" height="full" paddingX={6} paddingY={12}>
      <Stack gap={5} align="center" textAlign="center" maxWidth="440px">
        <LangWatchMark />
        <Stack gap={1.5} align="center">
          <Heading textStyle="lg" fontWeight="semibold" color="fg">
            {content.title}
          </Heading>
          <Text textStyle="sm" color="fg.muted" lineHeight="1.6">
            {content.description}
          </Text>
          {content.link && (
            <RoutedLink href={content.link.href} textStyle="sm" color="blue.fg">
              {content.link.label}
            </RoutedLink>
          )}
          {content.note && (
            <Text textStyle="xs" color="fg.subtle" lineHeight="1.6">
              {content.note}
            </Text>
          )}
        </Stack>

        {notice}

        {actions.length > 0 && (
          <HStack gap={2} flexWrap="wrap" justify="center">
            {actions.map((a) => (
              <Button
                key={a.label}
                size="sm"
                variant={a.primary ? "solid" : "subtle"}
                colorPalette={a.primary ? "blue" : "gray"}
                onClick={a.onClick}
              >
                {a.label}
              </Button>
            ))}
          </HStack>
        )}

        {footer}
      </Stack>
    </Flex>
  );
}
