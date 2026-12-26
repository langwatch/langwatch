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
          'logger.error({ error, stack: (error as Error).stack }, "failed");',
          'logger.warn({ firstError: result.errors[0]?.message }, "refused");',
          'logger.warn({ notes: [result.reason.message] }, "refused");',
          'this.diagnostics.warn("refused", { error: error.message });',
        ]),
      ).toEqual([
        ["errorText", 1],
        ["errorText", 2],
        ["errorText", 3],
        ["errorText", 4],
        ["errorText", 5],
        ["errorText", 6],
        ["errorText", 7],
        ["errorText", 8],
      ]);
    });
  });

  describe("when a function of the same file turns the error into text", () => {
    /** @scenario "A helper that returns the error's message is refused" */
    it("reports each field it fills, whatever shape the helper has", () => {
      expect(
        report([
          "function errorText(error: unknown): string {",
          "  if (error instanceof Error) return error.message;",
          "  return String(error);",
          "}",
          "const factsOf = (cause) => ({ message: cause.message });",
          "const nameOf = (error) => (error instanceof Error ? error.name : typeof error);",
          "const safeOf = (error) => redacted(error.message);",
          'logger.warn({ error: errorText(error) }, "failed");',
          'logger.warn({ error: factsOf(error) }, "failed");',
          'logger.warn({ name: nameOf(error), text: safeOf(error) }, "failed");',
        ]),
      ).toEqual([
        ["errorText", 8],
        ["errorText", 9],
      ]);
    });
  });

  describe("when the helper's parameter is named like no error", () => {
    /** @scenario "A helper that returns the error's message is refused" */
    it("reports the call that gives it an error, never one that gives it an event", () => {
      expect(
        report([
          "const textOf = (thrown_value) => thrown_value.message;",
          'logger.warn({ note: textOf(error) }, "failed");',
          'logger.warn({ note: textOf(event) }, "received");',
        ]),
      ).toEqual([["errorText", 2]]);
    });
  });

  describe("when the message was taken out of the error by destructuring", () => {
    /** @scenario "A constant that holds the error's message is refused" */
    it("reports it under its own or another name, never the name or the code", () => {
      expect(
        report([
          "const { message, code } = error;",
          "const { message: detail = '' } = failure.cause;",
          "const { message: text } = event;",
          'logger.warn({ message }, "failed");',
          'logger.warn({ detail }, "failed");',
          'logger.warn({ code, text }, "failed");',
          "try { run(); } catch ({ message: said, name }) {",
          '  logger.warn({ said }, "failed");',
          '  logger.warn({ name }, "failed");',
          "}",
        ]),
      ).toEqual([
        ["errorText", 4],
        ["errorText", 5],
        ["errorText", 8],
      ]);
    });
  });

  describe("when the fields are a constant object", () => {
    /** @scenario "A constant that holds the error's message is refused" */
    it("reports the object, and the object spread into another", () => {
      expect(
        report([
          "const fields = { id, detail: error.message };",
          "const plain = { id, error };",
          'logger.warn(fields, "failed");',
          'logger.warn({ ...fields, attempt }, "failed");',
          'logger.warn({ ...plain, attempt }, "failed");',
        ]),
      ).toEqual([
        ["errorText", 3],
        ["errorText", 4],
      ]);
    });
  });

  describe("when the message is bound to a child logger", () => {
    /** @scenario "An error's message bound to a child logger is refused" */
    it("reports the field, as every later line holds it", () => {
      expect(
        report([
          "const child = logger.child({ projectId, detail: error.message });",
          "child.setBindings({ id });",
          "logger.setBindings({ detail: String(error) });",
        ]),
      ).toEqual([
        ["errorText", 1],
        ["errorText", 3],
      ]);
    });
  });

  describe("when the message is only compared", () => {
    /** @scenario "The error itself is allowed" */
    it("reports the text that is joined, never the comparison", () => {
      expect(
        report([
          'logger.warn({ isTimeout: error.message === "timeout" }, "failed");',
          'logger.warn({ note: "failed: " + error.message }, "failed");',
          "logger.warn({ id }, `refused: ${refusal.reason}`);",
        ]),
      ).toEqual([["errorText", 2]]);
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

    /** @scenario "The sentence of an error built on the spot is allowed" */
    it("reports nothing when a helper reads it, and the caught error given to the same helper", () => {
      expect(
        report([
          "const textOf = (error) => error.message;",
          "const shortOf = (error) => textOf(error);",
          'const built = new Error("configured limit");',
          'logger.warn({ note: textOf(built), short: shortOf(built) }, "refused");',
          'logger.warn({ note: textOf(new Error("limit")) }, "refused");',
          "try { run(); } catch (error) {",
          '  logger.warn({ note: shortOf(error) }, "failed");',
          "}",
        ]),
      ).toEqual([["errorText", 7]]);
    });
  });

  describe("when a span is given the error's message", () => {
    /** @scenario "An error's message on a span is refused" */
    it("reports the attribute and the event, never the error's type", () => {
      expect(
        report([
          'span.setAttribute("error.message", error.message);',
          'input.otelSpanRef?.addEvent("failed", { "error.message": String(error) });',
          'span.setAttribute("error.type", error.name);',
          "row.setAttribute(error.message);",
        ]),
      ).toEqual([
        ["spanErrorText", 1],
        ["spanErrorText", 2],
      ]);
    });
  });

  describe("when a span's status is given the error's message", () => {
    /** @scenario "An error's message on a span is refused" */
    it("reports it, unless the span records the error itself", () => {
      expect(
        report([
          "function fail(error) { span.setStatus({ code: ERROR, message: error.message }); }",
          "function named(error) { span.setStatus({ code: ERROR, message: error.name }); }",
          "function recorded(error) {",
          "  span.recordException(error);",
          "  span.setStatus({ code: ERROR, message: error.message });",
          "}",
          "function elsewhere(error) {",
          "  auditSpan.recordException(error);",
          "  // span.recordException(error) happens in the caller",
          "  const later = () => span.recordException(error);",
          "  span.setStatus({ code: ERROR, message: error.message });",
          "}",
          "function optional(error) {",
          "  if (error) input.span?.recordException(error);",
          "  input.span?.setStatus({ code: ERROR, message: error.message });",
          "}",
        ]),
      ).toEqual([
        ["spanErrorText", 1],
        ["spanErrorText", 11],
      ]);
    });
  });

  describe("when the span recorded one error and its status names one", () => {
    /** @scenario "An error's message on a span is refused" */
    it("reports the message of any other error", () => {
      expect(
        report([
          "function other(error) {",
          '  span.recordException(new Error("local failure"));',
          "  span.setStatus({ code: ERROR, message: error.message });",
          "}",
          "function under(error) {",
          "  span.recordException(error);",
          "  span.setStatus({ code: ERROR, message: error.cause.message });",
          "}",
          "function shadowed(error) {",
          "  span.recordException(error);",
          "  try { flush(); } catch (error) {",
          "    span.setStatus({ code: ERROR, message: error.message });",
          "  }",
          "}",
        ]),
      ).toEqual([
        ["spanErrorText", 3],
        ["spanErrorText", 7],
        ["spanErrorText", 12],
      ]);
    });

    /** @scenario "An error's message on a span is refused" */
    it("allows the message of that error, whichever way it is written", () => {
      expect(
        report([
          "const textOf = (error) => (error instanceof Error ? error.message : String(error));",
          "function narrowed(error) {",
          "  span.recordException(error instanceof Error ? error : String(error));",
          "  span.setStatus({ code: ERROR, message: textOf(error) });",
          "}",
          "function kept(error) {",
          "  const { message } = error;",
          "  span.setStatus({ code: ERROR, message });",
          "  span.recordException(error as Error);",
          "}",
          "function refused(result) {",
          "  span.recordException(result.reason);",
          "  span.setStatus({ code: ERROR, message: result.reason.message });",
          "}",
        ]),
      ).toEqual([]);
    });
  });

  describe("when a log field holds input nothing has read", () => {
    /** @scenario "Input or an answer as it arrived is refused in a log line" */
    it("reports the field, never its length", () => {
      expect(
        report([
          'logger.warn({ raw }, "malformed");',
          'logger.warn({ error, body: rawBody }, "malformed");',
          'logger.info({ upstreamMessage: message }, "refused");',
          'logger.warn({ rawLength: raw.length, upstream: "openai" }, "malformed");',
        ]),
      ).toEqual([
        ["unreadText", 1],
        ["unreadText", 2],
        ["unreadText", 3],
      ]);
    });
  });

  describe("when the message goes somewhere else than a log", () => {
    /** @scenario "A message outside a log call is not governed" */
    it("reports nothing", () => {
      expect(
        report([
          "const answer = { error: error.message };",
          "dialog.error({ text: error.message });",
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
