/**
 * The release that moved the fan-out collapse from the view into the read carries a blocking
 * step, so every install runs the upgrade and its LangWatchQL reconciler replaces the views.
 * @see specs/lwql/postgres-catalog.feature
 * @vitest-environment node
 */
import {
  assertCurrent,
  imageGateSteps,
  inProcessUpgrade,
  readImageCodeSteps,
  readImageTree,
} from "@langwatch/upgrade/gate";
import { upgradeOutcome } from "@langwatch/upgrade/runner";
import { isDeclaredMigrationStep } from "@langwatch/upgrade/step";
import { describe, expect, it } from "vitest";

import { REPROVISION_LWQL_VIEWS_STEP } from "../analytics.module.ts";

const STEP_ID = "analytics:reprovision-lwql-shared-row-views";

const stepRun = {
  checkpoint: { resumeFrom: null, save: async () => undefined },
  signal: new AbortController().signal,
  log: { info: () => undefined, warn: () => undefined },
};

/** The reconcilers the worker's run hands the runner, read off a run that does nothing else. */
async function reconcilerNames({ admitAtBlockingDone }: { admitAtBlockingDone: boolean }) {
  let names: string[] = [];
  await inProcessUpgrade({
    boot: (use) =>
      use({
        migrationSteps: () => [],
        upcastReader: () => undefined,
        tasks: () => [],
        runListedWork: <Result>({ work }: { work: () => Promise<Result> }) => work(),
      }),
    databaseUrl: "postgresql://localhost:1/never",
    environment: {},
    development: false,
    admitAtBlockingDone,
    run: async ({ inputs }) => {
      names = (inputs.reconcilers ?? []).map((reconciler) => reconciler.name);
      return upgradeOutcome({ code: "done", message: "upgraded" });
    },
  })();
  return names;
}

describe("the step that re-provisions LangWatchQL's views", () => {
  describe("when the image's steps are read", () => {
    /** @scenario "The release that keeps shared rows once per read re-provisions the views on upgrade" */
    it("is a blocking data step the image's committed step list carries as blocking", () => {
      const committed = readImageCodeSteps().find((step) => step.id === STEP_ID);

      expect(isDeclaredMigrationStep(REPROVISION_LWQL_VIEWS_STEP)).toBe(true);
      expect(REPROVISION_LWQL_VIEWS_STEP).toMatchObject({
        id: STEP_ID,
        kind: "data",
        mode: "blocking",
      });
      expect(committed).toEqual({
        id: STEP_ID,
        kind: "data",
        mode: "blocking",
        owner: "analytics",
        description: REPROVISION_LWQL_VIEWS_STEP.description,
      });
    });

    /** @scenario "The release that keeps shared rows once per read re-provisions the views on upgrade" */
    it("holds a worker on a ledger without it behind, so the worker runs the upgrade", () => {
      const { blockingSteps } = imageGateSteps({
        tree: readImageTree({ codeSteps: readImageCodeSteps() }),
        withClickHouse: true,
      });
      const ledger = {
        steps: blockingSteps
          .filter((id) => id !== STEP_ID)
          .map((id) => ({ id, status: "done" as const })),
      };

      expect(blockingSteps).toContain(STEP_ID);
      expect(assertCurrent({ ledger, image: { release: null, blockingSteps } })).toMatchObject({
        admitted: false,
        outcome: "behind",
        outstanding: [STEP_ID],
      });
    });
  });

  describe("when the worker runs the upgrade", () => {
    /** @scenario "The release that keeps shared rows once per read re-provisions the views on upgrade" */
    it("ends the run with the LangWatchQL provisioning reconciler, serving or run-once", async () => {
      expect(await reconcilerNames({ admitAtBlockingDone: true })).toContain("langwatchql");
      expect(await reconcilerNames({ admitAtBlockingDone: false })).toContain("langwatchql");
    });
  });

  describe("when the step runs, and runs again", () => {
    /** @scenario "The release that keeps shared rows once per read re-provisions the views on upgrade" */
    it("writes nothing and answers the same report each time, dry run or not", async () => {
      const first = await REPROVISION_LWQL_VIEWS_STEP.run({ ...stepRun, dryRun: false });
      const second = await REPROVISION_LWQL_VIEWS_STEP.run({ ...stepRun, dryRun: false });
      const planned = await REPROVISION_LWQL_VIEWS_STEP.run({ ...stepRun, dryRun: true });

      expect(second).toEqual(first);
      expect(first).toEqual({ dryRun: false, replacedBy: "langwatchql reconciler" });
      expect(planned).toEqual({ dryRun: true, replacedBy: "langwatchql reconciler" });
    });
  });
});
