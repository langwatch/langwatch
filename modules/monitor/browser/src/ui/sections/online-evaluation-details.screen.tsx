/**
 * `/:project/online-evaluations/:monitorId`: one online evaluation's details page, opened on its
 * Results tab over the window the viewer picks. Behind release_online_evaluations_editor.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { BackLink } from "@langwatch/design-system/back-link";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Badge,
  Box,
  HStack,
  Icon,
  Skeleton,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SegmentedControl } from "@langwatch/design-system/segmented-control";
import { Switch } from "@langwatch/design-system/switch";
import { HandledErrorAlert } from "@langwatch/error-views";
import { monitorQueryLevelOf, monitorScheduleSchema } from "@langwatch/monitor-contract";
import { nowEpochMs, toEpochMs } from "@langwatch/time";
import { Activity, CheckSquare, SearchX } from "lucide-react";
import { type ComponentProps, type ReactNode, useState } from "react";
import { LuPencil } from "react-icons/lu";

import { useAutoPausedPlan } from "../../behavior/use-auto-paused-plan.ts";
import { useEditTarget, type EditTarget } from "../../behavior/use-edit-target.ts";
import { useLastRunAt } from "../../behavior/use-last-run-at.ts";
import { useMissingKeyWords } from "../../behavior/use-missing-key-words.ts";
import { useOnlineEvaluationBackfill } from "../../behavior/use-online-evaluation-backfill.ts";
import { useOnlineEvaluationBatches } from "../../behavior/use-online-evaluation-batches.ts";
import { useOnlineEvaluationLatestResults } from "../../behavior/use-online-evaluation-latest-results.ts";
import { useOnlineEvaluationResults } from "../../behavior/use-online-evaluation-results.ts";
import { useOnlineEvaluationTopics } from "../../behavior/use-online-evaluation-topics.ts";
import { usePiiStatusTerms } from "../../behavior/use-pii-check-terms.ts";
import { pricedSwitchOf, usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePiiModelUnavailability } from "../../behavior/use-pii-redaction.ts";
import { useToggleMonitor } from "../../behavior/use-toggle-monitor.ts";
import { type AutoPausedPlan, limitWordsOf } from "../../model/auto-paused-words.ts";
import { type MissingKeyCheck, serviceNeededWhenOff } from "../../model/missing-key-words.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { resultsRefreshMsOf } from "../../model/online-evaluation-backfill-words.ts";
import { noBatchYetOf } from "../../model/online-evaluation-batch-words.ts";
import {
  resultTracesHrefOf,
  traceLeadMsOf,
  type ResultTracesHrefOf,
} from "../../model/online-evaluation-drilldown.ts";
import type { SavedMonitor } from "../../model/online-evaluation-edit.ts";
import { latestResultRowsOf } from "../../model/online-evaluation-latest-results.ts";
import { quietSinceWordsOf } from "../../model/online-evaluation-provenance.ts";
import {
  engineBadgeOf,
  matchReadingOf,
  isResultWindowValue,
  linkedWindowOf,
  momentOf,
  resultsLevelOf,
  RESULT_WINDOWS,
} from "../../model/online-evaluation-results-words.ts";
import {
  isTopicClusteringEvaluator,
  batchSourceSpanMsOf,
  topicTilesOf,
  topicTracesHrefOf,
  type TopicTiles,
} from "../../model/online-evaluation-topics.ts";
import { PII_GUARDRAIL_OFF, piiCannotRunTextOf, piiStatusOf } from "../../model/pii-price-words.ts";
import { refusalOf } from "../../model/results-refusal.ts";
import { BackfillAction, BackfillProgress } from "../blocks/backfill.tsx";
import { OnlineEvaluationBatchList } from "../blocks/online-evaluation-batches.tsx";
import { OnlineEvaluationLatestResults } from "../blocks/online-evaluation-latest-results.tsx";
import { OnlineEvaluationResultsBody } from "../blocks/online-evaluation-results.tsx";
import { OnlineEvaluationTopicsCard } from "../blocks/online-evaluation-topics.tsx";
import { AutoPausedNotice } from "../elements/auto-paused-notice.tsx";
import { ConfirmPiiPrice } from "../elements/confirm-pii-price.tsx";
import { FullWidthListPageContent } from "../elements/full-width-list-page-content.tsx";
import { MissingKeyNotice } from "../elements/missing-key-notice.tsx";
import { EngineChip, LevelChip } from "../elements/result-words.tsx";
import { OnlineEvaluationReview } from "./online-evaluation-review.tsx";
import { PiiPausedText } from "./pii-paused-text.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

type DetailsTab = "results" | "review";

/** Results, or the reviews people gave them; topic clustering has no verdict to review. */
function DetailsTabs({ tab, onPick }: { tab: DetailsTab; onPick: (tab: DetailsTab) => void }) {
  return (
    <SegmentedControl
      size="sm"
      value={tab}
      aria-label="Tab"
      items={[
        { value: "results", label: "Results" },
        { value: "review", label: "Review" },
      ]}
      onValueChange={({ value }) => onPick(value === "review" ? "review" : "results")}
    />
  );
}

function Refused({
  title,
  description,
  icon,
  listHref,
}: {
  title: string;
  description: string;
  icon: ReactNode;
  listHref: string;
}) {
  const host = useMonitorHost();
  return (
    <>
      <PageLayout.Header>
        <BackLink href={listHref} onNavigate={(to) => host.navigate(to)}>
          Online evaluations
        </BackLink>
      </PageLayout.Header>
      <NoDataInfoBlock title={title} description={description} icon={icon} />
    </>
  );
}

/** A legacy experiment-backed evaluation is edited in its workbench, any other in the editor. */
function editMonitor({
  host,
  projectSlug,
  target,
  monitorId,
}: {
  host: ReturnType<typeof useMonitorHost>;
  projectSlug: string;
  target: EditTarget;
  monitorId: string;
}): void {
  if (target.kind === "workbench") {
    host.navigate(`/${projectSlug}/experiments/workbench/${target.slug}`);
    return;
  }
  if (target.kind !== "editor") return;
  host.navigate(`/${projectSlug}/online-evaluations/${monitorId}/edit`);
}

/** Edit, off while its target is unknown; a note instead when the viewer cannot reach it. */
function EditAction({ target, onEdit }: { target: EditTarget; onEdit: () => void }) {
  if (target.kind === "no_access") {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="monitor-details-edit-no-access">
        Editing this evaluation needs access to its experiment
      </Text>
    );
  }
  return (
    <PageLayout.HeaderButton
      data-testid="monitor-details-edit"
      disabled={target.kind === "pending" || target.kind === "failed"}
      onClick={onEdit}
    >
      <LuPencil size={14} />
      Edit
    </PageLayout.HeaderButton>
  );
}

/** Why Edit is off when the experiment lookup failed, with a way to ask again. */
function EditLookupError({ target }: { target: EditTarget }) {
  if (target.kind !== "failed") return null;
  return (
    <Box data-testid="monitor-edit-lookup-error">
      <HandledErrorAlert
        error={target.error}
        fallbackTitle="Couldn't check where this evaluation is edited"
        onRetry={target.retry}
      />
    </Box>
  );
}

type BatchMonitor = Pick<SavedMonitor, "id" | "query" | "schedule" | "level"> & {
  enabled: boolean;
};

/** A batch-level evaluation's windows; a monitor still loading, or at another level, has none. */
function BatchesSection({
  monitor,
  ...rest
}: {
  projectId: string;
  monitor: BatchMonitor | undefined;
  timeZone: string;
}) {
  if (!monitor || monitorQueryLevelOf(monitor.level) !== "batch") return null;
  return <BatchList monitor={monitor} {...rest} />;
}

/** The windows, read on their own so a failure leaves the results shown. */
function BatchList({
  projectId,
  monitor,
  timeZone,
}: {
  projectId: string;
  monitor: BatchMonitor;
  timeZone: string;
}) {
  const batches = useOnlineEvaluationBatches({ projectId, monitorId: monitor.id, enabled: true });
  // A failed refetch keeps the rows it had: the alert sits above them.
  const failure = batches.isError ? (
    <Box data-testid="results-batches-error">
      <HandledErrorAlert
        error={batches.error}
        fallbackTitle="Couldn't load the batches of this online evaluation"
        onRetry={() => void batches.refetch()}
      />
    </Box>
  ) : null;
  if (!batches.data) {
    return failure ?? <Skeleton height="120px" data-testid="results-batches-loading" />;
  }
  const schedule = monitorScheduleSchema.safeParse(monitor.schedule);
  return (
    <>
      {failure}
      <OnlineEvaluationBatchList
        batches={batches.data.batches}
        query={monitor.query}
        timeZone={timeZone}
        emptyText={noBatchYetOf({
          schedule: schedule.success ? schedule.data : null,
          isEnabled: monitor.enabled,
        })}
      />
    </>
  );
}

/** A topic clustering evaluation's topics, read on their own so a failure leaves the rest shown. */
function TopicsSection({
  projectSlug,
  monitorId,
  window,
  sourceSpanMs,
  topics,
  pickOutcome,
}: {
  projectSlug: string;
  monitorId: string;
  window: { start: number; end: number };
  sourceSpanMs: number;
  topics: TopicsRead["topics"];
  pickOutcome: TopicsRead["pickOutcome"];
}) {
  // A failed refetch keeps the topics it had: the alert sits above them.
  const failure = topics.isError ? (
    <Box data-testid="results-topics-error">
      <HandledErrorAlert
        error={topics.error}
        fallbackTitle="Couldn't load the topics of this online evaluation"
        onRetry={() => void topics.refetch()}
      />
    </Box>
  ) : null;
  if (!topics.data) {
    return failure ?? <Skeleton height="200px" data-testid="results-topics-loading" />;
  }
  return (
    <>
      {failure}
      <OnlineEvaluationTopicsCard
        topics={topics.data}
        onPickOutcome={pickOutcome}
        hrefOf={(topic) =>
          topicTracesHrefOf({ projectSlug, monitorId, topic, sourceSpanMs, ...window })
        }
      />
    </>
  );
}

/** The newest results in the window, read on their own so a failure leaves the rest shown. */
function LatestResultsSection({
  projectId,
  monitorId,
  window,
  timeZone,
  plan,
  refreshMs,
}: {
  projectId: string;
  monitorId: string;
  window: { start: number; end: number };
  refreshMs: () => number | false;
  timeZone: string;
  plan: AutoPausedPlan;
}) {
  const host = useMonitorHost();
  const latest = useOnlineEvaluationLatestResults({
    projectId,
    monitorId,
    start: window.start,
    end: window.end,
    enabled: true,
    refreshMs,
  });
  // A failed refetch keeps the rows it had: the alert sits above them.
  const failure = latest.isError ? (
    <Box data-testid="results-latest-error">
      <HandledErrorAlert
        error={latest.error}
        fallbackTitle="Couldn't load the latest results of this online evaluation"
        onRetry={() => void latest.refetch()}
      />
    </Box>
  ) : null;
  if (!latest.data) {
    return failure ?? <Skeleton height="160px" data-testid="results-latest-loading" />;
  }
  return (
    <>
      {failure}
      <OnlineEvaluationLatestResults
        rows={latestResultRowsOf({
          results: latest.data.results.map((result) =>
            result.status === "error" && result.details
              ? { ...result, details: limitWordsOf({ text: result.details, plan }) }
              : result,
          ),
          timeZone,
        })}
        onOpenTrace={(traceId) =>
          host.openOverlay({ drawer: "traceV2Details", params: { traceId } })
        }
      />
    </>
  );
}

/** A topic clustering evaluation's labels are its topics, which the Topics card already lists. */
function showsLabelSharesOf(
  monitor: { evaluator: Parameters<typeof isTopicClusteringEvaluator>[0] } | undefined,
): boolean {
  return !monitor || !isTopicClusteringEvaluator(monitor.evaluator);
}

type TopicsRead = ReturnType<typeof useOnlineEvaluationTopics>;

/** The Topics section, shown once the results window is known and only for topic clustering. */
function TopicsWhenClustering({
  projectSlug,
  monitor,
  window,
  read,
}: {
  projectSlug: string;
  read: TopicsRead;
  monitor:
    | {
        id: string;
        schedule?: unknown;
        evaluator: Parameters<typeof isTopicClusteringEvaluator>[0];
      }
    | undefined;
  window: { start: number; end: number } | undefined;
}) {
  if (!monitor || !window || !isTopicClusteringEvaluator(monitor.evaluator)) return null;
  return (
    <TopicsSection
      projectSlug={projectSlug}
      monitorId={monitor.id}
      window={window}
      sourceSpanMs={batchSourceSpanMsOf(monitor.schedule)}
      topics={read.topics}
      pickOutcome={read.pickOutcome}
    />
  );
}

/** The body's topic tiles prop: only a topic clustering evaluation passes one, null loading. */
function topicTilesPropOf({
  clustering,
  topics,
}: {
  clustering: boolean;
  topics: Readonly<{ data: Parameters<typeof topicTilesOf>[0] | undefined; isError: boolean }>;
}): { topicTiles?: TopicTiles | "unavailable" | null } {
  if (!clustering) return {};
  if (topics.data) return { topicTiles: topicTilesOf(topics.data) };
  return { topicTiles: topics.isError ? "unavailable" : null };
}

/** Beside the name in the header: the engine it judges with and the level it judges at. */
function MonitorFacts({
  monitor,
  engine,
}: {
  monitor: Readonly<{ level: string }>;
  engine: ReturnType<typeof engineBadgeOf>;
}) {
  return (
    <HStack gap={2.5} flexShrink={0} data-testid="monitor-details-facts">
      <EngineChip engine={engine} />
      <LevelChip level={monitor.level} />
    </HStack>
  );
}

/** The header's status: Active or Paused, and the switch that pauses or resumes. */
function MonitorStatus({
  monitor,
  canManage,
  onToggle,
}: {
  monitor: Readonly<{ name: string; enabled: boolean }>;
  canManage: boolean;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <HStack gap={2} data-testid="monitor-details-status">
      <Badge colorPalette={monitor.enabled ? "green" : "gray"} variant="subtle">
        {monitor.enabled ? "Active" : "Paused"}
      </Badge>
      <Switch
        size="sm"
        colorPalette="green"
        checked={monitor.enabled}
        disabled={!canManage}
        inputProps={{ "aria-label": `${monitor.enabled ? "Pause" : "Resume"} ${monitor.name}` }}
        onCheckedChange={({ checked }) => onToggle(checked)}
      />
    </HStack>
  );
}

/** The trace explorer behind this evaluation's results; none until its level is known. */
function tracesHrefOfMonitor({
  projectSlug,
  monitorId,
  monitor,
}: {
  projectSlug: string;
  monitorId: string;
  monitor:
    | {
        level: string;
        schedule?: unknown;
        endRule?: { quietMinutes: number | null } | null;
        threadIdleTimeout?: number | null;
      }
    | undefined;
}): ResultTracesHrefOf | undefined {
  if (!monitor) return undefined;
  const leadMs = traceLeadMsOf({
    level: monitor.level,
    batchSpanMs: batchSourceSpanMsOf(monitor.schedule),
    quietMinutes: monitor.endRule?.quietMinutes,
    threadIdleTimeoutSeconds: monitor.threadIdleTimeout,
  });
  return (bucket) => resultTracesHrefOf({ projectSlug, monitorId, ...bucket, leadMs });
}

type ResultsWindow = Pick<ReturnType<typeof useOnlineEvaluationResults>, "window" | "pickWindow">;

/** The window of the Results tab; a window that a link opened is named beside the choices. */
function ResultsWindowControl({ window, pickWindow }: ResultsWindow) {
  return (
    <>
      {window === null && (
        <Text textStyle="sm" color="fg.muted" data-testid="results-linked-window">
          The window from the link
        </Text>
      )}
      <SegmentedControl
        size="sm"
        value={window ?? ""}
        aria-label="Window"
        items={RESULT_WINDOWS.map((one) => ({ value: one.value, label: one.label }))}
        onValueChange={({ value }) => {
          if (value && isResultWindowValue(value)) pickWindow(value);
        }}
      />
    </>
  );
}

/** What a member who manages the evaluation can do from its header. */
function ManageActions({
  backfill,
  editTarget,
  onEdit,
  ...scope
}: {
  backfill: ReturnType<typeof useOnlineEvaluationBackfill>;
  projectId: string;
  monitorId: string;
  timeZone: string;
  editTarget: ComponentProps<typeof EditAction>["target"];
  onEdit: () => void;
}) {
  const host = useMonitorHost();
  // Its preview shows how many traces there are and what judging them costs.
  const canBackfill = host.hasPermission("cost:view") && host.hasPermission("traces:view");
  return (
    <>
      {canBackfill && <BackfillAction backfill={backfill} {...scope} />}
      <EditAction target={editTarget} onEdit={onEdit} />
    </>
  );
}

/** Since when a running evaluation has had no result, once it is read. */
function quietOf({
  monitor,
  ...read
}: {
  monitor: { enabled: boolean; level: string } | undefined | null;
  lastRunAt: Parameters<typeof quietSinceWordsOf>[0]["lastRunAt"];
  timeZone: string;
}) {
  if (!monitor) return null;
  const { enabled, level } = monitor;
  return quietSinceWordsOf({ ...read, enabled, level, now: nowEpochMs() });
}

/** Whether the evaluation judges traces as they arrive: it is on and has no schedule. */
function isJudgingArrivals(
  monitor: { enabled: boolean; level: string } | undefined | null,
): boolean {
  return monitor?.enabled === true && monitor.level !== "batch";
}

/** From when a paused evaluation judged nothing, as its notice says it; nothing when not stored. */
function stoppedAtPropOf({
  autoPausedAt,
  timeZone,
}: {
  autoPausedAt: Parameters<typeof toEpochMs>[0] | null | undefined;
  timeZone: string;
}): { stoppedAt?: string } {
  return autoPausedAt ? { stoppedAt: momentOf({ at: toEpochMs(autoPausedAt), timeZone }) } : {};
}

/** Why the evaluation could not be read, with a way to ask again. */
function MonitorLoadError({
  monitor,
}: {
  monitor: ReturnType<typeof useOnlineEvaluationResults>["monitor"];
}) {
  if (monitor.data || !monitor.isError) return null;
  return (
    <Box data-testid="monitor-details-error">
      <HandledErrorAlert
        error={monitor.error}
        fallbackTitle="Couldn't load this online evaluation"
        onRetry={() => void monitor.refetch()}
      />
    </Box>
  );
}

/** Why the results could not be read; a refusal has its own page. */
function ResultsLoadError({
  results,
}: {
  results: ReturnType<typeof useOnlineEvaluationResults>["results"];
}) {
  if (!results.isError || refusalOf(results.error)) return null;
  return (
    <Box data-testid="results-error">
      <HandledErrorAlert
        error={results.error}
        fallbackTitle="Couldn't load the results of this online evaluation"
        onRetry={() => void results.refetch()}
      />
    </Box>
  );
}

/** The key an evaluation that is off needs to check anything, when nobody set it up. */
function MissingKeyLine({
  monitor,
  projectId,
}: {
  monitor: (MissingKeyCheck & { id: string }) | undefined;
  projectId: string | undefined;
}) {
  if (!monitor || !serviceNeededWhenOff(monitor)) return null;
  return <NeededKeyLine monitor={monitor} projectId={projectId} />;
}

function NeededKeyLine({
  monitor,
  projectId,
}: {
  monitor: MissingKeyCheck & { id: string };
  projectId: string | undefined;
}) {
  const words = useMissingKeyWords({ projectId, monitors: [monitor] });
  return <MissingKeyNotice words={words.get(monitor.id)} textStyle="sm" />;
}

/** What a PII guardrail that is off does, or what stops PII detection that is on. */
function PiiStatusLine({
  monitor,
  projectId,
  canManage,
  onConfirm,
}: {
  monitor:
    | (Omit<Parameters<typeof piiStatusOf>[0], "terms"> & { id: string; name: string })
    | undefined;
  projectId: string | undefined;
  canManage: boolean;
  onConfirm: () => void;
}) {
  const terms = usePiiStatusTerms({ projectId, monitors: monitor ? [monitor] : undefined });
  const runsPii = !!monitor?.enabled && engineBadgeOf(monitor)?.kind === "pii";
  const unavailable = usePiiModelUnavailability({
    projectId: projectId ?? "",
    enabled: runsPii && !!projectId,
  });
  if (!monitor) return null;
  const checks = monitor.executionMode === "AS_GUARDRAIL" ? "guardrail" : "traces";
  if (runsPii && unavailable) {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="pii-cannot-run">
        {piiCannotRunTextOf({ unavailable, checks })}
      </Text>
    );
  }
  const status = piiStatusOf({ ...monitor, terms });
  if (!status) return null;
  if (status === "off_guardrail") {
    return (
      <Text textStyle="sm" color="fg.muted" data-testid="pii-guardrail-off">
        {PII_GUARDRAIL_OFF}
      </Text>
    );
  }
  if (status === "maximum_reached") {
    if (!terms || terms.pausedUntil === null) return null;
    const { pausedUntil } = terms;
    return (
      <PiiPausedText
        {...terms}
        pausedUntil={pausedUntil}
        checks={checks}
        testId="pii-maximum-reached"
      />
    );
  }
  if (!canManage) return null;
  return (
    <Box>
      <ConfirmPiiPrice name={monitor.name} onConfirm={onConfirm} />
    </Box>
  );
}

export default function OnlineEvaluationDetailsScreen() {
  const host = useMonitorHost();
  const { projectId, projectSlug } = host.scope();
  const monitorId = host.route().params.monitorId;
  const editor = host.isEditorEnabled();
  const canManage = host.hasPermission("evaluations:manage");
  const canViewCost = host.hasPermission("cost:view");
  const timeZone = host.timeZone();

  const backfill = useOnlineEvaluationBackfill({
    projectId: projectId ?? "",
    monitorId: monitorId ?? "",
    enabled: !!projectId && !!monitorId && editor === true,
    onStopFailed: (error) => host.failed({ error, fallbackTitle: "Couldn't stop the backfill" }),
  });

  const refreshMs = () =>
    resultsRefreshMsOf({ backfill: backfill.state.data?.backfill, nowMs: nowEpochMs() });
  const { monitor, results, window, pickWindow } = useOnlineEvaluationResults({
    projectId,
    monitorId,
    timeZone,
    enabled: editor === true,
    linked: linkedWindowOf(host.route().query),
    refreshMs,
  });

  const lastRunAt = useLastRunAt({
    projectId,
    monitorId,
    timeZone,
    enabled: editor === true && isJudgingArrivals(monitor.data),
  });

  const toggle = useToggleMonitor({
    projectId,
    onError: (error) => host.failed({ error, fallbackTitle: "Couldn't change the status" }),
  });
  const piiPrice = usePiiPriceConfirm();
  // Read for every evaluation shown: its runs' stored errors are worded by the plan too.
  const pausePlan = useAutoPausedPlan({ enabled: !!monitor.data });
  const editTarget = useEditTarget({
    projectId,
    experimentId: canManage ? monitor.data?.experimentId : null,
    canViewExperiments: host.hasPermission("experiments:view"),
  });
  const clustering = isTopicClusteringEvaluator(monitor.data?.evaluator);
  const [picked, setPicked] = useState<DetailsTab>(
    host.route().query.tab === "review" ? "review" : "results",
  );
  const tab = clustering ? "results" : picked;
  const topicsRead = useOnlineEvaluationTopics({
    projectId: projectId ?? "",
    monitorId: monitorId ?? "",
    start: results.data?.window.start ?? 0,
    end: results.data?.window.end ?? 0,
    enabled: clustering && results.data !== undefined,
  });

  if (!projectId || !projectSlug || !monitorId) return null;
  const listHref = `/${projectSlug}/online-evaluations`;

  const refusal = refusalOf(results.error) ?? refusalOf(monitor.error);
  if (editor === false || refusal === "not_enabled") {
    return (
      <Refused
        title="Results are not on for this project"
        description="The results of an online evaluation show here once the new online evaluations editor is on for this project."
        icon={<Activity size={24} />}
        listHref={listHref}
      />
    );
  }
  if (refusal === "not_found") {
    return (
      <Refused
        title="Online evaluation not found"
        description="This project has no online evaluation at this address. It may have been deleted."
        icon={<SearchX size={24} />}
        listHref={listHref}
      />
    );
  }

  const data = monitor.data;
  const engine = data
    ? engineBadgeOf({ checkType: data.checkType, evaluator: data.evaluator })
    : null;
  const switchTo = pricedSwitchOf({
    isPii: engine?.kind === "pii",
    ask: piiPrice.ask,
    setEnabled: toggle.setEnabled,
  });
  const backLink = (
    <BackLink href={listHref} onNavigate={(to) => host.navigate(to)}>
      Online evaluations
    </BackLink>
  );
  return (
    <>
      <PiiPriceDialog projectId={projectId} asked={piiPrice} />
      <PageLayout.Header>
        {data && (
          <>
            <HStack gap={3} minWidth={0} flex="1 1 16rem">
              {backLink}
              <Icon as={CheckSquare} boxSize="16px" color="fg.muted" flexShrink={0} aria-hidden />
              <PageLayout.Heading>{data.name}</PageLayout.Heading>
              <MonitorFacts monitor={data} engine={engine} />
            </HStack>
            <HStack gap={4} flexShrink={0}>
              <MonitorStatus
                monitor={data}
                canManage={canManage}
                onToggle={(enabled) => switchTo({ id: data.id, enabled })}
              />
              {canManage && (
                <ManageActions
                  backfill={backfill}
                  projectId={projectId}
                  monitorId={monitorId}
                  timeZone={timeZone}
                  editTarget={editTarget}
                  onEdit={() =>
                    editMonitor({ host, projectSlug, target: editTarget, monitorId: data.id })
                  }
                />
              )}
            </HStack>
          </>
        )}
        {!data && backLink}
        {!data && !monitor.isError && <Skeleton height="20px" width="200px" />}
      </PageLayout.Header>

      <FullWidthListPageContent>
        <VStack align="stretch" gap={5} paddingBottom={8}>
          <EditLookupError target={editTarget} />
          <PiiStatusLine
            monitor={data}
            projectId={projectId}
            canManage={canManage}
            onConfirm={piiPrice.offer}
          />
          <MissingKeyLine monitor={data} projectId={projectId} />
          <MonitorLoadError monitor={monitor} />
          {data && !data.enabled && data.autoPausedReason && (
            <AutoPausedNotice
              reason={data.autoPausedReason}
              cause={data.autoPausedCause}
              plan={pausePlan}
              {...stoppedAtPropOf({ autoPausedAt: data.autoPausedAt, timeZone })}
              canManage={canManage}
              onResume={() => switchTo({ id: data.id, enabled: true })}
              onNavigate={(to) => host.navigate(to)}
            />
          )}

          <BackfillProgress
            backfill={backfill}
            projectId={projectId}
            monitorId={monitorId}
            timeZone={timeZone}
            canManage={canManage}
          />

          <HStack gap={3} flexWrap="wrap">
            {!clustering && <DetailsTabs tab={tab} onPick={setPicked} />}
            <Spacer />
            {tab === "results" && <ResultsWindowControl window={window} pickWindow={pickWindow} />}
          </HStack>
          {tab === "review" && data && (
            <OnlineEvaluationReview projectId={projectId} monitorId={monitorId} />
          )}
          {tab === "results" && (
            <>
              {(results.isLoading || editor === undefined) && (
                <Skeleton height="320px" data-testid="results-loading" />
              )}
              <ResultsLoadError results={results} />
              {results.data && (
                <OnlineEvaluationResultsBody
                  results={{
                    ...results.data,
                    failureReasons: results.data.failureReasons?.map((reason) => ({
                      ...reason,
                      message: limitWordsOf({ text: reason.message, plan: pausePlan }),
                    })),
                  }}
                  canViewCost={canViewCost}
                  timeZone={timeZone}
                  matches={matchReadingOf(data?.evaluator ?? null)}
                  level={resultsLevelOf({ level: data?.level, query: data?.query })}
                  quiet={quietOf({ monitor: data, lastRunAt, timeZone })}
                  showsLabelShares={showsLabelSharesOf(data)}
                  tracesHrefOf={tracesHrefOfMonitor({ projectSlug, monitorId, monitor: data })}
                  afterChart={
                    clustering ? undefined : (
                      <LatestResultsSection
                        refreshMs={refreshMs}
                        projectId={projectId}
                        monitorId={monitorId}
                        window={results.data.window}
                        timeZone={timeZone}
                        plan={pausePlan}
                      />
                    )
                  }
                  {...topicTilesPropOf({ clustering, topics: topicsRead.topics })}
                />
              )}
              <TopicsWhenClustering
                projectSlug={projectSlug}
                monitor={data}
                window={results.data?.window}
                read={topicsRead}
              />
              <BatchesSection projectId={projectId} monitor={data} timeZone={timeZone} />
            </>
          )}
        </VStack>
      </FullWidthListPageContent>
    </>
  );
}
