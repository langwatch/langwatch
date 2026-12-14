import { describe, expect, it } from "vitest";

import {
  SUBAGENT_REGISTRY_LIMIT,
  SUBAGENT_SUMMARY_MAX_CHARS,
  SubagentRegistry,
  bindChildTurn,
  compactionThresholdFromEnv,
  principalFromEnv,
  runSubagentTask,
  subagentCompactionSettings,
  subagentScope,
  subagentVisibilityOf,
  type SubagentBinding,
  type SubagentChild,
  type SubagentPrincipal,
} from "./subagent.js";
import { createTurnContext } from "./turn-context.js";

/** A fake child that records each prompt and binding, as a real child keeps its history. */
function fakeChild({ reply = (prompt: string) => `done: ${prompt.length}` } = {}) {
  const history: string[] = [];
  const bindings: SubagentBinding[] = [];
  let disposed = false;
  const child: SubagentChild = {
    run: async ({ prompt, binding }) => {
      history.push(prompt);
      bindings.push(binding);
      return reply(prompt);
    },
    compactions: () => 0,
    dispose: () => {
      disposed = true;
    },
  };
  return { child, history, bindings, disposed: () => disposed };
}

function principal(changes: Partial<SubagentPrincipal> = {}): SubagentPrincipal {
  return { visibility: "private", projectId: "p1", userId: "u1", teamScopeId: "p1", ...changes };
}

function binding(changes: Partial<SubagentBinding> = {}): SubagentBinding {
  return { principal: principal(), turnId: "turn-1", guided: false, ...changes };
}

const ALICE_PRIVATE = principal({ userId: "alice" });
const BOB_PRIVATE = principal({ userId: "bob" });
const ALICE_TEAM = principal({ visibility: "team", userId: "alice" });
const BOB_TEAM = principal({ visibility: "team", userId: "bob" });

const SCOPE_A = subagentScope(ALICE_PRIVATE);

/** A spawn that counts how many children it started. */
function countingSpawn(make: () => SubagentChild = () => fakeChild().child) {
  const counter = { spawned: 0 };
  const spawn = async () => {
    counter.spawned++;
    return make();
  };
  return { spawn, counter };
}

describe("subagentScope", () => {
  describe("when the conversation is private", () => {
    it("keys by visibility, project and user", () => {
      expect(subagentScope(ALICE_PRIVATE)).toBe(JSON.stringify(["private", "p1", "alice"]));
      expect(subagentScope(principal({ userId: "alice", projectId: "p2" }))).not.toBe(SCOPE_A);
    });
  });

  describe("when the conversation is the team's", () => {
    it("keys by team, team scope and project, with no user", () => {
      expect(subagentScope(ALICE_TEAM)).toBe(JSON.stringify(["team", "p1", "p1"]));
      expect(subagentScope(BOB_TEAM)).toBe(subagentScope(ALICE_TEAM));
    });
  });

  describe("when the worker's key role names the visibility", () => {
    it("reads team as team, person or no role as private, and anything else as read-only", () => {
      expect(subagentVisibilityOf("team")).toBe("team");
      expect(subagentVisibilityOf("person")).toBe("private");
      expect(subagentVisibilityOf(undefined)).toBe("private");
      expect(subagentVisibilityOf("read_only")).toBe("read_only");
      expect(subagentVisibilityOf("something-new")).toBe("read_only");
    });
  });
});

describe("principalFromEnv", () => {
  describe("when the worker is bound to a team conversation", () => {
    it("takes the team scope from the project", () => {
      expect(
        principalFromEnv({
          LANGWATCH_PROJECT_ID: "p1",
          LANGY_ACTOR_USER_ID: "alice",
          LANGY_KEY_ROLE: "team",
        }),
      ).toEqual({ visibility: "team", projectId: "p1", userId: "alice", teamScopeId: "p1" });
    });
  });

  describe("when the worker is bound to no project, or a private one to no person", () => {
    it("refuses, so no subagent runs", () => {
      expect(() => principalFromEnv({ LANGY_ACTOR_USER_ID: "alice" })).toThrow("Subagents are off");
      expect(() => principalFromEnv({ LANGWATCH_PROJECT_ID: "p1" })).toThrow("Subagents are off");
    });
  });
});

describe("SubagentRegistry", () => {
  describe("when more children are kept than the limit", () => {
    /** @scenario The registry keeps the most recently used subagents */
    it("evicts and disposes the least recently used one", () => {
      const registry = new SubagentRegistry();
      const children = Array.from({ length: SUBAGENT_REGISTRY_LIMIT }, () => fakeChild());
      const ids = children.map((entry, index) =>
        registry.add({ scope: SCOPE_A, label: `task ${index}`, child: entry.child }),
      );
      // Using the oldest makes the second oldest the least recently used.
      registry.find({ scope: SCOPE_A, id: ids[0] ?? "" });

      registry.add({ scope: SCOPE_A, label: "one more", child: fakeChild().child });

      const kept = registry.list({ scope: SCOPE_A }).map((row) => row.id);
      expect(kept).toHaveLength(SUBAGENT_REGISTRY_LIMIT);
      expect(kept).toContain(ids[0]);
      expect(kept).not.toContain(ids[1]);
      expect(children[1]?.disposed()).toBe(true);
      expect(children[0]?.disposed()).toBe(false);
    });

    it("lists the most recently used first", () => {
      const registry = new SubagentRegistry();
      const first = registry.add({ scope: SCOPE_A, label: "first", child: fakeChild().child });
      const second = registry.add({ scope: SCOPE_A, label: "second", child: fakeChild().child });
      registry.find({ scope: SCOPE_A, id: first });

      expect(registry.list({ scope: SCOPE_A }).map((row) => row.id)).toEqual([first, second]);
    });
  });
});

/** Starts a subagent for `owner`, then has `asker` try to list and reuse it. */
async function reuseAcross({
  owner,
  asker,
}: {
  owner: SubagentPrincipal;
  asker: SubagentPrincipal;
}) {
  const registry = new SubagentRegistry();
  const { spawn, counter } = countingSpawn();
  const made = await runSubagentTask({
    registry,
    spawn,
    params: { task: "notes", brief: "Read the notes." },
    binding: binding({ principal: owner }),
  });
  const offered = registry.list({ scope: subagentScope(asker) });
  const reuse = () =>
    runSubagentTask({
      registry,
      spawn,
      params: { task: "notes", brief: "What did you read?", reuse_id: made.id },
      binding: binding({ principal: asker, turnId: "turn-2" }),
    });
  return { made, offered, reuse, counter };
}

describe("runSubagentTask across people and visibilities", () => {
  describe("when a private subagent is asked for by another person", () => {
    /** @scenario A private conversation's subagent belongs to its person alone */
    it("is neither offered nor resumable", async () => {
      const { made, offered, reuse, counter } = await reuseAcross({
        owner: ALICE_PRIVATE,
        asker: BOB_PRIVATE,
      });
      expect(offered).toEqual([]);
      await expect(reuse()).rejects.toThrow(`No subagent ${made.id} to reuse`);
      expect(counter.spawned).toBe(1);
    });
  });

  describe("when a private subagent is asked for in a team chat", () => {
    /** @scenario A subagent is never reused across private and team conversations */
    it("is neither offered nor resumable, even by its own person", async () => {
      const { made, offered, reuse, counter } = await reuseAcross({
        owner: ALICE_PRIVATE,
        asker: ALICE_TEAM,
      });
      expect(offered).toEqual([]);
      await expect(reuse()).rejects.toThrow(`No subagent ${made.id} to reuse`);
      expect(counter.spawned).toBe(1);
    });
  });

  describe("when a team subagent is asked for in a private chat", () => {
    /** @scenario A subagent is never reused across private and team conversations */
    it("is neither offered nor resumable, even by a member of that team", async () => {
      const { made, offered, reuse, counter } = await reuseAcross({
        owner: ALICE_TEAM,
        asker: ALICE_PRIVATE,
      });
      expect(offered).toEqual([]);
      await expect(reuse()).rejects.toThrow(`No subagent ${made.id} to reuse`);
      expect(counter.spawned).toBe(1);
    });
  });

  describe("when two members of one team use the team conversation", () => {
    /** @scenario Members of one team share the team conversation's subagents */
    it("offers and resumes the first member's subagent for the second", async () => {
      const { made, offered, reuse, counter } = await reuseAcross({
        owner: ALICE_TEAM,
        asker: BOB_TEAM,
      });
      expect(offered.map((row) => row.id)).toEqual([made.id]);
      expect((await reuse()).id).toBe(made.id);
      expect(counter.spawned).toBe(1);
    });

    /** @scenario A reused team subagent acts with the current turn's credentials and context */
    it("runs the reuse bound to the second member's turn", async () => {
      const registry = new SubagentRegistry();
      const { child, bindings, history } = fakeChild();
      const spawn = async () => child;
      const first = await runSubagentTask({
        registry,
        spawn,
        params: { task: "orders", brief: "Read orders.csv." },
        binding: binding({ principal: ALICE_TEAM, turnId: "turn-alice" }),
      });

      await runSubagentTask({
        registry,
        spawn,
        params: { task: "orders", brief: "Now count the EU rows.", reuse_id: first.id },
        binding: binding({ principal: BOB_TEAM, turnId: "turn-bob", guided: true }),
      });

      expect(history).toHaveLength(2);
      expect(bindings.map((bound) => bound.principal.userId)).toEqual(["alice", "bob"]);
      expect(bindings[1]?.turnId).toBe("turn-bob");
    });
  });
});

describe("bindChildTurn", () => {
  describe("when a kept child runs for a later turn", () => {
    /** @scenario A reused team subagent acts with the current turn's credentials and context */
    it("points the child's own turn context at that turn, with its own calls", () => {
      const childContext = createTurnContext();
      bindChildTurn({ childContext, binding: binding({ turnId: "turn-alice" }) });
      childContext.calls = [{ name: "bash", input: {}, isError: false, output: "" }];

      bindChildTurn({
        childContext,
        binding: binding({ principal: BOB_TEAM, turnId: "turn-bob", guided: true }),
      });

      expect(childContext).toEqual({
        turnId: "turn-bob",
        guided: true,
        calls: [],
        continued: false,
      });
    });
  });
});

describe("runSubagentTask", () => {
  describe("when no reuse id is given", () => {
    it("spawns a child, runs the brief and returns its summary with the registry", async () => {
      const registry = new SubagentRegistry();
      const { child, history } = fakeChild({ reply: () => "42 orders" });
      const { spawn, counter } = countingSpawn(() => child);

      const outcome = await runSubagentTask({
        registry,
        spawn,
        params: { task: "count orders", brief: "Count the rows in orders.csv." },
        binding: binding(),
      });

      expect(counter.spawned).toBe(1);
      expect(outcome.summary).toBe("42 orders");
      expect(history[0]).toContain("Count the rows in orders.csv.");
      expect(outcome.registry).toEqual([
        { id: outcome.id, label: "count orders", lastSummary: "42 orders", compactions: 0 },
      ]);
    });
  });

  describe("when a kept child's id is given as reuse_id", () => {
    /** @scenario A reused subagent resumes on its own history */
    it("runs the task on that same child, so it keeps what it already read", async () => {
      const registry = new SubagentRegistry();
      const { child, history } = fakeChild();
      const { spawn, counter } = countingSpawn(() => child);

      const first = await runSubagentTask({
        registry,
        spawn,
        params: { task: "orders", brief: "Read orders.csv." },
        binding: binding(),
      });
      const second = await runSubagentTask({
        registry,
        spawn,
        params: { task: "orders", brief: "Now count the EU rows.", reuse_id: first.id },
        binding: binding({ turnId: "turn-2" }),
      });

      expect(counter.spawned).toBe(1);
      expect(second.id).toBe(first.id);
      expect(history).toHaveLength(2);
      expect(history[1]).toContain("Now count the EU rows.");
    });
  });

  describe("when a child answers at length", () => {
    it("bounds the summary the thinker reads", async () => {
      const registry = new SubagentRegistry();
      const { child } = fakeChild({ reply: () => "x".repeat(SUBAGENT_SUMMARY_MAX_CHARS * 2) });

      const outcome = await runSubagentTask({
        registry,
        spawn: async () => child,
        params: { task: "dump", brief: "Print everything." },
        binding: binding(),
      });

      expect(outcome.summary.length).toBeLessThan(SUBAGENT_SUMMARY_MAX_CHARS + 40);
      expect(outcome.summary).toContain("[summary truncated]");
    });
  });
});

describe("subagentCompactionSettings", () => {
  describe("when the model window is far above 350k tokens", () => {
    /** @scenario A subagent compacts at Laze's default window, or 0.95 of a smaller one */
    it("compacts at 350k", () => {
      const { reserveTokens } = subagentCompactionSettings({ contextWindow: 1_000_000 });
      expect(1_000_000 - reserveTokens).toBe(350_000);
    });
  });

  describe("when the model window is under about 368k tokens", () => {
    it("compacts at 0.95 of the window", () => {
      const { reserveTokens } = subagentCompactionSettings({ contextWindow: 360_000 });
      expect(360_000 - reserveTokens).toBe(Math.floor(360_000 * 0.95));
    });
  });

  describe("when 0.05 of the window is under pi's default reserve", () => {
    it("keeps pi's default reserve of 16384 tokens", () => {
      expect(subagentCompactionSettings({ contextWindow: 272_000 }).reserveTokens).toBe(16_384);
      expect(subagentCompactionSettings({ contextWindow: 100_000 }).reserveTokens).toBe(16_384);
    });
  });

  describe("when a test lowers the threshold", () => {
    it("compacts at that threshold and keeps less recent context than pi's default", () => {
      const settings = subagentCompactionSettings({
        contextWindow: 128_000,
        thresholdTokens: 6_000,
      });
      expect(128_000 - settings.reserveTokens).toBe(6_000);
      expect(settings.keepRecentTokens).toBe(3_000);
    });

    it("reads the threshold from the environment only when it is a positive integer", () => {
      const env = "LANGY_SUBAGENT_COMPACTION_THRESHOLD_TOKENS";
      expect(compactionThresholdFromEnv({ [env]: "6000" })).toBe(6_000);
      expect(compactionThresholdFromEnv({ [env]: "0" })).toBeUndefined();
      expect(compactionThresholdFromEnv({ [env]: "lots" })).toBeUndefined();
      expect(compactionThresholdFromEnv({})).toBeUndefined();
    });
  });
});
