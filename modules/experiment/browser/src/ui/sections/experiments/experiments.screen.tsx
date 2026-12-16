import { readHintGap } from "@langwatch/browser-host/cache-tiers";
import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { useRouter } from "@langwatch/browser-host/use-router";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Pagination } from "@langwatch/design-system/pagination";
import { Box, Table, Text, VStack } from "@langwatch/design-system/primitives";
import { keepPreviousData } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { LuSquareCheckBig } from "react-icons/lu";

import { experimentApi } from "../../../behavior/experiment-api.ts";
import {
  createRunSlotQueue,
  RUNS_IN_FLIGHT,
} from "../../../behavior/experiments/run-slot-queue.ts";
import { useCompareToggle } from "../../../behavior/experiments/use-compare-toggle.ts";
import { useCopyExperiment } from "../../../behavior/experiments/use-copy-experiment.ts";
import { useCreateExperiment } from "../../../behavior/experiments/use-create-experiment.ts";
import { useDeleteExperiment } from "../../../behavior/experiments/use-delete-experiment.ts";
import { useExperimentListControls } from "../../../behavior/experiments/use-experiment-list-view.ts";
import { useExperimentSelection } from "../../../behavior/experiments/use-experiment-selection.ts";
import { useNarrowedExperiments } from "../../../behavior/experiments/use-narrowed-experiments.ts";
import { useVisibleExperiments } from "../../../behavior/experiments/use-visible-experiments.ts";
import { SetupWithAgentButton } from "../../../behavior/lent-setup-with-agent-button.tsx";
import {
  listedPickIds,
  refreshedPicks,
} from "../../../model/experiments/experiment-compare-selection.ts";
import { kindOptions } from "../../../model/experiments/experiment-list-filter.ts";
import { NARROWED_PAGE_SIZE } from "../../../model/experiments/experiment-list-pages.ts";
import {
  runsMayBeCut,
  type ExperimentListRow,
} from "../../../model/experiments/experiment-list-row.ts";
import type { ExperimentType } from "../../../model/prisma-types.ts";
import { useWorkflowHost } from "../../../model/workflow/workflow-host.ts";
import { CopyExperimentDialog } from "../../../ui/elements/experiments/copy-experiment-dialog.tsx";
import { CreateExperimentButton } from "../../../ui/elements/experiments/create-experiment-button.tsx";
import { PAGE_SIZE_OPTIONS, useNavigationFooter } from "../../../ui/elements/navigation-footer.tsx";
import { FullWidthListPageContent } from "../../../ui/elements/ui/layouts/full-width-list-page-content.tsx";
import { ExperimentCompareBar } from "../../blocks/experiments/experiment-compare-bar.tsx";
import { ExperimentListToolbar } from "../../blocks/experiments/experiment-list-toolbar.tsx";
import { ExperimentCompareView } from "./experiment-compare-view.tsx";
import { ExperimentListBody } from "./experiment-list-body.tsx";
import { ExperimentListHeader } from "./experiment-list-header.tsx";
import { ExperimentListRowSection } from "./experiment-list-row.tsx";
import { LIST_COLUMN_COUNT } from "./experiment-row-details.tsx";
import { FilteredPagination } from "./filtered-pagination.tsx";

/** A narrowed read repeats for each page, so hints reach it at a slower pace. */
const NARROWED_READ_META = readHintGap({ gapMs: 15_000 });

type ExperimentsListQuery = {
  data?: { experiments: ExperimentListRow[]; totalHits?: number };
  dataUpdatedAt?: number;
  isFetched?: boolean;
  isLoading: boolean;
  isFetching: boolean;
  isPlaceholderData?: boolean;
  isError?: boolean;
  refetch: () => unknown;
};

function experimentsPageState(
  experiments: ExperimentsListQuery,
): "loading" | "error" | "empty" | "list" {
  if (experiments.isLoading) return "loading";
  // A failed background refetch keeps the rows it already has.
  if (experiments.isError && !experiments.data) return "error";
  if (experiments.data?.experiments.length === 0) return "empty";
  return "list";
}

/** The rows are not there yet: the first read, or a new page while the old rows are held. */
const isReadingRows = (experiments: ExperimentsListQuery) =>
  experiments.isLoading || (experiments.isFetching && experiments.isPlaceholderData);

function RunsCutNote({ narrowed, rows }: { narrowed: boolean; rows: ExperimentListRow[] }) {
  if (!narrowed || !runsMayBeCut({ rows })) return null;
  return (
    <Text textStyle="bodySm" color="fg.muted">
      This project has more runs than one search can read, so older runs may be missing here.
    </Text>
  );
}

export function ExperimentsPage() {
  const { project } = useOrganizationTeamProject();
  const workflowHost = useWorkflowHost();
  const router = useRouter();
  const [copyDialogState, setCopyDialogState] = useState<{
    open: boolean;
    experimentId: string;
    experimentName: string;
    experimentType: ExperimentType;
  } | null>(null);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const navigationFooter = useNavigationFooter();
  const controls = useExperimentListControls({
    pageSize: navigationFooter.pageSize,
    onPageSizeChange: navigationFooter.changePageSize,
  });
  const selection = useExperimentSelection({ projectId: project?.id ?? "" });
  const compare = useCompareToggle({ projectId: project?.id ?? "" });
  const runSlots = useMemo(() => createRunSlotQueue(RUNS_IN_FLIGHT), []);
  const { narrowed } = controls;
  const [experimentToDelete, setExperimentToDelete] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const { createNewExperiment, isCreating } = useCreateExperiment({
    projectId: project?.id,
    projectSlug: project?.slug,
  });
  const { copyExperimentTo, isCopying } = useCopyExperiment();

  /**
   * One page of the project's experiments; every field is one the table renders. The endpoint has
   * no search, so an active search or filter reads the first experiments in pages of 100, one after
   * the other (`useNarrowedExperiments`), and narrows them here.
   */
  const experiments = experimentApi.experiments.getAllForEvaluationsList.useQuery(
    {
      projectId: project?.id ?? "",
      pageOffset: narrowed ? 0 : navigationFooter.pageOffset,
      pageSize: narrowed ? NARROWED_PAGE_SIZE : navigationFooter.pageSize,
    },
    {
      enabled: !!project && router.isReady,
      placeholderData: keepPreviousData,
      refetchOnWindowFocus: false,
      meta: narrowed ? NARROWED_READ_META : undefined,
    },
  ) as ExperimentsListQuery;

  navigationFooter.useUpdateTotalHits(experiments);

  const narrowedRead = useNarrowedExperiments({
    projectId: project?.id ?? "",
    narrowed,
    first: {
      rows: experiments.data?.experiments,
      total: experiments.data?.totalHits ?? 0,
      readAt: experiments.dataUpdatedAt,
      placeholder: experiments.isPlaceholderData === true,
    },
  });
  const loaded = narrowedRead.rows;
  const { matching, shown, groups, page } = useVisibleExperiments({ rows: loaded, controls });
  const loadingMore = narrowedRead.loadingMore;

  const deleteExperimentMutation = useDeleteExperiment({ projectId: project?.id ?? "" });

  /** Read per row, so an empty page never asks the host for permissions it will not use. */
  const permissionsOf = () => ({
    canEdit: workflowHost.hasPermission("workflows:create"),
    canReplicate: workflowHost.hasPermission("evaluations:manage"),
    canDelete: workflowHost.hasPermission("workflows:delete"),
  });
  const toggleOpen = (id: string) =>
    setOpenIds((ids) => (ids.includes(id) ? ids.filter((entry) => entry !== id) : [...ids, id]));

  const handleDeleteExperiment = (experimentId: string, experimentName: string) => {
    setExperimentToDelete({ id: experimentId, name: experimentName });
  };

  if (!project) return null;
  if (compare.comparing) {
    return (
      <ExperimentCompareView
        projectId={project.id}
        projectSlug={project.slug}
        experiments={refreshedPicks({ picks: selection.selected, listed: loaded ?? [] })}
        listedIds={listedPickIds({ picks: selection.selected, listed: loaded ?? [] })}
        onBack={compare.close}
      />
    );
  }

  const pageState = experimentsPageState(experiments);

  return (
    <Box width="full">
      <PageLayout.Header
        actions={<CreateExperimentButton isCreating={isCreating} onCreate={createNewExperiment} />}
      >
        <PageLayout.Heading>Experiments</PageLayout.Heading>
      </PageLayout.Header>
      <FullWidthListPageContent>
        <VStack width="full" gap={4} align="stretch">
          <Text color="fg.muted">
            Each row is an experiment&apos;s latest run: its score, cost and status. Open a row to
            load every target&apos;s numbers.
          </Text>
          {pageState === "error" && narrowed && (
            <ExperimentListToolbar
              filters={controls.filters}
              onFilters={controls.changeFilters}
              kinds={kindOptions(loaded ?? [])}
              grouping={controls.grouping}
              onGrouping={controls.setGrouping}
            />
          )}
          {/* Later pages failed: the rows read before the failure stay, with a way to retry. */}
          {narrowedRead.failed && (
            <Banner
              status="error"
              placement="inline"
              title="Couldn't read every experiment"
              action={<BannerAction onClick={narrowedRead.retry}>Try again</BannerAction>}
            >
              The matches found so far are shown. Try again to read the rest.
            </Banner>
          )}
          {/* Also while rows are held from an earlier read: they stay, with a way to retry. */}
          {experiments.isError && (
            <Banner
              status="error"
              placement="inline"
              title="Couldn't load experiments"
              action={
                <BannerAction onClick={() => void experiments.refetch()}>Try again</BannerAction>
              }
            >
              Check your connection and try again. If it keeps failing, contact support.
            </Banner>
          )}
          {pageState === "empty" && (
            <NoDataInfoBlock
              title="No experiments yet"
              description="Test prompts, models and agents against a dataset before shipping changes."
              icon={<LuSquareCheckBig size={24} />}
              docsHref="https://langwatch.ai/docs/evaluations/experiments/overview"
              secondaryAction={<SetupWithAgentButton surface="experiments" />}
            />
          )}
          {(pageState === "loading" || pageState === "list") && (
            <>
              <ExperimentListToolbar
                filters={controls.filters}
                onFilters={controls.changeFilters}
                kinds={kindOptions(loaded ?? [])}
                grouping={controls.grouping}
                onGrouping={controls.setGrouping}
              />
              <Box containerType="inline-size">
                <ListTable width="full" loading={pageState === "loading"}>
                  <ExperimentListHeader />
                  <Table.Body>
                    {isReadingRows(experiments) ? (
                      <ListTable.LoadingRows rows={5} columns={LIST_COLUMN_COUNT} />
                    ) : (
                      <ExperimentListBody
                        groups={groups}
                        matching={matching}
                        grouped={controls.grouping === "kind"}
                        partial={loadingMore}
                        collapsed={controls.collapsed}
                        onToggleGroup={controls.toggleGroup}
                        renderRow={(experiment) => (
                          <ExperimentListRowSection
                            key={experiment.id}
                            experiment={experiment}
                            projectId={project.id}
                            projectSlug={project.slug}
                            runSlots={runSlots}
                            selection={{
                              checked: selection.has(experiment.id),
                              full: selection.full,
                              onChange: () => selection.toggle(experiment),
                            }}
                            permissions={permissionsOf()}
                            open={openIds.includes(experiment.id)}
                            onToggle={() => toggleOpen(experiment.id)}
                            onReplicate={() =>
                              setCopyDialogState({
                                open: true,
                                experimentId: experiment.id,
                                experimentName: experiment.name ?? experiment.slug,
                                experimentType: experiment.type,
                              })
                            }
                            onDelete={() =>
                              handleDeleteExperiment(
                                experiment.id,
                                experiment.name ?? experiment.slug,
                              )
                            }
                          />
                        )}
                      />
                    )}
                  </Table.Body>
                </ListTable>
              </Box>
              {loadingMore && (
                <Text textStyle="bodySm" color="fg.muted">
                  Reading more experiments: {(loaded?.length ?? 0).toLocaleString("en-US")} of{" "}
                  {experiments.data?.totalHits?.toLocaleString("en-US")} so far.
                </Text>
              )}
              {narrowed &&
                !loadingMore &&
                (experiments.data?.totalHits ?? 0) > (loaded?.length ?? 0) && (
                  <Text textStyle="bodySm" color="fg.muted">
                    Showing the first {(loaded?.length ?? 0).toLocaleString("en-US")} of{" "}
                    {experiments.data?.totalHits?.toLocaleString("en-US")} experiments.
                  </Text>
                )}
              <RunsCutNote narrowed={narrowed} rows={loaded ?? []} />
              {narrowed ? (
                <FilteredPagination
                  controls={controls}
                  page={page}
                  total={matching.length}
                  visible={shown.length}
                  partial={loadingMore}
                  isLoading={experiments.isFetching}
                />
              ) : (
                <Pagination
                  page={Math.floor(navigationFooter.pageOffset / navigationFooter.pageSize) + 1}
                  pageSize={navigationFooter.pageSize}
                  totalCount={navigationFooter.totalHits}
                  visibleCount={experiments.data?.experiments.length}
                  unitLabel="experiments"
                  pageSizeOptions={PAGE_SIZE_OPTIONS}
                  isLoading={experiments.isFetching}
                  onPageChange={(page) => navigationFooter.goToPage(page)}
                  onPageSizeChange={navigationFooter.changePageSize}
                />
              )}
            </>
          )}
          <ExperimentCompareBar
            ref={compare.compareButton}
            count={selection.selected.length}
            onCompare={compare.open}
            onClear={selection.clear}
          />
        </VStack>
      </FullWidthListPageContent>
      {copyDialogState && (
        <CopyExperimentDialog
          open={copyDialogState.open}
          onClose={() => setCopyDialogState(null)}
          experimentType={copyDialogState.experimentType}
          isCopying={isCopying}
          onCopy={({ targetProjectId, targetProjectName, copyDatasets }) => {
            void copyExperimentTo({
              experimentId: copyDialogState.experimentId,
              experimentName: copyDialogState.experimentName,
              sourceProjectId: project?.id ?? "",
              targetProjectId,
              targetProjectName,
              copyDatasets,
              onSuccess: () => setCopyDialogState(null),
            });
          }}
        />
      )}
      <ConfirmDialog
        open={!!experimentToDelete}
        onOpenChange={(isOpen) => {
          if (!isOpen) setExperimentToDelete(null);
        }}
        title="Delete experiment"
        message={`Are you sure you want to delete the experiment "${
          experimentToDelete?.name ?? ""
        }"? This will also delete the workflow, monitor, and prompts associated with it. Datasets will be kept.`}
        confirmLabel="Delete"
        tone="danger"
        loading={deleteExperimentMutation.isPending}
        onConfirm={() => {
          if (!experimentToDelete) return;
          deleteExperimentMutation.mutate(
            {
              projectId: project?.id ?? "",
              experimentId: experimentToDelete.id,
            },
            {
              onSuccess: () => selection.drop(experimentToDelete.id),
              onSettled: () => setExperimentToDelete(null),
            },
          );
        }}
      />
    </Box>
  );
}

export default ExperimentsPage;
