/**
 * "Add to <area>": the dashboards table, as All dashboards lists it, to tick boards into the
 * member's own sidebar; in a project, only its boards (ADR-003, Revisions R6). No star column:
 * it would read as adding to this area. @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Dialog } from "@langwatch/design-system/dialog";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { ListTable } from "@langwatch/design-system/list-table";
import { Button, HStack, IconButton, Text, VStack } from "@langwatch/design-system/primitives";
import { SearchInput } from "@langwatch/design-system/search-input";
import { HandledErrorAlert } from "@langwatch/error-views";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";

import { useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { type LibrarySort, nextLibrarySort } from "../../model/library-filters.ts";
import {
  HOME_PRODUCT_LABELS,
  type LibraryBoard,
  ownerLabel,
  whoSees,
} from "../../model/organization-library.ts";
import { type AddExistingRow, addExistingPage } from "../../model/sidebar-placements.ts";
import { LIBRARY_COLUMNS } from "../blocks/library-row.tsx";

const DASHBOARDS_DOCS = [
  {
    kind: "docs",
    label: "Read about dashboards",
    href: "https://docs.langwatch.ai/features/dashboards",
  },
] as const;

const addLabel = (count: number) =>
  count === 0 ? "Add dashboards" : `Add ${count} ${count === 1 ? "dashboard" : "dashboards"}`;

export function AddExistingDialog({
  label,
  boards,
  hereIds,
  onlyProjectId,
  onlyInAProject,
  onAdd,
  onClose,
}: {
  /** The sidebar's name: an area, or a project's name in LLM Ops. */
  label: string;
  /** Every board the library lists. */
  boards: readonly LibraryBoard[];
  /** The boards the sidebar lists now. */
  hereIds: readonly string[];
  /** In a project's sidebar, the project whose boards alone are offered. */
  onlyProjectId?: string | undefined;
  /** In the Dashboards sidebar, only boards in a project I read are offered. */
  onlyInAProject?: boolean | undefined;
  /** Stores the additions; rejects when refused. */
  onAdd: (dashboardIds: readonly string[]) => Promise<void>;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<LibrarySort | undefined>();
  const [page, setPage] = useState(1);
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [isAdding, setIsAdding] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown } | undefined>();
  const view = addExistingPage({
    boards,
    hereIds,
    search,
    sort,
    page,
    onlyProjectId,
    onlyInAProject,
  });

  const add = () => {
    if (ticked.length === 0 || isAdding) return;
    setIsAdding(true);
    setFailure(void 0);
    onAdd(ticked)
      .then(onClose)
      .catch((error: unknown) => {
        setFailure({ error });
        setIsAdding(false);
      });
  };
  const tick = ({ id, checked }: { id: string; checked: boolean }) =>
    setTicked((current) => (checked ? [...current, id] : current.filter((at) => at !== id)));

  return (
    <Dialog
      open
      size="xl"
      onClose={onClose}
      title={`Add to ${label}`}
      description="Only your sidebar changes. Each dashboard keeps its product and who sees it."
      busy={isAdding}
      footerContent={
        <HStack justify="flex-end" gap={2} width="full">
          <Button size="sm" variant="ghost" disabled={isAdding} onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            colorPalette="teal"
            disabled={ticked.length === 0}
            loading={isAdding}
            onClick={add}
          >
            {addLabel(ticked.length)}
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap={3}>
        <SearchInput
          size="sm"
          aria-label="Search dashboards"
          placeholder="Search dashboards"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
        <ListTable
          aria-label="Dashboards to add"
          scroll="x"
          scrollLabel="Dashboards to add"
          minWidth="44rem"
        >
          <ListTable.Header>
            <ListTable.Row>
              <ListTable.ColumnHeader label="Select" width="48px" />
              <ListTable.SortHeader
                sorted={sort?.column === "name" ? sort.direction : false}
                onSort={() => setSort(nextLibrarySort({ sort, column: "name" }))}
              >
                Name
              </ListTable.SortHeader>
              {(["product", "whoSees", "owner"] as const).map((column) => (
                <ListTable.ColumnHeader key={column} width={LIBRARY_COLUMNS[column].width}>
                  {LIBRARY_COLUMNS[column].label}
                </ListTable.ColumnHeader>
              ))}
              <ListTable.SortHeader
                width={LIBRARY_COLUMNS.updated.width}
                sorted={sort?.column === "updated" ? sort.direction : false}
                onSort={() => setSort(nextLibrarySort({ sort, column: "updated" }))}
              >
                {LIBRARY_COLUMNS.updated.label}
              </ListTable.SortHeader>
            </ListTable.Row>
          </ListTable.Header>
          <ListTable.Body>
            {view.rows.length === 0 ? (
              <ListTable.EmptyRow
                columns={6}
                state="no-results"
                title="No dashboards match your search"
                next={DASHBOARDS_DOCS}
                onClearFilters={() => setSearch("")}
              />
            ) : (
              view.rows.map((row) => (
                <AddExistingTableRow
                  key={row.board.id}
                  row={row}
                  isTicked={ticked.includes(row.board.id)}
                  onTick={(checked) => tick({ id: row.board.id, checked })}
                />
              ))
            )}
          </ListTable.Body>
        </ListTable>
        <Pager view={view} onPage={setPage} />
        {failure && (
          <HandledErrorAlert error={failure.error} fallbackTitle="The dashboards were not added." />
        )}
      </VStack>
    </Dialog>
  );
}

function AddExistingTableRow({
  row: { board, isHere },
  isTicked,
  onTick,
}: {
  row: AddExistingRow;
  isTicked: boolean;
  onTick: (checked: boolean) => void;
}) {
  const host = useAnalyticsHost();
  return (
    <ListTable.Row selected={isTicked} disabled={isHere}>
      <ListTable.SelectCell
        checked={isHere || isTicked}
        disabled={isHere}
        label={`Select ${board.name}`}
        onCheckedChange={({ checked }) => onTick(checked)}
      />
      <ListTable.Cell minWidth="14rem">
        <HStack gap={2} minWidth={0}>
          <Text truncate fontWeight="medium" color="fg" title={board.name}>
            {board.name}
          </Text>
          {isHere && (
            <Text as="span" flexShrink={0} textStyle="caption" color="fg.muted">
              Already here
            </Text>
          )}
        </HStack>
      </ListTable.Cell>
      <ListTable.Cell tone="muted" truncate width={LIBRARY_COLUMNS.product.width}>
        {HOME_PRODUCT_LABELS[board.homeProduct]}
      </ListTable.Cell>
      <ListTable.Cell tone="muted" truncate width={LIBRARY_COLUMNS.whoSees.width}>
        {whoSees(board)}
      </ListTable.Cell>
      <ListTable.Cell tone="muted" truncate width={LIBRARY_COLUMNS.owner.width}>
        {ownerLabel({ board, userId: host.userId() })}
      </ListTable.Cell>
      <ListTable.Cell tone="muted" nowrap width={LIBRARY_COLUMNS.updated.width}>
        <FormattedDate value={board.updatedAt} display="relative" />
      </ListTable.Cell>
    </ListTable.Row>
  );
}

/** "<first> to <last> of <total> dashboards", then "Page <n> of <pages>" and its two arrows. */
function Pager({
  view,
  onPage,
}: {
  view: ReturnType<typeof addExistingPage>;
  onPage: (page: number) => void;
}) {
  return (
    <HStack justify="space-between" gap={3}>
      <Text textStyle="xs" color="fg.muted">
        {view.rangeLabel}
      </Text>
      <HStack gap={1}>
        <Text textStyle="xs" color="fg.muted" marginRight={1}>
          {view.pageLabel}
        </Text>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="Previous page"
          disabled={view.page <= 1}
          onClick={() => onPage(view.page - 1)}
        >
          <ChevronLeft size={14} aria-hidden />
        </IconButton>
        <IconButton
          size="xs"
          variant="ghost"
          aria-label="Next page"
          disabled={view.page >= view.pageCount}
          onClick={() => onPage(view.page + 1)}
        >
          <ChevronRight size={14} aria-hidden />
        </IconButton>
      </HStack>
    </HStack>
  );
}
