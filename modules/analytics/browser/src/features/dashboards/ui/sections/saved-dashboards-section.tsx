/**
 * The Dashboards sidebar navigation draws, lent through `SavedDashboardsToken` (§10.1): "Your
 * dashboards" with its "+", then the member's stars, the organization's boards other projects
 * own and From LangWatch. Each row's menu offers what this reader may do with that board.
 * @see modules/dashboard/specs/dashboards-v2.feature
 */

import type { SavedDashboardsProps } from "@langwatch/analytics-client";
import type { DashboardStar } from "@langwatch/dashboard-contract";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Box, Button, HStack, Spinner, Text, VStack } from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { useBoardAccess, useBoardReader } from "../../behavior/use-board-access.ts";
import { useBoardFromTemplate } from "../../behavior/use-board-from-template.ts";
import { type ScopeRequest, useBoardScope } from "../../behavior/use-board-scope.ts";
import { useCuratedFold } from "../../behavior/use-curated-fold.ts";
import {
  restartStoredDraft,
  useDraftBoard,
  useStartDraft,
} from "../../behavior/use-draft-board.ts";
import { useDuplicateCurated } from "../../behavior/use-duplicate-curated.ts";
import { useFavourites } from "../../behavior/use-favourites.ts";
import { useSavedDashboards } from "../../behavior/use-saved-dashboards.ts";
import { fromOrganizationLabel, fromOrganizationTip } from "../../model/board-scope.ts";
import {
  curatedBoardPath,
  dashboardsPath,
  type DashboardsPlace,
  dashboardsPlace,
  draftBoardPath,
} from "../../model/boards.ts";
import {
  CURATED_BOARDS,
  type CuratedBoard,
  FROM_LANGWATCH_ABOUT,
} from "../../model/curated-boards.ts";
import {
  type SidebarBoard,
  type SidebarGroups,
  sidebarGroups,
  starRefOf,
  type StarredRow,
} from "../../model/sidebar-boards.ts";
import {
  CuratedDashboardRow,
  SavedDashboardRow,
  type StarActions,
} from "../blocks/saved-dashboard-row.tsx";
import { ScopeConfirmDialog } from "../blocks/scope-confirm-dialog.tsx";
import { WidgetInfoTip } from "../blocks/widget-info-tip.tsx";
import { NewDashboardButton } from "../elements/new-dashboard-button.tsx";
import { ScopeMark } from "../elements/scope-mark.tsx";

const GROUP_LABEL_STYLE = {
  textStyle: "eyebrow",
  color: "fg.subtle",
} as const;

type Favourites = ReturnType<typeof useFavourites>;

/** The renaming key of the new board's row, which has no id yet. */
const DRAFT_ROW = "draft";

/** A row's star, and its Move up / Move down while it sits in the Pinned group. */
function starActionsFor({
  favourites,
  star,
  index,
  shown,
}: {
  favourites: Favourites;
  star: DashboardStar;
  /** Its place among the shown stars; absent outside the Pinned group. */
  index: number | undefined;
  shown: readonly DashboardStar[];
}): StarActions {
  const base = {
    isStarred: favourites.isStarred(star),
    onToggleStar: () => favourites.toggleStar(star),
  };
  if (index === void 0) return base;
  const move = (direction: "up" | "down") => () => favourites.moveStar({ star, direction, shown });
  return {
    ...base,
    move: {
      ...(index > 0 ? { onMoveUp: move("up") } : {}),
      ...(index < shown.length - 1 ? { onMoveDown: move("down") } : {}),
    },
  };
}

/** Where each row reads the open address and the shown stars from. */
type RowPlace = { place: DashboardsPlace; shown: readonly DashboardStar[]; index?: number };

function BoardRow({
  board,
  isMine = false,
  isRenaming,
  onRenaming,
  onDelete,
  onScope,
  place,
  shown,
  index,
}: RowPlace & {
  board: SidebarBoard;
  isMine?: boolean;
  isRenaming: boolean;
  onRenaming: (isRenaming: boolean) => void;
  onDelete: () => void;
  onScope: (request: ScopeRequest) => void;
}) {
  const saved = useSavedDashboards();
  const favourites = useFavourites();
  const fromTemplate = useBoardFromTemplate();
  const { access, names } = useBoardAccess(board);
  const star: DashboardStar = { kind: "board", dashboardId: board.id };
  const duplicate = () =>
    void fromTemplate.duplicateBoard({
      board,
      existingNames: saved.boards.map(({ name }) => name),
    });
  return (
    <SavedDashboardRow
      name={board.name}
      href={dashboardsPath({ projectSlug: saved.projectSlug, dashboardId: board.id })}
      isActive={place.kind === "board" && place.dashboardId === board.id}
      mark={<ScopeMark scope={board.scope} organization={names.organization} />}
      actions={{
        ...starActionsFor({ favourites, star, index, shown }),
        isRenaming,
        // My dashboard cannot be deleted, and keeps its name only until it is marked theirs.
        ...(access.scopeLock === "none"
          ? {
              scope: {
                value: board.scope,
                homeProduct: board.homeProduct,
                names,
                onPick: (to) => onScope({ board, names, to }),
              },
            }
          : {}),
        ...(access.canEdit
          ? {
              rename:
                isMine && !board.myDashboardOfUserId ? {} : { onStart: () => onRenaming(true) },
            }
          : {}),
        ...(access.canDuplicate
          ? {
              duplicate: {
                label: access.canEdit ? "Duplicate" : "Duplicate to edit",
                onDuplicate: duplicate,
              },
            }
          : {}),
        ...(access.canDelete ? { remove: isMine ? {} : { onDelete } } : {}),
        onRenameCommit: (name) => {
          onRenaming(false);
          saved.renameBoard({ dashboardId: board.id, name });
        },
        onRenameCancel: () => onRenaming(false),
      }}
    />
  );
}

/**
 * The new board on screen, listed while nothing is stored: its pin and its rename store it,
 * and leaving it unedited takes the row away with it.
 */
function DraftRow({
  isRenaming,
  onRenaming,
}: {
  isRenaming: boolean;
  onRenaming: (isRenaming: boolean) => void;
}) {
  const host = useAnalyticsHost();
  const saved = useSavedDashboards();
  const draft = useDraftBoard({ takenNames: saved.boards.map(({ name }) => name) });
  const { projectId } = useBoardReader();
  useEffect(() => restartStoredDraft(projectId), [projectId]);
  // Stored and about to move to its own address, where its own row takes over.
  if (draft.savedId !== void 0) return null;
  const store = ({
    edit,
    fallbackTitle,
  }: {
    edit: Parameters<typeof draft.materialise>[0];
    fallbackTitle: string;
  }) =>
    void draft.materialise(edit).catch((error: unknown) => host.failed({ error, fallbackTitle }));
  return (
    <SavedDashboardRow
      name={draft.board.name}
      href={draftBoardPath({ projectSlug: saved.projectSlug })}
      isActive
      actions={{
        isStarred: draft.board.isStarred,
        // Pinning stores the board; unpinning a board not stored yet only takes the pin off.
        onToggleStar: () => {
          if (draft.board.isStarred) draft.unpin();
          else store({ edit: { pin: true }, fallbackTitle: "Couldn't pin the dashboard" });
        },
        isRenaming,
        rename: { onStart: () => onRenaming(true) },
        onRenameCommit: (name) => {
          onRenaming(false);
          store({ edit: { name }, fallbackTitle: "Couldn't rename the dashboard" });
        },
        onRenameCancel: () => onRenaming(false),
        // Nothing is stored yet, so Delete only throws the new board away.
        ...(draft.isStoring ? {} : { remove: { onDelete: draft.discard } }),
      }}
    />
  );
}

function CuratedRow({ curated, place, shown, index }: RowPlace & { curated: CuratedBoard }) {
  const { projectSlug } = useSavedDashboards();
  const favourites = useFavourites();
  const copy = useDuplicateCurated();
  const star: DashboardStar = { kind: "template", templateId: curated.templateId };
  return (
    <CuratedDashboardRow
      name={curated.name}
      href={curatedBoardPath({ projectSlug, templateId: curated.templateId })}
      isActive={place.kind === "curated" && place.templateId === curated.templateId}
      actions={{
        ...starActionsFor({ favourites, star, index, shown }),
        onDuplicate: () => void copy.duplicate(curated),
      }}
    />
  );
}

/** "Your dashboards", "Pinned" and the organization's boards, or their loading or error state. */
function BoardGroups({
  groups,
  place,
  onDelete,
  onScope,
}: {
  groups: SidebarGroups;
  place: DashboardsPlace;
  onDelete: (board: SidebarBoard) => void;
  onScope: (request: ScopeRequest) => void;
}) {
  const saved = useSavedDashboards();
  const favourites = useFavourites();
  const { organizationName } = useBoardReader();
  const [renamingId, setRenamingId] = useState<string | undefined>();
  const shown = groups.starred.map(starRefOf);
  const loadError = saved.loadError ?? favourites.loadError;

  if (loadError) {
    return (
      <Box paddingX={2}>
        <HandledErrorAlert error={loadError} fallbackTitle="Your dashboards could not be loaded" />
        <Button size="xs" variant="outline" marginTop={2} onClick={favourites.retry}>
          Retry
        </Button>
      </Box>
    );
  }
  if (saved.isLoading || favourites.isLoading) {
    return (
      <HStack paddingX={2} paddingY={1}>
        <Spinner size="xs" />
      </HStack>
    );
  }

  const boardRow = (board: SidebarBoard, extra: { isMine?: boolean; index?: number } = {}) => (
    <BoardRow
      key={board.id}
      board={board}
      place={place}
      shown={shown}
      isRenaming={renamingId === board.id}
      onRenaming={(isRenaming) => setRenamingId(isRenaming ? board.id : void 0)}
      onDelete={() => onDelete(board)}
      onScope={onScope}
      {...extra}
    />
  );
  const starredRow = (row: StarredRow, index: number) =>
    row.kind === "board" ? (
      boardRow(row.board, { index })
    ) : (
      <CuratedRow
        key={`curated-${row.curated.templateId}`}
        curated={row.curated}
        place={place}
        shown={shown}
        index={index}
      />
    );

  return (
    <>
      <RowList label="Your dashboards">
        {groups.myBoard && boardRow(groups.myBoard, { isMine: true })}
        {groups.yourBoards.map((board) => boardRow(board))}
        {place.kind === "draft" && (
          <DraftRow
            isRenaming={renamingId === DRAFT_ROW}
            onRenaming={(isRenaming) => setRenamingId(isRenaming ? DRAFT_ROW : void 0)}
          />
        )}
      </RowList>
      {groups.starred.length > 0 && (
        <>
          <GroupLabel>Pinned</GroupLabel>
          <RowList label="Pinned dashboards">{groups.starred.map(starredRow)}</RowList>
        </>
      )}
      {groups.fromOrganization.length > 0 && (
        <>
          <GroupLabel title={fromOrganizationTip(organizationName)}>
            {fromOrganizationLabel(organizationName)}
          </GroupLabel>
          <RowList label={fromOrganizationLabel(organizationName)}>
            {groups.fromOrganization.map((board) => boardRow(board))}
          </RowList>
        </>
      )}
    </>
  );
}

export function SavedDashboardsSection({ openPath }: SavedDashboardsProps) {
  const host = useAnalyticsHost();
  const saved = useSavedDashboards();
  const favourites = useFavourites();
  const fold = useCuratedFold();
  const scope = useBoardScope();
  const startDraft = useStartDraft();
  const { mayCreate, projectId } = useBoardReader();
  const [pendingDelete, setPendingDelete] = useState<SidebarBoard | undefined>();
  const { projectSlug } = saved;
  const place = dashboardsPlace(openPath ?? "");
  const groups = sidebarGroups({
    boards: saved.boards,
    organizationBoards: saved.organizationBoards,
    stars: favourites.stars,
    curated: CURATED_BOARDS,
    userId: host.userId(),
  });

  const confirmDelete = () => {
    if (!pendingDelete) return;
    const dashboardId = pendingDelete.id;
    saved.deleteBoard({
      dashboardId,
      onDeleted: () => {
        setPendingDelete(void 0);
        const isOpen = place.kind === "board" && place.dashboardId === dashboardId;
        if (isOpen) host.navigate(dashboardsPath({ projectSlug }));
      },
    });
  };

  return (
    <VStack align="stretch" gap={0.5} width="full" marginTop={3.5}>
      {showsYours({
        groups,
        place,
        mayCreate,
        isSettled: !saved.isLoading && !saved.loadError,
      }) && (
        <HStack paddingX={2} marginBottom={0.5} gap={1}>
          <Text {...GROUP_LABEL_STYLE}>Your dashboards</Text>
          {/* A new board at once, stored on its first edit; it offers the templates: no menu. */}
          {mayCreate && (
            <NewDashboardButton onCreate={() => startDraft({ projectId, projectSlug })} />
          )}
        </HStack>
      )}

      <BoardGroups
        groups={groups}
        place={place}
        onDelete={setPendingDelete}
        onScope={scope.request}
      />

      {groups.fromLangWatch.length > 0 && (
        <>
          <HStack gap={0} marginTop={1} marginBottom={0.5}>
            <Button
              variant="plain"
              height="auto"
              justifyContent="flex-start"
              gap={1}
              paddingX={2}
              {...GROUP_LABEL_STYLE}
              _hover={{ color: "fg.muted" }}
              aria-expanded={!fold.folded}
              onClick={fold.toggle}
            >
              From LangWatch
              <Box
                as="span"
                display="flex"
                transition="transform 0.15s"
                transform={fold.folded ? void 0 : "rotate(90deg)"}
              >
                <ChevronRight size={9} aria-hidden />
              </Box>
            </Button>
            {/* Negative margins keep the (i) inside the heading's own height. */}
            <Box marginY="-4px" marginStart="-4px" display="flex">
              <WidgetInfoTip name="From LangWatch" description={FROM_LANGWATCH_ABOUT} />
            </Box>
          </HStack>
          {!fold.folded && (
            <RowList label="From LangWatch">
              {groups.fromLangWatch.map((curated) => (
                <CuratedRow key={curated.templateId} curated={curated} place={place} shown={[]} />
              ))}
            </RowList>
          )}
        </>
      )}

      <ConfirmDialog
        open={pendingDelete !== void 0}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPendingDelete(void 0);
        }}
        title="Delete dashboard"
        message={`Delete "${pendingDelete?.name ?? ""}" and every widget on it? This cannot be undone.`}
        confirmLabel="Delete"
        tone="danger"
        loading={saved.isDeleting}
        onConfirm={confirmDelete}
      />
      <ScopeConfirmDialog
        words={scope.asking}
        isChanging={scope.isChanging}
        onConfirm={scope.confirm}
        onCancel={scope.cancel}
      />
    </VStack>
  );
}

/** A member who cannot make boards sees no empty "Your dashboards" heading (Lite). */
function showsYours({
  groups,
  place,
  mayCreate,
  isSettled,
}: {
  groups: SidebarGroups;
  place: DashboardsPlace;
  mayCreate: boolean;
  isSettled: boolean;
}): boolean {
  if (mayCreate || !isSettled) return true;
  return groups.myBoard !== void 0 || groups.yourBoards.length > 0 || place.kind === "draft";
}

function GroupLabel({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <Text {...GROUP_LABEL_STYLE} paddingX={2} marginTop={1} marginBottom={0.5} title={title}>
      {children}
    </Text>
  );
}

function RowList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <VStack as="ul" aria-label={label} align="stretch" gap={0.5} margin={0} padding={0}>
      {children}
    </VStack>
  );
}
