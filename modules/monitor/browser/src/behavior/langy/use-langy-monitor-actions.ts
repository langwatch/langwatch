/**
 * What the open online evaluation editor answers to Langy: read the draft, write into it, list the
 * matches, and quote and start a test. There is no save: the member presses it. ADR-290.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import { useRegisterLangyActions } from "@langwatch/langy-client";
import {
  judgeRunOf,
  MONITOR_ACTIONS,
  MONITOR_TEST_QUOTE_KIND,
  MONITOR_TEST_START_KIND,
  MONITOR_TEST_STEPS,
  type MonitorEditorState,
  type MonitorPreviewResult,
  type MonitorTestQuote,
  type MonitorTestResult,
  type MonitorUpdate,
  type MonitorUpdateResult,
} from "@langwatch/monitor-contract/draft";
import { nowEpochMs } from "@langwatch/time";
import { useEffect, useRef, useState } from "react";

import { useMonitorHost } from "../../model/monitor-host.ts";
import { listedForLangy } from "../../model/online-evaluation-langy-state.ts";
import { testQuoteOf, unlistedReasonOf } from "../../model/online-evaluation-langy-test.ts";
import { monitorApi } from "../monitor-api.ts";
import {
  afterWritingOf,
  deadlineOf,
  isTestRunning,
  type OpenEditor,
  type ReadEditor,
  revisionOf,
  settledEditor,
  startDeadlineOf,
  stateOf,
} from "./open-editor.ts";
import { writeLangyUpdate } from "./write-monitor-update.ts";

type Handlers = Parameters<typeof useRegisterLangyActions>[0];

const isListed = ({ test }: OpenEditor) => test.listed.status !== "loading";

async function getState(read: ReadEditor): Promise<MonitorEditorState> {
  const isReady = (editor: OpenEditor) => !isTestRunning(editor);
  return stateOf(await settledEditor({ read, until: deadlineOf(), isReady }));
}

async function update({
  read,
  sent,
  arrivedAt,
}: {
  read: ReadEditor;
  sent: MonitorUpdate;
  /** When Langy's call reached the page, which its time to write is counted from. */
  arrivedAt: number | undefined;
}): Promise<MonitorUpdateResult> {
  const settleBy = deadlineOf();
  const outcome = await writeLangyUpdate({ read, update: sent, arrivedAt });
  const until = afterWritingOf(settleBy);
  const revision = outcome.kind === "written" ? outcome.revision : undefined;
  const state = stateOf(await settledEditor({ read, until, revision }));
  if (outcome.kind === "written") return { status: "written", state };
  if (outcome.kind === "refused") {
    return { status: "refused", issues: [...outcome.issues], state };
  }
  return { status: "draft_changed", changed: [...outcome.changed], state };
}

async function preview(read: ReadEditor): Promise<MonitorPreviewResult> {
  const editor = await settledEditor({ read, until: deadlineOf(), isReady: isListed });
  const { listed, hasMore } = editor.test;
  const revision = revisionOf(editor);
  const reason = unlistedReasonOf(listed);
  if (listed.status === "ready") {
    const traces = listedForLangy(listed.traces);
    const isCut = traces.length < listed.traces.length;
    return { status: "listed", revision, hasMore: hasMore || isCut, traces };
  }
  const issues = stateOf(editor).issues.filter(({ field }) => field === "query");
  const said = issues.length > 0 ? issues : [{ field: "query", message: reason ?? "" }];
  return { status: "blocked", revision, issues: said };
}

function quoteOf(editor: OpenEditor): MonitorTestQuote {
  const { noun, estimate, blockedReason, runsWith, listed } = editor.test;
  return testQuoteOf({
    revision: revisionOf(editor),
    name: editor.held.draft.form.name,
    issues: stateOf(editor).issues,
    isRunning: isTestRunning(editor),
    isCounting: editor.matched === "counting",
    isOverWholeRange: judgeRunOf(editor.form.judge).engine === "topics",
    listed,
    noun,
    estimate,
    blockedReason,
    runsWith,
  });
}

const START_TOO_LATE = {
  field: "test",
  message: "Reading the traces took too long, so no test was started. Ask for it again.",
};

async function startTest({
  read,
  quoteKey,
  arrivedAt,
}: {
  read: ReadEditor;
  quoteKey: string;
  arrivedAt: number | undefined;
}): Promise<MonitorTestResult> {
  const until = startDeadlineOf({ arrivedAt });
  const editor = await settledEditor({ read, until, isReady: isListed });
  if (nowEpochMs() >= until) return { status: "refused", issues: [START_TOO_LATE] };
  const quote = quoteOf(editor);
  const { listed, onRun } = editor.test;
  if (quote.status !== "ready" || quote.key !== quoteKey || listed.status !== "ready") {
    return { status: "draft_changed", revision: revisionOf(editor) };
  }
  const before = read();
  onRun();
  // Langy may read the test at once, so it is told it started once the page shows it.
  const isReady = (now: OpenEditor) => now !== before;
  await settledEditor({ read, until: afterWritingOf(until), isReady });
  return { status: "started", traces: listed.traces.length };
}

/** Langy's actions over the open editor; each says that Langy is at work before it starts. */
function handlersOver({ read, onCall }: { read: ReadEditor; onCall: () => void }): Handlers {
  const payloadOf = (kind: keyof typeof MONITOR_ACTIONS) => MONITOR_ACTIONS[kind].payloadSchema;
  return {
    "monitor.getState": {
      payloadSchema: payloadOf("monitor.getState"),
      run: () => {
        onCall();
        return getState(read);
      },
    },
    "monitor.update": {
      payloadSchema: payloadOf("monitor.update"),
      run: (sent: MonitorUpdate, call) => {
        onCall();
        return update({ read, sent, arrivedAt: call?.arrivedAt });
      },
    },
    "monitor.preview": {
      payloadSchema: payloadOf("monitor.preview"),
      run: () => {
        onCall();
        return preview(read);
      },
    },
    [MONITOR_TEST_QUOTE_KIND]: {
      payloadSchema: MONITOR_TEST_STEPS[MONITOR_TEST_QUOTE_KIND].payloadSchema,
      run: async (_: unknown, call) => {
        const until = startDeadlineOf({ arrivedAt: call?.arrivedAt });
        return quoteOf(await settledEditor({ read, until, isReady: isListed }));
      },
    },
    [MONITOR_TEST_START_KIND]: {
      payloadSchema: MONITOR_TEST_STEPS[MONITOR_TEST_START_KIND].payloadSchema,
      run: ({ quoteKey }: Readonly<{ quoteKey: string }>, call) =>
        startTest({ read, quoteKey, arrivedAt: call?.arrivedAt }),
    },
  };
}

const NO_ACTIONS: Handlers = {};

/** Answers Langy while the editor is mounted, where it is released; true once Langy called. */
export function useLangyMonitorActions(editor: Omit<OpenEditor, "utils">): boolean {
  const utils = monitorApi.useUtils();
  const isReleased = useMonitorHost().isEditorEnabled() === true;
  const latest = useRef<OpenEditor>({ ...editor, utils });
  useEffect(() => {
    latest.current = { ...editor, utils };
  });
  const [isDriving, setIsDriving] = useState(false);
  const [handlers] = useState(() =>
    handlersOver({ read: () => latest.current, onCall: () => setIsDriving(true) }),
  );
  useRegisterLangyActions(isReleased ? handlers : NO_ACTIONS);
  return isDriving;
}
