/**
 * The operator's re-entry through the real hand-off and pipeline on a memory eventing runtime:
 * a logged line handed over twice is one outbox write and one ledger write.
 * Spec: modules/workflow/specs/workflow-provider-spend.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, describe, expect, it } from "vitest";

import {
  PROJECT_ID,
  REQUEST_ID,
  worker,
} from "../../eventing/__tests__/fixtures/workflow-provider-spend.fixtures.ts";
import { WorkflowProviderUsageReenterTask } from "../workflow-provider-usage-reenter.task.ts";

/** The line the run logged, as the log store returns it: the entry's figures beside pino's own. */
const loggedLine = JSON.stringify({
  level: "error",
  time: "2026-01-15T10:00:00.000Z",
  name: "langwatch:workflows:provider-spend",
  requestId: REQUEST_ID,
  projectId: PROJECT_ID,
  model: "openai/gpt-5-mini",
  requestType: "workflow",
  usage: { input_tokens: 1000, output_tokens: 300, cache_read_input_tokens: 200 },
  durationMs: 450,
  occurredAt: Date.UTC(2026, 0, 15, 10, 0, 0),
  error: { type: "Error", message: "timed out fetching a new connection from the pool" },
  msg: "workflow provider usage not written to the ledger",
});

const open: ReturnType<typeof worker>[] = [];

function harness() {
  const spend = worker({ ledgerAnswers: ["recorded"] });
  open.push(spend);
  const { logger, lines } = createTestLogger();
  const task = WorkflowProviderUsageReenterTask.create({ handOff: spend.handOff, logger });
  const run = (...args: string[]) => task.run({ args, signal: new AbortController().signal });
  return { spend, run, lines };
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((opened) => opened.stop()));
});

describe("the workflow-provider-usage-reenter task", () => {
  describe("given the log line of a usage that was not written to the ledger", () => {
    /** @scenario "An operator re-enters dropped usage from its log line by request id" */
    it("writes it to the ledger once under its request id, however often it is re-entered", async () => {
      const { spend, run, lines } = harness();

      await run(loggedLine);
      await spend.firstAttempt();
      await run(loggedLine);
      await spend.stop();

      expect(spend.ledger.recorded).toEqual([
        expect.objectContaining({
          requestId: REQUEST_ID,
          projectId: PROJECT_ID,
          model: "openai/gpt-5-mini",
          requestType: "workflow",
          durationMs: 450,
          occurredAt: Date.UTC(2026, 0, 15, 10, 0, 0),
          usage: expect.objectContaining({ input_tokens: 1000, output_tokens: 300 }),
        }),
      ]);
      const messages = await spend.messages();
      expect(messages.map((message) => message.status)).toEqual(["dispatched"]);
      expect(
        lines.filter((line) => line.requestId === REQUEST_ID && line.msg?.includes("Ops")),
      ).toHaveLength(2);
    });
  });

  describe("given a line that is not a workflow usage entry", () => {
    /** @scenario "An operator re-enters dropped usage from its log line by request id" */
    it("refuses it by code and re-enters none of the lines", async () => {
      const { spend, run } = harness();
      const evaluation = JSON.stringify({ ...JSON.parse(loggedLine), requestId: "eval:1" });

      await expect(run(loggedLine, evaluation)).rejects.toMatchObject({
        code: "validation_error",
      });
      await expect(run("not json")).rejects.toMatchObject({ code: "validation_error" });
      await expect(run()).rejects.toMatchObject({ code: "validation_error" });
      expect(await spend.messages()).toEqual([]);
    });
  });
});
