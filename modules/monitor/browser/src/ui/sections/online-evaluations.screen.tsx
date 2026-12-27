/**
 * `/:project/online-evaluations` — list and manage online evaluations
 * (pause, resume, replicate, delete). Creation and editing open the editor's pages.
 */

import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Box,
  Button,
  HStack,
  Skeleton,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { HandledErrorAlert } from "@langwatch/error-views";
import { Activity, Plus, Shield } from "lucide-react";

import { LentDeleteNote } from "../../behavior/lent-follow-up.tsx";
import { SetupWithAgentButton } from "../../behavior/lent-setup-with-agent-button.tsx";
import { monitorApi } from "../../behavior/monitor-api.ts";
import { useAutoPausedPlan } from "../../behavior/use-auto-paused-plan.ts";
import { useMonitorRowActions } from "../../behavior/use-monitor-row-actions.ts";
import { useOnlineEvaluationSummaries } from "../../behavior/use-online-evaluation-summaries.ts";
import { useOnlineEvaluations } from "../../behavior/use-online-evaluations.ts";
import { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { useToggleMonitor } from "../../behavior/use-toggle-monitor.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { onlineEvaluationListState } from "../../model/online-evaluation-list-state.ts";
import {
  OnlineEvaluationSummariesTable,
  summariesStateOf,
} from "../blocks/online-evaluation-summaries-table.tsx";
import { FullWidthListPageContent } from "../elements/full-width-list-page-content.tsx";
import { MonitorReplicateDialog } from "./monitor-replicate-dialog.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

const DOCS_URL = "https://docs.langwatch.ai/evaluations/online-evaluation/overview";

/** The page header's actions. A guardrail opens its drawer: the editor saves only evaluations. */
function HeaderActions({ projectSlug }: { projectSlug: string }) {
  const host = useMonitorHost();

  return (
    <>
      <PageLayout.HeaderButton
        data-testid="monitor-guardrail-open"
        onClick={() => host.openOverlay({ drawer: "guardrails" })}
      >
        <Shield size={16} />
        Set up guardrail
      </PageLayout.HeaderButton>
      <Button
        size="sm"
        colorPalette="orange"
        data-primary=""
        data-testid="monitor-new-open"
        onClick={() => host.navigate(`/${projectSlug}/online-evaluations/templates`)}
      >
        <Plus size={16} />
        New online evaluation
      </Button>
    </>
  );
}

export default function OnlineEvaluationsScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const canManage = host.hasPermission("evaluations:manage");
  const canViewExperiments = host.hasPermission("experiments:view");
  const canViewCost = host.hasPermission("cost:view");
  const timeZone = host.timeZone();

  const { monitors, monitorById, experimentSlugs } = useOnlineEvaluations({
    projectId,
    canManage,
    canViewExperiments,
  });

  const { summaries, rows } = useOnlineEvaluationSummaries({
    projectId,
    timeZone,
    enabled: monitors.isSuccess,
    monitors: monitors.data,
  });

  const toggle = useToggleMonitor({
    projectId,
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't change the status" }),
  });

  const piiPrice = usePiiPriceConfirm();
  const actions = useMonitorRowActions({
    monitorById,
    setEnabled: toggle.setEnabled,
    askPrice: piiPrice.ask,
  });
  const plan = useAutoPausedPlan({
    enabled: (monitors.data ?? []).some((monitor) => !!monitor.autoPausedReason),
  });

  const deleteMonitor = monitorApi.monitors.delete.useMutation({
    onSuccess: () => {
      void monitors.refetch();
      void summaries.refetch();
      host.succeeded({ title: "Online evaluation deleted" });
    },
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't delete online evaluation" }),
  });

  if (!projectId || !projectSlug) return null;

  const editMonitor = (monitorId: string) => {
    const monitor = monitorById.get(monitorId);
    if (!monitor) return;
    const experimentSlug = monitor.experimentId
      ? experimentSlugs.get(monitor.experimentId)
      : undefined;
    // An experiment's evaluation is edited in its workbench, any other in the editor.
    host.navigate(
      experimentSlug
        ? `/${projectSlug}/experiments/workbench/${experimentSlug}`
        : `/${projectSlug}/online-evaluations/${monitorId}/edit`,
    );
  };

  const listState = onlineEvaluationListState({
    isLoading: monitors.isLoading,
    isError: monitors.isError,
    count: rows.length,
  });

  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Online evaluations</PageLayout.Heading>
        <Spacer />
        <HStack gap={2}>{canManage && <HeaderActions projectSlug={projectSlug} />}</HStack>
      </PageLayout.Header>

      {listState === "loading" && (
        <PageLayout.Container>
          <Skeleton height="200px" />
        </PageLayout.Container>
      )}
      {listState === "error" && (
        <PageLayout.Container>
          <Text color="red.fg">Error loading online evaluations</Text>
        </PageLayout.Container>
      )}
      {listState === "empty" && (
        <NoDataInfoBlock
          title="No online evaluations yet"
          description="Score live traces and threads as they arrive, or set up a synchronous guardrail that can block unsafe traffic."
          icon={<Activity size={24} />}
          docsHref={DOCS_URL}
          secondaryAction={<SetupWithAgentButton surface="onlineEvaluations" />}
        />
      )}
      {listState === "list" && (
        <FullWidthListPageContent>
          <VStack width="full" gap={4} align="stretch">
            {summaries.isError && (
              <Box data-testid="summaries-error">
                <HandledErrorAlert
                  error={summaries.error}
                  fallbackTitle={
                    summaries.data === undefined
                      ? "Couldn't load the last 7 days"
                      : "Couldn't refresh the last 7 days"
                  }
                  onRetry={() => void summaries.refetch()}
                />
              </Box>
            )}
            <OnlineEvaluationSummariesTable
              rows={rows}
              summariesState={summariesStateOf(summaries)}
              canViewCost={canViewCost}
              timeZone={timeZone}
              projectSlug={projectSlug}
              canManage={canManage}
              plan={plan}
              onOpen={(href) => host.navigate(href)}
              onEdit={editMonitor}
              onReplicate={actions.replicate}
              onToggle={actions.toggle}
              onConfirmPrice={actions.confirmPrice}
              onDelete={actions.confirmDelete}
            />
          </VStack>
        </FullWidthListPageContent>
      )}

      <PiiPriceDialog projectId={projectId} asked={piiPrice} />

      {actions.copyMonitor && (
        <MonitorReplicateDialog
          open
          onClose={actions.closeCopy}
          monitorId={actions.copyMonitor.id}
          monitorName={actions.copyMonitor.name}
        />
      )}

      <ConfirmDialog
        open={!!actions.monitorToDelete}
        onOpenChange={(open) => {
          if (!open) actions.closeDelete();
        }}
        title="Delete online evaluation"
        message={`Are you sure you want to delete "${actions.monitorToDelete?.name ?? ""}"?`}
        confirmLabel="Delete"
        tone="danger"
        loading={deleteMonitor.isPending}
        onConfirm={() => {
          const target = actions.monitorToDelete;
          if (!target) return;
          deleteMonitor.mutate({ id: target.id, projectId }, { onSettled: actions.closeDelete });
        }}
      >
        {actions.monitorToDelete && (
          <LentDeleteNote projectId={projectId} monitorId={actions.monitorToDelete.id} />
        )}
      </ConfirmDialog>
    </>
  );
}
