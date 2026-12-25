/**
 * `/:project/online-evaluations` — list and manage online evaluations
 * (pause, resume, replicate, delete). Creation and editing are handled by
 * platform/app drawers; analytics uses real links, not overlays.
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
import type { AutoPausedPlan } from "../../model/auto-paused-words.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { isEditableInEditor } from "../../model/online-evaluation-edit.ts";
import { onlineEvaluationListState } from "../../model/online-evaluation-list-state.ts";
import type { OnlineEvaluationSummaryRow } from "../../model/online-evaluation-results-words.ts";
import {
  OnlineEvaluationSummariesTable,
  summariesStateOf,
  type SummariesState,
} from "../blocks/online-evaluation-summaries-table.tsx";
import {
  OnlineEvaluationsTable,
  type OnlineEvaluationRow,
} from "../blocks/online-evaluations-table.tsx";
import { FullWidthListPageContent } from "../elements/full-width-list-page-content.tsx";
import { MonitorReplicateDialog } from "./monitor-replicate-dialog.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

const DOCS_URL = "https://docs.langwatch.ai/evaluations/online-evaluation/overview";

/**
 * The page header's actions. A new evaluation opens the templates while the editor is on, its
 * drawer while off. A guardrail always opens its drawer: the editor saves only evaluations.
 */
function HeaderActions({ canManage }: { canManage: boolean }) {
  const host = useMonitorHost();
  if (!canManage) return null;
  const { projectSlug } = host.scope();
  const isEditorOn = host.isEditorEnabled() === true && !!projectSlug;

  return (
    <>
      <PageLayout.HeaderButton
        data-testid="monitor-guardrail-open"
        onClick={() => host.openOverlay({ drawer: "guardrails" })}
      >
        <Shield size={16} />
        Set up guardrail
      </PageLayout.HeaderButton>
      {isEditorOn ? (
        <Button
          size="sm"
          colorPalette="orange"
          data-testid="monitor-new-open"
          onClick={() => host.navigate(`/${projectSlug}/online-evaluations/templates`)}
        >
          <Plus size={16} />
          New online evaluation
        </Button>
      ) : (
        <PageLayout.HeaderButton
          primary
          data-testid="monitor-new-open"
          onClick={() => host.openOverlay({ drawer: "onlineEvaluation" })}
        >
          <Plus size={16} />
          New online evaluation
        </PageLayout.HeaderButton>
      )}
    </>
  );
}

/** The line above the list while the editor is off; with it on the table speaks for itself. */
function LegacyIntro({ editorOn }: { editorOn: boolean }) {
  if (editorOn) return null;
  return (
    <Text color="fg.muted">
      Online evaluations judge your traces as they arrive. Guardrails check each request or response
      before it goes through and can block unsafe ones.
    </Text>
  );
}

type MonitorTableProps = {
  editorOn: boolean;
  summaries: {
    rows: readonly OnlineEvaluationSummaryRow[];
    state: SummariesState;
    canViewCost: boolean;
    timeZone: string;
  };
  legacy: { rows: readonly OnlineEvaluationRow[]; canViewAnalytics: boolean };
  projectSlug: string;
  canManage: boolean;
  plan: AutoPausedPlan;
  onOpen: (href: string) => void;
  onEdit: (monitorId: string) => void;
  onReplicate: (monitorId: string) => void;
  onToggle: (monitorId: string) => void;
  onConfirmPrice: (monitorId: string) => void;
  onDelete: (monitorId: string) => void;
};

/** The list's table: each one's last seven days while the editor is on, the trend before it. */
function MonitorTable({ editorOn, summaries, legacy, onOpen, ...shared }: MonitorTableProps) {
  if (editorOn) {
    return (
      <OnlineEvaluationSummariesTable
        {...shared}
        onOpen={onOpen}
        rows={summaries.rows}
        summariesState={summaries.state}
        canViewCost={summaries.canViewCost}
        timeZone={summaries.timeZone}
      />
    );
  }
  return (
    <OnlineEvaluationsTable
      {...shared}
      rows={legacy.rows}
      canViewAnalytics={legacy.canViewAnalytics}
    />
  );
}

/**
 * An experiment's evaluation is edited in its workbench. Any other opens in the editor when it is
 * on and writes that evaluation in full, else in the drawer.
 */
function openEdit({
  host,
  projectSlug,
  monitorId,
  experimentSlug,
  editorOn,
}: {
  host: ReturnType<typeof useMonitorHost>;
  projectSlug: string;
  monitorId: string;
  experimentSlug: string | undefined;
  editorOn: boolean;
}): void {
  if (experimentSlug) {
    host.navigate(`/${projectSlug}/experiments/workbench/${experimentSlug}`);
  } else if (editorOn) {
    host.navigate(`/${projectSlug}/online-evaluations/${monitorId}/edit`);
  } else {
    host.openOverlay({ drawer: "onlineEvaluation", params: { monitorId } });
  }
}

export default function OnlineEvaluationsScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const canManage = host.hasPermission("evaluations:manage");
  const canViewAnalytics = host.hasPermission("analytics:view");
  const canViewExperiments = host.hasPermission("experiments:view");
  const canViewCost = host.hasPermission("cost:view");
  const editorOn = host.isEditorEnabled() === true;
  const readsPerformance = canViewAnalytics && !editorOn;
  const timeZone = host.timeZone();

  const { monitors, performance, rows, monitorById, experimentSlugs } = useOnlineEvaluations({
    projectId,
    timeZone,
    canManage,
    canViewAnalytics: readsPerformance,
    canViewExperiments,
  });

  const { summaries, rows: summaryRows } = useOnlineEvaluationSummaries({
    projectId,
    timeZone,
    enabled: editorOn && monitors.isSuccess,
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
      if (readsPerformance) void performance.refetch();
      if (editorOn) void summaries.refetch();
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
    const inEditor = editorOn && isEditableInEditor(monitor);
    openEdit({ host, projectSlug, monitorId, experimentSlug, editorOn: inEditor });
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
        <HStack gap={2}>
          <HeaderActions canManage={canManage} />
        </HStack>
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
            <LegacyIntro editorOn={editorOn} />
            {editorOn && summaries.isError && (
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
            <MonitorTable
              editorOn={editorOn}
              summaries={{
                rows: summaryRows,
                state: summariesStateOf(summaries),
                canViewCost,
                timeZone,
              }}
              legacy={{ rows, canViewAnalytics }}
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
