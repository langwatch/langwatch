/**
 * The child's own call to a connected agent over the relay route: session echoing per thread,
 * @vitest-environment node
 * @see specs/agents/connected-agents.feature
 */

import { relayCallBodySchema } from "@langwatch/agent-contract";
import { createLogger } from "@langwatch/observability";
import type { ConnectedAgentData } from "@langwatch/scenario-contract";
import { describe, expect, it } from "vitest";

import {
  ConnectedAgentCallError,
  HttpSerializedConnectedAgentChannel,
} from "../channels/http/http.serialized-connected-agent.channel.ts";
import type { ServedInstance } from "../channels/serialized-agent.channel.ts";

const config: ConnectedAgentData = {
  type: "connected",
  agentId: "agent_connected",
  endpoint: "http://app:5560/",
  timeoutMs: 1_000,
};

type Sent = { url: string; headers: Record<string, string>; body: unknown };

function relayReply(payload: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    headers: { get: () => null },
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function fakeRelay(replies: ReturnType<typeof relayReply>[]) {
  const sent: Sent[] = [];
  const queue = [...replies];
  return {
    sent,
    fetchImpl: async (url: string, init: { headers: Record<string, string>; body: string }) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      const next = queue.shift();
      if (!next) throw new Error("no reply queued");
      return next;
    },
  };
}

function adapterWith(relay: ReturnType<typeof fakeRelay>) {
  return new HttpSerializedConnectedAgentChannel({
    config,
    logger: createLogger("test"),
    projectApiKey: "sk-lw-project",
    fetchImpl: relay.fetchImpl,
    sleep: async () => {},
  });
}

function turn(threadId: string, text: string) {
  const message = { role: "user" as const, content: text };
  return {
    threadId,
    messages: [message],
    newMessages: [message],
    requestedRole: "Agent" as never,
    scenarioState: {} as never,
    scenarioConfig: {} as never,
  };
}

const okReply = (instance: ServedInstance = { hostname: "laptop", label: null }) =>
  relayReply({ output: "hi", instance });

describe("SerializedConnectedAgentAdapter", () => {
  describe("when the agent answers a turn with a session", () => {
    /** @scenario "The session an agent returns is echoed on the next turn of the thread" */
    it("echoes it on the next turn of that thread and on no other thread", async () => {
      const relay = fakeRelay([
        relayReply({
          output: "one",
          session: { cursor: 7 },
          instance: { hostname: "laptop", label: null },
        }),
        okReply(),
        okReply(),
      ]);
      const adapter = adapterWith(relay);

      await adapter.call(turn("thread_a", "first"));
      await adapter.call(turn("thread_a", "second"));
      await adapter.call(turn("thread_b", "other"));

      expect(relay.sent[0]?.body).toMatchObject({ threadId: "thread_a" });
      expect(relay.sent[0]?.body).not.toHaveProperty("session");
      expect(relay.sent[1]?.body).toMatchObject({
        threadId: "thread_a",
        session: { cursor: 7 },
      });
      expect(relay.sent[2]?.body).not.toHaveProperty("session");
    });
  });

  describe("when a hook is called with no active span", () => {
    it("sends no traceparent key, which the call schema rejects as null", async () => {
      const relay = fakeRelay([okReply(), okReply()]);
      const adapter = adapterWith(relay);

      await adapter.callHook({ kind: "setup", timeoutMs: 1_000 });
      await adapter.callHook({ kind: "teardown", timeoutMs: 1_000 });

      for (const sent of relay.sent) {
        expect(sent.body).toMatchObject({ kind: expect.any(String) });
        expect(sent.body).not.toHaveProperty("traceparent");
        expect(sent.headers).not.toHaveProperty("traceparent");
      }
    });
  });

  describe("when a hook is called with its budget", () => {
    /** @scenario "A hook call runs under the hook's budget, not the agent's turn timeout" */
    it("sends the budget to the relay for a hook and none for a turn", async () => {
      const relay = fakeRelay([okReply(), okReply()]);
      const adapter = adapterWith(relay);

      await adapter.callHook({ kind: "setup", timeoutMs: 45_000 });
      await adapter.call(turn("thread_a", "hi"));

      expect(relay.sent[0]?.body).toMatchObject({ kind: "setup", timeoutMs: 45_000 });
      expect(relay.sent[1]?.body).not.toHaveProperty("timeoutMs");
    });
  });

  describe("when teardown is answered by another instance than the turns", () => {
    it("keeps the instance that served the turns", async () => {
      const relay = fakeRelay([
        okReply({ hostname: "laptop", label: null }),
        okReply({ hostname: "other", label: null }),
      ]);
      const adapter = adapterWith(relay);

      await adapter.call(turn("thread_a", "hi"));
      await adapter.callHook({ kind: "teardown", timeoutMs: 1_000 });

      expect(adapter.servedInstance).toEqual({ hostname: "laptop", label: null });
    });
  });

  describe("when the run has a fixture parameter beside a scalar one", () => {
    const parameters = { loyalty_tier: "gold", customers: [{ name: "Anna" }] };

    async function sendSetupTurnAndTeardown() {
      const relay = fakeRelay([okReply(), okReply(), okReply()]);
      const adapter = new HttpSerializedConnectedAgentChannel({
        config,
        logger: createLogger("test"),
        projectApiKey: "sk-lw-project",
        parameters,
        fetchImpl: relay.fetchImpl,
        sleep: async () => {},
      });
      await adapter.callHook({ kind: "setup", timeoutMs: 1_000 });
      await adapter.call(turn("thread_a", "hi"));
      await adapter.callHook({ kind: "teardown", timeoutMs: 1_000 });
      return relay.sent;
    }

    /** @scenario "A connected agent's calls with a fixture parameter are accepted by the relay" */
    it("sends setup, turn and teardown bodies the relay's call schema accepts", async () => {
      const sent = await sendSetupTurnAndTeardown();

      expect(sent).toHaveLength(3);
      for (const call of sent) {
        expect(relayCallBodySchema.validate(call.body)).toBe(true);
      }
    });

    /** @scenario "A connected agent's hooks and turns receive the fixtures in run.fixtures" */
    it("keeps the scalar in params and sends the fixture in run.fixtures on every call", async () => {
      const sent = await sendSetupTurnAndTeardown();

      for (const call of sent) {
        expect(call.body).toMatchObject({
          params: { loyalty_tier: "gold" },
          run: { fixtures: { customers: [{ name: "Anna" }] } },
        });
        expect(call.body).not.toHaveProperty("params.customers");
      }
    });
  });

  describe("when the relay refuses a call with a body that carries the code and the status text", () => {
    /** @scenario "The child names a refused call by the code the relay wrote" */
    it("names the failure by the code, not by the status text beside it", async () => {
      const relay = fakeRelay([
        relayReply(
          {
            code: "agent_offline",
            message: "agent_offline",
            error: "Service Unavailable",
            meta: { agentName: "support-agent", environment: "production" },
          },
          503,
        ),
      ]);
      const adapter = adapterWith(relay);

      const failure = await adapter
        .call(turn("thread_a", "hello"))
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ConnectedAgentCallError);
      const typed = failure as ConnectedAgentCallError;
      expect(typed.code).toBe("agent_offline");
      expect(typed.message).not.toContain("Service Unavailable");
    });
  });
});
