import {
  annotationQueueItemStatusSchema,
  type AnnotationQueueItemStatus,
} from "@langwatch/annotation-contract";
/** One table renders every annotations view. */
import { downloadCsv } from "@langwatch/csv/download";
import { ListTable } from "@langwatch/design-system/list-table";
import { Menu } from "@langwatch/design-system/menu";
import { type EmptyNextStep, NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Pagination } from "@langwatch/design-system/pagination";
import { Box, Button, Flex, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import { Radio, RadioGroup } from "@langwatch/design-system/radio";
import { SectionNavigationHeader } from "@langwatch/design-system/section-navigation-frame";
import { SelectionActionBar } from "@langwatch/design-system/selection-action-bar";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { useAskLangy } from "@langwatch/langy-client";
import { ChevronDown, Database, Inbox, SquarePen, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { annotationApi } from "../../behavior/annotation-api.ts";
import { useAnnotationColumnChoices } from "../../behavior/use-annotation-column-choices.ts";
import { useAnnotationPeriod } from "../../behavior/use-annotation-period.ts";
import { useAnnotationQueues } from "../../behavior/use-annotation-queues.ts";
import { useAnnotationQueueList, useScoreTypes } from "../../behavior/use-annotation-reads.ts";
import { useFieldRedaction } from "../../behavior/use-field-redaction.ts";
import {
  type PersonalFeatureGate,
  usePersonalDatasetGate,
} from "../../behavior/use-personal-feature-gate.ts";
import { datasetHandoff } from "../../model/annotation-dataset-handoff.ts";
import {
  annotationListExport,
  csvFileName,
  type ActiveScoreType,
} from "../../model/annotation-export.ts";
import type { AnnotationHostApi } from "../../model/annotation-host.ts";
import {
  pageAddress,
  pageSizeAddress,
  readAnnotationListPaging,
  type AnnotationListPaging,
} from "../../model/annotation-list-paging.ts";
import {
  addDatasetRecordAddress,
  closedDrawerAddress,
  CREATE_DATASET_DRAWER,
  queueEditorAddress,
  traceDetailsAddress,
} from "../../model/annotation-overlay-address.ts";
import {
  absolutePeriodAddress,
  clearedPeriodAddress,
  relativePeriodAddress,
  type AnnotationPeriod,
  type AnnotationPeriodMode,
} from "../../model/annotation-period.ts";
import { queueItemHref } from "../../model/annotation-queue-walk.ts";
import { queueItemsToRows, type AnnotationRow } from "../../model/annotation-row.ts";
import { annotationScenarioAsk } from "../../model/annotation-scenario-ask.ts";
import { annotationTraceFocus } from "../../model/annotation-trace-focus.ts";
import { annotationViewCopy, viewReadsMemberQueues } from "../../model/annotation-view.ts";
import type { AnnotationView } from "../../model/annotation-view.ts";
import { AnnotationTable } from "../blocks/annotation-table.tsx";
import { PersonalFeatureGateDialog } from "../blocks/personal-feature-gate-dialog.tsx";
import { AnnotationColumnsMenu } from "../elements/annotation-columns-menu.tsx";
import { annotationColumnOptions } from "../elements/annotation-columns.ts";
import { AnnotationExportMenu } from "../elements/annotation-export-menu.tsx";
import { AnnotationQueueFilter } from "../elements/annotation-queue-filter.tsx";
import { PeriodPicker } from "../elements/period-picker.tsx";
import { RedactedField } from "../elements/redacted-field.tsx";
import { ReviewerAvatar } from "../elements/reviewer-avatar.tsx";
import { SendToQueueDialog } from "./send-to-queue-dialog.tsx";

/**
 * The list this page IS, named the way the queue reads name participants
 * (`queue-<id>` for a named queue, `user-<id>` for a reviewer's inbox). A
 * queue page MOVES its selection to another queue, rather than only adding it.
 */
export type PageQueue = { annotatorId: string; name: string };

/** The queue read stays unbounded until the reviewer picks a range. */
function queuedRangeFor({
  period,
  periodIsDefault,
}: {
  period: AnnotationPeriod;
  periodIsDefault: boolean;
}): {
  rangeIsPicked: boolean;
  queuedRange: AnnotationPeriod | Record<string, never>;
  queuedRangeKey: string;
} {
  if (periodIsDefault) return { rangeIsPicked: false, queuedRange: {}, queuedRangeKey: "all" };
  return {
    rangeIsPicked: true,
    queuedRange: period,
    queuedRangeKey: `${period.startDate.getTime()}-${period.endDate.getTime()}`,
  };
}

/** Rows a page supplies are the whole list and are paged here; the queue read is paged already. */
function listRowsFor({
  providedRows,
  rowsLoading,
  queueRead,
  paging,
}: {
  providedRows: AnnotationRow[] | undefined;
  rowsLoading: boolean | undefined;
  queueRead: {
    items: Parameters<typeof queueItemsToRows>[0];
    totalCount: number;
    loading: boolean;
  };
  paging: Pick<AnnotationListPaging, "pageOffset" | "pageSize">;
}): { pageRows: AnnotationRow[]; rowCount: number; isLoading: boolean } {
  if (providedRows === void 0) {
    return {
      pageRows: queueItemsToRows(queueRead.items),
      rowCount: queueRead.totalCount,
      isLoading: queueRead.loading,
    };
  }
  return {
    pageRows: providedRows.slice(paging.pageOffset, paging.pageOffset + paging.pageSize),
    rowCount: providedRows.length,
    isLoading: !!rowsLoading,
  };
}

function removedSentence(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"} removed`;
}

const STATUS_LABELS: Record<AnnotationQueueItemStatus, string> = {
  pending: "Pending",
  completed: "Completed",
  all: "All",
};

function StatusFilterMenu({
  value,
  onChange,
}: {
  value: AnnotationQueueItemStatus;
  onChange: (next: AnnotationQueueItemStatus) => void;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <Button variant="outline">
          Status: {STATUS_LABELS[value]} <ChevronDown size={16} />
        </Button>
      </Menu.Trigger>
      <Menu.Content>
        <RadioGroup
          value={value}
          onValueChange={(change) => {
            const parsed = annotationQueueItemStatusSchema.safeParse(change.value);
            if (parsed.success) onChange(parsed.data);
          }}
        >
          <VStack align="start" padding={3} gap={3}>
            <Radio value="pending">Pending</Radio>
            <Radio value="completed">Completed</Radio>
            <Radio value="all">All</Radio>
          </VStack>
        </RadioGroup>
      </Menu.Content>
    </Menu.Root>
  );
}

/**
 * The reviewer's pick of queues. The list is read only where the filter shows (no project, no
 * request); a new pick goes back to page one, since the page the reviewer was on may be gone.
 */
function useQueueFilter({
  projectId,
  shown,
  query,
  setQuery,
  pageSize,
}: {
  projectId: string | undefined;
  /** Off where the view does not pool member queues: no list read, no filter. */
  shown: boolean;
  query: Readonly<Record<string, string | undefined>>;
  setQuery: (next: Record<string, string | undefined>) => void;
  pageSize: number;
}) {
  const [selectedQueueIds, setSelectedQueueIds] = useState<string[]>([]);
  const queues = useAnnotationQueueList({ projectId: shown ? projectId : void 0 });
  const change = useCallback(
    (queueIds: string[]) => {
      setSelectedQueueIds(queueIds);
      setQuery(pageAddress({ current: query, page: 1, pageSize }));
    },
    [query, setQuery, pageSize],
  );

  return { selectedQueueIds, queues: shown ? (queues.data ?? []) : [], change };
}

function ListPeriodControl({
  reading,
  query,
  setQuery,
  waitsForPick,
  clearable,
}: {
  reading: { period: AnnotationPeriod; mode: AnnotationPeriodMode };
  query: Readonly<Record<string, string | undefined>>;
  setQuery: (next: Record<string, string | undefined>) => void;
  waitsForPick: boolean;
  clearable: boolean;
}) {
  return (
    <PeriodPicker
      period={reading.period}
      mode={reading.mode}
      // Only the queue read waits for a pick. A view that brings its own
      // rows has already applied its own range, so its label stands.
      isAllTime={waitsForPick}
      setPeriod={(startDate, endDate) =>
        setQuery(absolutePeriodAddress({ current: query, startDate, endDate }))
      }
      setRelativePeriod={(presetKey) =>
        setQuery(relativePeriodAddress({ current: query, presetKey }))
      }
      {...(clearable ? { clearPeriod: () => setQuery(clearedPeriodAddress(query)) } : {})}
    />
  );
}

export function AnnotationList({
  view,
  host,
  /** The queue this list is, when the view is one. */
  queueId,
  pageQueue,
  titleContent,
  /**
   * Rows supplied by the screen instead of read from the queues. The whole
   * list: this component pages through it.
   */
  rows: providedRows,
  rowsLoading,
  /** Replaces "download what is on screen" with the screen's own CSV of everything it loaded. */
  onDownloadCsv,
  /** Replaces the view's empty-state words, for a screen whose read failed. */
  emptyNotice,
}: {
  view: AnnotationView;
  host: AnnotationHostApi;
  queueId?: string;
  pageQueue?: PageQueue;
  /** Richer title area, for the queue view's name plus its members. */
  titleContent?: ReactNode;
  rows?: AnnotationRow[];
  rowsLoading?: boolean;
  onDownloadCsv?: () => void;
  emptyNotice?: { title: string; description: string };
}) {
  const copy = annotationViewCopy(view);
  const project = host.project();
  const query = host.route().query;
  const paging = readAnnotationListPaging(query);

  const [statusFilter, setStatusFilter] = useState<AnnotationQueueItemStatus>("pending");
  const [rowSelection, setRowSelection] = useState<Record<string, boolean>>({});
  const showQueueAndUser = viewReadsMemberQueues(view);

  const isPageProvidedRows = providedRows !== void 0;

  const { period, mode: periodMode, isDefault: periodIsDefault } = useAnnotationPeriod(query);

  // A queue is a list of work still to do, and the sidebar badge counts all of
  // it, so a default window that quietly dropped older items would leave the
  // badge and the list disagreeing. The range narrows the read only once the
  // reviewer has picked one; until then the control says so and reads "All
  // time".
  const { rangeIsPicked, queuedRange, queuedRangeKey } = queuedRangeFor({
    period,
    periodIsDefault,
  });

  const setQuery = useCallback(
    (next: Record<string, string | undefined>) => host.setQuery(next),
    [host],
  );

  const queueFilter = useQueueFilter({
    projectId: project?.id,
    shown: showQueueAndUser,
    query,
    setQuery,
    pageSize: paging.pageSize,
  });
  const selectedQueueIds = queueFilter.selectedQueueIds;

  const { assignedQueueItems, queuesLoading, totalCount } = useAnnotationQueues({
    projectId: project?.id,
    selectedAnnotations: statusFilter,
    ...(queueId ? { queueId } : {}),
    queueIds: selectedQueueIds,
    showQueueAndUser,
    pageOffset: paging.pageOffset,
    pageSize: paging.pageSize,
    ...queuedRange,
    enabled: !isPageProvidedRows,
  });

  const scoreTypes = useScoreTypes({ projectId: project?.id });

  const activeScoreTypes: ActiveScoreType[] = useMemo(
    () =>
      (scoreTypes.data ?? [])
        .filter((scoreType) => scoreType.active)
        .map((scoreType) => ({ id: scoreType.id, name: scoreType.name })),
    [scoreTypes.data],
  );

  const columnOptions = useMemo(
    () =>
      annotationColumnOptions({
        dateColumnLabel: copy.dateColumnLabel,
        scoreTypes: activeScoreTypes,
      }),
    [copy.dateColumnLabel, activeScoreTypes],
  );
  const columnChoices = useAnnotationColumnChoices({ projectId: project?.id });

  const redaction = useFieldRedaction({
    projectId: project?.id,
    canRead: host.hasPermission("project:view"),
  });

  const { pageRows, rowCount, isLoading } = useMemo(
    () =>
      listRowsFor({
        providedRows,
        rowsLoading,
        queueRead: { items: assignedQueueItems, totalCount, loading: queuesLoading },
        paging: { pageOffset: paging.pageOffset, pageSize: paging.pageSize },
      }),
    [
      providedRows,
      rowsLoading,
      assignedQueueItems,
      totalCount,
      queuesLoading,
      paging.pageOffset,
      paging.pageSize,
    ],
  );

  // A selection only means something for the rows it was made on. Filtering,
  // paging or switching queue swaps those rows out, so the picks go with them.
  useEffect(() => {
    setRowSelection({});
  }, [statusFilter, queueId, selectedQueueIds, paging.pageOffset, paging.pageSize, queuedRangeKey]);

  const datasetGate = usePersonalDatasetGate({
    projectId: project?.id,
    isOwnPersonalWorkspace: host.isOwnPersonalWorkspace(),
  });

  const utils = annotationApi.useUtils();

  const refreshQueues = useCallback(async () => {
    await Promise.all([
      utils.annotation.getOptimizedAnnotationQueues.invalidate(),
      utils.annotation.getPendingItemsCount.invalidate(),
      utils.annotation.getAssignedItemsCount.invalidate(),
      utils.annotation.getQueueItemsCounts.invalidate(),
    ]);
  }, [utils]);

  const deleteQueueItems = annotationApi.annotation.deleteQueueItems.useMutation({
    onSuccess: (result) => {
      setRowSelection({});
      void refreshQueues();

      host.succeeded({
        title: "Removed from queue",
        description: removedSentence(result.deleted),
      });
    },
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't remove from queue" }),
  });

  const openTraceDrawer = useCallback(
    (row: AnnotationRow) => {
      setQuery(
        traceDetailsAddress({
          current: query,
          traceId: row.traceId,
          ...(row.occurredAtMs === void 0 ? {} : { occurredAtMs: row.occurredAtMs }),
          focus: annotationTraceFocus({
            traceId: row.traceId,
            annotations: row.annotations,
            traceMetadata: row.trace?.metadata,
          }),
        }),
      );
    },
    [query, setQuery],
  );

  const openRow = useCallback(
    (row: AnnotationRow) => {
      const stillWaiting = copy.rowTarget === "queueItem" && !!row.queueItemId && !row.doneAt;

      if (stillWaiting) {
        host.navigate(
          queueItemHref({
            projectSlug: project?.slug,
            queueItemId: row.queueItemId!,
          }),
        );

        return;
      }

      openTraceDrawer(row);
    },
    [copy.rowTarget, host, openTraceDrawer, project?.slug],
  );

  const addTraceIdsToDataset = useCallback(
    async (traceIds: string[]): Promise<boolean> => {
      const allowed = await datasetGate.requestEnable();
      if (!allowed) return false;

      setQuery(addDatasetRecordAddress({ current: query, traceIds }));
      return true;
    },
    [datasetGate, query, setQuery],
  );

  const removeFromQueue = useCallback(
    (queueItemIds: string[]) => {
      if (!project || queueItemIds.length === 0) return;

      deleteQueueItems.mutate({ projectId: project.id, queueItemIds });
    },
    [deleteQueueItems, project],
  );

  const selectedRows = useMemo(
    () => pageRows.filter((row) => rowSelection[row.id]),
    [pageRows, rowSelection],
  );

  // One trace can be queued in several queues, and a dataset record is per
  // trace, so what the dataset gets is the traces behind the picked rows.
  const selectedTraceIds = useMemo(
    () => Array.from(new Set(selectedRows.map((row) => row.traceId))),
    [selectedRows],
  );

  // What the export menu acts on: every row a screen supplied, else the queue page on screen.
  const listTraceIds = Array.from(new Set((providedRows ?? pageRows).map((row) => row.traceId)));

  const selectedQueueItemIds = useMemo(
    () => selectedRows.map((row) => row.queueItemId).filter((id): id is string => id !== null),
    [selectedRows],
  );

  const exportPage = useCallback(() => {
    const { fields, rows } = annotationListExport({
      rows: pageRows,
      activeScoreTypes,
      dateColumnLabel: copy.dateColumnLabel,
    });

    downloadCsv({ fields, rows, fileName: csvFileName("Annotations") });
  }, [activeScoreTypes, copy.dateColumnLabel, pageRows]);

  const selectedCount = selectedRows.length;
  const showEmptyState = !isLoading && pageRows.length === 0;
  const showTable = !isLoading && pageRows.length > 0;

  return (
    <Flex direction="column" width="full" minWidth={0} height="full" flex={1}>
      <SectionNavigationHeader>
        {titleContent ?? <PageLayout.Heading>{copy.heading}</PageLayout.Heading>}
        <Spacer />
        <AnnotationQueueFilter
          queues={queueFilter.queues}
          selectedQueueIds={selectedQueueIds}
          onSelectedQueueIdsChange={queueFilter.change}
        />
        {copy.showStatusFilter && (
          <StatusFilterMenu value={statusFilter} onChange={setStatusFilter} />
        )}
        <ListPeriodControl
          reading={{ period, mode: periodMode }}
          query={query}
          setQuery={setQuery}
          waitsForPick={!isPageProvidedRows && !rangeIsPicked}
          clearable={!isPageProvidedRows}
        />
        {!showEmptyState && (
          <>
            <AnnotationColumnsMenu
              columns={columnOptions}
              choices={columnChoices.choices}
              onColumnVisibleChange={columnChoices.setColumnVisible}
              onReset={columnChoices.resetColumns}
              hasChoices={columnChoices.hasChoices}
            />

            <ListExportMenu
              host={host}
              query={query}
              setQuery={setQuery}
              datasetGate={datasetGate}
              traceIds={listTraceIds}
              onDownloadCsv={onDownloadCsv ?? exportPage}
              onAddToDataset={addTraceIdsToDataset}
            />
          </>
        )}
      </SectionNavigationHeader>

      {isLoading && (
        <Box flex={1} minWidth={0} overflow="auto" paddingX={6} paddingTop={6}>
          <ListTable loading loadingLabel="Loading annotations">
            <ListTable.Body>
              <ListTable.LoadingRows rows={5} columns={6} />
            </ListTable.Body>
          </ListTable>
        </Box>
      )}
      {showEmptyState && (
        <NoDataInfoBlock
          title={emptyNotice?.title ?? copy.noDataTitle}
          description={emptyNotice?.description ?? copy.noDataDescription}
          next={emptyStateLinks({
            pointsToAllItems: copy.pointsToAllItems,
            projectSlug: project?.slug,
            navigate: (href) => host.navigate(href),
          })}
          icon={<SquarePen />}
        />
      )}
      {showTable && (
        <>
          {/* The one element that scrolls sideways: the header controls above
              and the pager below stay put however wide the columns get. */}
          <Box
            flex={1}
            minWidth={0}
            overflow="auto"
            paddingX={6}
            paddingTop={6}
            paddingBottom={4}
            data-testid="annotations-table-scroll"
          >
            {/* The card scrolls its own columns, so a table too wide for the
                page never breaks out of the border around it. */}
            <ListTable scroll="x" scrollLabel="Annotations">
              <AnnotationTable
                rows={pageRows}
                activeScoreTypes={activeScoreTypes}
                dateColumnLabel={copy.dateColumnLabel}
                columnChoices={columnChoices.choices}
                selectedRowIds={new Set(selectedRows.map((row) => row.id))}
                allRowsSelected={pageRows.length > 0 && selectedRows.length === pageRows.length}
                someRowsSelected={selectedRows.length > 0 && selectedRows.length < pageRows.length}
                onToggleAll={(selected) =>
                  setRowSelection(
                    selected ? Object.fromEntries(pageRows.map((row) => [row.id, true])) : {},
                  )
                }
                onToggleRow={(rowId) =>
                  setRowSelection((current) => ({ ...current, [rowId]: !current[rowId] }))
                }
                onRowClick={openRow}
                onViewTrace={openTraceDrawer}
                onAddToDataset={(traceId) => void addTraceIdsToDataset([traceId])}
                onRemoveFromQueue={(queueItemId) => removeFromQueue([queueItemId])}
                renderAvatar={(user) => (
                  <ReviewerAvatar size="2xs" name={user.name ?? ""} image={user.image} />
                )}
                renderTraceField={({ field, value }) => (
                  <RedactedField
                    isRedacted={redaction[field].isRedacted}
                    isLoading={redaction[field].isLoading}
                    visibleTo={redaction[field].visibleTo}
                    canOpenSettings={host.hasPermission("project:view")}
                  >
                    <Tooltip content={value}>
                      <Text
                        lineClamp={2}
                        maxWidth="320px"
                        textOverflow="ellipsis"
                        wordBreak="break-word"
                      >
                        {value}
                      </Text>
                    </Tooltip>
                  </RedactedField>
                )}
              />
            </ListTable>
          </Box>
          <Pagination
            page={paging.page}
            pageSize={paging.pageSize}
            totalCount={rowCount}
            onPageChange={(page) =>
              setQuery(pageAddress({ current: query, page, pageSize: paging.pageSize }))
            }
            onPageSizeChange={(pageSize) => setQuery(pageSizeAddress({ current: query, pageSize }))}
            unitLabel="rows"
          />
        </>
      )}

      {selectedCount > 0 && (
        <SelectionActions
          host={host}
          selectedCount={selectedCount}
          selectedTraceIds={selectedTraceIds}
          selectedQueueItemIds={selectedQueueItemIds}
          {...(pageQueue ? { pageQueue } : {})}
          isRemoving={deleteQueueItems.isPending}
          onClear={() => setRowSelection({})}
          onAddToDataset={addTraceIdsToDataset}
          onRemoveFromQueue={removeFromQueue}
        />
      )}
      <PersonalFeatureGateDialog state={datasetGate.dialogState} />
    </Flex>
  );
}

/** The empty list's next steps: All items for the lists that only show queued work, then docs. */
function emptyStateLinks({
  pointsToAllItems,
  projectSlug,
  navigate,
}: {
  pointsToAllItems: boolean;
  projectSlug: string | undefined;
  navigate: (href: string) => void;
}): [EmptyNextStep, ...EmptyNextStep[]] {
  const docs: EmptyNextStep = {
    kind: "docs",
    label: "How annotation queues work",
    href: "https://docs.langwatch.ai/annotations/queues",
  };
  if (!pointsToAllItems || !projectSlug) return [docs];
  return [
    {
      kind: "setting",
      label: "See all items",
      href: `/${projectSlug}/annotations/all`,
      onNavigate: ({ href }) => navigate(href),
    },
    docs,
  ];
}

/** The header's export menu over every trace the list holds. */
function ListExportMenu({
  host,
  query,
  setQuery,
  datasetGate,
  traceIds,
  onDownloadCsv,
  onAddToDataset,
}: {
  host: AnnotationHostApi;
  query: Record<string, string | undefined>;
  setQuery: (next: Record<string, string | undefined>) => void;
  datasetGate: PersonalFeatureGate;
  traceIds: string[];
  onDownloadCsv: () => void;
  /** Resolves true once the dataset gate let the hand-off open. */
  onAddToDataset: (traceIds: string[]) => Promise<boolean>;
}) {
  const langy = useAskLangy();
  const handoff = datasetHandoff({ traceIds });
  const noteLeftOut = () => {
    if (handoff.leftOut) host.succeeded(handoff.leftOut);
  };

  const addToDataset = async () => {
    if (await onAddToDataset(handoff.traceIds)) noteLeftOut();
  };

  // A new dataset is made first; the hand-off then opens on it with these traces.
  const createDataset = async () => {
    const allowed = await datasetGate.requestEnable();
    if (!allowed) return;

    let createdDatasetId: string | undefined;
    host.openDrawer(CREATE_DATASET_DRAWER, {
      onSuccess: (saved: { datasetId: string }) => {
        createdDatasetId = saved.datasetId;
      },
      onClose: () => {
        if (!createdDatasetId) {
          setQuery(closedDrawerAddress(query));
          return;
        }
        noteLeftOut();
        setQuery(
          addDatasetRecordAddress({
            current: query,
            traceIds: handoff.traceIds,
            datasetId: createdDatasetId,
          }),
        );
      },
    });
  };

  return (
    <AnnotationExportMenu
      onDownloadCsv={onDownloadCsv}
      onAddToDataset={() => void addToDataset()}
      onCreateDataset={() => void createDataset()}
      {...(langy.canAsk
        ? { onCreateScenario: () => langy.ask(annotationScenarioAsk({ traceIds })) }
        : {})}
    />
  );
}

/**
 * What the reviewer can do with the rows they picked: hand them to a dataset,
 * queue them for another pass, or take them off the queue they are on. On a
 * queue page the action MOVES: leaving this queue out of the send removes them.
 */
function SelectionActions({
  host,
  selectedCount,
  selectedTraceIds,
  selectedQueueItemIds,
  pageQueue,
  isRemoving,
  onClear,
  onAddToDataset,
  onRemoveFromQueue,
}: {
  host: AnnotationHostApi;
  selectedCount: number;
  /** The traces behind the picked rows, each one once. */
  selectedTraceIds: string[];
  /** The picked rows that are queue items, which is what a queue holds. */
  selectedQueueItemIds: string[];
  pageQueue?: PageQueue;
  isRemoving: boolean;
  onClear: () => void;
  onAddToDataset: (traceIds: string[]) => Promise<unknown>;
  onRemoveFromQueue: (queueItemIds: string[]) => void;
}) {
  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const project = host.project();
  const query = host.route().query;

  const onQueued = (annotatorIds: string[]) => {
    if (!pageQueue || annotatorIds.includes(pageQueue.annotatorId)) return;

    onRemoveFromQueue(selectedQueueItemIds);
  };

  return (
    <>
      <SelectionActionBar
        label={`${selectedCount} selected`}
        onClear={onClear}
        testId="annotations-selection-bar"
      >
        <Button size="xs" variant="outline" onClick={() => void onAddToDataset(selectedTraceIds)}>
          <Database size={14} />
          Add to dataset
        </Button>
        <Button size="xs" variant="outline" onClick={() => setQueueDialogOpen(true)}>
          <Inbox size={14} />
          {pageQueue ? "Move to queue" : "Add to queue"}
        </Button>
        {selectedQueueItemIds.length > 0 && (
          <Button
            size="xs"
            variant="outline"
            colorPalette="red"
            loading={isRemoving}
            onClick={() => onRemoveFromQueue(selectedQueueItemIds)}
          >
            <Trash2 size={14} />
            Remove from queue
          </Button>
        )}
      </SelectionActionBar>
      {/* Mounted only while it is open, so it opens on the membership the rows
          have now rather than on what the last send left behind. */}
      {queueDialogOpen && (
        <SendToQueueDialog
          projectId={project?.id}
          projectSlug={project?.slug}
          organizationId={host.organizationId()}
          currentUserId={host.currentUser()?.id}
          traceIds={selectedTraceIds}
          intent={pageQueue ? "move" : "add"}
          {...(pageQueue
            ? { initialAnnotators: [{ id: pageQueue.annotatorId, name: pageQueue.name }] }
            : {})}
          onQueued={onQueued}
          onClose={() => setQueueDialogOpen(false)}
          onCreateQueue={() => {
            setQueueDialogOpen(false);
            host.setQuery(queueEditorAddress({ current: query }));
          }}
          onSucceeded={(notice) => host.succeeded(notice)}
          onFailed={(error) =>
            host.failed({ error, fallbackTitle: "Couldn't add to annotation queue" })
          }
          navigate={(to) => host.navigate(to)}
        />
      )}
    </>
  );
}
