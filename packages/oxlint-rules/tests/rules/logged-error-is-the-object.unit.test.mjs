import { afterAll, describe, expect, it } from "vitest";

import { loggedErrorIsTheObjectRule } from "../../src/index.mjs";
import { createFixtureWorkspace, runRule } from "../../src/testing.mjs";

const SERVICE = "modules/agent/process/src/services/agent.service.ts";

const workspace = createFixtureWorkspace({
  features: { agent: { layoutVersion: 0, roles: { process: {} } } },
});

afterAll(() => workspace.cleanup());

function report(lines, filename = SERVICE) {
  const code = lines.join("\n");
  const found = runRule(loggedErrorIsTheObjectRule, { code, cwd: workspace.cwd, filename });

  return found.map((entry) => [entry.messageId, entry.line]);
}

describe("given production code", () => {
  describe("when a log field holds the error's message", () => {
    /** @scenario "An error's message in a log field is refused" */
    it("reports each field", () => {
      expect(
        report([
          'logger.warn({ error: error.message }, "failed");',
          'this.logger.error({ id, err: String(err) }, "failed");',
          "deps.appLogger.info({ error: error instanceof Error ? error.message : String(error) });",
          "log.debug({ cause: failure.cause?.message ?? null });",
        ]),
      ).toEqual([
        ["errorText", 1],
        ["errorText", 2],
        ["errorText", 3],
        ["errorText", 4],
      ]);
    });
  });

  describe("when the field is a constant made from the message", () => {
    /** @scenario "A constant that holds the error's message is refused" */
    it("reports the field", () => {
      expect(
        report([
          "const detail = error instanceof Error ? error.message : String(error);",
          'logger.warn({ detail }, "failed");',
        ]),
      ).toEqual([["errorText", 2]]);
    });
  });

  describe("when a catch block names the error something else", () => {
    /** @scenario "A caught value under any name is refused" */
    it("reports the field", () => {
      expect(
        report([
          "try { run(); } catch (problem) {",
          "  logger.warn({ note: problem.message });",
          "}",
        ]),
      ).toEqual([["errorText", 2]]);
    });
  });

  describe("when the log sentence holds the error", () => {
    /** @scenario "An error's message in the log sentence is refused" */
    it("reports each sentence", () => {
      expect(
        report([
          "logger.warn(`failed: ${error.message}`);",
          "logger.warn({ id }, `failed: ${error}`);",
          'logger.warn({ id }, "failed: " + error.message.slice(0, 200));',
          "logger.warn(error.toString());",
        ]),
      ).toEqual([
        ["errorText", 1],
        ["errorText", 2],
        ["errorText", 3],
        ["errorText", 4],
      ]);
    });
  });

  describe("when the log call is given the error itself", () => {
    /** @scenario "The error itself is allowed" */
    it("reports nothing", () => {
      expect(
        report([
          'logger.warn({ error }, "failed");',
          'logger.warn({ err: cause, name: error.name, code: error.code }, "failed");',
          "logger.warn({ errorLength: error.message.length }, `failed for ${id}`);",
          "logger.warn({ message: event.message }, String(count));",
        ]),
      ).toEqual([]);
    });
  });

  describe("when the error was built a line above", () => {
    /** @scenario "The sentence of an error built on the spot is allowed" */
    it("reports nothing", () => {
      expect(
        report([
          "const error = new AgentMisconfiguredError(problem);",
          "logger.error({ problem }, `${error.message}; skipped until fixed`);",
        ]),
      ).toEqual([]);
    });
  });

  describe("when the message goes somewhere else than a log", () => {
    /** @scenario "A message outside a log call is not governed" */
    it("reports nothing", () => {
      expect(
        report([
          "const answer = { error: error.message };",
          "dialog.error({ text: error.message });",
          "logger.child({ error: error.message });",
        ]),
      ).toEqual([]);
    });
  });
});

describe("given a test file or a published SDK", () => {
  describe("when it logs an error's message", () => {
    /** @scenario "Tests and published SDKs are not governed" */
    it("reports nothing", () => {
      const lines = ["logger.warn({ error: error.message });"];

      expect(report(lines, "modules/agent/process/src/__tests__/agent.unit.test.ts")).toEqual([]);
      expect(report(lines, "sdks/typescript/src/agent/client.ts")).toEqual([]);
    });
  });
});
