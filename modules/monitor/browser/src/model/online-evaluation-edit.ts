/**
 * A saved online evaluation as the editor reads it: the parts it writes back, what an edit starts
 * from, and whether the editor can edit it at all. Pure.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 * @see modules/monitor/specs/online-evaluation-editor-older-evaluations.feature
 */
import {
  movedQueryOf,
  structuredMonitorPreconditionsSchema,
  type MonitorWithEvaluator,
  type StructuredMonitorPreconditionsSchema,
} from "@langwatch/monitor-contract";
import {
  DEFAULT_JUDGE,
  type JudgeBase,
  type JudgeDraft,
  judgeOfEvaluator,
  judgeRunOf,
} from "@langwatch/monitor-contract/draft";

/** The parts of a saved online evaluation the editor reads and writes back, as sent. */
export type SavedMonitor = Pick<
  MonitorWithEvaluator,
  | "id"
  | "name"
  | "enabled"
  | "checkType"
  | "query"
  | "endRule"
  | "schedule"
  | "level"
  | "executionMode"
  | "evaluatorId"
  | "preconditions"
  | "preconditionsAfterQuery"
  | "threadIdleTimeout"
  | "mappings"
  | "matchPlan"
  | "sample"
  | "dailyCapUsd"
  | "evaluatorLabel"
  | "parameters"
  | "ranPiiBeforePrice"
> & {
  /** The read's ISO timestamp, sent back so a save made elsewhere since is not written over. */
  updatedAt: string;
  /** A time, read here only as set or not: it arrives as text over the wire. */
  autoPausedAt?: unknown;
  /** Its judge still asks the question the upgrade wrote, so it reads as its older check. */
  asksMovedQuestion?: true | undefined;
  evaluator: Readonly<{
    id: string;
    name: string;
    type: string;
    config: unknown;
    engine?: unknown;
    workflowId?: string | null;
    /** The version the evaluation runs: the one its label points at, else the latest. */
    version?: number | null | undefined;
    /** Set once it is deleted: the evaluation goes on running it, but nothing can write to it. */
    archivedAt?: unknown;
  }> | null;
};

type SavedPreconditions = StructuredMonitorPreconditionsSchema["_output"];

/** What an edit starts from: the saved online evaluation and its evaluator read into the form. */
export type EditOrigin = Readonly<{
  /** As the editor opens it: one saved without a query has the query a save gives it. */
  monitor: SavedMonitor;
  /** Undefined when the evaluator it ran is gone, so a save writes or picks another. */
  evaluatorId: string | undefined;
  judge: JudgeDraft;
  base: JudgeBase;
  /** The saved conditions, written back as they are; the query decides what is judged. */
  preconditions: SavedPreconditions;
  /** The evaluator is one the form cannot write back, so a save leaves it alone. */
  isJudgeReadOnly: boolean;
  /** The saved evaluation feeds its judge from its own mappings: its query names no variable. */
  hasOwnInputs: boolean;
  /** What to know before saving, such as a save changing when it judges. */
  notes: readonly string[];
}>;

/**
 * Whether the version an evaluation runs detects PII: the one its label points at, else the latest
 * unless the save replaces that. Undefined when neither is known.
 */
export function versionRunsPiiOf({
  label,
  replacesLatest,
  versions,
  labels,
}: {
  label: string | undefined;
  replacesLatest: boolean;
  versions: readonly Readonly<Parameters<typeof judgeOfEvaluator>[0] & { version: number }>[];
  labels: readonly Readonly<{ label: string; version: number }>[];
}): boolean | undefined {
  const at = label === undefined ? undefined : labels.find((row) => row.label === label);
  const labelled = at && versions.find((row) => row.version === at.version);
  const latest = replacesLatest ? undefined : newestOf(versions);
  const version = labelled ?? latest;
  if (!version) return undefined;
  const reading = judgeOfEvaluator(version);
  return reading.kind === "editable" && reading.judge.engine === "pii";
}

/** The latest version, when a label holds the evaluation on the older one its editor opened. */
export function latestPastLabelOf<Row extends { version: number }>({
  label,
  opened,
  versions,
  labels,
}: {
  label: string | undefined;
  /** The version the editor opened; absent, the one the label points at. */
  opened: number | undefined;
  versions: readonly Row[];
  labels: readonly Readonly<{ label: string; version: number | null }>[];
}): Row | undefined {
  if (label === undefined) return undefined;
  const latest = newestOf(versions);
  const runs = opened ?? labels.find((row) => row.label === label)?.version;
  return latest && typeof runs === "number" && runs !== latest.version ? latest : undefined;
}

export function newestOf<Row extends { version: number }>(
  versions: readonly Row[],
): Row | undefined {
  return versions.toSorted((a, b) => b.version - a.version)[0];
}

/**
 * Whether saving asks for the PII price: only a save that switches PII detection on does, which a
 * new one, one turned into it and one that paused itself do, also with a picked evaluator. The
 * version it runs decides, and a judge written as a new version can become that one.
 */
export function asksPiiPriceOnSave({
  judge,
  origin,
  versionRunsPii,
  savedVersionRunsPii,
  writesVersion = false,
}: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
  versionRunsPii?: boolean | undefined;
  savedVersionRunsPii?: boolean | undefined;
  writesVersion?: boolean | undefined;
}): boolean {
  const isPii = judgeRunOf(judge).engine === "pii";
  if (!(versionRunsPii ?? isPii) && !(writesVersion && isPii)) return false;
  if (!origin) return true;
  const { enabled, autoPausedAt } = origin.monitor;
  if (!enabled) return Boolean(autoPausedAt);
  return !(savedVersionRunsPii ?? judgeRunOf(origin.judge).engine === "pii");
}

/** What an edit needs beyond its origin: why its evaluator is not edited here, if it is not. */
export type EditContext = Readonly<{
  origin: EditOrigin;
  judgeReadOnlyReason?: string | undefined;
}>;

/** What the editor can do with a saved evaluation: edit it, or why it cannot. */
export type EditReading =
  | Readonly<{ kind: "editable"; edit: EditContext }>
  | Readonly<{ kind: "not_here"; reason: string }>;

const RUN_BY_CODE =
  "Today it runs only when your code calls it. Once you save here, it judges what What to evaluate matches as it arrives.";

export function editReadingOf(saved: SavedMonitor): EditReading {
  if (saved.executionMode === "AS_GUARDRAIL") {
    return {
      kind: "not_here",
      reason:
        "It is a guardrail: it runs where your code calls it, so it has no query. What it checks is set on its evaluator.",
    };
  }
  const monitor: SavedMonitor = { ...saved, executionMode: "ON_MESSAGE" };
  const read = monitor.query ? queriedOpeningOf(monitor) : unqueriedOpeningOf(monitor);
  if (!read) return { kind: "not_here", reason: "The level it judges at could not be read." };
  const notes = saved.executionMode === "MANUALLY" ? [RUN_BY_CODE, ...read.notes] : read.notes;
  return { kind: "editable", edit: { ...judgeOriginOf({ ...read, notes }) } };
}

/** A saved evaluation with the query, end rule and conditions the editor opens on. */
type Opening = Pick<EditOrigin, "monitor" | "preconditions" | "hasOwnInputs" | "notes">;

const UNREADABLE_CONDITIONS =
  "Its saved conditions could not be read. Saving here removes them, so it judges everything What to evaluate matches.";

function queriedOpeningOf(monitor: SavedMonitor): Opening {
  const saved = structuredMonitorPreconditionsSchema.safeParse(monitor.preconditions);
  return {
    monitor,
    preconditions: saved.success ? saved.data : [],
    hasOwnInputs: monitor.matchPlan?.variables.length === 0,
    notes: saved.success ? [] : [UNREADABLE_CONDITIONS],
  };
}

/**
 * One set up before online evaluations had a query, on the query the upgrade gives its level: it
 * matches everything there and names no variable, so its conditions and its own mappings go on
 * deciding what it judges and what its judge reads (ADR-274). Undefined for an unknown level.
 */
function unqueriedOpeningOf(monitor: SavedMonitor): Opening | undefined {
  const saved = structuredMonitorPreconditionsSchema.safeParse(monitor.preconditions);
  const conditions = saved.success && Array.isArray(saved.data) ? saved.data : undefined;
  const end = idleEndOf(monitor);
  const moved = movedQueryOf({ ...monitor, preconditions: [], threadIdleTimeout: end.idleSeconds });
  if (moved.kind === "left") return undefined;
  return {
    monitor: {
      ...monitor,
      query: moved.query,
      endRule: end.isDefault ? null : moved.endRule,
      preconditionsAfterQuery: true,
    },
    preconditions: conditions ?? [],
    hasOwnInputs: true,
    notes: [
      ...(end.change ? [end.change] : []),
      ...conversationNotesOf(monitor),
      ...(conditions ? [] : [UNREADABLE_CONDITIONS]),
    ],
  };
}

const NAMES = new Intl.ListFormat("en-GB");
const SHOWN_NAMES = 3;

/** What else a change to How to judge reaches, when other evaluations run the same evaluator. */
export function sharedEvaluatorNoteOf(names: readonly string[]): string | undefined {
  if (names.length === 0) return undefined;
  const shown = names.slice(0, SHOWN_NAMES);
  const more = names.length - shown.length;
  const listed = NAMES.format(more > 0 ? [...shown, `${more} more`] : shown);
  return `Its evaluator is also run by ${listed}. Your change to How to judge can change what they judge too.`;
}

const END_BY_TIME =
  "Once you save here, a conversation ends at its latest trace by time, not at the last one received. An end that arrives a few minutes late is not judged.";
const SAMPLED_BY_CONVERSATION =
  "Once you save here, the sample is taken by conversation, not by trace, so other conversations are judged than today.";

/** What a save changes for any conversation-level evaluation, whatever its idle time (ADR-274). */
function conversationNotesOf({ level, sample }: SavedMonitor): string[] {
  if (level === "trace") return [];
  return [END_BY_TIME, ...(sample < 1 ? [SAMPLED_BY_CONVERSATION] : [])];
}

const MAX_IDLE_SECONDS = 7 * 24 * 60 * 60;

/** When a conversation counts as ended once saved here, and what that changes, if anything. */
function idleEndOf({ level, threadIdleTimeout }: SavedMonitor): {
  idleSeconds: number;
  /** It had no idle time, so it opens on the end rule a new evaluation starts with. */
  isDefault: boolean;
  change?: string;
} {
  const seconds = threadIdleTimeout ?? 0;
  if (level === "trace") return { idleSeconds: 60, isDefault: false };
  if (seconds === 0) {
    return {
      idleSeconds: 60,
      isDefault: true,
      change:
        "Today it judges a conversation again on every new trace. Once you save here, it judges each conversation once, when the conversation ends. Check when that is in What to evaluate.",
    };
  }
  const minutes = Math.ceil(Math.min(seconds, MAX_IDLE_SECONDS) / 60);
  if (minutes * 60 === seconds) return { idleSeconds: seconds, isDefault: false };
  return {
    idleSeconds: minutes * 60,
    isDefault: false,
    change: `Today it judges a conversation after ${seconds.toLocaleString("en-GB")} seconds without a new trace. Once you save here, it waits ${minutes.toLocaleString("en-GB")} ${minutes === 1 ? "minute" : "minutes"}, as this editor counts whole minutes up to a week.`,
  };
}

/**
 * One whose evaluator cannot be written, as it was deleted or never saved: what it judges with is
 * read into the form when it can be, so a save creates the evaluator, else it is left to pick.
 */
function withoutEvaluatorOf(opening: Opening): EditContext {
  const { id, evaluatorId, evaluator, checkType, parameters } = opening.monitor;
  const settings = recordOf(parameters);
  const unsaved = { id, type: "evaluator", config: { evaluatorType: checkType, settings } };
  const runs = evaluatorId ? evaluator : unsaved;
  const reading = runs ? judgeOfEvaluator(runs) : undefined;
  const read = reading?.kind === "editable" ? reading : undefined;
  const why = evaluatorId
    ? "Its evaluator was deleted."
    : `It runs ${checkType} without a saved evaluator.`;
  const note = `${why} ${read ? "Saving here creates one." : "Pick how to judge to save it."}`;
  return {
    origin: {
      ...opening,
      notes: [...opening.notes, note],
      evaluatorId: undefined,
      judge: read?.judge ?? DEFAULT_JUDGE,
      base: read?.base ?? { type: "evaluator", config: {} },
      isJudgeReadOnly: false,
    },
  };
}

/** The opening with its evaluator read into the form, or shown as the one it runs. */
function judgeOriginOf(opening: Opening): EditContext {
  const { evaluatorId, evaluator } = opening.monitor;
  if (!evaluatorId || !evaluator || evaluator.archivedAt) return withoutEvaluatorOf(opening);
  const reading = judgeOfEvaluator(evaluator);
  if (reading.kind === "editable") {
    const { judge, base } = reading;
    return { origin: { ...opening, evaluatorId, judge, base, isJudgeReadOnly: false } };
  }
  const { id, name, type, config, engine, workflowId, version } = evaluator;
  const saved = { id, name, type, config, engine, workflowId, version };
  return {
    origin: {
      ...opening,
      evaluatorId,
      judge: { ...DEFAULT_JUDGE, engine: "specialised", saved },
      base: { type, config: recordOf(config) },
      isJudgeReadOnly: true,
    },
    judgeReadOnlyReason: reading.reason,
  };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
