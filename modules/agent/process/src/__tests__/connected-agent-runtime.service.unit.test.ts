import {
  AgentCallFailedError,
  type AgentHooks,
  CALL_ENVELOPE_KEYS,
  RESULT_TTL_SECONDS,
  buildCallEnvelope,
  type StoredResult,
} from "@langwatch/agent-contract";
import { NODE_LOG_SERIALIZERS } from "@langwatch/observability";
/**
 * The dispatcher against the in-memory store, with a fake instance that plays the
 * gateway's part: it reads envelopes off the store and writes acks and results back the
 * @see specs/agents/connected-agents.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryConnectedAgentRelayChannel } from "../channels/memory/memory.connected-agent-relay.channel.ts";
import type { InstanceMeta } from "../repositories/connected-agent-state.repository.ts";
import { MemoryConnectedAgentStateRepository } from "../repositories/memory/memory.connected-agent-state.repository.ts";
import type { ConnectedAgentRuntime } from "../services/connected-agent-runtime.service.ts";
import { ConnectedAgentRuntimeService } from "../services/connected-agent-runtime.service.ts";

const projectId = "proj_1";

function meta(instanceId: string, maxConcurrency = 1): InstanceMeta {
  return {
    instanceId,
    projectId,
    hostname: `${instanceId}-host`,
    username: "dev",
    pid: 1,
    sdk: { name: "langwatch", version: "1.0.0", language: "python" },
    label: null,
    podId: "pod_a",
    connectedAt: Date.now(),
    maxConcurrency,
  };
}

function agent(overrides: Partial<{ id: string; timeoutMs: number; isSticky: boolean }> = {}) {
  return {
    id: overrides.id ?? "agent_1",
    name: "support-agent",
    environment: "production",
    timeoutMs: overrides.timeoutMs ?? 2_000,
    isSticky: overrides.isSticky ?? false,
  };
}

function call(threadId = "thread_1") {
  return {
    threadId,
    messages: [{ role: "user", content: "hi" }],
    newMessages: [{ role: "user", content: "hi" }],
    params: {},
    session: undefined,
    traceparent: null,
    run: {},
  };
}

/** A fake gateway for one instance: what it does with each call it sees. */
type InstanceBehavior = (
  callId: string,
  reply: {
    ack: () => Promise<void>;
    result: (result: Omit<StoredResult, "instanceId">) => Promise<void>;
    gone: () => Promise<void>;
  },
) => Promise<void> | void;

let runtime: ConnectedAgentRuntime;
let cleanups: (() => Promise<void>)[];

async function connectInstance({
  instanceId,
  maxConcurrency = 1,
  agentIds = ["agent_1"],
  hooks,
  behavior,
}: {
  instanceId: string;
  maxConcurrency?: number;
  agentIds?: string[];
  /** The hooks the instance's SDK declared for every agent it registers; none when absent. */
  hooks?: AgentHooks;
  behavior: InstanceBehavior;
}): Promise<{ received: string[]; cancelled: string[] }> {
  const received: string[] = [];
  const cancelled: string[] = [];
  await runtime.registry.register({
    meta: {
      ...meta(instanceId, maxConcurrency),
      ...(hooks ? { hooks: Object.fromEntries(agentIds.map((id) => [id, hooks])) } : {}),
    },
    agentIds,
  });
  const unsubscribe = await runtime.relay.listenToInstance({
    projectId,
    instanceId,
    onNudge: (nudge) => {
      if ("cancel" in nudge) {
        cancelled.push(nudge.cancel);
        return;
      }
      const callId = nudge.call;
      received.push(callId);
      void (async () => {
        const lookup = await runtime.state.readCall({ projectId, callId });
        if (lookup.kind !== "hit") throw new Error(`call ${callId} is not stored`);
        const stored = lookup.value;
        await behavior(callId, {
          ack: async () => {
            await runtime.state.markCallAcked({ projectId, callId, ttlSeconds: 60 });
            await runtime.relay.nudgeReply({
              podId: stored.replyTo,
              nudge: { callId, kind: "ack" },
            });
          },
          result: async (result) => {
            await runtime.state.saveResult({
              projectId,
              callId,
              result: { instanceId, ...result },
              ttlSeconds: RESULT_TTL_SECONDS,
            });
            await runtime.relay.nudgeReply({
              podId: stored.replyTo,
              nudge: { callId, kind: "result" },
            });
          },
          gone: async () => {
            await runtime.registry.deregister({
              projectId,
              instanceId,
              agentIds,
            });
            await runtime.relay.announceInstanceGone({ instanceId, projectId });
          },
        });
      })();
    },
  });
  cleanups.push(unsubscribe);
  return { received, cancelled };
}

async function startRuntime(overrides: { firstTurnGraceMs?: number } = {}): Promise<void> {
  runtime = ConnectedAgentRuntimeService.create({
    podId: "pod_a",
    state: MemoryConnectedAgentStateRepository.create(),
    relay: MemoryConnectedAgentRelayChannel.create(),
    firstTurnGraceMs: 300,
    firstTurnPollMs: 20,
    resultPollMs: 50,
    ...overrides,
  });
  await runtime.dispatcher.start();
}

/** Replaces this test's runtime with one that has other knobs. */
async function useRuntime(overrides: { firstTurnGraceMs?: number }): Promise<void> {
  for (const cleanup of cleanups) await cleanup();
  cleanups = [];
  await runtime.dispatcher.close();
  await runtime.relay.close();
  await startRuntime(overrides);
}

beforeEach(async () => {
  cleanups = [];
  await startRuntime();
});

afterEach(async () => {
  for (const cleanup of cleanups) await cleanup();
  await runtime.dispatcher.close();
  await runtime.relay.close();
});

describe("ConnectedAgentDispatchService", () => {
  describe("when the instance answers", () => {
    /** @scenario "A call reaches an instance connected to another app replica" */
    it("returns the output, the session and the instance", async () => {
      await connectInstance({
        instanceId: "inst_1",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "hello", session: { turn: 1 } });
        },
      });

      const outcome = await runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: call(),
      });

      expect(outcome.output).toBe("hello");
      expect(outcome.session).toEqual({ turn: 1 });
      expect(outcome.instance).toMatchObject({
        instanceId: "inst_1",
        hostname: "inst_1-host",
      });
    });
  });

  describe("when the platform calls a scenario hook", () => {
    it("sends the kind and the state in the envelope and returns the hook's state", async () => {
      const envelopes: unknown[] = [];
      await connectInstance({
        instanceId: "inst_1",
        hooks: { setup: true, teardown: true },
        behavior: async (callId, reply) => {
          const lookup = await runtime.state.readCall({ projectId, callId });
          if (lookup.kind === "hit") envelopes.push(lookup.value.envelope);
          await reply.ack();
          await reply.result({ state: { deleted: 3 } });
        },
      });

      const outcome = await runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: { ...call(), messages: [], newMessages: [], kind: "teardown", state: { id: "c_1" } },
      });

      expect(envelopes[0]).toMatchObject({ kind: "teardown", state: { id: "c_1" } });
      expect(outcome.state).toEqual({ deleted: 3 });
    });
  });

  describe("when instances of one agent run SDKs with and without hooks", () => {
    /** @scenario "A hook call reaches only an instance that declared that hook" */
    it("sends the hook call to the instance that declared it, never to the older one", async () => {
      const older = await connectInstance({
        instanceId: "inst_old",
        maxConcurrency: 4,
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "the agent function ran" });
        },
      });
      const newer = await connectInstance({
        instanceId: "inst_new",
        maxConcurrency: 4,
        hooks: { setup: false, teardown: true },
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ state: { deleted: 1 } });
        },
      });

      for (const threadId of ["thread_a", "thread_b", "thread_c"]) {
        const outcome = await runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: { ...call(threadId), messages: [], newMessages: [], kind: "teardown" },
        });
        expect(outcome.instance.instanceId).toBe("inst_new");
      }
      expect(older.received).toEqual([]);
      expect(newer.received).toHaveLength(3);
    });
  });

  describe("when no live instance declared the hook", () => {
    /** @scenario "The platform sends no hook call to an agent that did not declare it" */
    it("refuses with hook_not_declared and sends no call frame", async () => {
      const older = await connectInstance({
        instanceId: "inst_old",
        hooks: { setup: false, teardown: true },
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "the agent function ran" });
        },
      });

      const outcome = runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: { ...call(), messages: [], newMessages: [], kind: "setup" },
      });

      await expect(outcome).rejects.toMatchObject({
        code: "agent_call_failed",
        meta: { remoteCode: "hook_not_declared" },
      });
      expect(older.received).toEqual([]);
    });
  });

  describe("when a hook call carries its own budget", () => {
    /** @scenario "A hook call runs under the hook's budget, not the agent's turn timeout" */
    it("sets the envelope deadline from the hook's budget, and a turn's from the agent's timeout", async () => {
      const deadlines: number[] = [];
      await connectInstance({
        instanceId: "inst_1",
        hooks: { setup: true, teardown: true },
        behavior: async (callId, reply) => {
          const lookup = await runtime.state.readCall({ projectId, callId });
          if (lookup.kind === "hit") deadlines.push(lookup.value.envelope.deadlineAt);
          await reply.ack();
          await reply.result({ output: "ok", state: { id: "c_1" } });
        },
      });
      const now = () => 1_000_000;
      const slowAgent = agent({ timeoutMs: 120_000 });

      await runtime.dispatcher.dispatch({
        projectId,
        agent: slowAgent,
        call: { ...call(), kind: "setup", timeoutMs: 5_000 },
        now,
      });
      await runtime.dispatcher.dispatch({
        projectId,
        agent: slowAgent,
        call: { ...call(), timeoutMs: 5_000 },
        now,
      });

      expect(deadlines).toEqual([1_005_000, 1_120_000]);
    });
  });

  describe("when an instance answers a setup with changes", () => {
    /** @scenario "The relay answers a hook's changes to its caller" */
    it("answers the changes beside the state", async () => {
      await connectInstance({
        instanceId: "inst_1",
        hooks: { setup: true, teardown: true },
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({
            state: { accountId: "acct_42" },
            changes: ["Created account acct_42"],
          });
        },
      });

      const outcome = await runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: { ...call(), messages: [], newMessages: [], kind: "setup" },
      });

      expect(outcome).toMatchObject({
        state: { accountId: "acct_42" },
        changes: ["Created account acct_42"],
      });
    });
  });

  describe("when an instance fails a hook with its state beside the error", () => {
    const failWithState = async (kind: "setup" | "teardown") => {
      await connectInstance({
        instanceId: "inst_1",
        hooks: { setup: true, teardown: true },
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({
            state: { accountId: "acct_42" },
            error: { code: "agent_call_failed", message: "changes[1] must be a string" },
          });
        },
      });
      const failure = await runtime.dispatcher
        .dispatch({
          projectId,
          agent: agent(),
          call: { ...call(), messages: [], newMessages: [], kind },
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      if (!(failure instanceof AgentCallFailedError)) {
        throw new Error(`expected AgentCallFailedError, got ${String(failure)}`);
      }
      return failure;
    };

    /** @scenario "A change that is not a string fails the hook and keeps its state" */
    it("writes a failed setup's state into the error body", async () => {
      const error = await failWithState("setup");

      expect(error.code).toBe("agent_call_failed");
      expect(JSON.parse(JSON.stringify(error.meta)).state).toEqual({ accountId: "acct_42" });
    });

    /** @scenario "A failed setup's state never reaches the relay's logs" */
    it("logs the failed setup with no state", async () => {
      const error = await failWithState("setup");

      expect(JSON.stringify(NODE_LOG_SERIALIZERS.error(error))).not.toContain("acct_42");
    });

    /** @scenario "A failed setup's state never reaches the relay's logs" */
    it("hands on no state for a failed teardown", async () => {
      const error = await failWithState("teardown");

      expect(JSON.stringify(error.meta)).not.toContain("acct_42");
    });
  });

  describe("when the frame never reached the instance", () => {
    /** @scenario "A call the platform proves never arrived runs on another instance" */
    it("dispatches the call again to the other instance", async () => {
      const first = await connectInstance({
        instanceId: "inst_1",
        maxConcurrency: 4,
        behavior: async (_, reply) => {
          // What the gateway writes when the socket went away between the
          // nudge and the write, so the frame never left the platform.
          await reply.result({ undelivered: true });
        },
      });
      const second = await connectInstance({
        instanceId: "inst_2",
        maxConcurrency: 4,
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "from the second" });
        },
      });

      // Four threads: the rendezvous hash puts at least one on inst_1.
      const outcomes = await Promise.all(
        ["t1", "t2", "t3", "t4"].map((threadId) =>
          runtime.dispatcher.dispatch({
            projectId,
            agent: { ...agent(), timeoutMs: 3_000 },
            call: call(threadId),
          }),
        ),
      );

      expect(first.received.length).toBeGreaterThan(0);
      expect(outcomes.every((o) => o.output === "from the second")).toBe(true);
      expect(second.received.length).toBe(4);
    });
  });

  describe("when the instance goes away before it acknowledges", () => {
    /** @scenario "A delivered call whose instance goes away is never repeated" */
    it("fails with agent_disconnected and never reaches another instance", async () => {
      await connectInstance({
        instanceId: "inst_1",
        maxConcurrency: 4,
        behavior: async (_, reply) => {
          // The frame reached the socket. The function may have started, so
          // the turn is not placed again even with no acknowledgement.
          await reply.gone();
        },
      });
      const other = await connectInstance({
        instanceId: "inst_2",
        agentIds: ["agent_1"],
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "never" });
        },
      });
      // Fill inst_2 so the pick lands on inst_1 for sure.
      await runtime.registry.incrementInflight({ projectId, instanceId: "inst_2" });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({ code: "agent_disconnected" });
      expect(other.received).toEqual([]);
    });
  });

  describe("when the instance goes away after it acknowledged", () => {
    /** @scenario "A call that was acknowledged is never repeated" */
    it("fails with agent_disconnected and never reaches another instance", async () => {
      await connectInstance({
        instanceId: "inst_1",
        maxConcurrency: 4,
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.gone();
        },
      });
      const other = await connectInstance({
        instanceId: "inst_2",
        agentIds: ["agent_1"],
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "never" });
        },
      });
      // Fill inst_2 so the pick lands on inst_1 for sure.
      await runtime.registry.incrementInflight({ projectId, instanceId: "inst_2" });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({ code: "agent_disconnected" });
      expect(other.received).toEqual([]);
    });
  });

  describe("when no instance is live", () => {
    /**
     * @scenario "A call to an agent with no live instance is refused after the first-turn grace"
     */
    it("waits the grace, then fails with agent_offline", async () => {
      const started = Date.now();
      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({ code: "agent_offline" });
      expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    });

    /** @scenario "An instance that connects inside the grace receives the call" */
    it("dispatches to an instance that appears inside the grace", async () => {
      // A grace far wider than the wait below, so a contended runner cannot
      // let the registration land after the grace expired.
      await useRuntime({ firstTurnGraceMs: 10_000 });
      const pending = runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: call(),
      });
      await new Promise((resolve) => setTimeout(resolve, 80));
      await connectInstance({
        instanceId: "inst_late",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "late but here" });
        },
      });

      expect((await pending).output).toBe("late but here");
    });
  });

  describe("when the deadline passes", () => {
    /** @scenario "A call that reaches its deadline fails with a typed timeout" */
    it("fails with agent_call_timeout and cancels the call", async () => {
      const instance = await connectInstance({
        instanceId: "inst_slow",
        behavior: async (_, reply) => {
          await reply.ack();
        },
      });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent({ timeoutMs: 200 }),
          call: call(),
        }),
      ).rejects.toMatchObject({ code: "agent_call_timeout" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(instance.cancelled).toEqual(instance.received);
    });
  });

  describe("when the relay request is aborted", () => {
    /** @scenario "Aborting the relay request cancels the call on the instance" */
    it("sends the instance a cancel frame for that call", async () => {
      const instance = await connectInstance({
        instanceId: "inst_working",
        behavior: async (_, reply) => {
          await reply.ack();
        },
      });
      const controller = new AbortController();

      const dispatched = runtime.dispatcher.dispatch({
        projectId,
        agent: agent({ timeoutMs: 5_000 }),
        call: call(),
        signal: controller.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      controller.abort();

      await expect(dispatched).rejects.toMatchObject({ name: "AbortError" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(instance.cancelled).toEqual(instance.received);
    });
  });

  describe("when every instance is full", () => {
    /** @scenario "A call is refused when every instance is full" */
    it("fails with agent_busy and a retry delay", async () => {
      await connectInstance({
        instanceId: "inst_1",
        maxConcurrency: 1,
        behavior: async () => {},
      });
      await runtime.registry.incrementInflight({ projectId, instanceId: "inst_1" });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({
        code: "agent_busy",
        meta: { retryAfterMs: expect.any(Number) },
      });
    });
  });

  describe("when instances differ in free slots", () => {
    /** @scenario "The instance with the most free slots is picked" */
    it("picks the idle instance", async () => {
      const busy = await connectInstance({
        instanceId: "inst_busy",
        maxConcurrency: 2,
        behavior: async () => {},
      });
      await runtime.registry.incrementInflight({ projectId, instanceId: "inst_busy" });
      const idle = await connectInstance({
        instanceId: "inst_idle",
        maxConcurrency: 2,
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "idle" });
        },
      });

      const outcome = await runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: call(),
      });

      expect(outcome.output).toBe("idle");
      expect(busy.received).toEqual([]);
      expect(idle.received).toHaveLength(1);
    });
  });

  describe("when the agent is sticky", () => {
    /** @scenario "A sticky thread stays on its instance" */
    it("keeps later turns on the first instance", async () => {
      const answer =
        (label: string) =>
        async (
          _: string,
          reply: {
            ack: () => Promise<void>;
            result: (r: Omit<StoredResult, "instanceId">) => Promise<void>;
          },
        ) => {
          await reply.ack();
          await reply.result({ output: label });
        };
      const first = await connectInstance({
        instanceId: "inst_a",
        maxConcurrency: 4,
        behavior: answer("a"),
      });
      const second = await connectInstance({
        instanceId: "inst_b",
        maxConcurrency: 4,
        behavior: answer("b"),
      });

      const sticky = agent({ isSticky: true });
      const firstTurn = await runtime.dispatcher.dispatch({
        projectId,
        agent: sticky,
        call: call("thread_sticky"),
      });
      // Make the other instance the freer one; the pin must still win.
      const pinnedTo = firstTurn.instance.instanceId;
      const other = pinnedTo === "inst_a" ? "inst_b" : "inst_a";
      await runtime.registry.incrementInflight({ projectId, instanceId: pinnedTo });
      const secondTurn = await runtime.dispatcher.dispatch({
        projectId,
        agent: sticky,
        call: call("thread_sticky"),
      });

      expect(secondTurn.instance.instanceId).toBe(pinnedTo);
      const receivedBy = pinnedTo === "inst_a" ? first : second;
      const receivedByOther = other === "inst_a" ? first : second;
      expect(receivedBy.received).toHaveLength(2);
      expect(receivedByOther.received).toHaveLength(0);
    });

    /** @scenario "A sticky thread fails when its instance is gone" */
    it("fails the thread with agent_instance_lost when the pin is gone", async () => {
      await connectInstance({
        instanceId: "inst_a",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "a" });
        },
      });
      const sticky = agent({ isSticky: true });
      await runtime.dispatcher.dispatch({
        projectId,
        agent: sticky,
        call: call("thread_lost"),
      });
      await runtime.registry.deregister({
        projectId,
        instanceId: "inst_a",
        agentIds: ["agent_1"],
      });
      await connectInstance({
        instanceId: "inst_b",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "b" });
        },
      });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: sticky,
          call: call("thread_lost"),
        }),
      ).rejects.toMatchObject({ code: "agent_instance_lost" });
    });
  });

  describe("when the store refuses the write of the call", () => {
    /** @scenario "A call the store cannot write gives the instance slot back" */
    it("frees the slot so the next call is not refused as busy", async () => {
      await connectInstance({
        instanceId: "inst_1",
        maxConcurrency: 1,
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({ output: "the call after the failure" });
        },
      });
      const refused = vi
        .spyOn(runtime.state, "addPendingCall")
        .mockRejectedValueOnce(new Error("the store refused the pending write"));

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toThrow("the store refused the pending write");

      refused.mockRestore();
      const outcome = await runtime.dispatcher.dispatch({
        projectId,
        agent: agent(),
        call: call("thread_2"),
      });

      expect(outcome.output).toBe("the call after the failure");
    });
  });

  describe("when the gateway refuses an oversized payload", () => {
    it("raises agent_payload_too_large from the sizes the gateway measured", async () => {
      await connectInstance({
        instanceId: "inst_1",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({
            error: {
              code: "agent_payload_too_large",
              message: "copy the dispatcher never reads",
              payload: {
                what: "session",
                sizeBytes: 70_002,
                limitBytes: 65_536,
              },
            },
          });
        },
      });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({
        code: "agent_payload_too_large",
        meta: { what: "session", sizeBytes: 70_002, limitBytes: 65_536 },
      });
    });

    it("keeps a payload code an instance sends itself as a function failure", async () => {
      await connectInstance({
        instanceId: "inst_1",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({
            error: {
              code: "agent_payload_too_large",
              message: "The session is 1 bytes, above the limit of 2 bytes.",
            },
          });
        },
      });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({
        code: "agent_call_failed",
        meta: { remoteCode: "agent_payload_too_large" },
      });
    });
  });

  describe("when the function raises", () => {
    it("fails with agent_call_failed carrying the function's words", async () => {
      await connectInstance({
        instanceId: "inst_1",
        behavior: async (_, reply) => {
          await reply.ack();
          await reply.result({
            error: { code: "ValueError", message: "no such customer" },
          });
        },
      });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({
        code: "agent_call_failed",
        meta: { remoteCode: "ValueError", message: "no such customer" },
      });
    });
  });

  describe("when the instance already runs its declared number of calls", () => {
    /** @scenario "An instance that refuses a call as busy keeps the busy code" */
    it("refuses with agent_busy, the code a caller retries", async () => {
      await connectInstance({
        instanceId: "inst_1",
        behavior: async (_, reply) => {
          await reply.result({
            error: {
              code: "agent_busy",
              message: "support-agent already runs 4 call(s)",
            },
          });
        },
      });

      await expect(
        runtime.dispatcher.dispatch({
          projectId,
          agent: agent(),
          call: call(),
        }),
      ).rejects.toMatchObject({ code: "agent_busy" });
    });
  });
});

describe("buildCallEnvelope", () => {
  describe("when the relay body carries more than the contract", () => {
    /** @scenario "A call envelope carries only the contract fields" */
    it("writes exactly the contract keys", () => {
      const body = {
        callId: "call_1",
        agentId: "agent_1",
        threadId: "thread_1",
        messages: [{ role: "user", content: "hi" }],
        newMessages: [{ role: "user", content: "hi" }],
        params: { model: "gpt-5-mini" },
        session: null,
        traceparent: "00-abc-def-01",
        deadlineAt: 1,
        run: { scenarioRunId: "run_1" },
        judgmentRequest: { criteria: ["never leaks"] },
        metadata: { langwatch: { targetType: "connected" } },
      };
      const envelope = buildCallEnvelope(body);
      expect(Object.keys(envelope).toSorted()).toEqual([...CALL_ENVELOPE_KEYS].toSorted());
      expect(envelope).not.toHaveProperty("judgmentRequest");
      expect(envelope).not.toHaveProperty("metadata");
    });
  });
});
