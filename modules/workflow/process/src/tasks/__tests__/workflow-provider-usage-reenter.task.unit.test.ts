/**
 * The operator's re-entry: a logged "not written to the ledger" line handed to the worker again,
 * under the request id it names. Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import type { GatewayProviderUsage } from "@langwatch/gateway-contract";
import { describe, expect, it } from "vitest";

import { WorkflowProviderUsageReenterTask } from "../workflow-provider-usage-reenter.task.ts";

const REQUEST_ID = "workflow:trace-1:wf-1:llm_call:openai/gpt-5-mini";

/** The line the run logged, as the log store returns it: the entry's figures beside pino's own. */
const loggedLine = JSON.stringify({
  level: "error",
  time: "2026-12-03T23:09:19.412Z",
  name: "langwatch:workflows:provider-spend",
  requestId: REQUEST_ID,
  projectId: "project-1",
  model: "openai/gpt-5-mini",
  requestType: "workflow",
  usage: { input_tokens: 1000, output_tokens: 300, cache_read_input_tokens: 200 },
  durationMs: 450,
  occurredAt: Date.UTC(2026, 11, 3, 23, 9, 19),
  error: { type: "Error", message: "timed out fetching a new connection from the pool" },
  msg: "workflow provider usage not written to the ledger",
});

function harness() {
  const handedOff: GatewayProviderUsage[] = [];
  const task = WorkflowProviderUsageReenterTask.create({
    handOff: {
      requestWrite: ({ entry }) => {
        handedOff.push(entry);
        return Promise.resolve();
      },
    },
  });
  const run = (...args: string[]) => task.run({ args, signal: new AbortController().signal });
  return { run, handedOff };
}

describe("the workflow-provider-usage-reenter task", () => {
  describe("given the log line of a usage that was not written to the ledger", () => {
    /** @scenario "An operator re-enters dropped usage from its log line by request id" */
    it("hands the usage to the worker under the request id the line names", async () => {
      const { run, handedOff } = harness();

      await run(loggedLine);

      expect(handedOff).toEqual([
        expect.objectContaining({
          requestId: REQUEST_ID,
          projectId: "project-1",
          model: "openai/gpt-5-mini",
          requestType: "workflow",
          durationMs: 450,
          occurredAt: Date.UTC(2026, 11, 3, 23, 9, 19),
          usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
        }),
      ]);
    });
  });

  describe("given a line that is not a workflow usage entry", () => {
    /** @scenario "An operator re-enters dropped usage from its log line by request id" */
    it("refuses it by code and re-enters none of the lines", async () => {
      const { run, handedOff } = harness();
      const evaluation = JSON.stringify({ ...JSON.parse(loggedLine), requestId: "eval:1" });

      await expect(run(loggedLine, evaluation)).rejects.toMatchObject({
        code: "validation_error",
      });
      await expect(run("not json")).rejects.toMatchObject({ code: "validation_error" });
      await expect(run()).rejects.toMatchObject({ code: "validation_error" });
      expect(handedOff).toEqual([]);
    });
  });
});
