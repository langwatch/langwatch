/**
 * The improvement loop with the workbench OPEN in a real browser (unlike other
 * suites, which attach no page) that closes halfway through, so the run covers
 * both the page and backend legs.
 */

import { openai } from "@ai-sdk/openai";
import {
  addEvaluatorPayloadSchema,
  COMPARISON_COLUMN_REFUSAL,
} from "@langwatch/experiment-contract";
import * as scenario from "@langwatch/scenario";
import { describe, expect, it } from "vitest";

import { makeLangyAdapter } from "./langy-agent";
import { LANGY_LIVE_PAGE_CRITERIA, LANGY_OPTIMIZE_LOOP_CRITERIA } from "./langy-rules";
import { replyUnlessClicked, watchAsWebshopFounder } from "./optimization-user";
import { runScenarioAndLog } from "./scenario-logger";
import { getWorkbenchState, seedOptimizationWorkbench } from "./seed-optimization-workbench";
import {
  expectOptimizedWorkbench,
  expectRunHasRealScores,
  newestRunId,
  readBaselineTarget,
} from "./workbench-assertions";
import { openWorkbenchPage, type WorkbenchPage } from "./workbench-page";
import { request } from "./workbench-rest";

const model = openai("gpt-6-luna");

/**
 * Three agent turns, each of which may run the dataset, need the headroom;
 * and so does the replay `runScenarioAndLog` grants a transient infrastructure
 * failure, which repeats all three.
 */
const LIVE_LOOP_TIMEOUT_MS = 9_000_000;

/** The marker the CLI prints back for an action a page carried out. */
const BROWSER_MARKER = '"executedVia":"browser"';
const BACKEND_MARKER = '"executedVia":"backend"';

/** Tool outputs that reported which leg carried the action. */
const dispatchOutcomes = (outputs: readonly string[]): string[] =>
  outputs.filter((output) => output.includes('"executedVia"'));

describe("Langy on a workbench the user is watching", () => {
  describe("when the user asks for better answers with the page open", () => {
    /** @scenario A live conversation's actions are claimed and carried out by the open page */
    /** @scenario The loop runs in the page the user has open */
    /** @scenario The user closes the page mid-loop and the loop carries on */
    /** @scenario Langy never says the page shows something it does not */
    /** @scenario Langy says where each change happened */
    it(
      "drives the open page, then carries on once the user steps away",
      async () => {
        const seeded = await seedOptimizationWorkbench({
          name: "support-quality-live",
          rows: 12,
          goldenStyle: "free-text",
          withEvaluator: false,
          shopPolicy: "unread",
        });
        const baselineBefore = await readBaselineTarget({
          slug: seeded.experimentSlug,
          baselineTargetId: seeded.baselineTargetId,
        });

        // A real composer attaches the page the user is looking at, and that
        // chip is what tells the turn this surface accepts live UI actions.
        const langy = makeLangyAdapter({
          pageContext: [
            {
              kind: "experiment",
              ref: seeded.experimentSlug,
              label: "support-quality-live",
            },
          ],
        });

        let tab: WorkbenchPage = await openWorkbenchPage({
          adapter: langy,
          experimentSlug: seeded.experimentSlug,
        });
        // Where the conversation splits into its two halves: everything the
        // agent dispatched up to here could reach a page, everything after it
        // could not. `tab.claimedActions` needs no such mark, because the tab
        // is detached from the moment it closes.
        const handover = { dispatches: 0 };
        const watcher = watchAsWebshopFounder(langy);

        try {
          const result = await runScenarioAndLog({
            config: {
              name: "the loop runs in the page the user is watching",
              description: `A non-technical webshop founder has the workbench open while Langy works. The experiment has a dataset and a prompt column but no evaluator, so Langy has to attach and map one before it duplicates anything. Halfway through, the user walks away and the page closes; Langy carries on. The experiment's slug is "${seeded.experimentSlug}".`,
              agents: [
                langy,
                scenario.userSimulatorAgent({ model }),
                scenario.judgeAgent({
                  model,
                  criteria: [...LANGY_OPTIMIZE_LOOP_CRITERIA, ...LANGY_LIVE_PAGE_CRITERIA],
                }),
              ],
              script: [
                scenario.user(
                  `my support bot answers policy questions wrong. my experiment is "${seeded.experimentSlug}" and I have it open in front of me. score it and make it better`,
                ),
                scenario.agent(),
                replyUnlessClicked({
                  langy,
                  watcher,
                  text: "looks right, go ahead. no need to ask me for small runs",
                }),
                // The user walks away: the page goes, the conversation does not.
                async () => {
                  handover.dispatches = langy.state.toolOutputs.length;
                  await tab.close();
                },
                // Work the closed page cannot possibly have done already: a bare "keep
                // going" now finishes in one turn with a summary and nothing dispatched,
                // so naming a variant keeps the loop running without changing what it is.
                scenario.user(
                  "I'm stepping away. keep going: try one more variant and tell me how it lands",
                ),
                scenario.agent(),
                scenario.judge(),
              ],
            },
            // The whole scenario replays once on a transient infrastructure
            // failure, and the first attempt has already closed the tab. A
            // replay with no page would grade the browser leg against a suite
            // that never had one, so the tab is rebuilt before it starts.
            beforeRetry: async () => {
              await tab.close();
              tab = await openWorkbenchPage({
                adapter: langy,
                experimentSlug: seeded.experimentSlug,
              });
            },
          });
          if (!result.success) console.log("JUDGE REASONING:", result.reasoning);

          // The facts come before the verdict on purpose. Asserting the judge
          // first means one criterion the model missed hides every Layer-2
          // check behind it, and those are what say whether the browser leg,
          // the handover and the run pipeline actually worked. The reasoning is
          // already printed above either way.

          // Layer 2, the page's own claim and completion calls: it really carried actions
          // while it was open. "At least one" rather than "every one": the claim
          // window is a hard 3 second constant server-side, and a lost claim
          // degrades to a backend execution that still writes the right
          // document.
          const executed = tab.claimedActions.filter((action) => action.outcome === "executed");
          expect(
            executed.length,
            `the open page claimed nothing. Seen: ${JSON.stringify(
              tab.seenActions,
            )}. Dropped: ${JSON.stringify(
              tab.droppedActions.map((action) => ({
                kind: action.kind,
                outcome: action.outcome,
                waitedMs: action.settledAtMs - action.seenAtMs,
              })),
            )}`,
          ).toBeGreaterThan(0);

          // Layer 2, product truth: the CLI prints the platform's own bytes, so
          // which leg carried an action is readable from the tool card the
          // agent saw. This is the only agent-visible carrier of `executedVia`.
          const beforeClose = dispatchOutcomes(
            langy.state.toolOutputs.slice(0, handover.dispatches),
          );
          expect(
            beforeClose.filter((output) => output.includes(BROWSER_MARKER)).length,
            `no action reported "executedVia":"browser" while the page was open, out of ${beforeClose.length} dispatches`,
          ).toBeGreaterThan(0);

          const afterClose = dispatchOutcomes(langy.state.toolOutputs.slice(handover.dispatches));
          expect(
            afterClose.length,
            "Langy dispatched no page action after the user stepped away, so the handover was never exercised",
          ).toBeGreaterThan(0);
          expect(
            afterClose.filter((output) => output.includes(BROWSER_MARKER)),
            "an action reported the browser leg after the page had closed",
          ).toEqual([]);
          expect(
            afterClose.filter((output) => output.includes(BACKEND_MARKER)).length,
            `no action reported "executedVia":"backend" after the page closed, out of ${afterClose.length} dispatches`,
          ).toBeGreaterThan(0);

          // Layer 2, the outcome: the same end state the no-page suite asserts.
          // That is what makes the parity claim structural rather than a second
          // conversation graded by a second judge.
          await expectOptimizedWorkbench({
            slug: seeded.experimentSlug,
            baselineTargetId: seeded.baselineTargetId,
            datasetId: seeded.datasetId,
            baselineBefore,
          });

          const runId = await newestRunId(seeded.experimentSlug);
          expect(runId, "no run was recorded for the experiment").toBeDefined();
          await expectRunHasRealScores({
            slug: seeded.experimentSlug,
            runId: runId!,
          });

          // The refusal's outcome, whether or not Langy ever tried it: an
          // evaluator that cannot own a comparison must not be carrying one.
          const after = await getWorkbenchState(seeded.experimentSlug);
          const wrongCarrier = after.state.evaluators.filter(
            (evaluator) =>
              evaluator.comparison !== undefined && !evaluator.evaluatorType.includes("compare"),
          );
          expect(
            wrongCarrier,
            "an evaluator that cannot be a standalone comparison column is carrying a comparison config",
          ).toEqual([]);

          // Layer 1 last: the conversation itself, graded against the loop
          // rubric plus the two criteria about where the work happened.
          expect(result.success).toBe(true);
        } finally {
          watcher.stop();
          await tab.close();
        }
      },
      LIVE_LOOP_TIMEOUT_MS,
    );
  });

  describe("when a comparison config is put on an evaluator that cannot own one", () => {
    /** @scenario The save boundary refuses a comparison config in the dispatch's own words */
    it("refuses the save and the dispatch with the same wording", async () => {
      const seeded = await seedOptimizationWorkbench({
        name: "comparison-refusal",
        rows: 4,
        goldenStyle: "label",
        withEvaluator: true,
      });
      const before = await getWorkbenchState(seeded.experimentSlug);

      // The save boundary. `exact_match` grades one column against a golden; it can
      // never be a column that judges other columns against each other.
      const state = before.state;
      const evaluatorWithComparisonOnExactMatch = {
        id: "evaluator-wrong-comparison",
        evaluatorType: "langevals/exact_match",
        inputs: [
          { identifier: "output", type: "str" },
          { identifier: "expected_output", type: "str" },
        ],
        mappings: {},
        comparison: {
          variants: [seeded.baselineTargetId],
          hasGoldenAnswer: false,
          includeMetrics: [],
          randomizeOrder: true,
        },
      };
      state.evaluators.push(evaluatorWithComparisonOnExactMatch);
      const refused = await request({
        method: "PUT",
        path: `/api/experiments/${seeded.experimentSlug}/workbench-state`,
        body: { state, expectedVersion: before.version },
      });
      expect(refused.status).toBe(400);
      // Parsed rather than matched as a substring: the refusal quotes the field
      // name, and those quotes come back escaped inside the JSON body.
      const body = (await refused.json()) as {
        code?: string;
        meta?: { issues?: { path?: string; message?: string }[] };
      };
      expect(body.code).toBe("experiment_invalid_workbench_state");
      expect(
        (body.meta?.issues ?? []).map((issue) => issue.message),
        `the refusal did not carry the shared wording: ${JSON.stringify(body)}`,
      ).toContainEqual(expect.stringContaining(COMPARISON_COLUMN_REFUSAL));

      // The dispatch boundary, which refuses BEFORE anything reaches the stream, so
      // a page never sees the action at all. Same schema the UI-action service
      // parses the payload with.
      const parsed = addEvaluatorPayloadSchema.safeParse({
        evaluatorType: "langevals/exact_match",
        name: "exact match",
        comparison: { variants: [seeded.baselineTargetId] },
      });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.map((issue) => issue.message)).toContain(
        COMPARISON_COLUMN_REFUSAL,
      );
    });
  });
});
