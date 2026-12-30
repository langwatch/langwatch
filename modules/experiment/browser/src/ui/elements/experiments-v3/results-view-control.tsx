import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Menu } from "@langwatch/design-system/menu";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Box, Button, HStack, IconButton, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { disambiguateNames } from "@langwatch/experiment-contract";
import { ListFilter, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEvaluatorNames } from "../../../behavior/experiments-v3/use-evaluator-name.ts";
import {
  useResultsViewContext,
  type ResultsViewApi,
} from "../../../behavior/experiments-v3/use-results-view.ts";
import { useTargetNames } from "../../../behavior/experiments-v3/use-target-name.ts";
import { rerunQuestion } from "../../../model/experiments-v3/results-view-rerun.ts";
import { categoryPhrase, reviewPhrase } from "../../../model/experiments-v3/results-view-review.ts";
import {
  DEFAULT_RESULTS_VIEW,
  gradableTargets,
  gradedKeys,
  gradedKeysOfTarget,
  type ResultsStatusFilter,
  type ResultsSort,
  type ResultsView,
} from "../../../model/experiments-v3/results-view.ts";
import { CategoryChoices } from "./results-view-category-menu.tsx";
import { ChoiceGroup } from "./results-view-choice-group.tsx";
import { ReviewChoices } from "./results-view-review-menu.tsx";

const ANY_TARGET = "any";

const STATUS_LABEL: Record<ResultsStatusFilter, string> = {
  all: "All rows",
  failed: "Failed",
  passed: "Passed",
};

/** "LLM score" stays "LLM score" instead of "LLM score score". */
export const scoreName = (name: string): string =>
  /\bscore$/i.test(name.trim()) ? name.trim() : `${name} score`;

/** Display names: `graderName` for evaluators and evaluator targets, `targetName` for targets. */
const useGraderNames = ({
  evaluators,
  targets,
}: Pick<ResultsViewApi, "evaluators" | "targets">) => {
  const evaluatorNames = useEvaluatorNames(evaluators);
  const targetNames = useTargetNames(targets);
  // Duplicated prompts share a name, so numbered like the target headers.
  const shownNames = disambiguateNames(targetNames);
  const targetName = (id: string) =>
    shownNames[targets.findIndex((target) => target.id === id)] ?? id;
  const graderName = (id: string) => evaluatorNames.get(id) ?? targetName(id);
  return { graderName, targetName };
};

/** The ids a menu can filter or sort on: all of them, or only those graded on one target. */
const gradersFor = ({ api, targetId }: { api: ResultsViewApi; targetId?: string }): string[] => {
  const target = api.targets.find((candidate) => candidate.id === targetId);
  return target
    ? gradedKeysOfTarget({ target, evaluators: api.evaluators })
    : gradedKeys({ evaluators: api.evaluators, targets: api.targets });
};

/** The evaluators with a score on the chosen target, or on any target while none is chosen. */
const scoredOn = ({ api, targetId }: { api: ResultsViewApi; targetId?: string }): Set<string> =>
  targetId === undefined ? api.scoredEvaluatorIds : (api.scoredByTarget[targetId] ?? new Set());

/** Keeps a score sort only while the target now chosen has scores for it: else it sorts nothing. */
const sortOnTarget = ({
  api,
  targetId,
}: {
  api: ResultsViewApi;
  targetId?: string;
}): ResultsSort => {
  const { sort } = api.view;
  const kept = sort.type !== "score" || scoredOn({ api, targetId }).has(sort.evaluatorId);
  return kept ? sort : DEFAULT_RESULTS_VIEW.sort;
};

/** Reports a menu's open state so counts are only worked out while it shows. */
export function ResultsCountsWhileOpen({ open }: { open: boolean }) {
  const api = useResultsViewContext();
  const setMenuOpen = api?.setMenuOpen;
  useEffect(() => {
    if (!open || !setMenuOpen) return;
    setMenuOpen(true);
    return () => setMenuOpen(false);
  }, [open, setMenuOpen]);
  return null;
}

/** The status part of the summary, naming the evaluator or target it is narrowed to. */
const statusScopeLabel = ({
  api,
  evaluatorName,
  targetName,
  hasManyTargets,
}: {
  api: Pick<ResultsViewApi, "view">;
  evaluatorName: (id: string) => string;
  targetName?: string;
  hasManyTargets?: boolean;
}): string => {
  const { view } = api;
  // A row is here when any target failed it, also one that is scrolled out of sight.
  const anyTarget = hasManyTargets && view.status === "failed" ? " on any target" : "";
  if (view.evaluatorId !== undefined) {
    const status = view.status === "passed" ? "passed" : "failed";
    const on = targetName ? ` on ${targetName}` : anyTarget;
    return `${evaluatorName(view.evaluatorId)} ${status}${on}`;
  }
  if (view.status === "all") return targetName ?? "All rows";
  return `${STATUS_LABEL[view.status]}${targetName ? ` on ${targetName}` : anyTarget}`;
};

/** The summary's scope: the status part, with what people said ("Failed, marked bad by Sam"). */
const scopeLabel = ({
  reviewerName,
  ...input
}: Parameters<typeof statusScopeLabel>[0] & { reviewerName?: (id: string) => string }): string => {
  const { view } = input.api;
  const said = [
    reviewPhrase({
      view,
      reviewerLabel: view.reviewerId === undefined ? undefined : reviewerName?.(view.reviewerId),
    }),
    categoryPhrase({ view }),
  ].filter((phrase): phrase is string => phrase !== undefined);
  if (said.length === 0) return statusScopeLabel(input);
  const review = said.join(", ");
  if (view.status === "all" && view.evaluatorId === undefined) {
    const phrase = `${review.charAt(0).toUpperCase()}${review.slice(1)}`;
    return input.targetName ? `${phrase} on ${input.targetName}` : phrase;
  }
  return `${statusScopeLabel(input)}, ${review}`;
};

const sortLabel = ({
  sort,
  evaluatorName,
}: {
  sort: ResultsSort;
  evaluatorName: (id: string) => string;
}): string | undefined => {
  if (sort.type === "score") return `sorted by ${evaluatorName(sort.evaluatorId)}`;
  return sort.type === "failures-first" ? "failures first" : undefined;
};

/**
 * What the trigger reads while a view is on, e.g. "Exact match failed · 2 of 6",
 * "Failed on GPT prompt · 3 of 10" or "Sorted by LLM score".
 */
export const resultsViewSummary = (input: ResultsViewSummaryInput): string => {
  const { scope, detail } = summaryParts(input);
  return `${scope}${detail}`;
};

type ResultsViewSummaryInput = {
  api: Pick<ResultsViewApi, "view" | "visibleRows" | "rowCount">;
  evaluatorName?: (id: string) => string;
  targetName?: string;
  /** There is more than one target a row can fail on. */
  hasManyTargets?: boolean;
  /** Names the person a review is narrowed to. */
  reviewerName?: (id: string) => string;
};

/** The summary as its names, which may be long, and the count and sort that follow them. */
const summaryParts = ({
  api,
  evaluatorName = (id) => id,
  targetName,
  hasManyTargets,
  reviewerName,
}: ResultsViewSummaryInput): { scope: string; detail: string } => {
  const { view, visibleRows, rowCount } = api;
  const filtered =
    view.status !== "all" ||
    view.evaluatorId !== undefined ||
    view.review !== "any" ||
    view.categories.length > 0 ||
    view.noCategory;
  if (!filtered && view.targetId === undefined) {
    if (view.sort.type === "score") {
      return { scope: `Sorted by ${evaluatorName(view.sort.evaluatorId)}`, detail: "" };
    }
    return {
      scope: view.sort.type === "failures-first" ? "Failures first" : "All rows",
      detail: "",
    };
  }
  const scope = scopeLabel({ api, evaluatorName, targetName, hasManyTargets, reviewerName });
  const count = filtered ? `${visibleRows.length} of ${rowCount}` : `all ${rowCount}`;
  const sorted = sortLabel({ sort: view.sort, evaluatorName });
  return { scope, detail: ` · ${count}${sorted ? ` · ${sorted}` : ""}` };
};

/** A rerun ignores the review and the category: its label says so, as it does for the evaluator. */
const rerunIgnores = (view: ResultsView): string =>
  [
    view.review === "any" ? "" : ", any review",
    view.categories.length > 0 || view.noCategory ? ", any category" : "",
  ].join("");

function MenuLine({
  value,
  label,
  testId,
  disabled,
  onSelect,
}: {
  value: string;
  label: string;
  testId: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <Menu.Item value={value} onClick={onSelect} disabled={disabled} data-testid={testId}>
      <Text flex={1}>{label}</Text>
    </Menu.Item>
  );
}

const sortKey = (sort: ResultsSort): string =>
  sort.type === "score" ? `${sort.evaluatorId}-${sort.direction}` : sort.type;

/**
 * The results filter: show all, failed or passed rows, narrow to a target or an evaluator, sort,
 * and rerun the failures. Sits at the end of the dataset header, the part of the table every screen
 * width opens on. Shows nothing outside the table.
 */
export function ResultsViewControl() {
  const api = useResultsViewContext();
  if (!api) return null;
  return (
    <>
      <ResultsViewMenu api={api} />
      <RerunConfirm api={api} />
    </>
  );
}

/** Asks before a rerun that runs many cells, since each one is a paid call. */
function RerunConfirm({ api }: { api: ResultsViewApi }) {
  const { pendingRerun, confirmRerun, cancelRerun } = api;
  // Kept while the dialog leaves the screen, so its text does not blank mid-animation.
  const shown = useRef(pendingRerun);
  if (pendingRerun) shown.current = pendingRerun;
  const pending = shown.current;
  const question = rerunQuestion(pending ?? { rows: 0, cells: 0 });
  return (
    <ConfirmDialog
      open={pendingRerun !== undefined}
      onClose={cancelRerun}
      tone="default"
      title={question.title}
      description={question.description}
      confirmLabel="Rerun"
      onConfirm={confirmRerun}
      finalFocusEl={() =>
        (pending?.openerId ? document.getElementById(pending.openerId) : null) ??
        document.querySelector<HTMLElement>('[data-testid="results-view-trigger"]')
      }
    />
  );
}

function ClearViewButton({
  onClear,
  testId = "results-view-clear",
}: {
  onClear: () => void;
  testId?: string;
}) {
  return (
    <Tooltip content="Clear filter and sort">
      <IconButton
        size="2xs"
        variant="ghost"
        aria-label="Clear filter and sort"
        data-testid={testId}
        onClick={onClear}
      >
        <X size={12} />
      </IconButton>
    </Tooltip>
  );
}

/** Whether the filter control of this table is scrolled out of sight, also when only partly. */
const useControlOutOfSight = ({ isActive }: { isActive: boolean }) => {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [isOutOfSight, setIsOutOfSight] = useState(false);
  useEffect(() => {
    const control = anchorRef.current
      ?.closest("table")
      ?.querySelector("[data-results-view-control]");
    if (!isActive || !control || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setIsOutOfSight(entry !== undefined && entry.intersectionRatio < 0.9),
      { threshold: [0, 0.9] },
    );
    observer.observe(control);
    return () => observer.disconnect();
  }, [isActive]);
  return { anchorRef, isOutOfSight: isActive && isOutOfSight };
};

/**
 * Says over the targets that rows are filtered or sorted while the control itself is scrolled out
 * of sight, so nobody reads a filtered table as the whole one. It can be cleared from here.
 */
export function ResultsViewReminder() {
  const api = useResultsViewContext();
  const { anchorRef, isOutOfSight } = useControlOutOfSight({ isActive: api?.isActive ?? false });
  return (
    <HStack ref={anchorRef} gap={0.5} position="sticky" left={2} zIndex={1} bg="bg.panel">
      {api && isOutOfSight && <ReminderText api={api} />}
    </HStack>
  );
}

/** A person's name for the summary; one whose verdicts are gone from the list is "someone". */
const reviewerLabelOf = ({ api, id }: { api: Pick<ResultsViewApi, "reviewers">; id: string }) =>
  api.reviewers.find((reviewer) => reviewer.id === id)?.label ?? "someone";

function ReminderText({ api }: { api: ResultsViewApi }) {
  const { graderName: evaluatorName, targetName } = useGraderNames(api);
  const summary = resultsViewSummary({
    api,
    evaluatorName,
    targetName: api.view.targetId === undefined ? undefined : targetName(api.view.targetId),
    hasManyTargets: gradableTargets({ targets: api.targets }).length > 1,
    reviewerName: (id) => reviewerLabelOf({ api, id }),
  });
  return (
    <>
      <Text
        textStyle="caption"
        color="fg.muted"
        whiteSpace="nowrap"
        data-testid="results-view-reminder"
      >
        {summary}
      </Text>
      <ClearViewButton onClear={api.clearView} testId="results-view-reminder-clear" />
    </>
  );
}

function ResultsViewMenu({ api }: { api: ResultsViewApi }) {
  const { graderName: evaluatorName, targetName } = useGraderNames(api);

  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const targetChoices = gradableTargets({ targets: api.targets });
  const { view, setView, clearView, counts, isActive, hasResults, isRunning } = api;
  const chosenTargetName = view.targetId === undefined ? undefined : targetName(view.targetId);
  const onTarget = chosenTargetName === undefined ? "" : ` on ${chosenTargetName}`;
  const anyReview = rerunIgnores(view);
  const rerunLabel =
    view.evaluatorId === undefined
      ? `Rerun failed${onTarget}${anyReview} (${counts.failed})`
      : `Rerun failed rows${onTarget}, all evaluators${anyReview} (${counts.failed})`;
  const graders = gradersFor({ api, targetId: view.targetId });
  const scoredHere = scoredOn({ api, targetId: view.targetId });
  const scoredGraders = graders.filter((id) => scoredHere.has(id));

  if (!hasResults) {
    return (
      <HStack gap={0.5}>
        <Tooltip content="Run the workbench to filter and sort its results">
          <Button
            aria-label="Filter and sort results"
            size="xs"
            variant="ghost"
            disabled
            data-testid="results-view-trigger"
          >
            <ListFilter size={12} />
            Filter
          </Button>
        </Tooltip>
        {isActive && <ClearViewButton onClear={clearView} />}
      </HStack>
    );
  }

  const summary = summaryParts({
    api,
    evaluatorName,
    targetName: chosenTargetName,
    hasManyTargets: targetChoices.length > 1,
    reviewerName: (id) => reviewerLabelOf({ api, id }),
  });
  const sortOptions: { sort: ResultsSort; label: string }[] = [
    { sort: DEFAULT_RESULTS_VIEW.sort, label: "Dataset order" },
    { sort: { type: "failures-first" }, label: "Failures first" },
    ...scoredGraders.flatMap((id) =>
      (["desc", "asc"] as const).map((direction) => ({
        sort: { type: "score" as const, evaluatorId: id, direction },
        label: `${scoreName(evaluatorName(id))}, ${direction === "desc" ? "high to low" : "low to high"}`,
      })),
    ),
  ];
  // The visible summary is the name too, so a screen reader hears that rows are hidden.
  const triggerName = isActive
    ? `Filter and sort results, ${summary.scope}${summary.detail.replaceAll(" · ", ", ")}`
    : "Filter and sort results";

  return (
    <HStack
      gap={0.5}
      flexShrink={0}
      position="sticky"
      right={2}
      zIndex={1}
      bg="bg.panel"
      data-results-view-control
    >
      <ResultsCountsWhileOpen open={isMenuOpen} />
      <Menu.Root
        positioning={{ placement: "bottom-start" }}
        onOpenChange={(event) => setIsMenuOpen(event.open)}
      >
        {/* No tooltip: it would overwrite the trigger's id, and the menu is placed by that id. */}
        <Menu.Trigger asChild>
          <Button
            aria-label={triggerName}
            size="xs"
            variant={isActive ? "subtle" : "ghost"}
            color={isActive ? "fg" : "fg.muted"}
            data-testid="results-view-trigger"
          >
            <Box as="span" display={isActive ? { base: "none", xl: "inline-flex" } : "inline-flex"}>
              <ListFilter size={12} />
            </Box>
            {!isActive && "Filter"}
            {isActive && (
              <Box
                as="span"
                data-testid="results-view-summary"
                title={`${summary.scope}${summary.detail}`}
                display="inline-flex"
                maxWidth={{ base: "120px", xl: "280px" }}
                overflow="hidden"
                whiteSpace="pre"
              >
                {/* The names give way on a small screen; the count stays readable. */}
                <Box as="span" overflow="hidden" textOverflow="ellipsis" minWidth="48px">
                  {summary.scope}
                </Box>
                <Box as="span" overflow="hidden" textOverflow="ellipsis" flexShrink={0}>
                  {summary.detail}
                </Box>
              </Box>
            )}
          </Button>
        </Menu.Trigger>
        <Menu.Content
          minWidth="240px"
          maxWidth="calc(100vw - 16px)"
          maxHeight="calc(100vh - 112px)"
          overflowY="auto"
        >
          <ChoiceGroup
            title="Show"
            value={view.evaluatorId === undefined ? view.status : ""}
            onValueChange={(status) =>
              setView({ ...view, status: status as ResultsStatusFilter, evaluatorId: undefined })
            }
          >
            {(["all", "failed", "passed"] as const).map((status) => (
              <Menu.RadioItem
                key={status}
                value={status}
                data-testid={`results-view-status-${status}`}
              >
                {`${STATUS_LABEL[status]} (${api.showCounts[status]})`}
              </Menu.RadioItem>
            ))}
          </ChoiceGroup>
          <ReviewChoices api={api} />
          <CategoryChoices api={api} />
          {targetChoices.length > 1 && (
            <ChoiceGroup
              title="Target"
              value={view.targetId ?? ANY_TARGET}
              onValueChange={(id) => {
                const targetId = id === ANY_TARGET ? undefined : id;
                setView({ ...view, targetId, sort: sortOnTarget({ api, targetId }) });
              }}
            >
              <Menu.RadioItem value={ANY_TARGET} data-testid="results-view-target-any">
                Any target
              </Menu.RadioItem>
              {targetChoices.map((target) => (
                <Menu.RadioItem
                  key={target.id}
                  value={target.id}
                  data-testid={`results-view-target-${target.id}`}
                >
                  {targetName(target.id)}
                </Menu.RadioItem>
              ))}
            </ChoiceGroup>
          )}
          {graders.length > 0 && (
            <ChoiceGroup
              title="Evaluator"
              value={view.evaluatorId ?? ""}
              onValueChange={(id) => setView({ ...view, status: "failed", evaluatorId: id })}
            >
              {graders.map((id) => (
                <Menu.RadioItem key={id} value={id} data-testid={`results-view-evaluator-${id}`}>
                  {`${evaluatorName(id)} failed (${api.failedByEvaluator[id] ?? 0})`}
                </Menu.RadioItem>
              ))}
            </ChoiceGroup>
          )}
          <ChoiceGroup
            title="Sort"
            value={sortKey(view.sort)}
            onValueChange={(key) => {
              const chosen = sortOptions.find((option) => sortKey(option.sort) === key);
              if (chosen) setView({ ...view, sort: chosen.sort });
            }}
          >
            {sortOptions.map(({ sort, label }) => (
              <Menu.RadioItem
                key={sortKey(sort)}
                value={sortKey(sort)}
                data-testid={`results-view-sort-${sortKey(sort)}`}
              >
                {label}
              </Menu.RadioItem>
            ))}
          </ChoiceGroup>
          {(counts.failed > 0 || isRunning) && (
            <>
              <Menu.Separator />
              <MenuLine
                value="rerun-failed"
                label={rerunLabel}
                testId="results-view-rerun-failed"
                disabled={isRunning}
                onSelect={() =>
                  api.rerunFailed({ targetId: view.targetId, evaluatorId: view.evaluatorId })
                }
              />
            </>
          )}
        </Menu.Content>
      </Menu.Root>
      {isActive && <ClearViewButton onClear={clearView} />}
    </HStack>
  );
}

/** The table body's message when a filter matches no row. */
export function ResultsViewEmpty({ columnCount }: { columnCount: number }) {
  const api = useResultsViewContext();
  if (!api) return null;
  const message =
    api.view.status === "failed" &&
    api.view.review === "any" &&
    api.view.categories.length === 0 &&
    !api.view.noCategory
      ? "No failed rows"
      : "No rows match this filter";
  return (
    <tr data-testid="results-view-empty">
      <td colSpan={columnCount} aria-label={message}>
        <Box position="sticky" left={0} width="min(640px, 90vw)" paddingY={6}>
          <NoDataInfoBlock
            size="line"
            title={message}
            action={{ label: "Clear filter", onClick: api.clearView }}
          />
        </Box>
      </td>
    </tr>
  );
}

/** The target header menu's shortcuts: show, sort by and rerun this target's failures. */
export function TargetResultsMenuItems({ targetId }: { targetId: string }) {
  const api = useResultsViewContext();
  return api?.hasResults ? <TargetResultsItems api={api} targetId={targetId} /> : null;
}

function TargetResultsItems({ api, targetId }: { api: ResultsViewApi; targetId: string }) {
  const { graderName: nameOf } = useGraderNames(api);
  const failed = api.failedByTarget[targetId] ?? 0;
  const isGradable = gradableTargets({ targets: api.targets }).some((t) => t.id === targetId);
  const graders = isGradable
    ? gradersFor({ api, targetId }).filter((id) => scoredOn({ api, targetId }).has(id))
    : [];
  if (failed === 0 && graders.length === 0) return null;
  return (
    <>
      <Menu.Separator />
      {failed > 0 && (
        <>
          <MenuLine
            value="show-failed"
            label={`Show failed rows (${failed})`}
            testId={`target-show-failed-${targetId}`}
            onSelect={() => api.setView({ ...DEFAULT_RESULTS_VIEW, status: "failed", targetId })}
          />
          <MenuLine
            value="rerun-failed"
            label={`Rerun failed (${failed})`}
            testId={`target-rerun-failed-${targetId}`}
            disabled={api.isRunning}
            onSelect={() => api.rerunFailed({ targetId })}
          />
        </>
      )}
      {graders.map((id) => (
        <MenuLine
          key={id}
          value={`sort-${id}`}
          label={`Sort by ${scoreName(nameOf(id))}`}
          testId={`target-sort-${targetId}-${id}`}
          onSelect={() =>
            api.setView({
              ...api.view,
              targetId,
              sort: { type: "score", evaluatorId: id, direction: "desc" },
            })
          }
        />
      ))}
    </>
  );
}
