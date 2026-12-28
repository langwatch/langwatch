/**
 * @vitest-environment node
 * @see ../../../../specs/evaluate-door-failure-modes.feature
 */
import type { EvaluateAnswer, PlainJsonEvaluateCall } from "@langwatch/evaluation-contract";
import type * as observabilityModule from "@langwatch/observability";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EvaluationLateCallRepository } from "../../repositories/evaluation-late-call.repository.ts";
import { MemoryEvaluationLateCallRepository } from "../../repositories/memory/memory.evaluation-late-call.repository.ts";
import { EvaluationLateCallService } from "../evaluation-late-call.service.ts";

const logged = await vi.hoisted(async () => {
  const { createTestLogger } = await import("@langwatch/test-harness");
  return createTestLogger();
});
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof observabilityModule>()),
  createLogger: () => logged.logger,
}));

const PLAIN_JSON_WAIT_MS = 95_000;
const STORE_WAIT_MS = 1_000;
const MARK_TTL_MS = 15_000;
const ANSWER_TTL_MS = 2 * 60_000;
/** Polling at 1 s plus this keeps a read out from 94.54 s to 95.17 s of the resend's wait. */
const SLOW_READ_MS = 630;
const VERDICT: EvaluateAnswer = { status: 200, body: '{"status":"processed","passed":true}' };
const NOT_JUDGED: EvaluateAnswer = { status: 200, body: '{"status":"error","passed":true}' };

/** The marks over a clock that moves with the fake timers. */
function marks() {
  let now = 0;
  const repository = MemoryEvaluationLateCallRepository.create({ nowMs: () => now });
  const advance = async (ms: number) => {
    now += ms;
    await vi.advanceTimersByTimeAsync(ms);
  };
  return { repository, advance };
}

type CallShape = Partial<
  Pick<PlainJsonEvaluateCall<EvaluateAnswer>, "projectId" | "evaluatorSlug" | "asGuardrail">
> & { body?: Record<string, unknown>; bodyBytes?: number | undefined; signal?: AbortSignal };

/** A call whose judge answers only when the test says so, or fails. */
function slowCall(shape: CallShape = {}) {
  const judges: { answer: (a: EvaluateAnswer) => void; fail: (e: Error) => void }[] = [];
  const beforeReplay = vi.fn(() => Promise.resolve());
  const call: PlainJsonEvaluateCall<EvaluateAnswer> = {
    projectId: "project-1",
    evaluatorSlug: "langevals/llm_boolean",
    asGuardrail: false,
    body: { data: { output: "hi" } },
    bodyBytes: 100,
    signal: new AbortController().signal,
    ...shape,
    run: () =>
      new Promise((answer, fail) => {
        judges.push({ answer, fail });
      }),
    beforeReplay,
    replay: (replayed) => ({ status: 200, body: replayed }),
  };
  return { call, judges, beforeReplay };
}

/** A first call that answered 504 and whose judge goes on. */
async function lateCall({
  lateCalls,
  advance = (ms: number) => vi.advanceTimersByTimeAsync(ms),
  shape,
}: {
  lateCalls: EvaluationLateCallService;
  advance?: (ms: number) => Promise<unknown>;
  shape?: CallShape;
}) {
  const first = slowCall(shape);
  const answered = lateCalls.answer(first.call).catch((error: unknown) => error);
  await advance(PLAIN_JSON_WAIT_MS);
  expect(await answered).toMatchObject({ code: "evaluation_response_timeout" });
  return first;
}

/** A resend, and how many judges it started after `ms`. */
async function resent({
  lateCalls,
  advance = (ms: number) => vi.advanceTimersByTimeAsync(ms),
  shape,
  ms = 2_000,
}: {
  lateCalls: EvaluationLateCallService;
  advance?: (ms: number) => Promise<unknown>;
  shape?: CallShape;
  ms?: number;
}) {
  const again = slowCall(shape);
  const answered = lateCalls.answer(again.call).catch((error: unknown) => error);
  await advance(ms);
  return { ...again, answered };
}

const unreachable: EvaluationLateCallRepository = {
  mark: () => Promise.reject(new Error("redis is unreachable")),
  read: () => Promise.reject(new Error("redis is unreachable")),
  renew: () => Promise.reject(new Error("redis is unreachable")),
  settle: () => Promise.reject(new Error("redis is unreachable")),
};

const stalled: EvaluationLateCallRepository = {
  mark: () => new Promise(() => undefined),
  read: () => new Promise(() => undefined),
  renew: () => new Promise(() => undefined),
  settle: () => new Promise(() => undefined),
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given a plain JSON evaluate call whose late judge failed or did not judge", () => {
  describe.each([
    ["failed", (first: ReturnType<typeof slowCall>) => first.judges[0]?.fail(new Error("gone"))],
    [
      "answered without a verdict",
      (first: ReturnType<typeof slowCall>) => first.judges[0]?.answer(NOT_JUDGED),
    ],
  ])("when it %s and the same call is sent again", (_, settle) => {
    /** @scenario "A late judge that fails lets the next resend judge again" */
    it("judges it again", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      const first = await lateCall({ lateCalls });
      settle(first);
      await vi.advanceTimersByTimeAsync(0);

      const again = await resent({ lateCalls, ms: 0 });

      expect(again.judges).toHaveLength(1);
    });
  });

  describe("when the late judge fails while the resend waits", () => {
    /** @scenario "A late judge that fails lets the next resend judge again" */
    it("stops waiting and judges the resend", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      const first = await lateCall({ lateCalls });
      const again = await resent({ lateCalls });
      expect(again.judges).toHaveLength(0);

      first.judges[0]?.fail(new Error("the judge failed"));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(again.judges).toHaveLength(1);
    });
  });
});

describe("given a late judge whose pod stopped, so nobody renews its mark", () => {
  describe("when the holder stops renewing", () => {
    /** @scenario "A late judge that fails lets the next resend judge again" */
    it("lets the mark run out and judges the resend", async () => {
      const { repository, advance } = marks();
      const renewals = vi.spyOn(repository, "renew").mockResolvedValue(undefined);
      const lateCalls = EvaluationLateCallService.create({ calls: repository });
      await lateCall({ lateCalls, advance });

      const again = await resent({ lateCalls, advance, ms: MARK_TTL_MS + 1_000 });

      expect(renewals).toHaveBeenCalled();
      expect(again.judges).toHaveLength(1);
    });
  });
});

describe("given a late judge whose mark was lost once", () => {
  describe.each([
    [
      "the first write of the mark failed",
      (repository: MemoryEvaluationLateCallRepository) =>
        vi.spyOn(repository, "mark").mockRejectedValueOnce(new Error("redis is away")),
    ],
    [
      "the store was away until the mark ran out",
      (repository: MemoryEvaluationLateCallRepository) =>
        vi
          .spyOn(repository, "renew")
          .mockRejectedValueOnce(new Error("redis is away"))
          .mockRejectedValueOnce(new Error("redis is away"))
          .mockRejectedValueOnce(new Error("redis is away")),
    ],
  ])("when %s and the same call is sent again", (_, lose) => {
    /** @scenario "The marks of late calls failing never stop an evaluation" */
    it("writes the mark again, so the resend starts no judge and gets the verdict", async () => {
      const { repository, advance } = marks();
      lose(repository);
      const lateCalls = EvaluationLateCallService.create({ calls: repository });
      const first = await lateCall({ lateCalls, advance });
      await advance(MARK_TTL_MS + 6_000);

      const again = await resent({ lateCalls, advance, ms: 1_000 });
      expect(again.judges).toHaveLength(0);
      first.judges[0]?.answer(VERDICT);
      await advance(1_000);

      await expect(again.answered).resolves.toEqual(VERDICT);
    });
  });
});

describe("given a late judge's verdict", () => {
  describe("when the same call is sent again more than 2 minutes after it", () => {
    /** @scenario "Different evaluate calls at the same time each get their own judge" */
    it("judges it again", async () => {
      const { repository, advance } = marks();
      const lateCalls = EvaluationLateCallService.create({ calls: repository });
      const first = await lateCall({ lateCalls, advance });
      first.judges[0]?.answer(VERDICT);
      await advance(0);
      await advance(ANSWER_TTL_MS - 1_000);
      const kept = await resent({ lateCalls, advance, ms: 0 });
      await expect(kept.answered).resolves.toEqual(VERDICT);
      expect(kept.judges).toHaveLength(0);

      await advance(2_000);

      expect((await resent({ lateCalls, advance, ms: 0 })).judges).toHaveLength(1);
    });
  });

  describe.each([
    ["another project", { projectId: "project-2" }],
    ["another evaluator", { evaluatorSlug: "langevals/exact_match" }],
    ["the guardrail flag set", { asGuardrail: true }],
    ["another body", { body: { data: { output: "bye" } } }],
  ])("when a call with %s arrives", (_, shape) => {
    /** @scenario "Different evaluate calls at the same time each get their own judge" */
    it("starts its own judge", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      const first = await lateCall({ lateCalls });
      first.judges[0]?.answer(VERDICT);
      await vi.advanceTimersByTimeAsync(0);

      expect((await resent({ lateCalls, shape, ms: 0 })).judges).toHaveLength(1);
    });
  });

  describe("when a second identical call goes late after the verdict was kept", () => {
    it("keeps the first verdict for resends", async () => {
      const { repository, advance } = marks();
      const lateCalls = EvaluationLateCallService.create({ calls: repository });
      const first = await lateCall({ lateCalls, advance });
      const concurrent = slowCall();
      const concurrentAnswered = lateCalls.answer(concurrent.call).catch((e: unknown) => e);
      await advance(1_000);
      first.judges[0]?.answer(VERDICT);
      await advance(1_000);
      expect(await concurrentAnswered).toEqual(VERDICT);

      const again = await resent({ lateCalls, advance, ms: 1_000 });

      expect(again.judges).toHaveLength(0);
      await expect(again.answered).resolves.toEqual(VERDICT);
    });
  });
});

describe("given a late judge's answer and a resend whose caller may not read what it names", () => {
  describe("when the resend arrives", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("asks before handing the answer over, and refuses when it may not", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      const first = await lateCall({ lateCalls });
      first.judges[0]?.answer(VERDICT);
      await vi.advanceTimersByTimeAsync(0);
      const again = slowCall();
      again.beforeReplay.mockRejectedValueOnce(new Error("traces:view refused"));

      await expect(lateCalls.answer(again.call)).rejects.toThrow("traces:view refused");
      expect(again.judges).toHaveLength(0);
    });
  });
});

describe("given a late judge's answer and a permission check that never answers", () => {
  describe("when the resend's own wait is spent", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("answers the same 504 on time and starts no judge", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      const first = await lateCall({ lateCalls });
      first.judges[0]?.answer(VERDICT);
      await vi.advanceTimersByTimeAsync(0);
      const again = slowCall();
      again.beforeReplay.mockReturnValueOnce(new Promise(() => undefined));
      const answered = lateCalls.answer(again.call).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);

      expect(await answered).toMatchObject({ code: "evaluation_response_timeout" });
      expect(again.judges).toHaveLength(0);
    });
  });
});

describe("given a late judge's answer and a permission check still running", () => {
  describe("when the resend's caller leaves", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("stops at once with the 504 the door answers as a 499, and starts no judge", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      const first = await lateCall({ lateCalls });
      first.judges[0]?.answer(VERDICT);
      await vi.advanceTimersByTimeAsync(0);
      const leaving = new AbortController();
      const again = slowCall({ signal: leaving.signal });
      again.beforeReplay.mockReturnValueOnce(new Promise(() => undefined));
      const answered = lateCalls.answer(again.call).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);

      leaving.abort();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(await Promise.race([answered, Promise.resolve("still waiting")])).toMatchObject({
        code: "evaluation_response_timeout",
      });
      expect(again.judges).toHaveLength(0);
    });
  });
});

describe("given a resend waiting for a late judge", () => {
  describe("when its caller leaves", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("stops waiting and starts no judge", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      await lateCall({ lateCalls });
      const leaving = new AbortController();
      const again = await resent({ lateCalls, shape: { signal: leaving.signal } });

      leaving.abort();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(await again.answered).toMatchObject({ code: "evaluation_response_timeout" });
      expect(again.judges).toHaveLength(0);
    });
  });

  describe("when a read of the marks is still out as its own wait runs out", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("answers the 504 on time instead of after the read", async () => {
      const { repository } = marks();
      const lateCalls = EvaluationLateCallService.create({ calls: repository });
      await lateCall({ lateCalls });
      vi.spyOn(repository, "read").mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ kind: "running", holder: "first" }), SLOW_READ_MS);
          }),
      );
      const again = await resent({ lateCalls, ms: PLAIN_JSON_WAIT_MS });

      expect(await Promise.race([again.answered, Promise.resolve("still waiting")])).toMatchObject({
        code: "evaluation_response_timeout",
      });
      expect(again.judges).toHaveLength(0);
    });
  });

  describe("when one read of the marks fails in the middle of the wait", () => {
    /** @scenario "The marks of late calls failing never stop an evaluation" */
    it("keeps waiting instead of starting a second judge", async () => {
      const { repository } = marks();
      const lateCalls = EvaluationLateCallService.create({ calls: repository });
      const first = await lateCall({ lateCalls });
      const again = await resent({ lateCalls });
      vi.spyOn(repository, "read").mockRejectedValueOnce(new Error("one lost read"));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(again.judges).toHaveLength(0);

      first.judges[0]?.answer(VERDICT);
      await vi.advanceTimersByTimeAsync(1_000);

      await expect(again.answered).resolves.toEqual(VERDICT);
    });
  });
});

describe.each([
  ["cannot be read or written", unreachable],
  ["never answers", stalled],
])("given the store of late evaluate calls %s", (_, calls) => {
  describe("when an evaluate call arrives and its judge is slow", () => {
    /** @scenario "The marks of late calls failing never stop an evaluation" */
    it("judges it as before and answers the 504 well before the proxy's 100 s cut", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls });
      const { call, judges } = slowCall();
      const answered = lateCalls.answer(call).catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(STORE_WAIT_MS);
      expect(judges).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(PLAIN_JSON_WAIT_MS);

      expect(await answered).toMatchObject({ code: "evaluation_response_timeout" });
    });
  });
});

describe.each([
  ["no declared size", undefined],
  ["more than 1 MB", 2_000_000],
])("given a body with %s", (_, bodyBytes) => {
  describe("when the same call is sent again while the first judge is late", () => {
    /** @scenario "A body too large or too deep to tell apart is judged as before" */
    it("is not told apart, so it is judged as before", async () => {
      const read = vi.fn(() => Promise.resolve({ kind: "none" } as const));
      const lateCalls = EvaluationLateCallService.create({
        calls: { ...unreachable, read },
      });
      await lateCall({ lateCalls, shape: { bodyBytes } });

      expect((await resent({ lateCalls, shape: { bodyBytes }, ms: 0 })).judges).toHaveLength(1);
      expect(read).not.toHaveBeenCalled();
    });
  });
});

describe("given a body with an unused field nested 100,000 levels deep", () => {
  describe("when it is sent", () => {
    /** @scenario "A body too large or too deep to tell apart is judged as before" */
    it("is judged as before and not tracked", async () => {
      let deep: Record<string, unknown> = {};
      for (let level = 0; level < 100_000; level++) deep = { nested: deep };
      const read = vi.fn(() => Promise.resolve({ kind: "none" } as const));
      const lateCalls = EvaluationLateCallService.create({ calls: { ...unreachable, read } });
      const { call, judges } = slowCall({ body: { data: { output: "hi" }, unused: deep } });

      void lateCalls.answer(call).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(0);

      expect(judges).toHaveLength(1);
      expect(read).not.toHaveBeenCalled();
    });
  });
});

describe("given two calls whose bodies differ only in key order", () => {
  describe.each([
    [
      "plain keys",
      { output: "hi", expected_output: "hi" },
      { expected_output: "hi", output: "hi" },
    ],
    ["keys a locale sort ties", { "\u00e9": 1, "e\u0301": 2 }, { "e\u0301": 2, "\u00e9": 1 }],
  ])("when the second call, with %s, arrives while the first judge is late", (_, first, second) => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("is the same call and starts no judge", async () => {
      const lateCalls = EvaluationLateCallService.create({ calls: marks().repository });
      await lateCall({ lateCalls, shape: { body: { data: first } } });

      expect((await resent({ lateCalls, shape: { body: { data: second } } })).judges).toHaveLength(
        0,
      );
    });
  });
});
