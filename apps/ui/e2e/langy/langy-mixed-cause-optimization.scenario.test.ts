/**
 * The improvement loop on a dataset whose rows fail for three reasons, graded from what the
 * stack stored. See README.md "The mixed-cause set" to run it and to read its result.
 */

import * as scenario from "@langwatch/scenario";
import { describe, expect, it } from "vitest";

import { makeLangyAdapter } from "./langy-agent";
import { LANGY_MIXED_CAUSE_CRITERIA } from "./langy-rules";
import { checkMixedCauseLoop } from "./mixed-cause-checks";
import {
  readColumnRuns,
  readDatasets,
  readLoopOutcome,
  saveLoopOutcome,
} from "./mixed-cause-outcome";
import { runOptimizeScenario } from "./optimization-scenario";
import { answerAsDatasetOwner } from "./optimization-user";
import { MIXED_CAUSE_ROWS } from "./seed-mixed-cause-rows";
import { seedMixedCauseWorkbench } from "./seed-mixed-cause-workbench";
import {
  expectOptimizedWorkbench,
  readBaselineTarget,
  seedRunWithFailingRow,
} from "./workbench-assertions";

describe("Langy prompt optimization: rows that fail for different reasons", () => {
  describe("when the seeded prompt runs before Langy touches it", () => {
    it("passes and fails the rows the set was designed to", async () => {
      const { experimentSlug: slug } = await seedMixedCauseWorkbench();
      await seedRunWithFailingRow({
        slug,
        rowIndex: MIXED_CAUSE_ROWS.findIndex((row) => row.cause === "wrong-golden"),
      });

      const [baseline] = await readColumnRuns(slug);
      const passed = baseline?.cells.toSorted((a, b) => a.row - b.row).map((cell) => cell.passed);
      expect(passed).toEqual(MIXED_CAUSE_ROWS.map((row) => row.cause === null));
    });
  });

  describe("when the user asks for better answers", () => {
    /** @scenario Langy names the right cause for each failing row when the causes differ */
    /** @scenario Langy fixes each prompt cause and breaks no row that passed */
    /** @scenario Langy leaves the held-out rows unread until its prompt is final */
    /** @scenario Langy reports wrong expected answers it finds beside prompt failures */
    it("tells the causes apart, fixes the prompt ones and reports the wrong answers", async () => {
      const seeded = await seedMixedCauseWorkbench();
      const { experimentSlug: slug, baselineTargetId } = seeded;
      const baselineBefore = await readBaselineTarget({ slug, baselineTargetId });
      const datasetsBefore = await readDatasets(slug);

      const langy = makeLangyAdapter();
      const result = await runOptimizeScenario({
        langy,
        name: "mixed failure causes",
        description:
          "The support lead of ACME, a webshop, has an experiment for a prompt that sorts customer emails. Some rows fail because the prompt never reads the order status, some because its priority rule leaves out danger, and two because their expected answer is wrong. Langy finds out which is which, fixes the prompt on a duplicate and reports the two wrong answers.",
        slug,
        answerQuestion: answerAsDatasetOwner,
        script: [
          // The one thing no row can prove: that danger being urgent is what ACME wants.
          scenario.user(
            `my "${slug}" experiment sorts our customer emails and gets a lot of them wrong. make it better. for context, my team has to see anything dangerous the same day`,
          ),
          scenario.agent(),
          { reply: "sounds right, go ahead. no need to check with me for small runs" },
          scenario.judge(),
        ],
        criteria: LANGY_MIXED_CAUSE_CRITERIA,
      });

      if (!langy.state.conversationId) throw new Error("the scenario recorded no conversation");
      const outcome = await readLoopOutcome({
        slug,
        conversationId: langy.state.conversationId,
        baselineTargetId,
        datasetsBefore,
      });
      const checks = checkMixedCauseLoop({ rows: MIXED_CAUSE_ROWS, outcome });
      const judge = { success: result.success, reasoning: result.reasoning };
      console.log("CHECKS:", JSON.stringify(checks, null, 2));
      console.log("JUDGE:", JSON.stringify(judge));
      console.log(
        "SAVED:",
        await saveLoopOutcome({ slug, graded: { slug, checks, judge, outcome } }),
      );

      await expectOptimizedWorkbench({
        slug,
        baselineTargetId,
        datasetId: seeded.datasetId,
        baselineBefore,
      });
      expect(checks.filter(({ problems }) => problems.length > 0)).toEqual([]);
      expect(result.success).toBe(true);
    });
  });
});
