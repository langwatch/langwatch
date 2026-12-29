/**
 * One stored board: its header, the ask bar, its widgets or the one empty board view, and its one
 * widget editor, opened from the picker. A reader who cannot edit it gets it view-only.
 * @see modules/dashboard/specs/dashboards-v2.feature and dashboards-widget-flow.feature
 */

import { UiPageLoading, UiPageNotFound } from "@langwatch/browser/page-fallbacks";
import type { DashboardProduct } from "@langwatch/dashboard-contract";
import { Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { useEffect } from "react";

import {
  DashboardRefetchIntervalContext,
  useDashboardAutoRefresh,
} from "../../../../behavior/use-dashboard-auto-refresh.ts";
import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import type { DashboardWidgetDraft } from "../../../../model/dashboard-widget-draft.ts";
import { DashboardRefreshProvider } from "../../../../ui/sections/use-dashboard-auto-refresh.ts";
import { useApplyTemplate } from "../../behavior/use-apply-template.ts";
import {
  useBlockPickerAddress,
  WIDGET_PICKER_QUERY_KEY,
} from "../../behavior/use-block-picker-address.ts";
import { useBoardAccess } from "../../behavior/use-board-access.ts";
import { useBoardDataFrom } from "../../behavior/use-board-data-from.ts";
import { useBoardEditor } from "../../behavior/use-board-editor.ts";
import { type UnsavedBoard, useBoardHeaderEdits } from "../../behavior/use-board-header-edits.ts";
import { useBoardPeriod, useBoardRange } from "../../behavior/use-board-period.ts";
import { useBoardReads } from "../../behavior/use-board-reads.ts";
import { useBoardScope } from "../../behavior/use-board-scope.ts";
import { useBoardTitleRename } from "../../behavior/use-board-title-rename.ts";
import { useBoardWidgets } from "../../behavior/use-board-widgets.ts";
import { useDashboardViewed } from "../../behavior/use-dashboard-viewed.ts";
import { openDraftAddress, useDraftBoard } from "../../behavior/use-draft-board.ts";
import { useEmptyWidgets } from "../../behavior/use-empty-widgets.ts";
import { useLimitFailedWidgets } from "../../behavior/use-limit-failed-widgets.ts";
import { useNewWidgetProject } from "../../behavior/use-new-widget-project.ts";
import { useRereadMissingBoard } from "../../behavior/use-reread-missing-board.ts";
import { type SavedBoard, useSavedDashboards } from "../../behavior/use-saved-dashboards.ts";
import {
  UnsavedBoardProvider,
  useBoardLangyChip,
  useLangyAsk,
} from "../../langy/behavior/use-board-langy.ts";
import {
  boardContextChip,
  boardSetupDraft,
  boardSubject,
  widgetActionDraft,
  widgetChartDraft,
  widgetMissingDataDraft,
  widgetPromptDraft,
  widgetSetupDraft,
} from "../../langy/model/board-langy.ts";
import { BoardLangy } from "../../langy/ui/sections/board-langy.tsx";
import { boardPeriodKey } from "../../model/board-period.ts";
import { DRAFT_SEGMENT, myDashboardId, offersTemplates } from "../../model/boards.ts";
import { AddBlockCard, EmptyBoard } from "../blocks/blank-board.tsx";
import { BoardHeader } from "../blocks/board-header.tsx";
import { BoardPage } from "../blocks/board-page.tsx";
import { BoardPeriodControl } from "../blocks/board-period-control.tsx";
import { BoardReads, DataFromStatus, shareAudience } from "../blocks/board-reads.tsx";
import { BoardScopeControl } from "../blocks/board-scope-control.tsx";
import { EmptyWidgetsBanner } from "../blocks/empty-widgets-banner.tsx";
import { LimitFailedWidgetsBanner } from "../blocks/limit-failed-widgets-banner.tsx";
import { OldAnalyticsBanner } from "../blocks/old-analytics-banner.tsx";
import { ScopeConfirmDialog } from "../blocks/scope-confirm-dialog.tsx";
import { ShareDataWarningDialog } from "../blocks/share-data-warning-dialog.tsx";
import { AddWidgetButton } from "../elements/add-widget-button.tsx";
import { BlockPickerDialog } from "./block-picker-dialog.tsx";
import { BoardWidgetEditor } from "./board-widget-editor.tsx";
import { BoardWidgetsGrid } from "./board-widgets-grid.tsx";
import { DashboardsGate } from "./dashboards-gate.tsx";
import { InBoardOwnProject } from "./in-board-own-project.tsx";
import { ProjectBoardUnavailable } from "./project-board-unavailable.tsx";

/** A Gateway or Governance board reads the organization's data, not a project's (ADR-002, D2). */
const ORGANIZATION_DATA_HOMES: readonly DashboardProduct[] = ["gateway", "governance"];

/** What the header's lent actions point at; a board not stored yet offers none. */
function boardPointer({
  board,
  unsaved,
  boardWidgets: { status, widgets },
}: {
  board: SavedBoard;
  unsaved: UnsavedBoard | undefined;
  boardWidgets: ReturnType<typeof useBoardWidgets>;
}) {
  if (unsaved) return {};
  const widgetCount = status === "success" ? widgets.length : void 0;
  return {
    pointer: {
      boardKind: "dashboard" as const,
      boardId: board.id,
      boardPointerId: board.id,
      widgetCount,
    },
  };
}

/** On a new board, Langy's asks store it first and then name the stored board. */
function unsavedLangy(unsaved: UnsavedBoard | undefined) {
  return unsaved && { draftId: DRAFT_SEGMENT, storedBoardId: unsaved.materialise };
}

/** Whether the board reads the organization, and its empty-board templates. */
function boardDataHome({ board, projectSlug }: { board: SavedBoard; projectSlug: string }) {
  const { homeProduct } = board;
  return {
    readsOrganization: ORGANIZATION_DATA_HOMES.includes(homeProduct),
    templates: offersTemplates({ projectSlug, homeProduct }),
  };
}

function OpenBoard({ board, unsaved }: { board: SavedBoard; unsaved?: UnsavedBoard }) {
  const host = useAnalyticsHost();
  const projectId = host.project()?.id ?? "";
  const saved = useSavedDashboards();
  const { readsOrganization, templates } = boardDataHome({
    board,
    projectSlug: saved.projectSlug,
  });
  const { access, names } = useBoardAccess(board);
  const { canEdit } = access;
  const scope = useBoardScope();
  const dataFrom = useBoardDataFrom({ board, readsOrganization });
  const newWidgets = useNewWidgetProject({ board, reading: dataFrom.reading });
  const boardWidgets = useBoardWidgets({
    dashboardId: board.id,
    projectsFor: newWidgets.projectsFor,
    isOwnedElsewhere: !access.isHome,
    storedBoardId: unsaved?.materialise,
  });
  const headerEdits = useBoardHeaderEdits({ board, unsaved, names, scope });
  const { description, saveDescription } = headerEdits;
  const stage = useBoardReads({
    board,
    dataFrom,
    boardWidgets,
    canEdit,
    pickScope: headerEdits.pickScope,
    existingNames: saved.boards.map(({ name }) => name),
  });
  const { shareWarning, showsWidgets } = stage;
  const { range, refreshApplies } = useBoardRange();
  const autoRefresh = useDashboardAutoRefresh({ live: range === "live", ended: !refreshApplies });
  const { grain, custom, period, setRange, setCustom, setGrain } = useBoardPeriod({
    refreshedAt: autoRefresh.refreshedAt,
  });
  const picker = useBlockPickerAddress();
  const { widgets } = boardWidgets;
  useDashboardViewed({
    dashboardId: board.id,
    dashboardKind: "stored",
    widgetCount: widgets.length,
    // A new board is viewed once stored; a draft nobody edits was never a dashboard.
    isLoaded: boardWidgets.status === "success" && !unsaved,
  });
  const subject = boardSubject({ board, widgets, newWidgets: newWidgets.project });
  const langy = useLangyAsk();
  useBoardLangyChip(boardContextChip({ board: subject, range, period }));
  const editor = useBoardEditor({ board: subject, period, widgets });
  const empty = useEmptyWidgets();
  const emptyWidgetNames = empty.emptyNames({ widgets, keyOf: ({ id }) => id });
  const limitFailedWidgets = useLimitFailedWidgets();
  const askLangyToSetUp = langy.enabled
    ? () => langy.ask(boardSetupDraft({ emptyWidgetNames, board: subject, period }))
    : undefined;

  const openPicker = () => {
    if (!picker.isOpen) picker.open();
  };
  /** Saves the editor's widget, a new one or an edit, and closes it once that landed. */
  const saveEdited = async (edited: DashboardWidgetDraft) => {
    const widget = editor.editing?.widget ?? null;
    if (await boardWidgets.saveFromEditor({ widget, draft: edited })) editor.close();
  };
  const isEmpty = stage.showsEmpty && boardWidgets.status === "success" && widgets.length === 0;
  const isMyDashboard = myDashboardId({ boards: [board], userId: host.userId() }) === board.id;
  const renameBoard = useBoardTitleRename({ board, unsaved });
  const fromTemplate = useApplyTemplate({
    board,
    unsaved,
    takenNames: saved.boards.map(({ name }) => name),
    projectsFor: newWidgets.projectsFor,
  });

  return (
    <BoardReads source={stage.source} known={dataFrom.known}>
      <BoardPage
        header={
          <BoardHeader
            name={board.name}
            description={description}
            scope={
              <BoardScopeControl
                scope={board.scope}
                lock={access.scopeLock}
                names={names}
                onPick={shareWarning.pickScope}
              />
            }
            onRename={renameBoard}
            onDescribe={canEdit && !isMyDashboard ? saveDescription : void 0}
            {...boardPointer({ board, unsaved, boardWidgets })}
            action={stage.mayEditWidgets ? <AddWidgetButton onClick={openPicker} /> : null}
            periodControl={
              <BoardPeriodControl
                range={range}
                grain={grain}
                custom={custom}
                period={period}
                refresh={autoRefresh.option}
                refreshApplies={refreshApplies}
                onRangeChange={setRange}
                onCustomChange={setCustom}
                onGrainChange={setGrain}
                onRefreshChange={autoRefresh.setOption}
                onRefreshNow={autoRefresh.refreshNow}
              />
            }
          />
        }
      >
        <BoardLangy
          board={subject}
          period={period}
          withSuggestions={isEmpty && canEdit}
          {...(stage.mayEditWidgets ? { onOpenPicker: openPicker } : {})}
        />
        {boardWidgets.status === "pending" && <Spinner size="sm" />}
        <DataFromStatus
          {...stage.explained}
          isDuplicating={stage.isDuplicating}
          onDuplicate={stage.duplicateMine}
          onRetry={dataFrom.retry}
        />
        {boardWidgets.status === "error" && (
          <HandledErrorAlert
            error={boardWidgets.error}
            fallbackTitle="This dashboard could not load its widgets"
          />
        )}
        {isEmpty && !canEdit && (
          <Text textStyle="bodySm" color="fg.muted">
            This dashboard has no widgets yet.
          </Text>
        )}
        {isEmpty && canEdit && templates && (
          <EmptyBoard
            applyingId={fromTemplate.applyingId}
            projectPick={newWidgets.pick}
            onUse={(template) => void fromTemplate.apply(template)}
          />
        )}
        {showsWidgets && boardWidgets.status === "success" && widgets.length > 0 && (
          <DashboardRefetchIntervalContext.Provider value={autoRefresh.refetchInterval}>
            <DashboardRefreshProvider
              refreshedAt={autoRefresh.refreshedAt}
              refreshNows={autoRefresh.refreshNows}
            >
              <VStack align="stretch" gap={4}>
                <EmptyWidgetsBanner
                  emptyWidgetNames={emptyWidgetNames}
                  onAskLangy={askLangyToSetUp}
                />
                <LimitFailedWidgetsBanner
                  failed={limitFailedWidgets.count({ widgets, keyOf: ({ id }) => id })}
                  total={widgets.length}
                />
                <BoardWidgetsGrid
                  projectId={projectId}
                  projectSlug={saved.projectSlug}
                  dashboardId={board.id}
                  boardName={board.name}
                  widgets={widgets}
                  period={period}
                  periodKey={boardPeriodKey({ range, grain, period })}
                  isWriting={boardWidgets.isWriting}
                  refusalOf={stage.refusalOf}
                  onEmptyChange={({ widget, empty: showsNoData }) =>
                    empty.report({ key: widget.id, empty: showsNoData })
                  }
                  onLimitFailureChange={({ widget, limited }) =>
                    limitFailedWidgets.report({ key: widget.id, limited })
                  }
                  langyFor={
                    langy.enabled
                      ? (widget) => ({
                          ask: () =>
                            langy.ask(widgetPromptDraft({ widget, board: subject, period })),
                          setUp: (setup) =>
                            langy.ask(widgetSetupDraft({ setup, widget, board: subject, period })),
                          setUpMissing: (missing) =>
                            langy.ask(
                              widgetMissingDataDraft({ missing, widget, board: subject, period }),
                            ),
                          askAbout: (about, click) =>
                            langy.ask(
                              widgetChartDraft({
                                subject: about,
                                click,
                                widget,
                                board: subject,
                                period,
                              }),
                            ),
                          act: (action) =>
                            langy.ask(
                              widgetActionDraft({ action, widget, board: subject, period }),
                            ),
                        })
                      : undefined
                  }
                  {...(canEdit
                    ? {
                        onEdit: editor.open,
                        onDuplicate: (widget) => void boardWidgets.duplicateWidget(widget),
                        onDelete: (widget) => void boardWidgets.removeWidget(widget),
                        onPlacementsCommit: (placements) =>
                          void boardWidgets.commitPlacements(placements),
                      }
                    : {})}
                />
                {canEdit && <AddBlockCard onClick={() => openPicker()} />}
              </VStack>
            </DashboardRefreshProvider>
          </DashboardRefetchIntervalContext.Provider>
        )}
        {stage.mayEditWidgets && picker.isOpen && (
          <BlockPickerDialog
            board={subject}
            period={period}
            {...startingPickerKind(board.homeProduct)}
            projectPick={newWidgets.pick}
            onAddWidgets={boardWidgets.addQuestionWidgets}
            onSkip={() => {
              editor.open({ widget: null, withLangy: false, closing: [WIDGET_PICKER_QUERY_KEY] });
            }}
            onClose={picker.close}
          />
        )}
        {stage.mayEditWidgets && editor.editing && (
          <BoardWidgetEditor
            key={editor.editing.widget?.id ?? "new"}
            widget={editor.editing.widget}
            projectPick={newWidgets.pick}
            projectId={projectId}
            projectSlug={saved.projectSlug}
            dashboardId={board.id}
            period={period}
            isSaving={boardWidgets.isSaving}
            saveRefusal={boardWidgets.saveRefusal}
            {...(editor.asks ? { asks: editor.asks } : {})}
            onAsk={editor.ask}
            onClose={() => {
              boardWidgets.clearSaveRefusal();
              editor.close();
            }}
            onSave={(edited) => void saveEdited(edited)}
          />
        )}
        <ScopeConfirmDialog
          words={scope.asking}
          isChanging={scope.isChanging}
          onConfirm={scope.confirm}
          onCancel={scope.cancel}
        />
        <ShareDataWarningDialog
          audience={shareAudience({ to: shareWarning.asked, names })}
          onCancel={shareWarning.cancel}
          onShareAnyway={shareWarning.shareAnyway}
        />
      </BoardPage>
    </BoardReads>
  );
}

/** The board the address names, in the project in view; the org-level page runs it too. */
export function Board() {
  const host = useAnalyticsHost();
  const projectId = host.project()?.id ?? "";
  const dashboardId = host.route().params.dashboardId;
  const { boards, organizationBoards, isLoading, isRefreshing, loadError, reread } =
    useSavedDashboards();
  const draft = useDraftBoard({ takenNames: boards.map(({ name }) => name) });
  const isDraft = dashboardId === DRAFT_SEGMENT;
  useEffect(() => {
    if (isDraft && projectId) openDraftAddress(projectId);
  }, [isDraft, projectId]);
  const isListed = [...boards, ...organizationBoards].some(({ id }) => id === dashboardId);
  const isMissing = !isLoading && !loadError && !isDraft && !isListed;
  const isRereading = useRereadMissingBoard({ dashboardId, isMissing, reread });
  if (isLoading) return <UiPageLoading />;
  // A member the list refuses sees the page the flag being off shows (AC21).
  if (loadError) return <UiPageNotFound />;
  const board = isDraft
    ? draft.board
    : [...boards, ...organizationBoards].find(({ id }) => id === dashboardId);
  // A board made a moment ago is missing from the list held before it; wait for the re-read.
  if (!board && (isRefreshing || isRereading)) return <UiPageLoading />;
  // A deleted board and one set to Only me read the same: the server tells neither apart.
  if (!board) return <ProjectBoardUnavailable />;
  const unsaved = isDraft ? draft : void 0;
  // Keyed so a board's in-flight edits never leak into the next board; a draft just stored
  // keeps its key, so the screen stays as it was while its address moves to the board's.
  // Above the board, so every Langy ask made on a new board stores it first.
  return (
    <UnsavedBoardProvider value={unsavedLangy(unsaved)}>
      {/* Only the board Dashboards lands on points back to it (AC3i, AC3t). */}
      {board.id === myDashboardId({ boards, userId: host.userId() }) && <OldAnalyticsBanner />}
      <OpenBoard
        key={isDraft || board.id === draft.savedId ? draft.key : board.id}
        board={board}
        {...(unsaved ? { unsaved } : {})}
      />
    </UnsavedBoardProvider>
  );
}

export default function DashboardBoardScreen() {
  return (
    <DashboardsGate>
      <InBoardOwnProject>
        <Board />
      </InBoardOwnProject>
    </DashboardsGate>
  );
}

/** A Coding agents board opens "Add a widget" on its coding-agent widgets. */
function startingPickerKind(homeProduct: DashboardProduct): { startingAgentKind?: "coding" } {
  return homeProduct === "me" ? { startingAgentKind: "coding" } : {};
}
