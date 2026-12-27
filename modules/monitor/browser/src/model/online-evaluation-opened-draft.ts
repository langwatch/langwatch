/**
 * What the editor's draft opens as: the saved online evaluation, a template or the defaults of a
 * new one. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-draft.feature
 */
import {
  openedDraftOf,
  openedWhatOf,
  UNCHANGED,
  viewerTimeZone,
  type EditorDraft,
  type QueryDraft,
} from "@langwatch/monitor-contract/draft";

import type { EditOrigin } from "./online-evaluation-edit.ts";
import { keptConditionsOf } from "./online-evaluation-preconditions.ts";
import type { TemplateStart } from "./online-evaluation-templates.ts";

/** The label an edit opens on: none once the evaluator that had it is gone. */
export function savedLabelOf(origin: EditOrigin | undefined): string | undefined {
  return origin?.evaluatorId === undefined
    ? undefined
    : (origin.monitor.evaluatorLabel ?? undefined);
}

/** The saved query's fields as a draft opens on them. */
function savedQueryOf({ monitor }: EditOrigin) {
  const { query, level, endRule, schedule } = monitor;
  return { query: query ?? undefined, level, endRule, schedule, isSaved: true };
}

/** The editor's draft as it opens. */
export function openedEvaluationOf({
  projectId,
  origin,
  start,
}: {
  projectId: string;
  origin: EditOrigin | undefined;
  /** The template a new evaluation starts from. */
  start: TemplateStart | undefined;
}): EditorDraft {
  const opened = origin ? savedQueryOf(origin) : { query: start?.statement, level: start?.level };
  return openedDraftOf({
    query: { projectId, timezone: viewerTimeZone(), ...opened },
    form: {
      name: origin?.monitor.name ?? start?.name,
      judge: origin?.judge ?? start?.judge,
      // Neither edited in place nor reused from a saved one, so a save writes a new evaluator.
      followsDefaults: origin === undefined && start?.reuse === undefined,
      sample: origin?.monitor.sample,
      dailyCapUsd: origin ? (origin.monitor.dailyCapUsd ?? null) : undefined,
      label: savedLabelOf(origin),
      conditions: keptConditionsOf(origin),
    },
  });
}

/** A query under Test it as it opens: the online evaluation's own, or the member's. */
export function openedQueryOf({
  projectId,
  origin,
  own,
}: {
  projectId: string;
  /** The online evaluation whose query it is; absent for the member's own. */
  origin: EditOrigin | undefined;
  /** What the member's own starts from. */
  own: Readonly<{ query: string | undefined; level: string | undefined }>;
}): QueryDraft {
  const opened = origin ? savedQueryOf(origin) : own;
  const what = openedWhatOf({ projectId, timezone: viewerTimeZone(), ...opened });
  return { ...UNCHANGED, what };
}
