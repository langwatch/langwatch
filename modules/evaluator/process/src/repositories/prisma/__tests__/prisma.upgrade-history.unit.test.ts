/**
 * @vitest-environment node
 * The ledger read behind the language detection move: every page, or a refusal, never part of it.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import type { UpgradeRunPage } from "@langwatch/upgrade/reader";
import { describe, expect, it } from "vitest";

import { rollbackReleaseOf } from "../../../rules/evaluator-engine-move.rules.ts";
import { PrismaUpgradeHistoryRepository } from "../prisma.upgrade-history.repository.ts";

type Run = UpgradeRunPage["items"][number];

function succeeded(release: string): Run {
  return { outcome: "succeeded", release } as Run;
}

/** A ledger served 100 runs a page, newest first, with an endless one when asked. */
function ledger({ runs, endless = false }: { runs: readonly Run[]; endless?: boolean }) {
  return PrismaUpgradeHistoryRepository.fromReader({
    listRuns: async (page) => {
      const limit = page?.limit ?? 100;
      const start = page?.cursor == null ? 0 : Number(page.cursor);
      const items = endless ? runs.slice(0, limit) : runs.slice(start, start + limit);
      const next = start + limit;
      return { items, cursor: endless || next < runs.length ? String(next) : null };
    },
  });
}

describe("the succeeded releases the evaluator move reads", () => {
  /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
  it("reads past the first 2,000 runs, so an older release further back is the rollback target", async () => {
    const runs = [...Array.from({ length: 2_000 }, () => succeeded("3.30.0")), succeeded("3.28.0")];

    const releases = await ledger({ runs }).findSucceededReleases();

    expect(releases).toHaveLength(2_001);
    expect(rollbackReleaseOf(releases)).toEqual({ kind: "recorded", release: "3.28.0" });
  });

  /** @scenario "Self-hosted keeps language detection while its previous release cannot read the moved model id" */
  it("throws rather than answer from part of a ledger it cannot finish reading", async () => {
    await expect(
      ledger({ runs: [succeeded("3.30.0")], endless: true }).findSucceededReleases(),
    ).rejects.toThrow("upgrade ledger");
  });
});
