/**
 * A rejected AUTH carries the Redis password in `command.args`. These tests
 * read the emitted line through the real serializer map and check the password
 * never lands in it, under every key the platform logs an error with.
 */

import { Writable } from "node:stream";

import pino from "pino";
import { describe, expect, it } from "vitest";

import { NODE_LOG_SERIALIZERS } from "../logger";

function captureLines(run: (logger: pino.Logger) => void): string[] {
  const chunks: string[] = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(String(chunk));
      cb();
    },
  });
  const logger = pino({ level: "debug", serializers: NODE_LOG_SERIALIZERS }, sink);
  run(logger);
  return chunks.join("").split("\n").filter(Boolean);
}

/** The error ioredis emits when the server rejects the password. */
function wrongPassError(): Error {
  return Object.assign(new Error("WRONGPASS invalid username-password pair or user is disabled."), {
    name: "ReplyError",
    command: { name: "auth", args: ["s3cret-redis-password"] },
  });
}

describe("Redis credentials in logged errors", () => {
  describe("when a failed AUTH is logged as an error", () => {
    /** @scenario "the Redis password never reaches the logs" */
    it("redacts the command arguments and keeps the message", () => {
      const [line] = captureLines((logger) =>
        logger.error({ error: wrongPassError() }, "redis error"),
      );

      expect(line).not.toContain("s3cret-redis-password");
      const record = JSON.parse(line ?? "{}");
      expect(record.error.command).toEqual({
        name: "auth",
        args: ["[redacted]"],
      });
      expect(record.error.message).toContain("WRONGPASS");
    });
  });

  describe("when a failed AUTH reaches the unhandled-rejection handler", () => {
    /** @scenario "the Redis password never reaches the logs" */
    it("redacts it under the reason key too", () => {
      const [line] = captureLines((logger) =>
        logger.fatal({ reason: wrongPassError() }, "unhandled rejection detected"),
      );

      expect(line).not.toContain("s3cret-redis-password");
      expect(JSON.parse(line ?? "{}").reason.message).toContain("WRONGPASS");
    });
  });

  describe("when the server renamed AUTH and echoes its arguments", () => {
    it("redacts the password from the message and the stack", () => {
      const error = Object.assign(
        new Error("ERR unknown command 'AUTH', with args beginning with: 's3cret-redis-password' "),
        { command: { name: "auth", args: ["s3cret-redis-password"] } },
      );
      const [line] = captureLines((logger) => logger.error({ error }, "redis error"));

      expect(line).not.toContain("s3cret-redis-password");
      expect(JSON.parse(line ?? "{}").error.message).toContain("unknown command 'AUTH'");
    });
  });

  describe("when the echoed arguments are cut short or rewritten", () => {
    it("removes the whole echoed list, so a partial password does not survive", () => {
      const password = `p${"x".repeat(200)}\r\nend`;
      const error = Object.assign(
        new Error(
          `ERR unknown command 'AUTH', with args beginning with: 'default' '${"p".concat("x".repeat(110))}' `,
        ),
        { command: { name: "auth", args: ["default", password] } },
      );
      const [line] = captureLines((logger) => logger.error({ error }, "redis error"));

      expect(line).not.toContain("x".repeat(20));
      expect(JSON.parse(line ?? "{}").error.message).toBe(
        "ERR unknown command 'AUTH', with args beginning with: [redacted]",
      );
    });
  });

  describe("when the AUTH username is a common word", () => {
    it("masks only the password, not the username elsewhere in the text", () => {
      const error = Object.assign(new Error("WRONGPASS for the default user"), {
        command: { name: "auth", args: ["default", "s3cret-redis-password"] },
      });
      const [line] = captureLines((logger) => logger.error({ error }, "redis error"));

      expect(JSON.parse(line ?? "{}").error.message).toBe("WRONGPASS for the default user");
    });
  });

  describe("when HELLO carries AUTH", () => {
    it("redacts every argument", () => {
      const error = Object.assign(new Error("WRONGPASS"), {
        command: { name: "hello", args: [3, "AUTH", "default", "pw-in-hello"] },
      });
      const [line] = captureLines((logger) => logger.error({ error }, "redis error"));

      expect(line).not.toContain("pw-in-hello");
    });
  });

  describe("when another command fails", () => {
    /** @scenario "A failed Redis command is logged without what it wrote" */
    it("keeps its key and drops what it wrote", () => {
      const error = Object.assign(
        new Error("ERR unknown command 'publish', with args beginning with: 'updates' 'zq7marka' "),
        { command: { name: "publish", args: ["updates", "zq7marka"] } },
      );
      const [line] = captureLines((logger) => logger.error({ error }, "redis error"));

      expect(JSON.parse(line ?? "{}").error.command).toEqual({
        name: "publish",
        args: ["updates", "[redacted]"],
      });
      expect(line).not.toContain("zq7marka");
    });

    /** @scenario "A failed Redis command is logged without what it wrote" */
    it.each([
      ["evalsha", ["a1b2", "1", "queue:p1", "zq7marka"], [2, "queue:p1"]],
      ["eval", ["return(zq7marka)", 2, "queue:p1", "queue:p2", "zq7marka"], [2, "queue:p1"]],
      ["evalsha", ["a1b2", "0", "zq7marka"], []],
      ["set", ["k".repeat(200), "zq7marka"], [0, "k".repeat(200)]],
      ["set", [`${"k".repeat(193)}zq7marka`, "1"], []],
      ["set", ["said zq7marka", "1"], []],
    ])("shows the key of %s %j and nothing else", (name, args, [keyAt, key]) => {
      const error = Object.assign(new Error("ERR it failed"), { command: { name, args } });
      const [line] = captureLines((logger) => logger.error({ error }, "redis error"));

      expect(JSON.parse(line ?? "{}").error.command).toEqual({
        name,
        args: args.map((_arg, at) => (at === keyAt ? key : "[redacted]")),
      });
      expect(line).not.toContain("zq7marka");
    });
  });
});
