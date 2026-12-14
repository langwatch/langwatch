import { describe, expect, it } from "vitest";

import { TurnRunner, type SessionLike } from "./runner.js";
import { ProtocolWriter } from "./writer.js";

/** A session whose prompt runs until released, reporting streaming meanwhile, as pi does. */
function makeSteerableSession() {
  const delivered: { via: "steer" | "followUp"; text: string }[] = [];
  let release: (() => void) | undefined;
  const session: SessionLike = {
    agent: { state: { messages: [] as unknown[] } },
    isStreaming: false,
    prompt: () =>
      new Promise<void>((resolve) => {
        session.isStreaming = true;
        release = () => {
          session.isStreaming = false;
          resolve();
        };
      }),
    abort: async () => release?.(),
    steer: async (text) => {
      delivered.push({ via: "steer", text });
    },
    followUp: async (text) => {
      delivered.push({ via: "followUp", text });
    },
  };
  return { session, delivered, finish: () => release?.() };
}

function makeRunner(session: SessionLike): TurnRunner {
  const writer = new ProtocolWriter((_chunk, callback) => {
    callback();
    return true;
  });
  return new TurnRunner({
    session,
    writer,
    composeSystem: () => "system",
    applySystemPrompt: () => undefined,
    warn: () => undefined,
  });
}

/** Lets the runner's chained turn reach its prompt call. */
async function untilStreaming(session: SessionLike): Promise<void> {
  for (let i = 0; i < 50 && !session.isStreaming; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("TurnRunner.steerTurn", () => {
  describe("when the named turn is streaming", () => {
    /** @scenario A steer reaches the streaming turn before its next model call */
    it("hands the text to pi's steer", async () => {
      const { session, delivered, finish } = makeSteerableSession();
      const runner = makeRunner(session);
      const turn = runner.submitTurn({ type: "turn", turnId: "t1", prompt: "count EU orders" });
      await untilStreaming(session);

      const via = await runner.steerTurn({ turnId: "t1", text: "use US instead" });

      expect(via).toBe("steer");
      expect(delivered).toEqual([{ via: "steer", text: "use US instead" }]);
      finish();
      await turn;
    });
  });

  describe("when no turn is running", () => {
    /** @scenario A steer for a turn that is not streaming is queued as a follow-up */
    it("queues the text with pi's followUp", async () => {
      const { session, delivered } = makeSteerableSession();
      const runner = makeRunner(session);

      const via = await runner.steerTurn({ turnId: "t1", text: "and the US too" });

      expect(via).toBe("followUp");
      expect(delivered).toEqual([{ via: "followUp", text: "and the US too" }]);
    });
  });

  describe("when another turn is streaming", () => {
    it("queues the text rather than steering a turn it was not meant for", async () => {
      const { session, delivered, finish } = makeSteerableSession();
      const runner = makeRunner(session);
      const turn = runner.submitTurn({ type: "turn", turnId: "t2", prompt: "something else" });
      await untilStreaming(session);

      const via = await runner.steerTurn({ turnId: "t1", text: "stale" });

      expect(via).toBe("followUp");
      expect(delivered).toEqual([{ via: "followUp", text: "stale" }]);
      finish();
      await turn;
    });
  });
});
