/**
 * The sandboxed chart frame plus its bridge lifecycle. `sandbox=
 * "allow-scripts"` and NEVER `allow-same-origin`: the frame runs author
 * code with an opaque origin, no cookies, no parent DOM, only a MessagePort.
 */

import type {
  ChartAskSubject,
  ChartSignal,
  ChartFrameDashboardContext,
  ChartFrameParamsSnapshot,
} from "@langwatch/analytics-contract/chart-frame-protocol";
import {
  CHART_FRAME_MAX_HEIGHT_PX,
  CHART_FRAME_MIN_HEIGHT_PX,
} from "@langwatch/analytics-contract/chart-frame-protocol";
import { Card } from "@langwatch/design-system/card";
import { getRawColorValue } from "@langwatch/design-system/color-mode";
import { Box, Button, Text, VStack } from "@langwatch/design-system/primitives";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import {
  type ChartFrameAnswerEarly,
  type ChartFrameExecuteQuery,
  type ChartFrameLogEntry,
  type FrameBridge,
  FrameBridgeSession,
} from "../../../../behavior/frame-bridge.ts";
import {
  FRAME_RESTART_MAX_ATTEMPTS,
  useFrameAutoRestart,
} from "../../../../behavior/use-frame-auto-restart.ts";

function withThemeColors(context: ChartFrameDashboardContext): ChartFrameDashboardContext {
  const names = [
    "fg",
    "fg.subtle",
    "border.muted",
    "bg.card",
    "border.card",
    "fg.error",
    "fg.success",
    "bg.error",
    "border.error",
    "blue.subtle",
    "blue.solid",
    ...Array.from({ length: 8 }, (_, index) => `chart.${index + 1}`),
  ];
  return {
    ...context,
    colors: Object.fromEntries(names.map((name) => [name, getRawColorValue(name)])),
  };
}

export interface SandboxedChartFrameProps {
  /** The widget's React/TSX source. The frame re-mounts whenever this changes. */
  code: string;
  executeQuery: ChartFrameExecuteQuery;
  /** Hands the frame the rows kept from an earlier visit while `executeQuery` runs. */
  answerEarly?: ChartFrameAnswerEarly;
  /**
   * Host-supplied dashboard context (time window, granularity, theme, ids);
   * changes are pushed as `lw:dashboard-context-change`, except a theme change,
   * which remounts the frame because widgets read `LW.theme` once.
   */
  dashboardContext: ChartFrameDashboardContext;
  /** Author-declared parameter defaults, delivered once on `lw:init`. */
  params?: ChartFrameParamsSnapshot;
  onLog: (entry: ChartFrameLogEntry) => void;
  /**
   * `LW.navigate(target, params)` from the frame. A widget host with no
   * router to navigate with (or that hasn't wired one up yet) can simply
   * omit this — frameBridge no-ops safely when it's absent.
   */
  onNavigate?: (args: { target: string; params: Readonly<Record<string, unknown>> }) => void;
  /** `LW.askLangy(subject)` from the frame; omitted, the frame's asks are dropped. */
  onAskLangy?: (subject: ChartAskSubject) => void;
  /** `LW.signal(state)` from the frame: whether the widget shows its problem now. */
  onSignal?: (signal: ChartSignal) => void;
  /**
   * Upper bound on the frame's rendered height, in px. Defaults to the
   * protocol ceiling. A widget passes its card's row-span height so a taller
   * card gives the chart more room without lifting the bridge's own clamp.
   */
  maxHeight?: number;
  /** Drawn over the running frame, such as a loading skeleton; never over its restart notice. */
  cover?: ReactNode;
  /** Whether the frame waits on nothing (see `CreateFrameBridgeOptions`); a new frame is not. */
  onIdleChange?: (idle: boolean) => void;
  /** Whether the grid around the card is stacked; sent apart from `dashboardContext`. */
  stacked?: boolean;
}

// One component wiring the iframe, bridge lifecycle, and render states together.
// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one wiring component.
export function SandboxedChartFrame({
  code,
  executeQuery,
  answerEarly,
  dashboardContext,
  params,
  onLog,
  onNavigate,
  onAskLangy,
  onSignal,
  maxHeight = CHART_FRAME_MAX_HEIGHT_PX,
  cover,
  onIdleChange,
  stacked = false,
}: SandboxedChartFrameProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [generation, setGeneration] = useState(0);
  const remount = useCallback(() => setGeneration((n) => n + 1), []);
  // A torn-down frame comes back on its own, with backoff; see the hook.
  const restart = useFrameAutoRestart({ onRestart: remount });
  const { noteTornDown, noteFrameMounted } = restart;
  // Fills the box the card gives it by default (a taller/wider card grows
  // the chart with it); a widget can still call LW.setHeight to size to its
  // own content instead, which is what onHeightChange below feeds.
  const [height, setHeight] = useState(maxHeight);
  const [heightFor, setHeightFor] = useState(maxHeight);
  if (heightFor !== maxHeight) {
    setHeightFor(maxHeight);
    setHeight(maxHeight);
  }

  // The document at CHART_FRAME_PATH is identical for every widget and every
  // code change — the widget's source travels on lw:init — so a change to
  // `code` cannot reload the iframe on its own. Bumping a generation counter
  // during render (no extra commit) re-keys the frame for a fresh load.
  const [codeGeneration, setCodeGeneration] = useState(0);
  const [renderedCode, setRenderedCode] = useState(code);
  if (code !== renderedCode) {
    setRenderedCode(code);
    setCodeGeneration((n) => n + 1);
  }

  // Callbacks live in refs so the bridge effect does not restart per render.
  const executeQueryRef = useRef(executeQuery);
  executeQueryRef.current = executeQuery;
  const answerEarlyRef = useRef(answerEarly);
  answerEarlyRef.current = answerEarly;
  const codeRef = useRef(code);
  codeRef.current = code;
  const onLogRef = useRef(onLog);
  onLogRef.current = onLog;
  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;
  const onAskLangyRef = useRef(onAskLangy);
  onAskLangyRef.current = onAskLangy;
  const onSignalRef = useRef(onSignal);
  onSignalRef.current = onSignal;
  const onIdleChangeRef = useRef(onIdleChange);
  onIdleChangeRef.current = onIdleChange;
  const dashboardContextRef = useRef(dashboardContext);
  dashboardContextRef.current = dashboardContext;
  const { theme } = dashboardContext;
  const stackedRef = useRef(stacked);
  stackedRef.current = stacked;
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const bridgeRef = useRef<FrameBridge | null>(null);

  // generation, codeGeneration and theme re-key the frame; the rest of
  // dashboardContext travels as lw:dashboard-context-change, and params has
  // no live update path yet.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    const bridge = FrameBridgeSession.create({
      iframe,
      executeQuery: (args) => executeQueryRef.current(args),
      answerEarly: (args) => answerEarlyRef.current?.(args),
      readDashboardContext: () => withThemeColors(dashboardContextRef.current),
      readStacked: () => stackedRef.current,
      params: paramsRef.current,
      source: codeRef.current,
      onLog: (entry) => onLogRef.current(entry),
      onHeightChange: setHeight,
      onNavigate: (args) => onNavigateRef.current?.(args),
      onAskLangy: (subject) => onAskLangyRef.current?.(subject),
      onSignal: (signal) => onSignalRef.current?.(signal),
      onTeardown: () => {
        onSignalRef.current?.({ problem: false });
        noteTornDown();
      },
      onIdleChange: (idle) => onIdleChangeRef.current?.(idle),
    });
    bridgeRef.current = bridge;
    // A new frame reports its own problem; until it does, the last frame's is gone.
    onSignalRef.current?.({ problem: false });
    onIdleChangeRef.current?.(false);
    noteFrameMounted();
    return () => {
      bridgeRef.current = null;
      bridge.dispose();
      // A frame taken away, say for an empty sources face, leaves no problem on the card.
      onSignalRef.current?.({ problem: false });
    };
  }, [generation, codeGeneration, theme, noteTornDown, noteFrameMounted]);

  // Push dashboard context updates into the live frame without re-mounting it.
  useEffect(() => {
    // The theme's classes land after this commit; read the colours once they have.
    const frame = requestAnimationFrame(() => {
      bridgeRef.current?.postDashboardContextChange(withThemeColors(dashboardContext));
    });
    return () => cancelAnimationFrame(frame);
  }, [dashboardContext]);

  // A frame not loaded yet drops this and reads stackedRef on init instead.
  useEffect(() => {
    bridgeRef.current?.postStackedChange(stacked);
  }, [stacked]);

  if (restart.status !== "running") {
    return (
      <Card variant="frame">
        <VStack align="center" justify="center" minHeight="120px" gap={2}>
          <Text textStyle="bodySm" color="fg.muted">
            {restart.status === "exhausted"
              ? `Restarted ${FRAME_RESTART_MAX_ATTEMPTS} times, still not responding.`
              : "The chart stopped responding. Restarting…"}
          </Text>
          <Button size="sm" onClick={restart.restartNow}>
            Restart
          </Button>
        </VStack>
      </Card>
    );
  }

  return (
    <Box overflow="hidden" position="relative">
      <iframe
        key={`${generation}:${codeGeneration}:${theme}`}
        ref={iframeRef}
        sandbox="allow-scripts"
        title="Custom chart"
        style={{
          width: "100%",
          border: "none",
          display: "block",
          // The frame document declares no color-scheme; an iframe whose scheme
          // differs from it gets an opaque canvas, white behind a dark card.
          colorScheme: "light",
          height: `${Math.max(
            CHART_FRAME_MIN_HEIGHT_PX,
            Math.min(Math.min(CHART_FRAME_MAX_HEIGHT_PX, maxHeight), height),
          )}px`,
        }}
      />
      {cover && (
        <Box position="absolute" inset={0} bg="bg.card">
          {cover}
        </Box>
      )}
    </Box>
  );
}
