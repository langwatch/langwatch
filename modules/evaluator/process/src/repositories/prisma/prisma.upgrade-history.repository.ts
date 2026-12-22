import { skipTenantCheck } from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import {
  createUpgradeReader,
  UNRELEASED_IMAGE,
  type UpgradeReader,
} from "@langwatch/upgrade/reader";

import type { UpgradeHistoryRepository } from "../upgrade-history.repository.ts";

// The upgrade ledger describes the installation, not a tenant.
const LEDGER_TENANCY = `${skipTenantCheck({ SKIP_TENANT_CHECK: true }).sql}\n`;
const RUN_PAGE = 100;
/** A ledger longer than this throws rather than answer from part of it. */
const MAX_RUN_PAGES = 1_000;

/** The ledger's run list over this process's Postgres, through the upgrade framework's reader. */
export class PrismaUpgradeHistoryRepository implements UpgradeHistoryRepository {
  private constructor(private readonly reader: Pick<UpgradeReader, "listRuns">) {}

  /** Over a reader the caller built, such as a test's. */
  static fromReader(reader: Pick<UpgradeReader, "listRuns">): PrismaUpgradeHistoryRepository {
    return new PrismaUpgradeHistoryRepository(reader);
  }

  static create({
    prisma,
  }: {
    prisma: Pick<PrismaClient, "$queryRawUnsafe">;
  }): PrismaUpgradeHistoryRepository {
    const postgres = {
      query: async <Row extends object>(text: string, values: unknown[] = []) => ({
        rows: await prisma.$queryRawUnsafe<Row[]>(`${LEDGER_TENANCY}${text}`, ...values),
      }),
    };
    return new PrismaUpgradeHistoryRepository(
      createUpgradeReader({ postgres, image: { release: UNRELEASED_IMAGE, steps: [] } }),
    );
  }

  async findSucceededReleases(): Promise<readonly string[]> {
    const releases: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_RUN_PAGES; page += 1) {
      const runs = await this.reader.listRuns({ cursor, limit: RUN_PAGE });
      for (const run of runs.items) {
        if (run.outcome === "succeeded" && run.release !== null) releases.push(run.release);
      }
      cursor = runs.cursor;
      if (cursor === null) return releases;
    }
    throw new Error(`the upgrade ledger holds more than ${MAX_RUN_PAGES * RUN_PAGE} runs`);
  }
}
