import { createLogger } from "@langwatch/observability";
import { nowInstant } from "@langwatch/time";

import type { TopicClusteringClaimRepository } from "../repositories/topic-clustering-claim.repository.ts";
import type { TopicClusteringRepository } from "../repositories/topic-clustering.repository.ts";
import type { EventingTopicClusteringCommandsService } from "../services/topic-clustering-commands.service.ts";

const logger = createLogger("langwatch:topic-clustering:seed");

/** One claim per window across replicas; the seed is idempotent regardless. */
const TOPICS_SEED_CLAIM_KEY = "topic-clustering:topics-seed:v1";
const SEED_CLAIM_TTL_SECONDS = 24 * 60 * 60;
/** Permanent once a pass finds nothing left to seed: later wakes exit on one read. */
const TOPICS_SEED_DONE_KEY = "topic-clustering:topics-seed:v1:done";

const TOPICS_SEED_PAGE_SIZE = 200;

/** What a ledger seed step reads from its checkpoint and saves after each committed page. */
export type TopicSeedStepInput = {
  afterId: string | null;
  dryRun: boolean;
  signal: AbortSignal;
  onPage: (report: TopicSeedStepReport) => Promise<void>;
};

export type TopicSeedStepReport = {
  afterId: string | null;
  seeded: number;
  skipped: number;
  failed: number;
  dryRun: boolean;
};

/**
 * The one-time legacy import for topics (ADR-051): puts the topic model of before the event
 * stream onto it. It runs on the pipeline's scheduled wake, safe to re-run on its own idempotency.
 */
export class LegacyImportTopicClusteringMigration {
  private readonly repository: TopicClusteringRepository;
  private readonly claims: TopicClusteringClaimRepository;
  private readonly commands: Pick<EventingTopicClusteringCommandsService, "recordTopics">;

  private constructor(deps: {
    repository: TopicClusteringRepository;
    claims: TopicClusteringClaimRepository;
    commands: Pick<EventingTopicClusteringCommandsService, "recordTopics">;
  }) {
    this.repository = deps.repository;
    this.claims = deps.claims;
    this.commands = deps.commands;
  }

  static create(options: {
    repository: TopicClusteringRepository;
    /** Coordination only — when it cannot answer, the seed still runs safely. */
    claims: TopicClusteringClaimRepository;
    commands: Pick<EventingTopicClusteringCommandsService, "recordTopics">;
  }): LegacyImportTopicClusteringMigration {
    return new LegacyImportTopicClusteringMigration({
      repository: options.repository,
      claims: options.claims,
      commands: options.commands,
    });
  }

  /**
   * Seeds one project's pre-ownership Topic rows, unless the projection
   * already owns the model. Awaited before the write path's own append, so
   * log order guarantees the seed folds first; duplicates dedupe on `seed:v1`.
   */
  async seedProjectTopicModel(projectId: string): Promise<"seeded" | "skipped"> {
    const owned = await this.repository.findTopicModelCursor(projectId);
    if (owned) return "skipped";

    const rows = await this.repository.findSeedTopicRows(projectId);
    if (rows.length === 0) return "skipped";

    await this.commands.recordTopics({
      tenantId: projectId,
      // The newest pre-ownership row's time, so the seed never passes a later page's wait.
      occurredAt: Math.min(
        Math.max(...rows.map((row) => row.createdAt.epochMilliseconds)),
        nowInstant().epochMilliseconds,
      ),
      mode: "replace",
      source: "seed",
      dedupeKey: "seed:v1",
      topics: rows.map((row) => ({
        id: row.id,
        name: row.name,
        parentId: row.parentId,
        embeddingsModel: row.embeddingsModel,
        centroid: row.centroid,
        p95Distance: row.p95Distance,
        automaticallyGenerated: row.automaticallyGenerated,
        // Preserve the topic's real age: the batch cadence gate reads it, and
        // stamping "now" would pause batch clustering fleet-wide for days
        // after the deploy.
        firstRecordedAt: row.createdAt.epochMilliseconds,
      })),
    });
    return "seeded";
  }

  /**
   * The topic-model seed pass: records every project's pre-ownership Topic
   * rows so the event stream owns the model. Safe to re-run: projects with a
   * projection cursor are skipped, and the seed command dedupes on `seed:v1`.
   */
  async seedTopicModelHistory(): Promise<{ seeded: number; skipped: number }> {
    if (await this.isSeedDone(TOPICS_SEED_DONE_KEY)) return { seeded: 0, skipped: 0 };
    if (!(await this.claimSeed(TOPICS_SEED_CLAIM_KEY, logger))) {
      return { seeded: 0, skipped: 0 };
    }
    try {
      return await this.runTopicModelSeedPass();
    } finally {
      // Release the claim once the pass is over (finished or crashed): the
      // claim only elects one replica per concurrent window, it must not
      // hold failed projects hostage until the TTL — "the next wake retries"
      // is the contract.
      await this.releaseSeedClaim(TOPICS_SEED_CLAIM_KEY);
    }
  }

  /**
   * The ledger step's topic-model pass: resumes after `afterId`, saves after each clean page and
   * never past a failed project, so a retry reaches it again. A dry run counts unowned projects.
   */
  async seedTopicModelHistoryStep(input: TopicSeedStepInput): Promise<TopicSeedStepReport> {
    return this.walkSeedStep({
      input,
      findPage: (afterId) =>
        this.repository.findProjectsWithTopicsPage({ afterId, take: TOPICS_SEED_PAGE_SIZE }),
      seedPage: async (page) => {
        if (!input.dryRun) return this.seedTopicModelPage(page);
        const owned = new Set(
          await this.repository.findOwnedTopicModelProjectIds(page.map((project) => project.id)),
        );
        const seeded = page.filter((project) => !owned.has(project.id)).length;
        return { seeded, skipped: page.length - seeded, failed: 0 };
      },
    });
  }

  private async walkSeedStep({
    input,
    findPage,
    seedPage,
  }: {
    input: TopicSeedStepInput;
    findPage: (afterId: string | null) => Promise<readonly { id: string }[]>;
    seedPage: (
      page: readonly { id: string }[],
    ) => Promise<{ seeded: number; skipped: number; failed: number }>;
  }): Promise<TopicSeedStepReport> {
    const report: TopicSeedStepReport = {
      afterId: input.afterId,
      seeded: 0,
      skipped: 0,
      failed: 0,
      dryRun: input.dryRun,
    };
    while (!input.signal.aborted) {
      const page = await findPage(report.afterId);
      const last = page.at(-1);
      if (!last) break;
      const tally = await seedPage(page);
      report.seeded += tally.seeded;
      report.skipped += tally.skipped;
      report.failed += tally.failed;
      report.afterId = last.id;
      if (!input.dryRun && report.failed === 0) await input.onPage({ ...report });
    }
    if (report.failed > 0) {
      throw new Error(
        `${report.failed} projects could not be seeded; retry the step to reach them`,
      );
    }
    return report;
  }

  private async runTopicModelSeedPass(): Promise<{ seeded: number; skipped: number }> {
    let seeded = 0;
    let skipped = 0;
    let failed = 0;
    let cursor: string | null = null;
    let hasMorePages = true;

    while (hasMorePages) {
      // Fleet-wide walk over the projects that still hold pre-ownership Topic
      // rows. Each project's rows are still READ back through the guarded
      // repository in seedProjectTopicModel, which carries its projectId —
      // only this fleet-wide enumeration is cross-tenant.
      const page = await this.repository.findProjectsWithTopicsPage({
        afterId: cursor,
        take: TOPICS_SEED_PAGE_SIZE,
      });
      if (page.length === 0) {
        hasMorePages = false;
        continue;
      }
      cursor = page[page.length - 1]!.id;

      const tally = await this.seedTopicModelPage(page);
      seeded += tally.seeded;
      skipped += tally.skipped;
      failed += tally.failed;
    }

    // Nothing seeded and nothing failed means every legacy project is owned
    // (or there never were any — fresh installs land here on the first wake).
    // Mark the migration finished so signups after the cutover never pay for
    // a scan again; without the markers the scan itself is the (cheap) fallback.
    if (seeded === 0 && failed === 0) {
      await this.markSeedDone(TOPICS_SEED_DONE_KEY);
    }

    logger.info({ seeded, skipped, failed }, "Topic model seed pass finished");
    return { seeded, skipped };
  }

  private async seedTopicModelPage(
    page: readonly { id: string }[],
  ): Promise<{ seeded: number; skipped: number; failed: number }> {
    const tally = { seeded: 0, skipped: 0, failed: 0 };
    // One ownership query per page instead of one per project: projects that
    // signed up after the cutover always carry a cursor row (the projection
    // writes it with their first topics), so they cost nothing here.
    const owned = new Set(
      await this.repository.findOwnedTopicModelProjectIds(page.map((project) => project.id)),
    );

    for (const { id: projectId } of page) {
      const outcome = owned.has(projectId)
        ? "skipped"
        : await this.seedProjectTopicModelIsolated(projectId);
      tally[outcome]++;
    }
    return tally;
  }

  /** Per-project isolation: one bad project must not truncate the fleet; the next wake retries. */
  private async seedProjectTopicModelIsolated(
    projectId: string,
  ): Promise<"seeded" | "skipped" | "failed"> {
    try {
      return (await this.seedProjectTopicModel(projectId)) === "seeded" ? "seeded" : "skipped";
    } catch (error) {
      logger.warn(
        {
          projectId,
          error,
        },
        "Seeding this project's topics failed; the next wake retries it",
      );
      return "failed";
    }
  }

  private async claimSeed(claimKey: string, log: typeof logger): Promise<boolean> {
    try {
      return await this.claims.claim({ key: claimKey, ttlSeconds: SEED_CLAIM_TTL_SECONDS });
    } catch (error) {
      // Coordination is best-effort; the seed itself is idempotent.
      log.warn({ error }, "Seed claim failed; seeding anyway");
      return true;
    }
  }

  private async releaseSeedClaim(claimKey: string): Promise<void> {
    try {
      await this.claims.release({ key: claimKey });
    } catch {
      // Best-effort: worst case the TTL clears it.
    }
  }

  private async isSeedDone(doneKey: string): Promise<boolean> {
    try {
      return await this.claims.isMarked({ key: doneKey });
    } catch {
      return false;
    }
  }

  private async markSeedDone(doneKey: string): Promise<void> {
    try {
      await this.claims.mark({ key: doneKey, value: String(nowInstant().epochMilliseconds) });
    } catch {
      // Best-effort: the next pass just re-derives the same answer.
    }
  }
}
