import { describe, expect, it, vi } from "vitest";

import { holdsForeignText } from "../ai-sdk-error.ts";
import { createLoggerFactory } from "../logger.ts";
import { withholdWhere } from "../withheld-error.ts";

const KEY = "sk-zq7marka";

function logged(
  error: unknown,
  holds: (text: string) => boolean = (text) => text.includes(KEY),
): string {
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const logger = createLoggerFactory({ environment: "test", level: "debug" }).createLogger(
    "withheld",
  );
  logger.warn({ error: withholdWhere({ error, holds }) }, "failed");
  const written = stdout.mock.calls.map(([chunk]) => String(chunk)).join("");
  stdout.mockRestore();

  return written;
}

/** A handled error keeps the errors under it in a list. */
class HandledRefusal extends TypeError {
  readonly reasons = [new Error("refused", { cause: new Error(`bad key ${KEY}`) })];
}

/** Its sentence was cleaned after the stack was written, which Node does when it is first read. */
const cleaned = new TypeError(`refused ${KEY}`);
const writtenStack = cleaned.stack;
cleaned.message = "refused";

/** The line that holds the key reads like a call site, without the spaces before one. */
const likeAFrame = new TypeError("refused");
likeAFrame.stack = `TypeError: refused\nat noon with ${KEY}\n    at open (/app/refuse.ts:1:1)`;

describe("given a thrown value that goes into a log line", () => {
  describe("when its sentence, or the one under it, holds a key", () => {
    /** @scenario "An evaluator's error that holds a key is logged without its sentence" */
    it.each([
      ["its own", new TypeError(`refused ${KEY}`)],
      ["its stack's", cleaned],
      ['its stack\'s, in a line that starts with "at"', likeAFrame],
      ["its cause's", new TypeError("refused", { cause: new Error(`bad key ${KEY}`) })],
      ["a reason's", new HandledRefusal("refused")],
      [
        "an aggregate's",
        new TypeError("refused", { cause: new AggregateError([new Error(`bad key ${KEY}`)]) }),
      ],
    ])("withholds %s and keeps the type", (_whose, error) => {
      const line = logged(error);

      expect(line).toContain('"type":"TypeError"');
      expect(line).not.toContain(KEY);
    });
  });

  describe("when only its stack still holds the key", () => {
    /** @scenario "An evaluator's error that holds a key is logged without its sentence" */
    it("withholds it for what the stack says", () => {
      expect(writtenStack).toContain(KEY);
      expect(cleaned.message).not.toContain(KEY);
      expect(cleaned.stack).toBe(writtenStack);
      expect(
        holdsForeignText(withholdWhere({ error: cleaned, holds: (t) => t.includes(KEY) })),
      ).toBe(true);
    });
  });

  describe("when no sentence holds one", () => {
    /** @scenario "An evaluator's error that holds a key is logged without its sentence" */
    it("keeps the sentence", () => {
      expect(logged(new Error("division by zero"))).toContain("division by zero");
    });

    /** @scenario "An evaluator's error that holds a key is logged without its sentence" */
    it("keeps the sentence of an error thrown from a file named after a key", () => {
      const error = new Error("division by zero");
      error.stack = `Error: division by zero\n    at open (/app/api-key.service.ts:120:15)`;

      const line = logged(error, (text) => /api-key\S*:\d/.test(text));

      expect(line).toContain('"message":"division by zero"');
    });
  });

  describe("when its stack holds a very long run of newlines", () => {
    it("reads the text around them, and quickly", () => {
      const run = "\n".repeat(200_000);
      const error = new Error("refused");
      error.stack = `Error: refused${run}${KEY}${run}    at open (/app/refuse.ts:1:1)`;
      const read: string[] = [];
      const startedAt = performance.now();

      withholdWhere({ error, holds: (text) => read.push(text) === 0 });

      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(read.at(-1)).toContain(KEY);
      expect(read.at(-1)).not.toContain("refuse.ts");
    });
  });

  describe("when the value is no error", () => {
    it("withholds it, since nothing says whose text it is", () => {
      expect(logged("my card is blocked")).not.toContain("my card is blocked");
    });
  });
});
