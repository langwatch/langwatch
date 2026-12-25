/**
 * A persisted dashboard widget, rendered read-only — the `dashboard_srcdoc`
 * sibling of `LangWatchQLDashboardWidget`. No live re-fetch: the `CustomGraph`
 * row IS the widget, so the dashboard's list query already has it live.
 */

import type {
  LangWatchQLAcceptedGranularityStep,
  LangWatchQLRunTelemetryRequest,
} from "@langwatch/analytics-contract";
import type {
  ChartAskSubject,
  ChartSignal,
  ChartFrameDashboardContext,
  NavigableTarget,
} from "@langwatch/analytics-contract/chart-frame-protocol";
import { dashboardWidgetDefinitionSchema } from "@langwatch/analytics-contract/dashboard-widget-definition";
import { CachedView } from "@langwatch/design-system/cached-view";
import { useColorMode } from "@langwatch/design-system/color-mode";
import { Box, Text } from "@langwatch/design-system/primitives";
import { type ReactNode, useCallback, useMemo, useState } from "react";

import { browserTimeZone } from "../../../../behavior/browser-time-zone.ts";
import { useChartGridStacked } from "../../../../behavior/chart-grid-stacked.ts";
import { useAnalyticsPeriod } from "../../../../behavior/use-analytics-period.ts";
import {
  useDashboardRefetchInterval,
  useOnRefreshNow,
} from "../../../../behavior/use-dashboard-auto-refresh.ts";
import { useFrameDiagnostic } from "../../../../behavior/use-frame-diagnostic.ts";
import { useManagedPromptVersionFloor } from "../../../../behavior/use-managed-prompt-version-floor.ts";
import { useSpanDataFloor } from "../../../../behavior/use-span-data-floor.ts";
import { useWidgetQueryRecords } from "../../../../behavior/use-widget-query-records.ts";
import { usePublishWidgetCompleteness } from "../../../../behavior/widget-completeness-sink.ts";
import { projectAwaitsFirstTrace, useAnalyticsHost } from "../../../../model/analytics-host.ts";
import { widgetFreshness } from "../../../../model/dashboard-widget/earlier-answers.ts";
import {
  managedPromptVersionGate,
  readsManagedPromptVersionFromTraceMetrics,
} from "../../../../model/dashboard-widget/managed-prompt-version-floor.ts";
import {
  declaredParamDefaults,
  declaresTimeZone,
} from "../../../../model/dashboard-widget/params-snapshot.ts";
import {
  readsSpanMetrics,
  spanDataFloorNotice,
} from "../../../../model/dashboard-widget/span-data-floor.ts";
import { withheldWords } from "../../../../model/dashboard-widget/widget-access.ts";
import {
  awaitsFirstAnswer,
  memoryRefusalStreaks,
  type WidgetFace,
  widgetFace,
} from "../../../../model/dashboard-widget/widget-completeness.ts";
import {
  type WidgetExport,
  widgetExportStatus,
  widgetShowsNoData,
} from "../../../../model/dashboard-widget/widget-export.ts";
import {
  missingFieldGuidance,
  noTrafficGuidance,
} from "../../../../model/dashboard-widget/widget-guidance.ts";
import {
  type WidgetLimitAudience,
  isWidgetLimitFailure,
  widgetFailedMessage,
  widgetLimitWords,
} from "../../../../model/dashboard-widget/widget-limit-failure.ts";
import {
  REFRESH_PAUSED_STRIP,
  refreshPausedNote,
  widgetRefreshPaused,
} from "../../../../model/dashboard-widget/widget-refresh-pause.ts";
import { WidgetRefreshPausedNotice } from "../../../../ui/elements/widget-refresh-paused-notice.tsx";
import {
  WidgetFailedFace,
  WidgetLoadingFace,
  WidgetNoAccessFace,
  WidgetNoTrafficFace,
  WidgetSetupFace,
} from "../../../../ui/elements/widget-state-face.tsx";
import { useDashboardRefreshedAt } from "../../../../ui/sections/use-dashboard-auto-refresh.ts";
import { useDashboardWidgetChartNavigate } from "../../behavior/use-dashboard-widget-chart-navigate.ts";
import { useDashboardWidgetExecutor } from "../../behavior/use-dashboard-widget-executor.ts";
import { useRefreshHold } from "../../behavior/use-refresh-hold.ts";
import { useReportChange } from "../../behavior/use-report-change.ts";
import { useSlowLoading } from "../../behavior/use-slow-loading.ts";
import { type ParsedDefinition, placedWidgetTelemetry } from "../../model/widget-run-telemetry.ts";
import { FrameDiagnosticBadge } from "./frame-diagnostic-badge.tsx";
import { SandboxedChartFrame } from "./sandboxed-chart-frame.tsx";

export interface DashboardWidgetFrameProps {
  readonly id: string;
  /** The row's `CustomGraph.graph` column — a `DashboardWidgetDefinition`. */
  readonly graph: unknown;
  readonly projectId: string;
  /** Host context for `LW.navigate` — never read off the frame's own params. */
  readonly projectSlug: string;
  readonly maxHeight: number;
  /** The dashboard this widget is placed on, where the caller has one. */
  readonly dashboardId?: string;
  /** The widget's own name, for LW.dashboardContext.widgetName. */
  readonly widgetName?: string;
  /**
   * What the widget's runs say they are for, on their log line. Absent, a placed widget sends
   * its board and its id; a frame on no board, such as the editor's preview, sends nothing.
   */
  readonly telemetry?: LangWatchQLRunTelemetryRequest;
}

/** A widget over the page's period selector, as the analytics dashboard draws it. */
export function DashboardWidgetFrame(props: DashboardWidgetFrameProps) {
  const { period } = useAnalyticsPeriod();

  // Epoch milliseconds, not the `Instant` objects `useAnalyticsPeriod` hands
  // back: two `Instant`s for the same instant are never `Object.is`-equal, so a
  // dependency built on them would re-run the query on every render — the
  // same reasoning `LangWatchQLDashboardWidget` applies to its own run hook.
  const timeWindow = useMemo(
    () => ({
      start: period.startDate.epochMilliseconds,
      end: period.endDate.epochMilliseconds,
    }),
    [period.startDate, period.endDate],
  );

  // No product caller today; a window that rolls on refresh would restart the widget each time.
  return (
    <DashboardWidgetFrameOverWindow
      {...props}
      timeWindow={timeWindow}
      periodKey={`${timeWindow.start}:${timeWindow.end}`}
    />
  );
}

/** What a widget over a window its caller owns takes, such as a Dashboards board's period. */
type DashboardWidgetFrameOverWindowProps = DashboardWidgetFrameProps & {
  readonly timeWindow: { start: number; end: number };
  readonly granularitySeconds?: LangWatchQLAcceptedGranularityStep;
  /** The reader's chosen period and step; a new key starts the widget over, a refresh keeps it. */
  readonly periodKey: string;
  /** Drafts the step that sends a field no trace carries; absent, the setup view has no button. */
  readonly onAskLangyToSetUp?: (missing: { field: string; label: string }) => void;
  /** Drafts Langy about a bar, point or legend entry clicked; absent, none is clickable. */
  readonly onAskLangyAbout?: (subject: ChartAskSubject) => void;
  /** Told whether the widget's code reports the problem it watches for (`LW.signal`). */
  readonly onSignal?: (signal: ChartSignal) => void;
  /** Who reads the card; with it, a memory or time limit failure gets its own words and actions. */
  readonly limitAudience?: WidgetLimitAudience;
  /** Told which face the frame draws, so the card offers only what that face allows. */
  readonly onFaceChange?: (face: WidgetFace["kind"]) => void;
  /** Told whether the card's final failure is a resource limit, so a board can say so once. */
  readonly onLimitFailureChange?: (limited: boolean) => void;
  /** Told the messages of what the server limited in the run, joined; "" when it limited none. */
  readonly onLimitsChange?: (limits: string) => void;
  /**
   * Told where span history starts when the period begins earlier (ADR-006); "" otherwise. With
   * it, the caller shows the note, as a card does in its footer; without it, the frame does.
   */
  readonly onSpanFloorNoticeChange?: (notice: string) => void;
  /** Handed what "Export CSV" would write now: the rows the widget's queries last returned. */
  readonly onExportChange?: (widgetExport: WidgetExport) => void;
  /** Told whether the card shows none of the widget's data, so a board can offer to set it up. */
  readonly onEmptyChange?: (empty: boolean) => void;
};

/**
 * A widget over a window its caller owns. A new project, SQL statement, sources list, code, or
 * chosen period and step starts it over, so no answer to another question stays on the card. A
 * refresh moves only the window's end and keeps the chart if the run fails (dashboards-v2 AC201d).
 */
export function DashboardWidgetFrameOverWindow(props: DashboardWidgetFrameOverWindowProps) {
  const parsed = dashboardWidgetDefinitionSchema.safeParse(props.graph);
  const queries = parsed.success ? JSON.stringify(parsed.data.queries) : "";
  const code = parsed.success ? parsed.data.code : "";
  const key = `${props.projectId}:${props.id}:${queries}:${code}:${props.periodKey}`;
  const body = <WidgetFrameOverWindow key={key} {...props} parsed={parsed} />;
  if (!parsed.success || !readsManagedPromptVersionFromTraceMetrics(parsed.data.queries)) {
    return body;
  }
  return (
    <ManagedPromptVersionGate projectId={props.projectId} timeWindow={props.timeWindow}>
      {body}
    </ManagedPromptVersionGate>
  );
}

/**
 * A widget reading LastUsedPromptVersionId mounts its body, and so runs its queries, only once
 * the replay is done; over a window reaching before its since the body carries a note. Until the
 * floor answers it shows the loading face (ADR-006).
 */
function ManagedPromptVersionGate({
  projectId,
  timeWindow,
  children,
}: {
  readonly projectId: string;
  readonly timeWindow: { start: number; end: number };
  readonly children: ReactNode;
}) {
  const read = useManagedPromptVersionFloor({ projectId });
  const gate = managedPromptVersionGate({ read, timeWindow });
  if (gate.kind === "body" && !gate.note) return <>{children}</>;
  if (gate.kind === "body") {
    return (
      <Box position="relative" height="full">
        {children}
        <Text
          as="output"
          position="absolute"
          bottom={1}
          left={2}
          textStyle="xs"
          color="fg.muted"
          data-testid="widget-prompt-version-note"
        >
          {gate.note}
        </Text>
      </Box>
    );
  }
  if (gate.kind === "loading") return <WidgetLoadingFace slow={false} />;
  return (
    <Box height="full" display="flex" alignItems="center" justifyContent="center" padding={4}>
      <Text
        as="output"
        textStyle="xs"
        color="fg.muted"
        textAlign="center"
        data-testid="widget-prompt-version-notice"
      >
        {gate.notice}
      </Text>
    </Box>
  );
}

/**
 * `granularitySeconds`, when given, is the step the reserved parameters carry.
 * What its queries report decides its face (features/dashboards/WIDGET_STANDARD.md).
 */
function WidgetFrameOverWindow({
  id,
  projectId,
  projectSlug,
  maxHeight,
  dashboardId,
  widgetName,
  telemetry: given,
  timeWindow: givenWindow,
  granularitySeconds: givenStep,
  periodKey,
  onAskLangyToSetUp,
  onAskLangyAbout,
  onSignal,
  limitAudience,
  onFaceChange,
  onLimitFailureChange,
  onLimitsChange,
  onSpanFloorNoticeChange,
  onExportChange,
  onEmptyChange,
  parsed,
}: DashboardWidgetFrameOverWindowProps & { readonly parsed: ParsedDefinition }) {
  const { colorMode } = useColorMode();
  const readerId = useAnalyticsHost().userId();
  const refreshing = useDashboardRefetchInterval() !== false;
  const onNavigate = useDashboardWidgetChartNavigate(projectSlug);
  const liveRefreshedAt = useDashboardRefreshedAt();
  const hold = useRefreshHold({
    live: { timeWindow: givenWindow, granularitySeconds: givenStep, refreshedAt: liveRefreshedAt },
  });
  const { timeWindow, granularitySeconds, refreshedAt } = hold.followed;

  // A row this build never wrote — an old shape, a hand-edited one — fails
  // safeParse and degrades to an empty file with no queries rather than
  // crashing the grid.
  const definition = parsed.success ? parsed.data : { code: "", queries: [] };

  // A new object each render is fine: the executor reads it by its ids, so a re-render with the
  // same ids does not start the queries over.
  const telemetry = given ?? placedWidgetTelemetry({ dashboardId, widgetId: id, parsed });
  const {
    executeQuery: runQuery,
    readEarlier,
    params: hostParams,
    limits,
  } = useDashboardWidgetExecutor(projectId, definition.queries, {
    timeWindow,
    ...(granularitySeconds === void 0 ? {} : { granularitySeconds }),
    ...(telemetry ? { telemetry } : {}),
    keepFor: { readerId, periodKey },
  });
  const { executeQuery, answerEarly, earlier, hasAsked, records, results, reset, forgetRefusals } =
    useWidgetQueryRecords({ executeQuery: runQuery, readEarlier, timeWindow });
  // Read once: whether this card had an answer to draw when its reader came to it.
  const [hasEarlier] = useState(() =>
    definition.queries.some(({ name }) => readEarlier({ queryName: name, params: {} })),
  );
  const paused = widgetRefreshPaused({ streaks: memoryRefusalStreaks(records), refreshing });
  hold.sync({ paused });
  useOnRefreshNow({ onRefreshNow: forgetRefusals });
  const face = useMemo(() => widgetFace(records), [records]);
  usePublishWidgetCompleteness(face.kind === "chart" ? face.completeness : null);
  useReportChange({ value: face.kind, onChange: onFaceChange });
  const limitFailed = face.kind === "failed" && isWidgetLimitFailure(face.error.code);
  // The card swaps this frame out once a limit-failed widget's sources are emptied; the board
  // would keep counting it unless the frame says so.
  useReportChange({ value: limitFailed, onChange: onLimitFailureChange, atUnmount: false });
  const limitsLine = limits.join(" · ");
  useReportChange({ value: limitsLine, onChange: onLimitsChange });

  // An empty span widget may only lack history, so its empty face keeps the notice.
  const floorShown =
    (face.kind === "chart" || face.kind === "no_traffic") && readsSpanMetrics(definition.queries);

  const hasQueries = definition.queries.length > 0;
  const widgetExport = useMemo(
    () => ({ status: widgetExportStatus({ face: face.kind, hasQueries, results }), results }),
    [face.kind, hasQueries, results],
  );
  useReportChange({ value: widgetExport, onChange: onExportChange });
  const empty = widgetShowsNoData({ face: face.kind, status: widgetExport.status });
  // As with a limit failure: a card that swaps this frame out is no longer counted as empty.
  useReportChange({ value: empty, onChange: onEmptyChange, atUnmount: false });

  // The frame's own word: its code mounted with no query open, such as a query behind a tab.
  const [frameIdle, setFrameIdle] = useState(false);

  // Retry starts the frame over, so every query of the widget runs again.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    reset();
    setFrameIdle(false);
    setAttempt((n) => n + 1);
  }, [reset]);

  // Known host-side at this boundary; timezone reads the browser's own zone
  // the same way a widget's clock would. dashboardId/widgetName are optional
  // on the wire — omitted where a caller (e.g. the playground) has none.
  // refreshedAt is the dashboard's scheduled-refresh clock: a new value is a
  // context change the frame's useChartQuery re-runs on.
  const canAskLangy = onAskLangyAbout !== undefined;
  const isTimezoneBound = useMemo(() => declaresTimeZone(definition.queries), [definition.queries]);
  const stacked = useChartGridStacked();
  const dashboardContext: ChartFrameDashboardContext = useMemo(
    () => ({
      timeWindow: hostParams.timeWindow,
      granularitySeconds: hostParams.granularitySeconds,
      timezone: browserTimeZone(),
      isTimezoneBound,
      theme: colorMode === "dark" ? "dark" : "light",
      widgetId: id,
      projectId,
      dashboardId,
      widgetName,
      ...(refreshedAt === undefined ? {} : { refreshedAt }),
      canAskLangy,
    }),
    [
      hostParams,
      colorMode,
      id,
      projectId,
      dashboardId,
      widgetName,
      refreshedAt,
      canAskLangy,
      isTimezoneBound,
    ],
  );

  // LW.params has no other source of a value yet (no dashboard-side
  // override UI).
  const paramsSnapshot = useMemo(
    () => declaredParamDefaults(definition.queries),
    [definition.queries],
  );

  // A compile or render error the widget reports is the code's own doing —
  // shown on the card, never restarted.
  const { diagnostic, fatal, onLog } = useFrameDiagnostic({
    resetKey: `${definition.code}:${attempt}`,
    crashContext: { widgetId: id, ...(dashboardId === undefined ? {} : { dashboardId }) },
  });
  // Until a query answers the frame has nothing to draw; code that crashed never will.
  const awaitsFrame = hasQueries && !fatal && !frameIdle && awaitsFirstAnswer(records);
  const { isRestoring, loading } = firstAnswerWait({ awaitsFrame, hasEarlier, hasAsked });
  const slow = useSlowLoading({ isLoading: loading });

  if (!parsed.success) {
    return (
      <Text textStyle="bodySm" color="fg.muted" padding={4}>
        This widget&apos;s definition could not be read.
      </Text>
    );
  }

  const cover = faceInPlaceOfChart({
    face,
    paused,
    onRetry: retry,
    onAskLangyToSetUp,
    limitAudience,
    onSetUp: (target) => onNavigate({ target, params: {} }),
  });

  // The frame stays mounted under a face, so a refresh of the same period can bring the chart
  // back. Retry remounts it through its key instead.
  return (
    <CachedView {...widgetFreshness({ earlier, face: face.kind, isRestoring })}>
      <Box position="relative" height="full" display="flex" flexDirection="column">
        <Box
          flex={1}
          minHeight={0}
          visibility={cover ? "hidden" : "visible"}
          aria-hidden={cover ? true : undefined}
        >
          <SandboxedChartFrame
            key={`${id}:${attempt}`}
            code={definition.code}
            executeQuery={executeQuery}
            answerEarly={answerEarly}
            dashboardContext={dashboardContext}
            params={paramsSnapshot}
            onLog={onLog}
            onNavigate={onNavigate}
            onAskLangy={onAskLangyAbout}
            onSignal={onSignal}
            maxHeight={maxHeight}
            cover={loading && !cover ? <WidgetLoadingFace slow={slow} /> : undefined}
            onIdleChange={setFrameIdle}
            stacked={stacked}
          />
        </Box>
        {cover && (
          <Box position="absolute" inset={0} containerType="size" data-testid="widget-state-face">
            {cover}
          </Box>
        )}
        {paused && face.kind !== "failed" && (
          <WidgetRefreshPausedNotice message={REFRESH_PAUSED_STRIP} onRetryNow={retry} />
        )}
        {floorShown && (
          <SpanDataFloorNotice
            projectId={projectId}
            queries={definition.queries}
            periodStart={timeWindow.start}
            onChange={onSpanFloorNoticeChange}
          />
        )}
        <FrameDiagnosticBadge diagnostic={diagnostic} />
      </Box>
    </CachedView>
  );
}

/**
 * The frame loads and builds the widget's code before it asks. A card with an answer kept waits
 * that out with no skeleton; one whose code takes no earlier answer gets it once it has asked.
 */
function firstAnswerWait({
  awaitsFrame,
  hasEarlier,
  hasAsked,
}: {
  awaitsFrame: boolean;
  hasEarlier: boolean;
  hasAsked: boolean;
}): { isRestoring: boolean; loading: boolean } {
  const isRestoring = awaitsFrame && hasEarlier && !hasAsked;
  return { isRestoring, loading: awaitsFrame && !isRestoring };
}

/**
 * Where span history starts, on a span widget whose period begins earlier (analytics ADR-006).
 * Mounted only for a span widget, so no other frame asks for the floor. Handed to `onChange`
 * when given, "" once unmounted; else drawn under the plot.
 */
function SpanDataFloorNotice({
  projectId,
  queries,
  periodStart,
  onChange,
}: {
  readonly projectId: string;
  readonly queries: readonly { readonly sql: string }[];
  readonly periodStart: number;
  readonly onChange?: (notice: string) => void;
}) {
  const floor = useSpanDataFloor({ projectId });
  const notice = spanDataFloorNotice({ queries, periodStart, floor }) ?? "";
  useReportChange({ value: notice, onChange, atUnmount: "" });
  if (onChange || notice === "") return null;
  return (
    <Text
      as="output"
      position="relative"
      flexShrink={0}
      paddingX={2}
      textStyle="xs"
      color="fg.muted"
      data-testid="widget-span-floor-notice"
    >
      {notice}
    </Text>
  );
}

/** The face drawn over the frame, or null when the widget's own code draws the card. */
function faceInPlaceOfChart({
  face,
  paused,
  onRetry,
  onAskLangyToSetUp,
  limitAudience,
  onSetUp,
}: {
  face: WidgetFace;
  /** Auto-refresh stopped for this widget; a failure says so under its own words. */
  paused: boolean;
  onRetry: () => void;
  onAskLangyToSetUp?: (missing: { field: string; label: string }) => void;
  limitAudience?: WidgetLimitAudience;
  onSetUp: (target: NavigableTarget) => void;
}) {
  switch (face.kind) {
    case "no_access":
      return <NoAccessFace missingGates={face.missingGates} />;
    case "failed": {
      const pausedNote = paused ? refreshPausedNote({ failureCode: face.error.code }) : undefined;
      const limit = widgetLimitWords({
        code: face.error.code,
        audience: limitAudience,
        hint: face.error.hint,
      });
      if (!limit) {
        return (
          <WidgetFailedFace
            message={widgetFailedMessage({ error: face.error, audience: limitAudience })}
            pausedNote={pausedNote}
            onRetry={onRetry}
          />
        );
      }
      const editable = limitAudience?.kind === "editable" ? limitAudience : undefined;
      return (
        <WidgetFailedFace
          message={limit.message}
          note={limit.note}
          shortMessage={limit.shortMessage}
          shortNote={limit.shortNote}
          editsDisabled={editable?.editsDisabled}
          pausedNote={pausedNote}
          onRetry={onRetry}
          onEditWithLangy={editable?.onEditWithLangy}
          onEditCode={editable?.onEditCode}
        />
      );
    }
    case "no_traffic":
      return <NoTrafficFace unit={face.unit} onSetUp={onSetUp} />;
    case "missing":
      return (
        <WidgetSetupFace
          label={face.missing.label}
          unit={face.unit}
          guidance={missingFieldGuidance({ ...face.missing, unit: face.unit })}
          onAskLangy={onAskLangyToSetUp && (() => onAskLangyToSetUp(face.missing))}
        />
      );
    case "chart":
      return null;
  }
}

/** No traffic, with what sends it; a setup step only where the project awaits its first trace. */
function NoTrafficFace({
  unit,
  onSetUp,
}: {
  unit: string;
  onSetUp: (target: NavigableTarget) => void;
}) {
  const awaitsFirstTrace = projectAwaitsFirstTrace(useAnalyticsHost().project());
  const guidance = noTrafficGuidance({ unit, awaitsFirstTrace });
  const action = guidance?.action;
  return (
    <WidgetNoTrafficFace
      unit={unit}
      guidance={guidance?.line}
      onSetUp={action && { label: action.label, onClick: () => onSetUp(action.target) }}
    />
  );
}

/** The no-access state in the words for the project the reader is in. */
function NoAccessFace({ missingGates }: { missingGates: readonly string[] }) {
  const projectName = useAnalyticsHost().project()?.name;
  return <WidgetNoAccessFace {...withheldWords({ missingGates, projectName })} />;
}
