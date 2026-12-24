/**
 * One stored board: its header with its scope, the ask bar, its widgets or the one empty board
 * view, and its one widget editor, opened from the picker that "Add a widget" and the ask bar
 * open. A reader who cannot edit the board gets it view-only; their copy is the sidebar's to make.
 * @see modules/dashboard/specs/dashboards-v2.feature and dashboards-widget-flow.feature
 */

import { UiPageLoading, UiPageNotFound } from "@langwatch/browser/page-fallbacks";
import {
  DEFAULT_DASHBOARD_HOME_PRODUCT,
  type DashboardHomeProduct,
  type DashboardScope,
} from "@langwatch/dashboard-contract";
import { Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { type ReactNode, useEffect } from "react";

import {
  DashboardRefetchIntervalContext,
  useDashboardAutoRefresh,
} from "../../../../behavior/use-dashboard-auto-refresh.ts";
import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import type { DashboardWidgetDraft } from "../../../../model/dashboard-widget-draft.ts";
import { DashboardRefreshProvider } from "../../../../ui/sections/use-dashboard-auto-refresh.ts";
import {
  BoardDataFromContext,
  BoardDataFromNameContext,
  WidgetReadsEveryProjectContext,
} from "../../../dashboard-widget/behavior/use-dashboard-widget-executor.ts";
import { useApplyTemplate } from "../../behavior/use-apply-template.ts";
import {
  useBlockPickerAddress,
  WIDGET_PICKER_QUERY_KEY,
} from "../../behavior/use-block-picker-address.ts";
import { useBoardAccess } from "../../behavior/use-board-access.ts";
import { useBoardDataFrom, useShareDataWarning } from "../../behavior/use-board-data-from.ts";
import { useBoardEditor } from "../../behavior/use-board-editor.ts";
import { useBoardFromTemplate } from "../../behavior/use-board-from-template.ts";
import { type UnsavedBoard, useBoardHeaderEdits } from "../../behavior/use-board-header-edits.ts";
import { useBoardTitleIcon } from "../../behavior/use-board-icon.ts";
import { useBoardPeriod, useBoardRange } from "../../behavior/use-board-period.ts";
import { useBoardProjects } from "../../behavior/use-board-projects.ts";
import { useBoardScope } from "../../behavior/use-board-scope.ts";
import { useBoardWidgets } from "../../behavior/use-board-widgets.ts";
import { useDashboardViewed } from "../../behavior/use-dashboard-viewed.ts";
import {
  afterDraftWrites,
  openDraftAddress,
  useDraftBoard,
} from "../../behavior/use-draft-board.ts";
import { useEmptyWidgets } from "../../behavior/use-empty-widgets.ts";
import { useLibraryBoardEdits } from "../../behavior/use-library-board-edits.ts";
import { useLimitFailedWidgets } from "../../behavior/use-limit-failed-widgets.ts";
import { useOrganizationLibraryOpen } from "../../behavior/use-organization-library-open.ts";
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
import {
  type DataFromReading,
  type DataFromReads,
  dataFromGroups,
} from "../../model/board-data-from.ts";
import { boardPeriodKey } from "../../model/board-period.ts";
import { DRAFT_SEGMENT, myDashboardId, offersTemplates } from "../../model/boards.ts";
import { mayRenameBoard } from "../../model/organization-library.ts";
import { AddBlockCard, EmptyBoard } from "../blocks/blank-board.tsx";
import { BoardDataAggregate } from "../blocks/board-data-aggregate.tsx";
import { BoardDataFromPicker, BoardDataSourceLabel } from "../blocks/board-data-source-label.tsx";
import { BoardDataUnloaded } from "../blocks/board-data-unloaded.tsx";
import { BoardDataUnreadable } from "../blocks/board-data-unreadable.tsx";
import { BoardHeader } from "../blocks/board-header.tsx";
import { BoardPage } from "../blocks/board-page.tsx";
import { BoardPeriodControl } from "../blocks/board-period-control.tsx";
import { BoardProjectChip } from "../blocks/board-project-chip.tsx";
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
import { ProjectBoardUnavailable } from "./project-board-unavailable.tsx";

/** A Gateway or Governance board reads the organization's data, not a project's (ADR-002, D2). */
const ORGANIZATION_DATA_HOMES: readonly DashboardHomeProduct[] = ["gateway", "governance"];

/** Nothing to pick yet, while the list of what I may pick has not answered. */
const NO_SOURCES = { projects: [], gateway: false, governance: false };

/**
 * The header's project slot, with the organization area on: the Data from picker to a member who
 * may edit a stored board, else "Data from <source>" as text; a board never picked reads as before.
 * Off, main's chip.
 */
function projectSlot({
  organizationArea,
  readsOrganization,
  projectName,
  projects,
  dataFrom,
  board,
  mayPick,
}: {
  organizationArea: boolean;
  readsOrganization: boolean;
  projectName: string | undefined;
  projects: ReturnType<typeof useBoardProjects>;
  dataFrom: ReturnType<typeof useBoardDataFrom>;
  board: SavedBoard;
  mayPick: boolean;
}) {
  if (!organizationArea) return sharedProjectChip(projects);
  if (mayPick) {
    return {
      project: (
        <BoardDataFromPicker
          label={dataFrom.label}
          current={dataFrom.current}
          currentKey={dataFrom.currentKey}
          groupsFor={(search) =>
            dataFromGroups({
              sources: dataFrom.sources ?? NO_SOURCES,
              userId: dataFrom.userId,
              lastUsedProjectId: dataFrom.lastUsedProjectId,
              search,
            })
          }
          isOpen={dataFrom.isOpen}
          isSaving={dataFrom.isSaving}
          onOpenChange={dataFrom.setOpen}
          onPick={dataFrom.pick}
        />
      ),
    };
  }
  if (board.dataFrom) return { project: <BoardDataSourceLabel name={dataFrom.label} /> };
  return dataSourceLabel({ readsOrganization, projectName });
}

/** The header's project chip, present only on a board shared across projects. */
function sharedProjectChip(projects: ReturnType<typeof useBoardProjects>) {
  if (!projects.isShared) return {};
  return {
    project: (
      <BoardProjectChip
        current={projects.current}
        ownerProject={projects.ownerProject}
        projects={projects.projects}
        onPick={projects.openIn}
      />
    ),
  };
}

/** The header's read-only "Data from <project>"; a board reading the organization names none. */
function dataSourceLabel({
  readsOrganization,
  projectName,
}: {
  readsOrganization: boolean;
  projectName: string | undefined;
}) {
  if (readsOrganization || !projectName) return {};
  return { project: <BoardDataSourceLabel name={projectName} /> };
}

/** Renames from the title, or undefined where the reader may not: asked in the project that owns
 * the board, as the library and sidebar menus ask it. Off with the organization area, like main. */
function useBoardTitleRename({
  board,
  unsaved,
  organizationArea,
}: {
  board: SavedBoard;
  unsaved: UnsavedBoard | undefined;
  organizationArea: boolean;
}): ((name: string) => void) | undefined {
  const host = useAnalyticsHost();
  const edits = useLibraryBoardEdits();
  const mayRename = mayRenameBoard({
    board,
    userId: host.userId(),
    mayEditInOwner: host.hasPermissionIn({
      projectId: board.projectId,
      permission: "analytics:update",
    }),
  });
  if (!organizationArea || !mayRename) return void 0;
  // A draft's new name is its first edit: it stores the board under that name.
  if (unsaved) {
    return (name) =>
      void unsaved.materialise({ name }).catch((error: unknown) => {
        host.failed({ error, fallbackTitle: "Couldn't save the dashboard" });
      });
  }
  // A board a draft just became takes a rename after the draft's queued writes, never before.
  return (name) =>
    void afterDraftWrites(board.id).then(() =>
      edits.renameBoard({ board: { ...board, project: { id: board.projectId } }, name }),
    );
}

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

/** Whether the board reads the organization, and its empty-board templates. Off with the
 * organization area, every board keeps main's project scope and LLM Ops templates. */
function boardDataHome({
  board,
  organizationArea,
  projectSlug,
}: {
  board: SavedBoard;
  organizationArea: boolean;
  projectSlug: string;
}) {
  const homeProduct = organizationArea ? board.homeProduct : DEFAULT_DASHBOARD_HOME_PRODUCT;
  return {
    readsOrganization: ORGANIZATION_DATA_HOMES.includes(homeProduct),
    templates: offersTemplates({ projectSlug, homeProduct }),
  };
}

function OpenBoard({ board, unsaved }: { board: SavedBoard; unsaved?: UnsavedBoard }) {
  const host = useAnalyticsHost();
  const { isOpen: organizationArea, isLoading: isAreaLoading } = useOrganizationLibraryOpen();
  const projectId = host.project()?.id ?? "";
  const saved = useSavedDashboards();
  const { readsOrganization, templates } = boardDataHome({
    board,
    organizationArea,
    projectSlug: saved.projectSlug,
  });
  const { access, names } = useBoardAccess(board);
  const { canEdit } = access;
  const scope = useBoardScope();
  const projects = useBoardProjects({ board });
  const boardWidgets = useBoardWidgets({
    dashboardId: board.id,
    isOwnedElsewhere: !access.isHome,
    storedBoardId: unsaved?.materialise,
  });
  const headerEdits = useBoardHeaderEdits({ board, unsaved, names, scope });
  const { description, saveDescription } = headerEdits;
  const stage = useBoardDataFromStage({
    board,
    organizationArea,
    readsOrganization,
    canEdit,
    isStored: unsaved === void 0,
    pickScope: headerEdits.pickScope,
    existingNames: saved.boards.map(({ name }) => name),
  });
  const { dataFrom, shareWarning, showsWidgets } = stage;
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
  const subject = boardSubject({ board, widgets });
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
  const renameBoard = useBoardTitleRename({ board, unsaved, organizationArea });
  const titleIcon = useBoardTitleIcon({ board, unsaved });
  const fromTemplate = useApplyTemplate({
    board,
    unsaved,
    takenNames: saved.boards.map(({ name }) => name),
  });

  return (
    <BoardReads
      readsOrganization={readsOrganization}
      dataFrom={stage.reads}
      dataFromName={stage.reads && stage.dataFrom.label}
    >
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
            {...titleIcon}
            onRename={renameBoard}
            onDescribe={canEdit && !isMyDashboard ? saveDescription : void 0}
            {...boardPointer({ board, unsaved, boardWidgets })}
            action={stage.mayEditWidgets ? <AddWidgetButton onClick={openPicker} /> : null}
            {...projectSlot({
              organizationArea,
              readsOrganization,
              projectName: host.project()?.name,
              projects,
              dataFrom,
              board,
              mayPick: stage.mayPick,
            })}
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
          reading={dataFrom.reading}
          isDuplicating={stage.isDuplicating}
          onDuplicate={stage.duplicateMine}
          onRetry={dataFrom.retry}
          isAreaLoading={isAreaLoading}
          isPickerAvailable={organizationArea}
          onChangeData={stage.mayPick ? () => dataFrom.setOpen(true) : undefined}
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
          onChangeData={shareWarning.changeData}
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
      <Board />
    </DashboardsGate>
  );
}

/**
 * The readings an empty board still shows its empty view beside; any other says why in its place.
 * An allowlist, so a reading added later hides the empty view until it is named here.
 */
const SHOWS_EMPTY: readonly DataFromReading["kind"][] = ["reads", "waiting", "failed"];

/**
 * The board's Data from for this reader: its picker and share warning, what its widgets read,
 * and the copy on my own coding agents offered where they read nothing of mine.
 */
function useBoardDataFromStage({
  board,
  organizationArea,
  readsOrganization,
  canEdit,
  isStored,
  pickScope,
  existingNames,
}: {
  board: SavedBoard;
  organizationArea: boolean;
  readsOrganization: boolean;
  canEdit: boolean;
  /** False on a new board nothing has stored yet, which has no Data from to set. */
  isStored: boolean;
  pickScope: (to: DashboardScope) => void;
  existingNames: readonly string[];
}) {
  const host = useAnalyticsHost();
  // The picker belongs to the organization area; with it off, main's chip stays.
  const mayPick = organizationArea && canEdit && isStored;
  const dataFrom = useBoardDataFrom({ board, readsOrganization });
  const shareWarning = useShareDataWarning({
    dataFrom: dataFrom.current,
    pickScope,
    onChangeData: () => dataFrom.setOpen(true),
  });
  const copies = useBoardFromTemplate();
  const { reading } = dataFrom;
  const mine = { kind: "coding-agents", userId: host.userId() ?? "" } as const;
  return {
    dataFrom,
    shareWarning,
    mayPick,
    reads: reading?.kind === "reads" ? reading.reads : void 0,
    // With nothing to read, as on a combined project or another's coding agents, no widget runs.
    showsWidgets: reading === void 0 || reading.kind === "reads",
    // On a combined project the editor would preview another source, so one is picked first.
    mayEditWidgets: canEdit && reading?.kind !== "aggregate",
    // An empty board runs nothing, so it never waits on Data from, nor hides when that fails.
    showsEmpty: reading === void 0 || SHOWS_EMPTY.includes(reading.kind),
    isDuplicating: copies.creatingId !== void 0,
    duplicateMine: () =>
      void copies.duplicateBoard({ board, existingNames, asMine: { dataFrom: mine } }),
  };
}

/** In place of the charts, where the board's Data from runs nothing for this reader. */
function DataFromStatus({
  reading,
  isDuplicating,
  onDuplicate,
  onRetry,
  isAreaLoading,
  isPickerAvailable,
  onChangeData,
}: {
  reading: DataFromReading | undefined;
  isDuplicating: boolean;
  onDuplicate: () => void;
  onRetry: () => void;
  /** True until it is known whether the picker, which comes with the organization area, is here. */
  isAreaLoading: boolean;
  /** Whether that area is on, for this reader or another. */
  isPickerAvailable: boolean;
  /** Opens the Data from picker; undefined for a reader who has none. */
  onChangeData: (() => void) | undefined;
}) {
  switch (reading?.kind) {
    case "waiting":
      return <Spinner size="sm" />;
    case "failed":
      return <BoardDataUnloaded onRetry={onRetry} />;
    case "unreadable":
      return <BoardDataUnreadable isDuplicating={isDuplicating} onDuplicate={onDuplicate} />;
    case "aggregate":
      if (isAreaLoading) return <Spinner size="sm" />;
      return (
        <BoardDataAggregate
          name={reading.name}
          isPickerAvailable={isPickerAvailable}
          onChangeData={onChangeData}
        />
      );
    case "no-coding-agents":
      return (
        <Text textStyle="bodySm" color="fg.muted">
          You have no coding agents in this organization yet, so this dashboard has nothing to show.
        </Text>
      );
    case "no-readable-data":
      return (
        <Text textStyle="bodySm" color="fg.muted">
          You have no data you can read in this organization yet, so this dashboard has nothing to
          show.
        </Text>
      );
    default:
      return null;
  }
}

/** What the board's widgets read: the organization on a Gateway or Governance board, and its
 * Data from where one was picked (ADR-003, decision 5), named for the widget editor. */
function BoardReads({
  readsOrganization,
  dataFrom,
  dataFromName,
  children,
}: {
  readsOrganization: boolean;
  dataFrom: DataFromReads | undefined;
  dataFromName: string | undefined;
  children: ReactNode;
}) {
  return (
    <WidgetReadsEveryProjectContext.Provider value={readsOrganization}>
      <BoardDataFromContext.Provider value={dataFrom}>
        <BoardDataFromNameContext.Provider value={dataFromName}>
          {children}
        </BoardDataFromNameContext.Provider>
      </BoardDataFromContext.Provider>
    </WidgetReadsEveryProjectContext.Provider>
  );
}

/** Who the share warning names: the organization, or the project a Project board is shared in. */
function shareAudience({
  to,
  names,
}: {
  to: DashboardScope | undefined;
  names: { project: string; organization: string };
}): string | undefined {
  if (to === void 0) return void 0;
  return to === "ORGANIZATION" ? names.organization : names.project;
}

/** A Coding agents board opens "Add a widget" on its coding-agent widgets. */
function startingPickerKind(homeProduct: DashboardHomeProduct): { startingAgentKind?: "coding" } {
  return homeProduct === "me" ? { startingAgentKind: "coding" } : {};
}
