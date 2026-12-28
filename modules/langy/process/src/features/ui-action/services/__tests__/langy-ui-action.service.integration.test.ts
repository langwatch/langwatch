import { LangyUiActionUnknownError } from "@langwatch/langy-contract";
/**
 * The dispatch → claim → complete round trip against a REAL Redis, so the BLPOP wait, the SET NX
 * claim race and the pending-record lifecycle stay exact (specs/langy/langy-ui-actions.feature).
 */
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { testRedisUrl } from "../../../../__tests__/support/test-redis-url.ts";
import {
  RedisLangyUiActionRepository,
  uiActionKeys,
} from "../../../../repositories/redis/redis.langy-ui-action.repository.ts";
import type {
  LangyUiActionCatalog,
  LangyUiActionDefinition,
} from "../langy-ui-action-catalog.service.ts";
import { LangyUiActionPageService } from "../langy-ui-action-page.service.ts";
import { LangyUiActionService } from "../langy-ui-action.service.ts";

const FAKE_DEFINITIONS: Record<string, LangyUiActionDefinition> = {
  "workbench.duplicateTarget": {
    payloadSchema: z.object({ targetId: z.string() }),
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

let redis: Redis;
let redisContainer: StartedRedisContainer | null = null;

const IDS = {
  projectId: "project-ui",
  userId: "user-ui",
  conversationId: "conv-ui",
  canReadDatasets: false,
  turnId: "turn-ui",
};

function makeService({
  appended,
  backendRunner,
}: {
  appended: { actionId: string }[];
  backendRunner?: (args: { kind: string }) => Promise<unknown>;
}) {
  const dispatcher = LangyUiActionService.create({
    uiActions: RedisLangyUiActionRepository.create({ redis }),
    conversations: {
      getById: async () => ({ currentTurnId: IDS.turnId, origin: "interactive" as const }),
    },
    buffer: {
      appendUiAction: async ({ actionId }) => {
        appended.push({ actionId });
      },
    },
    actions: new FakeUiActionCatalog(),
    ...(backendRunner ? { backendRunner } : {}),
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

async function clearUiKeys() {
  const keys = await redis.keys("langy:ui:*");
  if (keys.length > 0) await redis.del(...keys);
}

beforeAll(async () => {
  const configuredUrl = testRedisUrl();
  if (configuredUrl) {
    redis = new Redis(configuredUrl);
  } else {
    redisContainer = await new RedisContainer("redis:alpine").start();
    redis = new Redis(redisContainer.getConnectionUrl());
  }
  await clearUiKeys();
}, 60_000);

afterEach(async () => {
  await clearUiKeys();
});

afterAll(async () => {
  redis.disconnect();
  await redisContainer?.stop();
});

describe("LangyUiActionService against real Redis", () => {
  /** @scenario Agent invokes a workbench action and the attached browser applies it live */
  it("returns the completion a concurrent claim and complete deliver", async () => {
    const appended: { actionId: string }[] = [];
    const service = makeService({ appended });

    const dispatch = service.dispatch({
      ...IDS,
      kind: "workbench.duplicateTarget",
      payload: { targetId: "t1" },
    });

    // The page's side, racing the dispatch's blocking wait.
    const page = (async () => {
      while (appended.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const actionId = appended[0]!.actionId;
      const claim = await service.claim({ ...IDS, actionId });
      expect(claim).toEqual({ isClaimed: true });
      const complete = await service.complete({
        ...IDS,
        actionId,
        completion: { ok: true, result: { targetId: "t2" } },
      });
      expect(complete).toEqual({ isAccepted: true });
    })();

    const [outcome] = await Promise.all([dispatch, page]);
    expect(outcome).toMatchObject({
      status: "done",
      executedVia: "browser",
      result: { targetId: "t2" },
    });
    // The round trip consumed its keys: nothing pending, nothing left to read.
    const actionId = appended[0]!.actionId;
    expect(await redis.get(uiActionKeys.pending(actionId))).toBeNull();
  });

  /** @scenario With two tabs open, only the claiming tab executes */
  it("lets exactly one of two concurrent claims through", async () => {
    const appended: { actionId: string }[] = [];
    const service = makeService({ appended });

    const dispatch = service
      .dispatch({
        ...IDS,
        kind: "workbench.duplicateTarget",
        payload: { targetId: "t1" },
      })
      .catch((error: unknown) => error);

    while (appended.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const actionId = appended[0]!.actionId;

    // Two tabs of the turn's own user race for the one claim.
    const [first, second] = await Promise.all([
      service.claim({ ...IDS, actionId }),
      service.claim({ ...IDS, actionId }),
    ]);
    expect([first.isClaimed, second.isClaimed].toSorted((a, b) => Number(a) - Number(b))).toEqual([
      false,
      true,
    ]);

    await service.complete({
      ...IDS,
      actionId,
      completion: { ok: true },
    });
    const outcome = await dispatch;
    expect(outcome).toMatchObject({ executedVia: "browser" });
  });

  /** @scenario Only the turn's own user may claim its action */
  it("refuses a teammate's claim and returns the turn's user's completion", async () => {
    const appended: { actionId: string }[] = [];
    const service = makeService({ appended });

    const dispatch = service.dispatch({
      ...IDS,
      kind: "workbench.duplicateTarget",
      payload: { targetId: "t1" },
    });

    const pages = (async () => {
      while (appended.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const actionId = appended[0]!.actionId;
      expect(await service.claim({ ...IDS, userId: "user-teammate", actionId })).toEqual({
        isClaimed: false,
      });
      expect(await service.claim({ ...IDS, actionId })).toEqual({ isClaimed: true });
      await service.complete({
        ...IDS,
        actionId,
        completion: { ok: true, result: { targetId: "t2" } },
      });
    })();

    const [outcome] = await Promise.all([dispatch, pages]);
    expect(outcome).toMatchObject({ executedVia: "browser", result: { targetId: "t2" } });
  });

  /** @scenario With no browser attached the same verb executes on the backend transparently */
  it("falls back to the backend when the real claim window lapses unclaimed", async () => {
    const appended: { actionId: string }[] = [];
    let pendingAtRunnerTime: string | null = "unread";
    const service = makeService({
      appended,
      backendRunner: async ({ kind }) => {
        // The pending record must be gone BEFORE the backend runs, so a zombie
        // tab waking later finds nothing to claim.
        const actionId = appended[0]!.actionId;
        pendingAtRunnerTime = await redis.get(uiActionKeys.pending(actionId));
        return { via: "backend", kind };
      },
    });

    const outcome = await service.dispatch({
      ...IDS,
      kind: "workbench.duplicateTarget",
      payload: { targetId: "t1" },
      experimentSlug: "my-exp",
    });

    expect(outcome).toMatchObject({
      status: "done",
      executedVia: "backend",
      result: { via: "backend", kind: "workbench.duplicateTarget" },
    });
    expect(appended).toHaveLength(1);
    expect(pendingAtRunnerTime).toBeNull();
  }, 15_000);
});
