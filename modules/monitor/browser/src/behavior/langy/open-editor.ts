/**
 * The open editor as Langy's actions find it at any moment, and the wait until the server has read
 * the draft that was just written.
 * @see modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature
 */
import type { EditorDraft, MonitorEditorState } from "@langwatch/monitor-contract/draft";
import { revisionTextOf } from "@langwatch/monitor-contract/draft";
import { nowEpochMs } from "@langwatch/time";

import type { EditOrigin } from "../../model/online-evaluation-edit.ts";
import type { MatchedItems } from "../../model/online-evaluation-langy-edit.ts";
import {
  editorStateOf,
  type TestedDraft,
  testOf,
} from "../../model/online-evaluation-langy-state.ts";
import type { ListedMatches } from "../../model/online-evaluation-langy-test.ts";
import type { TestEstimate } from "../../model/online-evaluation-test-range.ts";
import type { monitorApi } from "../monitor-api.ts";
import type { HeldDraft } from "../open-drafts.store.ts";
import { isQueryWrong, type OnlineEvaluationForm } from "../use-online-evaluation-form.ts";
import type { WhatToEvaluate } from "../use-what-to-evaluate.ts";

type ListedTrace = Readonly<{
  traceId: string;
  conversationId?: string | undefined;
  variables: Readonly<Record<string, unknown>>;
}>;

/** Test it as the page shows it, and its Run button. */
export type EditorTest = Readonly<{
  tested: TestedDraft;
  listed: ListedMatches<ListedTrace>;
  hasMore: boolean;
  noun: string;
  estimate: TestEstimate;
  /** Why Run is disabled; undefined when it is not. */
  blockedReason: string | undefined;
  /** The range, the number of examples and the evaluator's version a run reads. */
  runsWith: Readonly<Record<string, unknown>>;
  onRun: () => void;
}>;

export type OpenEditor = Readonly<{
  projectId: string;
  origin: EditOrigin | undefined;
  held: HeldDraft<EditorDraft>;
  what: WhatToEvaluate;
  form: OnlineEvaluationForm;
  /** Whether the member pressed Save and it is asking, waiting or writing. */
  isSaving: boolean;
  matched: MatchedItems | undefined;
  test: EditorTest;
  utils: ReturnType<typeof monitorApi.useUtils>;
}>;

/** The editor as it is now, not as it was when an action started. */
export type ReadEditor = () => OpenEditor;

/** How long an action waits for the server to read the draft, within its 14 seconds. */
const SETTLE_MS = 8_000;
/** How long after reaching the page an update may write: past it Langy may be told it failed. */
const WRITE_MS = 11_000;
/** How long after reaching the page a test may start: past it Langy may be told it did not. */
const START_MS = 6_000;
/** What the page is given to draw an update, however long the server took to read it. */
const DRAW_MS = 2_000;
const LOOK_AGAIN_MS = 100;

export function revisionOf({ held }: OpenEditor): string {
  return revisionTextOf({ opening: held.opening, revision: held.draft.revision });
}

export function stateOf(editor: OpenEditor): MonitorEditorState {
  const { held, origin, form, what, matched, test } = editor;
  return editorStateOf({
    revision: revisionOf(editor),
    draft: held.draft,
    origin,
    keepsEvaluator: form.keepsEvaluator,
    variables: form.selection.variables,
    query: what,
    issues: form.issues,
    matched,
    tested: testedOf(test),
  });
}

/** The last test without the verdicts of an earlier one on traces that are listed no more. */
function testedOf({ tested, listed }: EditorTest): TestedDraft {
  if (listed.status !== "ready") return tested;
  const ids = new Set(listed.traces.map(({ traceId }) => traceId));
  const rows = Object.entries(tested.rows).filter(([traceId]) => ids.has(traceId));
  return { run: tested.run, rows: Object.fromEntries(rows) };
}

export function isTestRunning({ test }: OpenEditor): boolean {
  return testOf(testedOf(test)).status === "running";
}

/** Whether the server has read the query as it is and counted its matches. */
function isRead({ what, matched }: OpenEditor): boolean {
  return isQueryWrong(what) || (what.isConfirmed && matched !== "counting");
}

/** Until when an action that starts now may wait. */
export function deadlineOf(): number {
  return nowEpochMs() + SETTLE_MS;
}

/** Whether an update that reached the page then can no longer write. */
export function writeWindowOf({ arrivedAt = nowEpochMs() }: { arrivedAt?: number | undefined }) {
  const end = arrivedAt + WRITE_MS;
  return () => nowEpochMs() >= end;
}

/** Until when a test that reached the page then may start. */
export function startDeadlineOf({ arrivedAt = nowEpochMs() }: { arrivedAt?: number | undefined }) {
  return arrivedAt + START_MS;
}

/** The deadline of an action once it wrote, with time left to draw what it wrote. */
export function afterWritingOf(until: number): number {
  return Math.max(until, nowEpochMs() + DRAW_MS);
}

/** The editor once it has settled, or as it is when time is up. */
export async function settledEditor({
  read,
  until,
  revision = 0,
  isReady = () => true,
}: {
  read: ReadEditor;
  until: number;
  /** The edit the page must have drawn first. */
  revision?: number;
  /** What else the action waits for. */
  isReady?: (editor: OpenEditor) => boolean;
}): Promise<OpenEditor> {
  for (;;) {
    const editor = read();
    const isDrawn = editor.held.draft.revision >= revision;
    if (isDrawn && isRead(editor) && isReady(editor)) return editor;
    if (nowEpochMs() >= until) return editor;
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
  }
}
