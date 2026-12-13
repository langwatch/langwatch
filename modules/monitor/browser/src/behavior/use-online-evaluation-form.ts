/**
 * The editor's form beyond What to evaluate: name, How to judge, sample, daily cap, version and
 * Save. A new evaluation saves its evaluator, then the online evaluation; an edit appends an
 * evaluator version only when How to judge changed, as the query is not versioned with it.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type {
  MonitorWithEvaluator,
  StructuredMonitorPreconditionsSchema,
} from "@langwatch/monitor-contract";
import { useState } from "react";

import {
  DEFAULT_JUDGE,
  isSameJudge,
  judgeIssuesOf,
  judgeWriteOf,
  type JudgeBase,
  type JudgeDraft,
  type JudgeIssue,
  type JudgeWrite,
} from "../model/online-evaluation-judge.ts";
import { monitorApi } from "./monitor-api.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** The largest daily cap a monitor takes, in US dollars (ADR-241). */
const DAILY_CAP_MAX_USD = 100_000;

/** The parts of a saved online evaluation the editor reads and writes back, as sent. */
export type SavedMonitor = Pick<
  MonitorWithEvaluator,
  | "id"
  | "name"
  | "checkType"
  | "query"
  | "level"
  | "executionMode"
  | "evaluatorId"
  | "preconditions"
  | "mappings"
  | "sample"
  | "dailyCapUsd"
  | "evaluatorLabel"
> & {
  evaluator: Readonly<{
    id: string;
    type: string;
    config: unknown;
    engine?: unknown;
    workflowId?: string | null;
  }> | null;
};

/** What an edit starts from: the saved online evaluation and its evaluator read into the form. */
export type EditOrigin = Readonly<{
  monitor: SavedMonitor;
  evaluatorId: string;
  judge: JudgeDraft;
  base: JudgeBase;
  /** The saved conditions, written back as they are; the query decides what is judged. */
  preconditions: StructuredMonitorPreconditionsSchema["_output"];
  /** The evaluator is one the form cannot write back, so a save leaves it alone. */
  isJudgeReadOnly: boolean;
}>;

/** Where Save stands. */
export type SaveState =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "saving" }>
  | Readonly<{ status: "failed" }>;

/** A daily cap as typed: none, a valid amount, or why it cannot be saved. */
export type DailyCapReading =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "amount"; usd: number }>
  | Readonly<{ kind: "invalid"; message: string }>;

export function readDailyCap(text: string): DailyCapReading {
  const trimmed = text.trim().replace(/^\$/, "");
  if (trimmed.length === 0) return { kind: "none" };
  const usd = Number(trimmed);
  if (!Number.isFinite(usd) || usd <= 0 || usd > DAILY_CAP_MAX_USD) {
    return { kind: "invalid", message: "A daily cap is a dollar amount above zero." };
  }
  return { kind: "amount", usd };
}

/** Everything that stops a save, each on the part of the form it is about. */
export type FormIssues = Readonly<{
  name?: string | undefined;
  query?: string | undefined;
  judge: readonly JudgeIssue[];
  dailyCap?: string | undefined;
  sample?: string | undefined;
}>;

export type SaveVersionInput = Readonly<{
  /** Kept on the evaluator version this save appends. */
  message: string;
  /** Moves the label this evaluation uses to the new version. */
  moveLabel: boolean;
}>;

export type OnlineEvaluationForm = Readonly<{
  name: string;
  setName: (name: string) => void;
  judge: JudgeDraft;
  setJudge: (judge: JudgeDraft) => void;
  variables: readonly string[];
  /** The share of matches judged, 0 to 1. */
  sample: number;
  setSample: (sample: number) => void;
  dailyCap: string;
  setDailyCap: (text: string) => void;
  /** The deploy label the evaluation follows; undefined follows the latest version. */
  label: string | undefined;
  setLabel: (label: string | undefined) => void;
  issues: FormIssues;
  /** Whether Save was pressed, so issues show from then on. */
  hasAttempted: boolean;
  /** Whether How to judge differs from the saved evaluator; always true for a new evaluation. */
  isJudgeChanged: boolean;
  save: (version?: SaveVersionInput) => Promise<boolean>;
  saveState: SaveState;
  write: JudgeWrite;
}>;

function issuesOf({
  name,
  what,
  judge,
  isJudgeReadOnly,
  variables,
  dailyCap,
  sample,
}: {
  name: string;
  what: WhatToEvaluate;
  judge: JudgeDraft;
  isJudgeReadOnly: boolean;
  variables: readonly string[];
  dailyCap: string;
  sample: number;
}): FormIssues {
  const cap = readDailyCap(dailyCap);
  return {
    name: name.trim().length === 0 ? "Name this evaluation." : undefined,
    query: what.isConfirmed ? undefined : "Fix the query in What to evaluate before saving.",
    judge: isJudgeReadOnly ? [] : judgeIssuesOf({ judge, variables }),
    dailyCap: cap.kind === "invalid" ? cap.message : undefined,
    sample: sample > 0 && sample <= 1 ? undefined : "Sample between 1% and 100% of matches.",
  };
}

export function hasIssues(issues: FormIssues): boolean {
  return Boolean(
    issues.name || issues.query || issues.dailyCap || issues.sample || issues.judge.length > 0,
  );
}

export function useOnlineEvaluationForm({
  projectId,
  what,
  origin,
  onSaved,
  onFailed,
}: {
  projectId: string;
  what: WhatToEvaluate;
  origin?: EditOrigin | undefined;
  onSaved: (saved: { monitorId: string; isNew: boolean; version: number | null }) => void;
  onFailed: (error: unknown, fallbackTitle: string) => void;
}): OnlineEvaluationForm {
  const monitor = origin?.monitor;
  const [name, setName] = useState(monitor?.name ?? "");
  const [judge, setJudge] = useState<JudgeDraft>(origin?.judge ?? DEFAULT_JUDGE);
  const [sample, setSample] = useState(monitor?.sample ?? 1);
  const [dailyCap, setDailyCap] = useState(monitor?.dailyCapUsd ? String(monitor.dailyCapUsd) : "");
  const [label, setLabel] = useState<string | undefined>(monitor?.evaluatorLabel ?? undefined);
  const [hasAttempted, setHasAttempted] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  // A new evaluation whose evaluator saved and whose online evaluation did not keeps that
  // evaluator, so pressing Save again does not write a second one.
  const [savedEvaluatorId, setSavedEvaluatorId] = useState<string | undefined>(undefined);

  const api = useSaveApi();

  const variables = what.parts.variables.map((variable) => variable.name);
  const evaluatorId = origin?.evaluatorId ?? savedEvaluatorId;
  const write = judgeWriteOf({ judge, variables, base: origin?.base, evaluatorId });
  const savedWrite = origin
    ? judgeWriteOf({
        judge: origin.judge,
        variables: codeInputsOf(origin.base),
        base: origin.base,
        evaluatorId: origin.evaluatorId,
      })
    : undefined;
  const isJudgeReadOnly = origin?.isJudgeReadOnly ?? false;
  const isJudgeChanged = !isJudgeReadOnly && (!savedWrite || !isSameJudge(write, savedWrite));
  const issues = issuesOf({ name, what, judge, isJudgeReadOnly, variables, dailyCap, sample });

  const writer: SaveWriter = {
    projectId,
    write,
    savedWrite,
    isJudgeChanged,
    fields: {
      projectId,
      name: name.trim(),
      settings: {},
      sample,
      executionMode: "ON_MESSAGE",
      level: "trace",
      query: what.statement.trim(),
      dailyCapUsd: dailyCapUsdOf(dailyCap),
      evaluatorLabel: label ?? null,
    },
    label,
    api,
    onSaved,
    onFailed,
  };

  const save = async (version?: SaveVersionInput): Promise<boolean> => {
    setHasAttempted(true);
    if (hasIssues(issues) || saveState.status === "saving") return false;
    setSaveState({ status: "saving" });
    const ok = origin
      ? await saveEdit({ writer, saved: origin, version })
      : await saveNew({
          writer,
          savedEvaluatorId,
          onEvaluatorSaved: setSavedEvaluatorId,
        });
    setSaveState(ok ? { status: "idle" } : { status: "failed" });
    return ok;
  };

  return {
    name,
    setName,
    judge,
    setJudge,
    variables,
    sample,
    setSample,
    dailyCap,
    setDailyCap,
    label,
    setLabel,
    issues,
    hasAttempted,
    isJudgeChanged,
    save,
    saveState,
    write,
  };
}

/** The procedures a save calls, read once per render like any hook. */
function useSaveApi() {
  return {
    utils: monitorApi.useUtils(),
    createEvaluator: monitorApi.evaluators.create.useMutation(),
    updateEvaluator: monitorApi.evaluators.update.useMutation(),
    assignLabel: monitorApi.evaluators.assignLabel.useMutation(),
    createMonitor: monitorApi.monitors.create.useMutation(),
    updateMonitor: monitorApi.monitors.update.useMutation(),
  };
}

/** What a save needs from the form and the API, so it runs outside the hook. */
type SaveWriter = Readonly<{
  projectId: string;
  write: JudgeWrite;
  savedWrite: JudgeWrite | undefined;
  isJudgeChanged: boolean;
  /** The online evaluation's fields, the same for a new one and an edit. */
  fields: Readonly<{
    projectId: string;
    name: string;
    settings: Record<string, never>;
    sample: number;
    executionMode: "ON_MESSAGE";
    level: "trace";
    query: string;
    dailyCapUsd: number | null;
    evaluatorLabel: string | null;
  }>;
  label: string | undefined;
  api: ReturnType<typeof useSaveApi>;
  onSaved: (saved: { monitorId: string; isNew: boolean; version: number | null }) => void;
  onFailed: (error: unknown, fallbackTitle: string) => void;
}>;

function dailyCapUsdOf(text: string): number | null {
  const cap = readDailyCap(text);
  return cap.kind === "amount" ? cap.usd : null;
}

function checkTypeOf({ write, evaluatorId }: { write: JudgeWrite; evaluatorId: string }): string {
  return write.type === "code" ? `code/${evaluatorId}` : write.evaluatorType;
}

/** Writes the evaluator of a new evaluation once; a retry passes the id it got. */
async function createEvaluatorOnce({
  writer,
  savedEvaluatorId,
}: {
  writer: SaveWriter;
  savedEvaluatorId: string | undefined;
}): Promise<string | undefined> {
  if (savedEvaluatorId) return savedEvaluatorId;
  const { write } = writer;
  try {
    const created = await writer.api.createEvaluator.mutateAsync({
      projectId: writer.projectId,
      name: writer.fields.name,
      type: write.type,
      config: write.config,
      ...(write.failOn && !isDefaultFailOn(write) ? { failOn: write.failOn } : {}),
      ...(write.decisionAsks ? { decisionAsks: write.decisionAsks } : {}),
    });
    return created.id;
  } catch (error) {
    writer.onFailed(error, "Couldn't save the evaluator");
    return undefined;
  }
}

async function saveNew({
  writer,
  savedEvaluatorId,
  onEvaluatorSaved,
}: {
  writer: SaveWriter;
  savedEvaluatorId: string | undefined;
  onEvaluatorSaved: (id: string) => void;
}): Promise<boolean> {
  const id = await createEvaluatorOnce({ writer, savedEvaluatorId });
  if (!id) return false;
  onEvaluatorSaved(id);
  try {
    const created = await writer.api.createMonitor.mutateAsync({
      ...writer.fields,
      checkType: checkTypeOf({ write: writer.write, evaluatorId: id }),
      preconditions: [],
      evaluatorId: id,
    });
    void writer.api.utils.monitors.getAllForProject.invalidate({
      projectId: writer.projectId,
    });
    writer.onSaved({ monitorId: created.id, isNew: true, version: null });
    return true;
  } catch (error) {
    writer.onFailed(error, "Couldn't save the online evaluation");
    return false;
  }
}

/** Appends the evaluator version an edit of How to judge makes; null when nothing was written. */
async function appendVersion({
  writer,
  saved,
  version,
}: {
  writer: SaveWriter;
  saved: EditOrigin;
  version: SaveVersionInput | undefined;
}): Promise<{ ok: boolean; version: number | null }> {
  const { write, savedWrite } = writer;
  if (!writer.isJudgeChanged || !savedWrite) return { ok: true, version: null };
  const message = version?.message.trim();
  let newVersion: number | null;
  try {
    const updated = await writer.api.updateEvaluator.mutateAsync({
      id: saved.evaluatorId,
      projectId: writer.projectId,
      name: writer.fields.name,
      type: write.type,
      config: write.config,
      ...(message ? { commitMessage: message } : {}),
      ...(sameJson(write.failOn, savedWrite.failOn) ? {} : { failOn: write.failOn }),
      ...(sameJson(write.decisionAsks, savedWrite.decisionAsks)
        ? {}
        : { decisionAsks: write.decisionAsks }),
    });
    newVersion =
      updated.version ?? (await latestVersionOf({ writer, evaluatorId: saved.evaluatorId }));
  } catch (error) {
    writer.onFailed(error, "Couldn't save the evaluator");
    return { ok: false, version: null };
  }
  if (version?.moveLabel && writer.label && newVersion !== null) {
    await moveLabel({
      writer,
      label: writer.label,
      evaluatorId: saved.evaluatorId,
      version: newVersion,
    });
  }
  void writer.api.utils.evaluators.listVersions.invalidate({
    projectId: writer.projectId,
    evaluatorId: saved.evaluatorId,
  });
  return { ok: true, version: newVersion };
}

/** The newest version on record; the update's answer does not say which version it wrote. */
async function latestVersionOf({
  writer,
  evaluatorId,
}: {
  writer: SaveWriter;
  evaluatorId: string;
}): Promise<number | null> {
  const listed = await writer.api.utils.evaluators.listVersions.fetch(
    { projectId: writer.projectId, evaluatorId },
    { staleTime: 0 },
  );
  return listed.versions.reduce<number | null>(
    (max, row) => (max === null || row.version > max ? row.version : max),
    null,
  );
}

async function moveLabel({
  writer,
  label,
  evaluatorId,
  version,
}: {
  writer: SaveWriter;
  label: string;
  evaluatorId: string;
  version: number;
}) {
  try {
    await writer.api.assignLabel.mutateAsync({
      projectId: writer.projectId,
      evaluatorId,
      label,
      version,
    });
  } catch (error) {
    writer.onFailed(error, `Couldn't move ${label} to v${version}`);
  }
}

async function saveEdit({
  writer,
  saved,
  version,
}: {
  writer: SaveWriter;
  saved: EditOrigin;
  version: SaveVersionInput | undefined;
}): Promise<boolean> {
  const appended = await appendVersion({ writer, saved, version });
  if (!appended.ok) return false;
  // An unchanged judge keeps the check type it was saved with, whatever the form would name.
  const checkType = writer.isJudgeChanged
    ? checkTypeOf({ write: writer.write, evaluatorId: saved.evaluatorId })
    : saved.monitor.checkType;
  try {
    await writer.api.updateMonitor.mutateAsync({
      ...writer.fields,
      checkType,
      id: saved.monitor.id,
      preconditions: saved.preconditions,
      mappings: saved.monitor.mappings ?? { mapping: {}, expansions: [] },
      evaluatorId: saved.evaluatorId,
    });
    const { utils } = writer.api;
    void utils.monitors.getById.invalidate({ projectId: writer.projectId, id: saved.monitor.id });
    void utils.monitors.getAllForProject.invalidate({ projectId: writer.projectId });
    writer.onSaved({ monitorId: saved.monitor.id, isNew: false, version: appended.version });
    return true;
  } catch (error) {
    writer.onFailed(error, "Couldn't save the online evaluation");
    return false;
  }
}

/** A pass/fail judge failing on `false` is what every judge reads with none stored. */
function isDefaultFailOn(write: JudgeWrite): boolean {
  return write.evaluatorType === "langevals/llm_boolean" && sameJson(write.failOn, ["false"]);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** The inputs a saved code evaluator declares, so an unchanged edit compares equal. */
function codeInputsOf(base: JudgeBase): string[] {
  const inputs = base.config.inputs;
  if (!Array.isArray(inputs)) return [];
  return inputs.flatMap((input: unknown) => {
    const identifier = (input as { identifier?: unknown } | null)?.identifier;
    return typeof identifier === "string" ? [identifier] : [];
  });
}
