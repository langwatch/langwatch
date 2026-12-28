import type { DeleteExpiredParams, StoredErrorLeftovers } from "./stored-error-leftovers.ts";
import { pause } from "./stored-error-pause.ts";
import { isUnroutableTenant, type StoredErrorRedactionReport } from "./stored-error-redaction.ts";

/** What an operator's task sweeps with: a module's own cleanup, and the project directory. */
export interface StoredErrorProjectSources {
  redaction: {
    redact(params: {
      dryRun: boolean;
      signal: AbortSignal;
      resumeFrom: unknown;
      save: (report: StoredErrorRedactionReport) => Promise<void>;
      onlyTenantId: string;
    }): Promise<StoredErrorRedactionReport>;
    /** Counts the project's rows that still hold a key; it writes nothing. */
    survey(params: { tenantId: string; signal: AbortSignal }): Promise<StoredErrorLeftovers>;
    /** Deletes the project's rows that hold a key and are past their retention. */
    deleteExpired(params: DeleteExpiredParams): Promise<void>;
  };
  projects: {
    findOrganizationIds(input: { projectIds: readonly string[] }): Promise<{ id: string }[]>;
  };
}

/** One project's counts, for the log: never a row's key or text, so a failure is only its code. */
export interface StoredErrorProjectOutcome {
  projectId: string;
  apply: boolean;
  deleteExpired: boolean;
  /** On a dry run, the rows `--apply` would rewrite and keep. */
  rowsRewritten: number;
  rowsKept: number;
  rowsDeleted: number;
  /** The rows holding a key before the run, with why each is kept; `after` once it wrote. */
  before?: StoredErrorLeftovers;
  after?: StoredErrorLeftovers;
  failure?: string;
  /** Traces no lookup could confirm as not erased; a copy of one erased meanwhile may remain. */
  uncheckedTraceIds?: string[];
}

/** The traces of the erasure checks a sweep left: the page's own, and those no route reached. */
const owedTraceIds = (report: StoredErrorRedactionReport): string[] => {
  const pending = report.pendingErasureCheck ? [report.pendingErasureCheck] : [];
  const checks = [...pending, ...report.unroutableErasureChecks];
  return [...new Set(checks.flatMap(({ rows }) => rows.flatMap(({ traceIds }) => traceIds)))];
};

/** Waits before each new try of an erasure check: about four minutes in all. */
const ERASURE_CHECK_WAITS_MS = [1_000, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000];

const codeOf = (error: unknown): string => {
  if (!(error instanceof Error)) return "unknown";
  return "code" in error ? String(error.code) : error.name;
};

const OPTIONS = ["--apply", "--delete-expired"] as const;

/** What the operator asked for. @throws for no project, an unknown option, or two to delete from */
function askedOf({ task, args }: { task: string; args: readonly string[] }) {
  const [apply, deleteExpired] = OPTIONS.map((option) => args.includes(option));
  const projectIds = [...new Set(args.filter((arg) => !OPTIONS.some((option) => option === arg)))];
  const isUnclear = projectIds.length === 0 || projectIds.some((id) => id === "" || id[0] === "-");
  // Deleting is its own run, for one project: its counts before and after then speak for it alone.
  if (isUnclear || (deleteExpired && (apply || projectIds.length > 1))) {
    throw new Error(
      `Usage: ${task} [--apply] <projectId> [more project ids], or ${task} --delete-expired <projectId>`,
    );
  }
  return { apply: apply === true, deleteExpired: deleteExpired === true, projectIds };
}

/**
 * Runs a module's stored-error cleanup again for the projects named, whatever its upgrade step
 * did: progress stays in memory. A dry run unless `--apply`, or `--delete-expired` for one project.
 */
export async function redactStoredErrorsOfProjects({
  task,
  args,
  signal,
  log,
  projects,
  wait = pause,
  ...sources
}: StoredErrorProjectSources & {
  task: string;
  args: readonly string[];
  signal: AbortSignal;
  log: (outcome: StoredErrorProjectOutcome) => void;
  wait?: typeof pause;
}): Promise<void> {
  const { apply, deleteExpired, projectIds } = askedOf({ task, args });
  const known = await projects.findOrganizationIds({ projectIds });
  const unknown = projectIds.filter((projectId) => !known.some(({ id }) => id === projectId));
  if (unknown.length > 0) throw new Error(`Unknown project: ${unknown.join(", ")}`);

  const failed: string[] = [];
  for (const projectId of projectIds) {
    signal.throwIfAborted();
    const asked = { projectId, apply, deleteExpired };
    const outcome = await outcomeOfProject({ ...sources, asked, signal, wait });
    log(outcome);
    if (outcome.failure !== undefined) failed.push(projectId);
  }
  if (failed.length > 0) throw new Error(`Failed for ${failed.join(", ")}; see their lines`);
}

/** Tries the checks a failed sweep left until none is owed, or the operator stops the task. */
async function runOwedErasureChecks({
  saved,
  projectId,
  finish,
  signal,
  wait,
}: {
  /** The sweep's last saved report, replaced as `finish` saves its own. */
  saved: readonly StoredErrorRedactionReport[];
  projectId: string;
  finish: (resumeFrom: StoredErrorRedactionReport) => Promise<unknown>;
  signal: AbortSignal;
  wait: typeof pause;
}): Promise<void> {
  for (const ms of [0, ...ERASURE_CHECK_WAITS_MS]) {
    const left = saved[0];
    if (!left || owedTraceIds(left).length === 0) return;
    if (ms > 0) await wait(ms, signal);
    await finish({ ...left, afterTenantId: projectId, position: null }).catch(() => undefined);
    if (signal.aborted) return;
  }
}

type AskedOfProject = Pick<StoredErrorProjectOutcome, "projectId" | "apply" | "deleteExpired">;

/** One project's run between two surveys: a dry run is the first survey alone. */
async function outcomeOfProject({
  redaction,
  asked,
  signal,
  wait,
}: Pick<StoredErrorProjectSources, "redaction"> & {
  asked: AskedOfProject;
  signal: AbortSignal;
  wait: typeof pause;
}): Promise<StoredErrorProjectOutcome> {
  const survey = { tenantId: asked.projectId, signal };
  const failureOf = (error: unknown) =>
    isUnroutableTenant({ error, tenantId: asked.projectId })
      ? "no_clickhouse_route"
      : codeOf(error);
  let outcome: StoredErrorProjectOutcome = {
    ...asked,
    rowsRewritten: 0,
    rowsKept: 0,
    rowsDeleted: 0,
  };
  try {
    const before = await redaction.survey(survey);
    outcome = { ...outcome, before };
    if (!asked.apply && !asked.deleteExpired) {
      const { rewritable, keyLikeRows } = before;
      return { ...outcome, rowsRewritten: rewritable, rowsKept: keyLikeRows - rewritable };
    }
    if (asked.deleteExpired) {
      const onDeleted = (rows: number) => {
        outcome = { ...outcome, rowsDeleted: outcome.rowsDeleted + rows };
      };
      // Deletes that finished before a failure stay counted, and the rows left are counted too.
      await redaction.deleteExpired({ ...survey, onDeleted }).catch((error: unknown) => {
        outcome = { ...outcome, failure: failureOf(error) };
      });
    } else {
      const { projectId } = asked;
      outcome = { ...outcome, ...(await redactProject({ redaction, projectId, signal, wait })) };
      if (outcome.failure !== undefined) return outcome;
    }
    return { ...outcome, after: await redaction.survey(survey) };
  } catch (error) {
    return { ...outcome, failure: outcome.failure ?? failureOf(error) };
  }
}

/** What a sweep adds to its project's outcome. */
type SweepOutcome = Pick<
  StoredErrorProjectOutcome,
  "rowsRewritten" | "rowsKept" | "failure" | "uncheckedTraceIds"
>;

/**
 * One project's sweep. A later run finds no key in a row this one rewrote, so it would not check
 * that row's trace again: a check left over is tried here until it runs, or its traces are named.
 */
async function redactProject({
  redaction,
  projectId,
  signal,
  wait,
}: Pick<StoredErrorProjectSources, "redaction"> & {
  projectId: string;
  signal: AbortSignal;
  wait: typeof pause;
}): Promise<SweepOutcome> {
  const saved: StoredErrorRedactionReport[] = [];
  const save = async (report: StoredErrorRedactionReport): Promise<void> => {
    saved.splice(0, 1, report);
  };
  const sweep = { dryRun: false, onlyTenantId: projectId, save };
  const outcomeOf = (report?: StoredErrorRedactionReport) => ({
    rowsRewritten: report?.rowsRewritten ?? 0,
    rowsKept: report?.rowsKept ?? 0,
  });
  try {
    const report = await redaction.redact({ ...sweep, signal, resumeFrom: null });
    if (report.tenantsSkipped === 0) return outcomeOf(report);
    return { ...outcomeOf(report), failure: "no_clickhouse_route" };
  } catch (error) {
    const finish = (resumeFrom: StoredErrorRedactionReport) =>
      redaction.redact({ ...sweep, signal: new AbortController().signal, resumeFrom });
    await runOwedErasureChecks({ saved, projectId, finish, signal, wait });
    const uncheckedTraceIds = saved[0] ? owedTraceIds(saved[0]) : [];
    if (uncheckedTraceIds.length === 0) return { ...outcomeOf(saved[0]), failure: codeOf(error) };
    return { ...outcomeOf(saved[0]), failure: "erasure_check_failed", uncheckedTraceIds };
  }
}
