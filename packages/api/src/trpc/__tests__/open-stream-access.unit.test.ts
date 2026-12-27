/**
 * An open subscription is held to the decision that opened it, asked again as time passes.
 * @see specs/ai-gateway/governance/personal-project-readers.feature
 * @vitest-environment node
 */
import type { AuthzGetDecisionInput, PermissionDecision } from "@langwatch/authorization";
import { defineTrpcContract, moduleApi } from "@langwatch/module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApiDouble } from "../../__tests__/api-double.ts";
import type { Authorize } from "../../access/access.ts";
import { SessionReader } from "../../hosting/session-reader.ts";
import { composeTrpcRouters } from "../compose.ts";
import { TrpcHost } from "../host.ts";
import { defineTrpcRouter } from "../runtime.ts";

const logged = vi.hoisted(() => [] as { fields: Record<string, unknown>; message?: string }[]);

vi.mock("@langwatch/observability", async (importOriginal) => {
  const record = (fields: Record<string, unknown>, message?: string) => {
    logged.push({ fields, message });
  };

  return {
    ...((await importOriginal()) as object),
    createLogger: () => ({ debug: () => {}, info: record, warn: record, error: record }),
  };
});

const MINUTE = 60_000;
const LIMIT = 5 * MINUTE;

interface FeedApi {
  watch(input: { signal: AbortSignal | undefined }): AsyncIterable<{ id: string }>;
}

const FeedApi = moduleApi<FeedApi>()("annotation");

const feedRouter = defineTrpcRouter(
  FeedApi,
  defineTrpcContract("feed")
    .subscription("watch")
    .withInput(z.object({ projectId: z.string() }))
    .withOutput(z.object({ id: z.string() }))
    .build(),
)
  .procedure("watch")
  .withPermission("annotations:view")
  .handle(({ app, signal }) => app.watch({ signal }))
  .build();

/** A source the test pushes into. One that is deaf never looks at the signal it is handed. */
class Feed implements FeedApi {
  isReleased = false;
  #waiting: ((id: string | null) => void) | undefined;

  constructor(private readonly options: { deaf: boolean }) {}

  push(id: string): void {
    this.#waiting?.(id);
  }

  async *watch({ signal }: { signal: AbortSignal | undefined }): AsyncGenerator<{ id: string }> {
    if (!this.options.deaf) signal?.addEventListener("abort", () => this.#waiting?.(null));
    try {
      while (true) {
        const id = await new Promise<string | null>((resolve) => {
          this.#waiting = resolve;
        });
        if (id === null) return;
        yield { id };
      }
    } finally {
      this.isReleased = true;
    }
  }
}

const permitted = async (): Promise<PermissionDecision> => ({
  permitted: true,
  organizationRole: "ADMIN",
});
const refusedFor =
  (denialReason: PermissionDecision["denialReason"]) => async (): Promise<PermissionDecision> => ({
    permitted: false,
    organizationRole: "ADMIN",
    denialReason,
  });

/** A stream Adam opened, with its first value already awaited. */
async function openStream({
  deaf = false,
  staffMember,
}: { deaf?: boolean; staffMember?: string } = {}) {
  const asked: AuthzGetDecisionInput[] = [];
  const access = { answer: permitted as () => Promise<PermissionDecision> };
  const trpc = TrpcHost.create({
    sessions: SessionReader.create({
      verify: async () => ({
        userId: "adam",
        ...(staffMember ? { impersonator: { id: staffMember } } : {}),
      }),
    }),
    authz: createApiDouble<Authorize>({
      getDecision: (input) => {
        asked.push(input);

        return access.answer();
      },
      checkScopeLineage: async () => ({ kind: "consistent" }),
      organizationOf: async () => null,
      projectKindOf: async () => "application",
    }),
  });
  const feed = new Feed({ deaf });
  trpc.mount(composeTrpcRouters("feed", [feedRouter]), () => feed);

  const reader = new AbortController();
  const context = await trpc.context({
    request: new Request("http://api.test/api/sse/feed.watch"),
    signal: reader.signal,
  });
  const caller = trpc.router.createCaller(context, { signal: reader.signal });
  /** The host's router names none of its procedures, so this one is read by its path. */
  const watch: (input: { projectId: string }) => Promise<AsyncIterable<unknown>> = Reflect.get(
    Reflect.get(caller, "feed"),
    "watch",
  );
  const stream = await watch({ projectId: "olives" });
  const values = stream[Symbol.asyncIterator]();

  /** What the reader's wait came to: `undefined` for as long as it is still waiting. */
  const outcome: { of?: unknown } = {};
  const awaitNext = async () => {
    try {
      outcome.of = await values.next();
    } catch (error) {
      outcome.of = { error };
    }
  };
  const read = () => {
    outcome.of = undefined;
    void awaitNext();

    return vi.advanceTimersByTimeAsync(0);
  };
  await read();

  return { asked, access, feed, reader, values, outcome, read };
}

const REFUSED = { error: expect.objectContaining({ code: "permission_denied" }) };

beforeEach(() => {
  logged.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given an open stream whose reader may still look", () => {
  /** @scenario "PP61 A live stream ends soon after its reader may no longer look" */
  it("goes on, and asks by the clock and never by the event", async () => {
    const { asked, feed, outcome, read } = await openStream();
    expect(asked).toHaveLength(1);

    for (const id of ["a", "b", "c"]) {
      feed.push(id);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome.of).toEqual({ done: false, value: { id } });
      await read();
    }
    expect(asked).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60 * MINUTE);

    expect(outcome.of).toBeUndefined();
    expect(asked.length).toBeGreaterThan(29);
    expect(asked.length).toBeLessThan(42);

    feed.push("d");
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.of).toEqual({ done: false, value: { id: "d" } });
  });
});

describe("given an open stream whose reader may no longer look", () => {
  /** @scenario "PP61 A live stream ends soon after its reader may no longer look" */
  /** @scenario "PP17 The switch takes effect in seconds" */
  it.each([
    ["overseer access was turned off", "personal-project-private"],
    ["the right was taken away", "no-grant"],
    ["they left the organization", "no-membership"],
  ] as const)("ends within the limit when %s", async (_why, denialReason) => {
    const { access, feed, outcome } = await openStream();

    access.answer = refusedFor(denialReason);
    await vi.advanceTimersByTimeAsync(LIMIT);

    expect(outcome.of).toEqual(REFUSED);
    expect(feed.isReleased).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  /** @scenario "PP61 A live stream ends soon after its reader may no longer look" */
  it("ends one whose source ignores its signal, and shows nothing it says afterwards", async () => {
    const { access, feed, outcome, read } = await openStream({ deaf: true });

    access.answer = refusedFor("personal-project-private");
    await vi.advanceTimersByTimeAsync(LIMIT);
    expect(outcome.of).toEqual(REFUSED);

    feed.push("after the close");
    await read();

    expect(outcome.of).toEqual({ done: true, value: undefined });
    expect(feed.isReleased).toBe(true);
  });
});

describe("given access that cannot be checked", () => {
  /** @scenario "PP61b A live stream outlasts a check that cannot be made" */
  it.each([
    ["fails", () => Promise.reject(new Error("the database is down"))],
    ["never answers", () => new Promise<PermissionDecision>(() => {})],
  ])("keeps the stream while the check %s, and asks again at each turn", async (_how, answer) => {
    const { access, asked, outcome } = await openStream();

    access.answer = answer;
    await vi.advanceTimersByTimeAsync(30 * MINUTE);

    expect(outcome.of).toBeUndefined();
    expect(asked.length).toBeGreaterThan(10);
    expect(logged.map(({ message }) => message)).toContainEqual(
      expect.stringContaining("its last answer stands"),
    );

    access.answer = refusedFor("personal-project-private");
    await vi.advanceTimersByTimeAsync(LIMIT);

    expect(outcome.of).toEqual(REFUSED);
  });

  /** @scenario "PP61b A live stream outlasts a check that cannot be made" */
  it("still ends within the limit when one check fails after access was lost", async () => {
    const { access, outcome } = await openStream();
    access.answer = () => {
      access.answer = refusedFor("personal-project-private");

      return new Promise<PermissionDecision>(() => {});
    };

    await vi.advanceTimersByTimeAsync(LIMIT);

    expect(outcome.of).toEqual(REFUSED);
  });
});

describe("given a stream that closes", () => {
  it("asks nothing more once its reader has gone", async () => {
    const { asked, feed, reader, outcome } = await openStream();

    reader.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(outcome.of).toEqual({ done: true, value: undefined });
    expect(feed.isReleased).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(asked).toHaveLength(1);
  });

  it("asks nothing more once its reader has gone, though its source ignores that", async () => {
    const { reader } = await openStream({ deaf: true });

    reader.abort();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("asks nothing more once its reader stops reading", async () => {
    const { feed, values } = await openStream();
    feed.push("a");
    await vi.advanceTimersByTimeAsync(0);

    await values.return?.();

    expect(feed.isReleased).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("given a member of staff who opened a stream as somebody else", () => {
  /** @scenario "PP61c Staying on a page is not a new look" */
  it("marks every later question as asked again, under the same two names", async () => {
    const { asked } = await openStream({ staffMember: "sam-of-staff" });

    await vi.advanceTimersByTimeAsync(10 * MINUTE);

    const [opening, ...later] = asked;
    expect(opening).not.toHaveProperty("recheck");
    expect(later.length).toBeGreaterThan(3);
    for (const question of later) expect(question).toEqual({ ...opening, recheck: true });

    const named = logged.filter(({ message }) => message?.includes("under impersonation"));
    expect(named).toHaveLength(asked.length);
    for (const { fields } of named) {
      expect(fields).toMatchObject({ actorUserId: "sam-of-staff", subjectUserId: "adam" });
    }
  });
});
