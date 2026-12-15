/**
 * The `project:hash-legacy-api-keys` step: every project's digest column brought in step with its
 * legacy key column, a page at a time. Spec: modules/project/specs/legacy-key-hash-lookup.feature
 */
import type { LegacyKeyRow, ProjectRepository } from "../repositories/project.repository.ts";
import { legacyKeyHashColumn } from "../rules/legacy-project-key.rules.ts";

/** Projects read per page, and per checkpoint. */
const PAGE_SIZE = 500;

export type LegacyKeyHashReport = {
  hashed: number;
  cleared: number;
  wouldHash: number;
  wouldClear: number;
};

export type LegacyKeyHashRun = Readonly<{
  dryRun: boolean;
  signal: AbortSignal;
  afterProjectId: string | null;
  countedBefore: LegacyKeyHashReport;
  onPageDone: (page: { afterProjectId: string; report: LegacyKeyHashReport }) => Promise<void>;
}>;

type Projects = Pick<ProjectRepository, "findLegacyKeyPage" | "storeLegacyKeyHash">;

type Dependencies = Readonly<{ projects: Projects }>;

/**
 * Level-triggered: it compares each row's digest with the one its key column calls for, so a
 * second run finds nothing to do. Each write is fenced on the key, so a rotation between the read
 * and the write is left to its own writer.
 */
export class ProjectLegacyKeyHashService {
  private constructor(private readonly deps: Dependencies) {}

  static create(deps: Dependencies): ProjectLegacyKeyHashService {
    return new ProjectLegacyKeyHashService(deps);
  }

  async hashExisting(run: LegacyKeyHashRun): Promise<LegacyKeyHashReport> {
    const report = { ...run.countedBefore };
    let afterProjectId = run.afterProjectId;
    while (!run.signal.aborted) {
      const page = await this.deps.projects.findLegacyKeyPage({ afterProjectId, limit: PAGE_SIZE });
      const last = page.at(-1);
      if (!last) break;
      for (const row of page) {
        await bringInStep({ projects: this.deps.projects, row, dryRun: run.dryRun, report });
      }
      afterProjectId = last.projectId;
      if (!run.dryRun) await run.onPageDone({ afterProjectId, report: { ...report } });
      if (page.length < PAGE_SIZE) break;
    }
    return report;
  }
}

/** Writes or clears one row's digest when it differs from what its key calls for, and counts it. */
async function bringInStep({
  projects,
  row,
  dryRun,
  report,
}: {
  projects: Projects;
  row: LegacyKeyRow;
  dryRun: boolean;
  report: LegacyKeyHashReport;
}): Promise<void> {
  const { apiKeyHash } = legacyKeyHashColumn(row.apiKey);
  if (row.apiKeyHash === apiKeyHash) return;
  const clears = apiKeyHash === null;
  if (dryRun) {
    if (clears) report.wouldClear += 1;
    else report.wouldHash += 1;
    return;
  }
  if (!(await projects.storeLegacyKeyHash({ projectId: row.projectId, apiKey: row.apiKey }))) {
    return;
  }
  if (clears) report.cleared += 1;
  else report.hashed += 1;
}
