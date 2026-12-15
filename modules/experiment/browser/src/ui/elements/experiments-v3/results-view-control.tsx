import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Menu } from "@langwatch/design-system/menu";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { Box, Button, HStack, IconButton, Text } from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { disambiguateNames } from "@langwatch/experiment-contract";
import { Check, ListFilter, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useEvaluatorNames } from "../../../behavior/experiments-v3/use-evaluator-name.ts";
import {
  useResultsViewContext,
  type PendingRerun,
  type ResultsViewApi,
} from "../../../behavior/experiments-v3/use-results-view.ts";
import { useTargetNames } from "../../../behavior/experiments-v3/use-target-name.ts";
import {
  DEFAULT_RESULTS_VIEW,
  gradableTargets,
  gradedKeys,
  gradedKeysOfTarget,
  type ResultsStatusFilter,
  type ResultsSort,
} from "../../../model/experiments-v3/results-view.ts";

const STATUS_LABEL: Record<ResultsStatusFilter, string> = {
  all: "All rows",
  failed: "Failed",
  passed: "Passed",
};

/** "LLM score" stays "LLM score" instead of "LLM score score". */
export const scoreName = (name: string): string =>
  /\bscore$/i.test(name.trim()) ? name.trim() : `${name} score`;

const sameSort = (a: ResultsSort, b: ResultsSort): boolean =>
  a.type === b.type &&
  (a.type !== "score" ||
    (b.type === "score" && a.evaluatorId === b.evaluatorId && a.direction === b.direction));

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
const scopeLabel = ({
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
};

/** The summary as its names, which may be long, and the count and sort that follow them. */
const summaryParts = ({
  api,
  evaluatorName = (id) => id,
  targetName,
  hasManyTargets,
}: ResultsViewSummaryInput): { scope: string; detail: string } => {
  const { view, visibleRows, rowCount } = api;
  const filtered = view.status !== "all" || view.evaluatorId !== undefined;
  if (!filtered && view.targetId === undefined) {
    if (view.sort.type === "score") {
      return { scope: `Sorted by ${evaluatorName(view.sort.evaluatorId)}`, detail: "" };
    }
    return {
      scope: view.sort.type === "failures-first" ? "Failures first" : "All rows",
      detail: "",
    };
  }
  const scope = scopeLabel({ api, evaluatorName, targetName, hasManyTargets });
  const count = filtered ? `${visibleRows.length} of ${rowCount}` : `all ${rowCount}`;
  const sorted = sortLabel({ sort: view.sort, evaluatorName });
  return { scope, detail: ` · ${count}${sorted ? ` · ${sorted}` : ""}` };
};

function MenuLine({
  value,
  label,
  checked,
  testId,
  disabled,
  onSelect,
}: {
  value: string;
  label: string;
  checked?: boolean;
  testId: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <Menu.Item value={value} onClick={onSelect} disabled={disabled} data-testid={testId}>
      <HStack gap={2} width="full">
        <Text flex={1}>{label}</Text>
        {checked && <Check size={14} />}
      </HStack>
    </Menu.Item>
  );
}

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

/** What a rerun runs, in the word for the targets it runs: prompts, agents or runs. */
const runNoun = (types: PendingRerun["targetTypes"]): string => {
  const kinds = new Set(types);
  if (kinds.size === 1 && kinds.has("prompt")) return "prompts";
  if (kinds.size === 1 && kinds.has("agent")) return "agents";
  return "target runs";
};

/** Asks before a rerun that runs many cells, since each one uses model credits. */
function RerunConfirm({ api }: { api: ResultsViewApi }) {
  const { pendingRerun, confirmRerun, cancelRerun } = api;
  // Kept while the dialog leaves the screen, so its text does not blank mid-animation.
  const shown = useRef(pendingRerun);
  if (pendingRerun) shown.current = pendingRerun;
  const pending = shown.current;
  return (
    <ConfirmDialog
      open={pendingRerun !== undefined}
      onClose={cancelRerun}
      tone="default"
      title={`Rerun ${pending?.rows} failed ${pending?.rows === 1 ? "row" : "rows"}?`}
      description={`This runs ${pending?.cells} ${pending ? runNoun(pending.targetTypes) : ""} again and uses your model credits.`}
      confirmLabel="Rerun"
      onConfirm={confirmRerun}
      finalFocusEl={() =>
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

function ReminderText({ api }: { api: ResultsViewApi }) {
  const { graderName: evaluatorName, targetName } = useGraderNames(api);
  const summary = resultsViewSummary({
    api,
    evaluatorName,
    targetName: api.view.targetId === undefined ? undefined : targetName(api.view.targetId),
    hasManyTargets: gradableTargets({ targets: api.targets }).length > 1,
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
  const rerunLabel =
    view.evaluatorId === undefined
      ? `Rerun failed${onTarget} (${counts.failed})`
      : `Rerun failed rows${onTarget}, all evaluators (${counts.failed})`;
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
  });
  const withSort = (sort: ResultsSort) => setView({ ...view, sort });
  const sortLine = ({ sort, label, id }: { sort: ResultsSort; label: string; id: string }) => (
    <MenuLine
      key={id}
      value={id}
      label={label}
      testId={`results-view-sort-${id}`}
      checked={sameSort(view.sort, sort)}
      onSelect={() => withSort(sort)}
    />
  );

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
            aria-label="Filter and sort results"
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
        <Menu.Content minWidth="240px" maxWidth="calc(100vw - 16px)">
          <Menu.ItemGroup title="Show">
            {(["all", "failed", "passed"] as const).map((status) => (
              <MenuLine
                key={status}
                value={`status-${status}`}
                label={`${STATUS_LABEL[status]} (${api.showCounts[status]})`}
                testId={`results-view-status-${status}`}
                checked={view.status === status && view.evaluatorId === undefined}
                onSelect={() => setView({ ...view, status, evaluatorId: undefined })}
              />
            ))}
          </Menu.ItemGroup>
          {targetChoices.length > 1 && (
            <Menu.ItemGroup title="Target">
              <MenuLine
                value="target-any"
                label="Any target"
                testId="results-view-target-any"
                checked={view.targetId === undefined}
                onSelect={() =>
                  setView({ ...view, targetId: undefined, sort: sortOnTarget({ api }) })
                }
              />
              {targetChoices.map((target) => (
                <MenuLine
                  key={target.id}
                  value={`target-${target.id}`}
                  label={targetName(target.id)}
                  testId={`results-view-target-${target.id}`}
                  checked={view.targetId === target.id}
                  onSelect={() =>
                    setView({
                      ...view,
                      targetId: target.id,
                      sort: sortOnTarget({ api, targetId: target.id }),
                    })
                  }
                />
              ))}
            </Menu.ItemGroup>
          )}
          {graders.length > 0 && (
            <Menu.ItemGroup title="Evaluator">
              {graders.map((id) => (
                <MenuLine
                  key={id}
                  value={`evaluator-${id}`}
                  label={`${evaluatorName(id)} failed (${api.failedByEvaluator[id] ?? 0})`}
                  testId={`results-view-evaluator-${id}`}
                  checked={view.evaluatorId === id}
                  onSelect={() => setView({ ...view, status: "failed", evaluatorId: id })}
                />
              ))}
            </Menu.ItemGroup>
          )}
          <Menu.ItemGroup title="Sort">
            {sortLine({ sort: DEFAULT_RESULTS_VIEW.sort, label: "Dataset order", id: "dataset" })}
            {sortLine({
              sort: { type: "failures-first" },
              label: "Failures first",
              id: "failures-first",
            })}
            {scoredGraders.flatMap((id) =>
              (["desc", "asc"] as const).map((direction) =>
                sortLine({
                  sort: { type: "score", evaluatorId: id, direction },
                  label: `${scoreName(evaluatorName(id))}, ${direction === "desc" ? "high to low" : "low to high"}`,
                  id: `${id}-${direction}`,
                }),
              ),
            )}
          </Menu.ItemGroup>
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
  const message = api.view.status === "failed" ? "No failed rows" : "No rows match this filter";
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
