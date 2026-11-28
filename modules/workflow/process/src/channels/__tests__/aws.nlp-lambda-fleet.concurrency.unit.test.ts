/**
 * @vitest-environment node
 * A runner's reserved concurrency, as the fleet channel reads and writes it on Lambda: zero stops
 * it, clearing the reservation lets it run again, and a function that is gone is an absence.
 */
import {
  DeleteFunctionConcurrencyCommand,
  GetFunctionConcurrencyCommand,
  PutFunctionConcurrencyCommand,
} from "@aws-sdk/client-lambda";
import { describe, expect, it } from "vitest";

import { AwsNlpLambdaFleetChannel } from "../aws.nlp-lambda-fleet.channel.ts";

class NotFound extends Error {
  override readonly name = "ResourceNotFoundException";
}

/** A Lambda account holding these functions, each with its reservation (undefined = none). */
function account(functions: Record<string, number | undefined>) {
  const reserved = new Map(Object.entries(functions));
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const lambda = {
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      const name = String(command.input.FunctionName);
      if (!reserved.has(name)) return Promise.reject(new NotFound());
      if (command instanceof GetFunctionConcurrencyCommand) {
        return Promise.resolve({ ReservedConcurrentExecutions: reserved.get(name) });
      }
      if (command instanceof PutFunctionConcurrencyCommand) {
        reserved.set(name, Number(command.input.ReservedConcurrentExecutions));
        return Promise.resolve({});
      }
      if (command instanceof DeleteFunctionConcurrencyCommand) {
        reserved.set(name, undefined);
        return Promise.resolve({});
      }
      return Promise.reject(new Error(`unexpected ${command.constructor.name}`));
    },
  } as never;
  const logs = { send: () => Promise.resolve({}) } as never;

  return { reserved, sent, fleet: AwsNlpLambdaFleetChannel.create({ lambda, logs }) };
}

describe("AwsNlpLambdaFleetChannel reserved concurrency", () => {
  describe("given a function with no reservation", () => {
    /** @scenario "The runner fleet reads and writes reserved concurrency" */
    it("reads it as unreserved, and setting zero sends PutFunctionConcurrency with 0", async () => {
      const { fleet, reserved, sent } = account({ "langwatch_nlp-p1": undefined });

      expect(await fleet.getReservedConcurrency({ functionName: "langwatch_nlp-p1" })).toEqual({
        kind: "unreserved",
      });
      const found = await fleet.setReservedConcurrency({
        functionName: "langwatch_nlp-p1",
        reserved: 0,
      });

      expect(found).toBe(true);
      expect(reserved.get("langwatch_nlp-p1")).toBe(0);
      expect(sent.at(-1)).toEqual({
        name: "PutFunctionConcurrencyCommand",
        input: { FunctionName: "langwatch_nlp-p1", ReservedConcurrentExecutions: 0 },
      });
    });
  });

  describe("given a function stopped at zero", () => {
    /** @scenario "The runner fleet reads and writes reserved concurrency" */
    it("reads it as reserved at 0, and clearing sends DeleteFunctionConcurrency", async () => {
      const { fleet, reserved, sent } = account({ "langwatch_nlp-p1": 0 });

      expect(await fleet.getReservedConcurrency({ functionName: "langwatch_nlp-p1" })).toEqual({
        kind: "reserved",
        reserved: 0,
      });
      expect(await fleet.clearReservedConcurrency({ functionName: "langwatch_nlp-p1" })).toBe(true);

      expect(reserved.get("langwatch_nlp-p1")).toBeUndefined();
      expect(sent.at(-1)).toEqual({
        name: "DeleteFunctionConcurrencyCommand",
        input: { FunctionName: "langwatch_nlp-p1" },
      });
    });
  });

  describe("given a function that does not exist", () => {
    /** @scenario "The runner fleet reads and writes reserved concurrency" */
    it("answers it as absent on every call instead of raising", async () => {
      const { fleet } = account({});

      expect(await fleet.getReservedConcurrency({ functionName: "langwatch_nlp-gone" })).toEqual({
        kind: "absent",
      });
      expect(
        await fleet.setReservedConcurrency({ functionName: "langwatch_nlp-gone", reserved: 0 }),
      ).toBe(false);
      expect(await fleet.clearReservedConcurrency({ functionName: "langwatch_nlp-gone" })).toBe(
        false,
      );
    });
  });
});
