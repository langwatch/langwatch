import type { StoredErrorRedactionReport } from "./stored-error-redaction.ts";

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
  };
  projects: {
    findOrganizationIds(input: { projectIds: readonly string[] }): Promise<{ id: string }[]>;
  };
}

/** One project's counts, for the log: never a row's key or text, so a failure is only its code. */
export interface StoredErrorProjectOutcome {
  projectId: string;
  apply: boolean;
  rowsRewritten: number;
  rowsKept: number;
  failure?: string;
  /** Traces no lookup could confirm as not erased; a copy of one erased meanwhile may remain. */
  uncheckedTraceIds?: string[];
}

/** Waits before each new try of an erasure check: about four minutes in all. */
const ERASURE_CHECK_WAITS_MS = [1_000, 5_000, 15_000, 30_000, 60_000, 60_000, 60_000];

/** Resolves after `ms`, or at once when the operator stops the task. */
const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });

const codeOf = (error: unknown): string => {
  if (!(error instanceof Error)) return "unknown";
  return "code" in error ? String(error.code) : error.name;
};

/**
 * Runs a module's stored-error cleanup again for the projects named, whatever its upgrade step
 * did: progress stays in memory. A dry run unless `--apply`; a second run rewrites nothing.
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
  const apply = args.includes("--apply");
  const projectIds = [...new Set(args.filter((arg) => arg !== "--apply"))];
  if (projectIds.length === 0 || projectIds.some((id) => id === "" || id.startsWith("-"))) {
    throw new Error(`Usage: ${task} [--apply] <projectId> [more project ids]`);
  }
  const known = await projects.findOrganizationIds({ projectIds });
  const unknown = projectIds.filter((projectId) => !known.some(({ id }) => id === projectId));
  if (unknown.length > 0) throw new Error(`Unknown project: ${unknown.join(", ")}`);

  const failed: string[] = [];
  for (const projectId of projectIds) {
    signal.throwIfAborted();
    const outcome = await redactProject({ ...sources, projectId, apply, signal, wait });
    log(outcome);
    if (outcome.failure !== undefined) failed.push(projectId);
  }
  if (failed.length > 0) throw new Error(`Failed for ${failed.join(", ")}; see their lines`);
}

/**
 * One project's sweep. A later run finds no key in a row this one rewrote, so it would not check
 * that row's trace again: a check left over is tried here until it runs, or its traces are named.
 */
async function redactProject({
  redaction,
  projectId,
  apply,
  signal,
  wait,
}: Pick<StoredErrorProjectSources, "redaction"> & {
  projectId: string;
  apply: boolean;
  signal: AbortSignal;
  wait: typeof pause;
}): Promise<StoredErrorProjectOutcome> {
  const saved: StoredErrorRedactionReport[] = [];
  const save = async (report: StoredErrorRedactionReport): Promise<void> => {
    saved.splice(0, 1, report);
  };
  const sweep = { dryRun: !apply, onlyTenantId: projectId, save };
  const outcomeOf = (report?: StoredErrorRedactionReport) => ({
    projectId,
    apply,
    rowsRewritten: report?.rowsRewritten ?? 0,
    rowsKept: report?.rowsKept ?? 0,
  });
  try {
    const report = await redaction.redact({ ...sweep, signal, resumeFrom: null });
    if (report.tenantsSkipped === 0) return outcomeOf(report);
    return { ...outcomeOf(report), failure: "no_clickhouse_route" };
  } catch (error) {
    for (const ms of [0, ...ERASURE_CHECK_WAITS_MS]) {
      const left = saved[0];
      if (!left?.pendingErasureCheck) break;
      if (ms > 0) await wait(ms, signal);
      const resumeFrom = { ...left, afterTenantId: projectId, position: null };
      const unstopped = new AbortController().signal;
      await redaction.redact({ ...sweep, signal: unstopped, resumeFrom }).catch(() => undefined);
      if (signal.aborted) break;
    }
    const unchecked = saved[0]?.pendingErasureCheck?.rows.flatMap(({ traceIds }) => traceIds) ?? [];
    if (unchecked.length === 0) return { ...outcomeOf(saved[0]), failure: codeOf(error) };
    const uncheckedTraceIds = [...new Set(unchecked)];
    return { ...outcomeOf(saved[0]), failure: "erasure_check_failed", uncheckedTraceIds };
  }
}
