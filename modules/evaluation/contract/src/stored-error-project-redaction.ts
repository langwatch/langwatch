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
}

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
  ...sources
}: StoredErrorProjectSources & {
  task: string;
  args: readonly string[];
  signal: AbortSignal;
  log: (outcome: StoredErrorProjectOutcome) => void;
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
    const outcome = await redactProject({ ...sources, projectId, apply, signal });
    log(outcome);
    if (outcome.failure !== undefined) failed.push(projectId);
  }
  if (failed.length > 0) throw new Error(`Failed for ${failed.join(", ")}; run the task again`);
}

/** One project's sweep. No later run resumes it, so an erasure check it leaves is run at once. */
async function redactProject({
  redaction,
  projectId,
  apply,
  signal,
}: Pick<StoredErrorProjectSources, "redaction"> & {
  projectId: string;
  apply: boolean;
  signal: AbortSignal;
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
    const left = saved[0];
    if (left?.pendingErasureCheck) {
      const resumeFrom = { ...left, afterTenantId: projectId, position: null };
      try {
        await redaction.redact({ ...sweep, signal: new AbortController().signal, resumeFrom });
      } catch {
        return { ...outcomeOf(saved[0]), failure: "erasure_check_failed" };
      }
    }
    return { ...outcomeOf(saved[0]), failure: codeOf(error) };
  }
}
