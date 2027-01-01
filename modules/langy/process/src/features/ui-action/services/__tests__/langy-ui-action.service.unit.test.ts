import {
  LangyConversationNotFoundError,
  LangyUiActionUnknownError,
} from "@langwatch/langy-contract";
/**
 * The UI-action dispatch/claim/complete protocol, against fakes (specs/langy/langy-ui-
 * actions.feature).
 */
import { redisDouble } from "@langwatch/test-harness/client-doubles/redis";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { LangyUiActionRepository } from "../../../../repositories/langy-ui-action.repository.ts";
import { MemoryLangyRepositories } from "../../../../repositories/memory/memory.langy.repositories.ts";
import {
  RedisLangyUiActionRepository,
  type UiActionBlockingRedis,
  type UiActionRedis,
  uiActionKeys,
} from "../../../../repositories/redis/redis.langy-ui-action.repository.ts";
import type {
  LangyUiActionCatalog,
  LangyUiActionDefinition,
} from "../langy-ui-action-catalog.service.ts";
import { LangyUiActionPageService } from "../langy-ui-action-page.service.ts";
import { LangyUiActionService, UI_ACTION_MAX_BUDGET_MS } from "../langy-ui-action.service.ts";

const duplicateTargetSchema = z.object({ targetId: z.string() });
const runSchema = z.object({});

/** The kinds `makeService` below wires — everything the ported test dispatches. */
const FAKE_DEFINITIONS: Record<string, LangyUiActionDefinition> = {
  "workbench.duplicateTarget": {
    payloadSchema: duplicateTargetSchema,
    requiredPermission: "experiments:update",
  },
  // Declares a budget far over the ceiling, so the total wait is the ceiling
  // itself and not this number — see the "server gives up" scenario below.
  "workbench.run": {
    payloadSchema: runSchema,
    executeBudgetMs: 600_000,
    requiredPermission: "experiments:update",
  },
};

class FakeUiActionCatalog implements LangyUiActionCatalog {
  getByKind(kind: string): LangyUiActionDefinition {
    const definition = FAKE_DEFINITIONS[kind];
    if (!definition) throw new LangyUiActionUnknownError(kind);
    return definition;
  }
}

interface FakeStore {
  kv: Map<string, string>;
  lists: Map<string, string[]>;
}

/**
 * `blpopBehavior` scripts the blocking waits in order: each call takes the next behavior. "wait-
 * empty" models the timeout with nothing arriving; a function models something landing mid-wait (it
 * runs, then the list is read).
 */
function makeRedis(blpopBehavior: ("wait-empty" | (() => void))[] = []): {
  redis: UiActionRedis;
  store: FakeStore;
  blpopCalls: number[];
  hooks: { beforeDel?: () => Promise<void> };
} {
  const store: FakeStore = { kv: new Map(), lists: new Map() };
  const blpopCalls: number[] = [];
  const hooks: { beforeDel?: () => Promise<void> } = {};
  let behaviorIndex = 0;

  const blocking: UiActionBlockingRedis = redisDouble({
    blpop: async (...args: unknown[]) => {
      const key = String(args[0]);
      blpopCalls.push(Number(args[1]));
      const behavior = blpopBehavior[behaviorIndex++] ?? "wait-empty";
      if (typeof behavior === "function") behavior();
      const list = store.lists.get(key) ?? [];
      const value = list.pop();
      return value === undefined ? null : [key, value];
    },
    disconnect: () => undefined,
  });

  const redis: UiActionRedis = redisDouble({
    set: async (...args: unknown[]) => {
      const key = String(args[0]);
      if (args[4] === "NX" && store.kv.has(key)) return null;
      store.kv.set(key, String(args[1]));
      return "OK";
    },
    get: async (...args: unknown[]) => store.kv.get(String(args[0])) ?? null,
    del: async (...keys: unknown[]) => {
      await hooks.beforeDel?.();
      let count = 0;
      for (const key of keys) if (store.kv.delete(String(key))) count++;
      return count;
    },
    lpush: async (...args: unknown[]) => {
      const key = String(args[0]);
      const list = store.lists.get(key) ?? [];
      list.push(String(args[1]));
      store.lists.set(key, list);
      return list.length;
    },
    expire: async () => 1,
    duplicate: () => blocking,
  });
  return { redis, store, blpopCalls, hooks };
}

function makeService({
  redis,
  currentTurnId = "turn-1",
  origin = "interactive",
  conversationExists = true,
  appended = [],
  backendRunner,
}: {
  redis: UiActionRedis;
  currentTurnId?: string | null;
  origin?: "interactive" | "run";
  conversationExists?: boolean;
  appended?: { actionId: string; kind: string; payload: unknown }[];
  backendRunner?: (args: {
    kind: string;
    payload: unknown;
    experimentSlug?: string;
    canReadDatasets: boolean;
  }) => Promise<unknown>;
}) {
  const dispatcher = LangyUiActionService.create({
    uiActions: RedisLangyUiActionRepository.create({ redis }),
    conversations: {
      getById: async ({ id }) => {
        if (!conversationExists) throw new LangyConversationNotFoundError(id);
        return { currentTurnId, origin };
      },
    },
    buffer: {
      appendUiAction: async ({ actionId, kind, payload }) => {
        appended.push({ actionId, kind, payload });
      },
    },
    actions: new FakeUiActionCatalog(),
    ...(backendRunner
      ? {
          backendRunner: ({ kind, payload, experimentSlug, canReadDatasets }) =>
            backendRunner({ kind, payload, experimentSlug, canReadDatasets }),
        }
      : {}),
  });
  const page = LangyUiActionPageService.create({
    uiActions: RedisLangyUiActionRepository.create({ redis }),
  });
  return {
    dispatch: dispatcher.dispatch.bind(dispatcher),
    claim: page.claim.bind(page),
    complete: page.complete.bind(page),
  };
}

const DISPATCH = {
  projectId: "project-1",
  userId: "user-1",
  conversationId: "conv-1",
  canReadDatasets: false,
};

describe("LangyUiActionService", () => {
  describe("when the conversation is not visible to the key's user", () => {
    /** @scenario A conversation id from another project is refused without confirming it exists */
    it("refuses with the conversation not-found error", async () => {
      const { redis } = makeRedis();
      const service = makeService({ redis, conversationExists: false });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({ code: "langy_conversation_not_found" });
    });
  });

  describe("when the conversation is a run's, with a turn in flight", () => {
    /** @scenario "A UI action sent from a run conversation is refused" */
    it("refuses with langy_ui_run_conversation, publishes nothing and runs nothing", async () => {
      const { redis, store } = makeRedis();
      const appended: { actionId: string; kind: string; payload: unknown }[] = [];
      const ran: unknown[] = [];
      const service = makeService({
        redis,
        origin: "run",
        appended,
        backendRunner: async (args) => void ran.push(args),
      });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({ code: "langy_ui_run_conversation", httpStatus: 409 });

      expect(appended).toEqual([]);
      expect(ran).toEqual([]);
      expect(store.kv.size).toBe(0);
      expect(store.lists.size).toBe(0);
    });
  });

  describe("when the conversation has no turn in flight", () => {
    /** @scenario An action outside a running turn is refused */
    it("refuses with langy_ui_turn_inactive", async () => {
      const { redis } = makeRedis();
      const service = makeService({ redis, currentTurnId: null });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({ code: "langy_ui_turn_inactive" });
    });
  });

  describe("when the kind names no page action", () => {
    /** @scenario An unknown action kind is refused with langy_ui_action_unknown */
    it("refuses with langy_ui_action_unknown", async () => {
      const { redis } = makeRedis();
      const service = makeService({ redis });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.dropTables",
          payload: {},
        }),
      ).rejects.toMatchObject({ code: "langy_ui_action_unknown" });
    });
  });

  describe("when the payload fails the action's schema", () => {
    /** @scenario A payload failing its schema is refused with langy_ui_payload_invalid */
    it("refuses before anything reaches the stream", async () => {
      const { redis } = makeRedis();
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const service = makeService({ redis, appended });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: 42 },
        }),
      ).rejects.toMatchObject({ code: "langy_ui_payload_invalid" });
      expect(appended).toHaveLength(0);
    });
  });

  describe("when the page claims and completes inside the window", () => {
    /** @scenario Agent invokes a workbench action and the attached browser applies it live */
    /** @scenario The action's result returns to the agent within the same CLI call */
    it("returns the page's result as a browser execution", async () => {
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      // The first blocking wait finds the result: the fake claims + completes
      // mid-wait, the way a fast page beats the claim window.
      const { redis, store } = makeRedis([
        () => {
          const actionId = appended[0]!.actionId;
          store.lists.set(uiActionKeys.result(actionId), [
            JSON.stringify({ ok: true, result: { targetId: "t2" } }),
          ]);
        },
      ]);
      const service = makeService({ redis, appended });

      const outcome = await service.dispatch({
        ...DISPATCH,
        kind: "workbench.duplicateTarget",
        payload: { targetId: "t1" },
      });

      expect(outcome).toMatchObject({
        status: "done",
        executedVia: "browser",
        kind: "workbench.duplicateTarget",
        result: { targetId: "t2" },
      });
      expect(appended[0]).toMatchObject({ kind: "workbench.duplicateTarget" });
    });
  });

  describe("when nothing claims the action inside the claim window", () => {
    /** @scenario An unclaimed action deletes its pending record before answering */
    it("deletes the pending record and refuses with langy_ui_no_browser", async () => {
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const { redis, store } = makeRedis(["wait-empty"]);
      const service = makeService({ redis, appended });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({ code: "langy_ui_no_browser" });

      const actionId = appended[0]!.actionId;
      expect(store.kv.has(uiActionKeys.pending(actionId))).toBe(false);
      // A zombie tab claiming after the dispatch answered finds nothing.
      const late = await service.claim({
        projectId: "project-1",
        userId: "user-1",
        conversationId: "conv-1",
        actionId,
      });
      expect(late).toEqual({ isClaimed: false });
    });
  });

  describe("when the page claims and then goes silent", () => {
    /** @scenario A claimed action that never completes times out without re-dispatching */
    it("refuses with langy_ui_timeout after the execute budget", async () => {
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const { redis, store, blpopCalls } = makeRedis([
        // Claim window lapses with no result, but a claim key appeared.
        () => {
          const actionId = appended[0]!.actionId;
          store.kv.set(uiActionKeys.claim(actionId), "user-1");
        },
        "wait-empty",
      ]);
      const service = makeService({ redis, appended });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({ code: "langy_ui_timeout" });
      // Two waits: the claim window, then the remaining execute budget.
      expect(blpopCalls).toHaveLength(2);
    });

    /**
     * The dispatch blocks a `langwatch ui call` inside an agent worker, and
     * that worker's harness stops any command at 30 seconds. With the ceiling
     * at 30 seconds too, the harness and the server gave up together: the CLI
     * was killed before it could print the warning that the action may already
     * have applied, which is the one thing an agent needs before it retries.
     */
    /** @scenario "The server gives up before the harness kills the command" */
    it("gives up inside the ceiling, which is under the CLI deadline and the harness", async () => {
      // The two numbers this ceiling has to stay under. They belong to other
      // layers, so they are written here as the boundary this test pins:
      // change one and this fails rather than the ordering breaking in silence.
      const CLI_REQUEST_DEADLINE_MS = 20_000;
      const AGENT_HARNESS_COMMAND_LIMIT_MS = 30_000;

      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const { redis, store, blpopCalls } = makeRedis([
        () => {
          const actionId = appended[0]!.actionId;
          store.kv.set(uiActionKeys.claim(actionId), "user-1");
        },
        "wait-empty",
      ]);
      const service = makeService({ redis, appended });

      // `workbench.run` declares 600s, far over the ceiling, so the total wait
      // is the ceiling itself and not the manifest's number.
      await expect(
        service.dispatch({ ...DISPATCH, kind: "workbench.run", payload: {} }),
      ).rejects.toMatchObject({ code: "langy_ui_timeout" });

      const totalWaitMs = blpopCalls.reduce((sum, s) => sum + s, 0) * 1000;
      expect(totalWaitMs).toBeLessThanOrEqual(UI_ACTION_MAX_BUDGET_MS);
      expect(UI_ACTION_MAX_BUDGET_MS).toBeLessThan(CLI_REQUEST_DEADLINE_MS);
      expect(CLI_REQUEST_DEADLINE_MS).toBeLessThan(AGENT_HARNESS_COMMAND_LIMIT_MS);
    });
  });

  describe("when the page reports a failure it can name", () => {
    /** @scenario A browser handler failure reaches the agent as langy_ui_handler_failed and the user as a toast */
    it("carries the page's error code to the agent as a caller mistake", async () => {
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const { redis, store } = makeRedis([
        () => {
          const actionId = appended[0]!.actionId;
          store.lists.set(uiActionKeys.result(actionId), [
            JSON.stringify({ ok: false, errorCode: "target_not_found" }),
          ]);
        },
      ]);
      const service = makeService({ redis, appended });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({
        code: "langy_ui_handler_failed",
        // The agent named a target the page does not have: the caller can fix
        // it, so it must not count against the platform's fault rate.
        fault: "customer",
        meta: expect.objectContaining({ errorCode: "target_not_found" }),
      });
    });
  });

  describe("when the page reports a failure it cannot name", () => {
    /** @scenario An unexplained handler failure stays a platform fault */
    it("keeps the generic code a platform fault", async () => {
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const { redis, store } = makeRedis([
        () => {
          const actionId = appended[0]!.actionId;
          // What the browser sends for a throw that named no code of its own.
          store.lists.set(uiActionKeys.result(actionId), [
            JSON.stringify({
              ok: false,
              errorCode: "langy_ui_handler_failed",
            }),
          ]);
        },
      ]);
      const service = makeService({ redis, appended });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({
        code: "langy_ui_handler_failed",
        fault: "platform",
      });
    });
  });

  describe("given a pending record the dispatch already wrote", () => {
    // An unclaimed dispatch deletes its own pending record before it answers,
    // so it cannot be used to leave one behind: write it the way dispatch does.
    function seedPending(store: FakeStore) {
      store.kv.set(
        uiActionKeys.pending("a1"),
        JSON.stringify({
          projectId: "project-1",
          conversationId: "conv-1",
          turnId: "turn-1",
          kind: "workbench.duplicateTarget",
          userId: "user-1",
        }),
      );
    }

    describe("when two tabs claim the same action", () => {
      /** @scenario With two tabs open, only the claiming tab executes */
      it("lets exactly one caller claim", async () => {
        const { redis, store } = makeRedis();
        const service = makeService({ redis });
        seedPending(store);

        const args = {
          projectId: "project-1",
          conversationId: "conv-1",
          actionId: "a1",
        };
        // Both tabs are the turn's own user's: only the first claim wins.
        expect(await service.claim({ ...args, userId: "user-1" })).toEqual({
          isClaimed: true,
        });
        expect(await service.claim({ ...args, userId: "user-1" })).toEqual({
          isClaimed: false,
        });
      });
    });

    describe("when a tab claims again because the answer was lost", () => {
      let uiActions: LangyUiActionRepository;
      let claim: (attemptId?: string) => ReturnType<LangyUiActionPageService["claim"]>;

      beforeEach(async () => {
        uiActions = MemoryLangyRepositories.create().uiActions;
        await uiActions.publishPending({
          actionId: "a1",
          pending: {
            projectId: "project-1",
            conversationId: "conv-1",
            turnId: "turn-1",
            kind: "workbench.duplicateTarget",
            userId: "user-1",
          },
          ttlSeconds: 60,
        });
        const page = LangyUiActionPageService.create({ uiActions });
        claim = (attemptId) =>
          page.claim({
            projectId: "project-1",
            conversationId: "conv-1",
            userId: "user-1",
            actionId: "a1",
            attemptId,
          });
      });

      /** @scenario "Asking again wins nothing from another tab" */
      it("confirms the attempt that won, for its own user alone", async () => {
        expect(await claim("tab-1")).toEqual({ isClaimed: true });
        expect(await claim("tab-1")).toEqual({ isClaimed: true });
        expect(await claim("tab-2")).toEqual({ isClaimed: false });
        expect(await claim()).toEqual({ isClaimed: false });
      });

      /** @scenario "Asking again after the backend took the action is refused" */
      it("refuses an attempt once the claim is the backend's", async () => {
        await uiActions.claim({ actionId: "a1", claimant: "langy:backend", ttlSeconds: 60 });

        expect(await claim("tab-1")).toEqual({ isClaimed: false });
      });
    });

    describe("when a claim names another project or conversation", () => {
      /** @scenario A claim naming another project or conversation is refused */
      it("refuses a claim whose pin does not match", async () => {
        const { redis, store } = makeRedis();
        const service = makeService({ redis });
        seedPending(store);

        for (const mismatch of [
          { projectId: "project-2", conversationId: "conv-1" },
          { projectId: "project-1", conversationId: "conv-2" },
        ]) {
          expect(
            await service.claim({
              ...mismatch,
              userId: "user-1",
              actionId: "a1",
            }),
          ).toEqual({ isClaimed: false });
        }
      });
    });

    describe("when the page is a turn ahead of the record the dispatch read", () => {
      /** @scenario The page claims while the conversation's recorded turn still lags */
      it("still claims, because the turn is not what makes a claim legitimate", async () => {
        const { redis, store } = makeRedis();
        const service = makeService({ redis });
        seedPending(store);

        expect(
          await service.claim({
            projectId: "project-1",
            conversationId: "conv-1",
            userId: "user-1",
            actionId: "a1",
          }),
        ).toEqual({ isClaimed: true });
      });
    });
  });

  describe("given an action published for user-1's turn", () => {
    function seedPendingFor(store: FakeStore, pinned: Record<string, string>) {
      store.kv.set(
        uiActionKeys.pending("a1"),
        JSON.stringify({
          projectId: "project-1",
          conversationId: "conv-1",
          turnId: "turn-1",
          kind: "workbench.duplicateTarget",
          ...pinned,
        }),
      );
    }

    describe("when a teammate's session claims it", () => {
      /** @scenario Only the turn's own user may claim its action */
      it("refuses the teammate and still lets the turn's user claim", async () => {
        const { redis, store } = makeRedis();
        seedPendingFor(store, { userId: "user-1" });
        const service = makeService({ redis });
        const args = { projectId: "project-1", conversationId: "conv-1", actionId: "a1" };

        expect(await service.claim({ ...args, userId: "user-2" })).toEqual({ isClaimed: false });
        expect(store.kv.has(uiActionKeys.claim("a1"))).toBe(false);
        expect(await service.claim({ ...args, userId: "user-1" })).toEqual({ isClaimed: true });
      });
    });

    describe("when a teammate's session holds the claim and completes it", () => {
      /** @scenario Only the turn's own user may complete its action */
      it("drops the teammate's completion and keeps the action pending", async () => {
        const { redis, store } = makeRedis();
        seedPendingFor(store, { userId: "user-1" });
        // A claim taken before claims were limited to the turn's user.
        store.kv.set(uiActionKeys.claim("a1"), "user-2");
        const service = makeService({ redis });

        const fromTeammate = await service.complete({
          projectId: "project-1",
          userId: "user-2",
          conversationId: "conv-1",
          actionId: "a1",
          completion: { ok: true },
        });

        expect(fromTeammate).toEqual({ isAccepted: false });
        expect(store.lists.get(uiActionKeys.result("a1"))).toBeUndefined();
        expect(store.kv.has(uiActionKeys.pending("a1"))).toBe(true);
      });
    });
  });

  describe("given an action recorded without its turn's user", () => {
    /** @scenario An action recorded without its turn's user is refused */
    it("refuses every claim and every completion", async () => {
      const { redis, store } = makeRedis();
      store.kv.set(
        uiActionKeys.pending("a1"),
        JSON.stringify({
          projectId: "project-1",
          conversationId: "conv-1",
          turnId: "turn-1",
          kind: "workbench.duplicateTarget",
        }),
      );
      const service = makeService({ redis });
      const args = { projectId: "project-1", conversationId: "conv-1", actionId: "a1" };

      expect(await service.claim({ ...args, userId: "user-1" })).toEqual({ isClaimed: false });

      store.kv.set(uiActionKeys.claim("a1"), "user-1");
      expect(
        await service.complete({ ...args, userId: "user-1", completion: { ok: true } }),
      ).toEqual({ isAccepted: false });
      expect(store.lists.get(uiActionKeys.result("a1"))).toBeUndefined();
    });
  });

  describe("given user-1's session claimed the action", () => {
    function seedClaimed(store: FakeStore) {
      store.kv.set(
        uiActionKeys.pending("a1"),
        JSON.stringify({
          projectId: "project-1",
          conversationId: "conv-1",
          turnId: "turn-1",
          kind: "workbench.duplicateTarget",
          userId: "user-1",
        }),
      );
      store.kv.set(uiActionKeys.claim("a1"), "user-1");
    }

    describe("when another session reports the completion", () => {
      /** @scenario Only the claiming user's session may complete an action */
      it("drops a completion from anyone but the claimant", async () => {
        const { redis, store } = makeRedis();
        seedClaimed(store);
        const service = makeService({ redis });

        const fromOther = await service.complete({
          projectId: "project-1",
          userId: "user-2",
          conversationId: "conv-1",
          actionId: "a1",
          completion: { ok: true },
        });
        expect(fromOther).toEqual({ isAccepted: false });
        expect(store.lists.get(uiActionKeys.result("a1"))).toBeUndefined();

        const fromClaimant = await service.complete({
          projectId: "project-1",
          userId: "user-1",
          conversationId: "conv-1",
          actionId: "a1",
          completion: { ok: true, result: { targetId: "t2" } },
        });
        expect(fromClaimant).toEqual({ isAccepted: true });
        expect(store.lists.get(uiActionKeys.result("a1"))).toHaveLength(1);
        expect(store.kv.has(uiActionKeys.pending("a1"))).toBe(false);
      });
    });

    describe("when the result is over the size ceiling", () => {
      let store: ReturnType<typeof makeRedis>["store"];
      let service: ReturnType<typeof makeService>;

      beforeEach(() => {
        const made = makeRedis();
        store = made.store;
        seedClaimed(store);
        service = makeService({ redis: made.redis });
      });

      it("replaces an oversized result with a typed failure", async () => {
        await service.complete({
          projectId: "project-1",
          userId: "user-1",
          conversationId: "conv-1",
          actionId: "a1",
          completion: { ok: true, result: "x".repeat(70 * 1024) },
        });
        const [raw] = store.lists.get(uiActionKeys.result("a1"))!;
        expect(JSON.parse(raw!)).toEqual({
          ok: false,
          errorCode: "result_too_large",
        });
      });

      /** @scenario A result over the ceiling is measured by its encoded bytes */
      it("measures multi-byte characters by their encoded size", async () => {
        // 30k characters, three bytes each: under the ceiling counted as UTF-16
        // code units, 90KB once encoded.
        await service.complete({
          projectId: "project-1",
          userId: "user-1",
          conversationId: "conv-1",
          actionId: "a1",
          completion: { ok: true, result: "あ".repeat(30 * 1024) },
        });
        const [raw] = store.lists.get(uiActionKeys.result("a1"))!;
        expect(JSON.parse(raw!)).toEqual({
          ok: false,
          errorCode: "result_too_large",
        });
      });
    });
  });

  describe("when no live tab is present for the project", () => {
    /** @scenario With no browser attached the same verb executes on the backend transparently */
    it("publishes anyway and answers from the backend after the claim window", async () => {
      // The claim window is the ONE authority on whether a page is attached.
      // Presence cannot answer this: its heartbeat is mounted per view, so on
      // pages without it "zero sessions" is the permanent state, and a
      // pre-check on it sent every action to the backend past an open tab.
      const { redis } = makeRedis(["wait-empty"]);
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      const runnerCalls: { kind: string; experimentSlug?: string }[] = [];
      const service = makeService({
        redis,
        appended,
        backendRunner: async ({ kind, experimentSlug }) => {
          runnerCalls.push({ kind, experimentSlug });
          return { targetId: "t2" };
        },
      });

      const outcome = await service.dispatch({
        ...DISPATCH,
        kind: "workbench.duplicateTarget",
        payload: { targetId: "t1" },
        experimentSlug: "my-exp",
      });

      expect(outcome.executedVia).toBe("backend");
      expect(outcome.result).toEqual({ targetId: "t2" });
      expect(appended).toHaveLength(1);
      expect(runnerCalls).toEqual([
        { kind: "workbench.duplicateTarget", experimentSlug: "my-exp" },
      ]);
    });
  });

  describe("when the published action goes unclaimed", () => {
    it.each([true, false])(
      "tells the backend whether the key may see dataset rows: %s",
      async (canReadDatasets) => {
        const { redis } = makeRedis(["wait-empty"]);
        const allowed: boolean[] = [];
        const service = makeService({
          redis,
          backendRunner: async (args) => void allowed.push(args.canReadDatasets),
        });

        await service.dispatch({
          ...DISPATCH,
          canReadDatasets,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
          experimentSlug: "my-exp",
        });

        expect(allowed).toEqual([canReadDatasets]);
      },
    );

    /** @scenario An action no page picks up is still carried out, once */
    it("deletes the pending record first, then executes on the backend", async () => {
      const { redis, store } = makeRedis(["wait-empty"]);
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      let pendingAtRunnerTime: boolean | null = null;
      const service = makeService({
        redis,
        appended,
        backendRunner: async () => {
          pendingAtRunnerTime = [...store.kv.keys()].some((key) =>
            key.startsWith("langy:ui:pending:"),
          );
          return { ok: true };
        },
      });

      const outcome = await service.dispatch({
        ...DISPATCH,
        kind: "workbench.duplicateTarget",
        payload: { targetId: "t1" },
        experimentSlug: "my-exp",
      });

      expect(outcome.executedVia).toBe("backend");
      expect(appended).toHaveLength(1);
      // A zombie tab claiming late must find nothing to claim.
      expect(pendingAtRunnerTime).toBe(false);
    });
  });

  describe("when the backend takes the action and goes silent", () => {
    /** @scenario A backend action that runs past the ceiling is reported by the server */
    it("stops waiting at the ceiling rather than holding the caller's budget", async () => {
      // The ceiling is the WHOLE server wait. Awaiting the runner unbounded
      // hands the failure to the CLI's own deadline, which is the layer above,
      // so the caller is told a timeout happened rather than which one.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { redis } = makeRedis(["wait-empty"]);
        const service = makeService({
          redis,
          backendRunner: () => new Promise(() => undefined),
        });

        const dispatch = service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
          experimentSlug: "my-exp",
        });
        dispatch.catch(() => undefined);

        await vi.advanceTimersByTimeAsync(UI_ACTION_MAX_BUDGET_MS);
        await expect(dispatch).rejects.toMatchObject({
          code: "langy_ui_timeout",
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("when a page claimed the action and went silent", () => {
    /** @scenario A page that takes an action and goes quiet leaves nothing half done */
    it("times out without running the backend", async () => {
      // The first scripted wait plants the claim before it lapses: the page
      // took the action and never completed. The second wait times out too.
      const plantClaimHolder: { current?: () => void } = {};
      const { redis, store } = makeRedis([() => plantClaimHolder.current?.(), "wait-empty"]);
      plantClaimHolder.current = () => {
        const pendingKey = [...store.kv.keys()].find((key) => key.startsWith("langy:ui:pending:"));
        if (!pendingKey) return;
        const actionId = pendingKey.replace("langy:ui:pending:", "");
        store.kv.set(uiActionKeys.claim(actionId), "user-1");
      };
      let runnerCalled = false;
      const service = makeService({
        redis,
        backendRunner: async () => {
          runnerCalled = true;
          return {};
        },
      });

      await expect(
        service.dispatch({
          ...DISPATCH,
          kind: "workbench.duplicateTarget",
          payload: { targetId: "t1" },
        }),
      ).rejects.toMatchObject({ code: "langy_ui_timeout" });
      expect(runnerCalled).toBe(false);
    });
  });

  describe("when a tab claims as the dispatch hands the action to the backend", () => {
    /** @scenario A tab claiming as the dispatch gives up never double-executes */
    it("refuses the late claim, so only the backend runs the action", async () => {
      const { redis, hooks } = makeRedis(["wait-empty"]);
      const appended: {
        actionId: string;
        kind: string;
        payload: unknown;
      }[] = [];
      let runnerCalls = 0;
      const service = makeService({
        redis,
        appended,
        backendRunner: async () => {
          runnerCalls += 1;
          return { ok: true };
        },
      });

      // The tab already read and validated the pending record and only gets to
      // its SET NX now. Hooking the pending delete puts that claim at the exact
      // interleaving: the dispatch has decided to run on the backend, and the
      // record the tab validated is still there.
      let lateClaim: { isClaimed: boolean } | undefined;
      hooks.beforeDel = async () => {
        lateClaim ??= await service.claim({
          projectId: "project-1",
          userId: "user-1",
          conversationId: "conv-1",
          actionId: appended[0]!.actionId,
        });
      };

      const outcome = await service.dispatch({
        ...DISPATCH,
        kind: "workbench.duplicateTarget",
        payload: { targetId: "t1" },
        experimentSlug: "my-exp",
      });

      expect(outcome.executedVia).toBe("backend");
      expect(lateClaim).toEqual({ isClaimed: false });
      expect(runnerCalls).toBe(1);
    });
  });
});
