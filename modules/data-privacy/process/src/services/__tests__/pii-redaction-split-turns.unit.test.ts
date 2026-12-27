/**
 * @vitest-environment node
 * Redaction spans on the split slots (ADR-207 v14): the oldest span first, and a span that
 * cannot finish in time shed before any call. Fake clock, model at 2.5 ms a character unless
 * slowed. Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import type { PiiDetectionOutcome, PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { ConcurrencyLimiter } from "@langwatch/limiter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SplittingPiiRedactionModelChannel } from "../../channels/pii-redaction-model.channel.ts";
import {
  MODEL_CALL_RULES,
  PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
  PII_REDACTION_MODEL_TIMEOUT_MS,
  SPLIT_RUN_RULES,
} from "../../rules/pii-redaction-model.rules.ts";
import type { SplitOutcome } from "../../rules/pii-redaction-split-outcome.rules.ts";
import { PiiRedactionModelBreakersService } from "../pii-redaction-model-breakers.service.ts";
import { PiiRedactionSplitCallsService } from "../pii-redaction-split-calls.service.ts";
import { PiiRedactionModelCallsService } from "../pii-redaction-model-calls.service.ts";
import { metrics, planSpanCalls } from "./pii-redaction-model.split-setup.fixture.ts";
import { filler } from "./pii-redaction-split.fixture.ts";

/** How the model meets one call: answers it, refuses it, never answers or throttles it. */
type ModelTurn = "answer" | "fail" | "hang" | "throttle";

/**
 * One process's split calls over a model that answers each call in `msPerCharacter`, or as
 * `turnOf` says for the call's first piece.
 */
function processOverModel({
  msPerCharacter = 2.5,
  turnOf = () => "answer",
}: {
  msPerCharacter?: number;
  turnOf?: (piece: string) => ModelTurn;
} = {}) {
  const sent: string[] = [];
  const sentTimes: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const callOf = async (request: PiiDetectionRequest): Promise<void> => {
    const turn = turnOf(request.texts[0] ?? "");
    if (turn === "fail") throw new Error("model refused");
    if (turn === "hang") {
      // Never answers: only the abort at the time cap or the deadline ends it.
      return new Promise<void>((_, reject) =>
        request.signal?.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        ),
      );
    }
    if (turn === "throttle") {
      throw Object.assign(new Error("Rate exceeded"), { name: "TooManyRequestsException" });
    }
    const characters = request.texts.reduce((sum, text) => sum + text.length, 0);
    await new Promise((wake) => setTimeout(wake, characters * msPerCharacter));
  };
  const slots = new ConcurrencyLimiter({ maxConcurrent: MODEL_CALL_RULES.split.slots ?? 0 });
  const channel: SplittingPiiRedactionModelChannel = {
    splits: true,
    detect: async (request: PiiDetectionRequest): Promise<PiiDetectionOutcome> => {
      sent.push(...request.texts);
      sentTimes.push(...request.texts.map(() => Date.now()));
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await callOf(request);
      } finally {
        inFlight--;
      }
      return {
        kind: "detected",
        results: request.texts.map((text) => ({
          status: "processed" as const,
          raw_response: { results: [], anonymized: text },
        })),
      };
    },
  };
  const model = PiiRedactionModelCallsService.create({
    presidio: channel,
    metrics,
    timeoutMs: PII_REDACTION_MODEL_TIMEOUT_MS,
  });
  const splitCalls = PiiRedactionSplitCallsService.create({
    model,
    breakers: PiiRedactionModelBreakersService.create({ now: () => Date.now() }),
    metrics: { modelPressure: () => undefined, slotWaitStarted: () => () => undefined },
    slots,
  });

  /** A span of `text`; resolves with its outcome and when it ended, from its arrival. */
  const span = (text: string, organizationId = "org-a") => {
    const arrivedAt = Date.now();
    const calls = planSpanCalls([text]);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
    return splitCalls
      .run({
        input: { texts: [text], piiRedactionLevel: "STRICT" },
        calls,
        deadline: deadline.signal,
        rules: SPLIT_RUN_RULES.redaction,
        queue: {
          organizationId,
          deadlineMs: PII_REDACTION_MODEL_SPAN_DEADLINE_MS,
          startedAt: performance.now(),
        },
      })
      .then((outcome: SplitOutcome) => {
        clearTimeout(timer);
        return { outcome, endedMs: Date.now() - arrivedAt };
      });
  };
  /** How many of the sent pieces came from `text`. */
  const sentOf = (text: string) => sent.filter((piece) => text.includes(piece)).length;
  /** Where in the order of sent pieces each piece of `text` went. */
  const sentAt = (text: string) => sent.flatMap((piece, at) => (text.includes(piece) ? [at] : []));
  /** When each piece of `text` was sent. */
  const sentTimesOf = (text: string) =>
    sentTimes.filter((_, at) => text.includes(sent[at] ?? "\u0000"));
  /** The most calls in flight at once since the last reset. */
  const peak = { read: () => maxInFlight, reset: () => (maxInFlight = inFlight) };
  return { span, sentOf, sentAt, sentTimesOf, peak, slots };
}

const shed = { kind: "failed", reason: "busy", retried: false, shed: "backlog", unsent: true };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("given one organization's long span that only just fits, already sending its calls", () => {
  describe("when five other organizations stream short spans for ten minutes", () => {
    /** @scenario "A span admitted later never pushes an older one past its deadline" */
    it("answers the long span in time, and sheds the newcomers it cannot carry", async () => {
      const process = processOverModel();
      // 2,200,000 characters need about 720 s of the 765 the estimate may fill.
      const long = process.span(filler(2_200_000));
      await vi.advanceTimersByTimeAsync(5_000);

      const streamed: ReturnType<typeof process.span>[] = [];
      for (let at = 0; at < 120; at++) {
        streamed.push(process.span(filler(20_000, (at + 10) * 1_000_000)));
        await vi.advanceTimersByTimeAsync(5_000);
      }
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      const { outcome, endedMs } = await long;
      expect(outcome.kind).toBe("answered");
      expect(endedMs).toBeLessThan(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
      const outcomes = await Promise.all(streamed);
      const failed = outcomes.filter((one) => one.outcome.kind === "failed");
      expect(failed.map((one) => one.outcome)).toEqual(failed.map(() => shed));
      expect(failed.length).toBeGreaterThan(0);
      const answered = outcomes.filter((one) => one.outcome.kind === "answered");
      expect(answered.every((one) => one.endedMs < PII_REDACTION_MODEL_SPAN_DEADLINE_MS)).toBe(
        true,
      );
    });
  });
});

describe("given spans waiting for the split slots that take nearly all of a span's 15 minutes", () => {
  describe("when a long span arrives that cannot finish in its own 15 minutes", () => {
    /** @scenario "A long span that cannot finish behind the spans before it goes to Presidio before any call" */
    it("sheds it at once as busy with no call, and still admits one that fits", async () => {
      const process = processOverModel();
      const first = process.span(filler(2_000_000));
      const tooLate = filler(600_000, 3_000_000);
      const late = process.span(tooLate);
      const fitting = process.span(filler(300_000, 4_000_000));

      await vi.advanceTimersByTimeAsync(0);
      expect(await late).toEqual({ outcome: shed, endedMs: 0 });
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      expect(process.sentOf(tooLate)).toBe(0);
      expect((await first).outcome.kind).toBe("answered");
      const { outcome, endedMs } = await fitting;
      expect(outcome.kind).toBe("answered");
      expect(endedMs).toBeLessThan(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
    });
  });
});

describe("given a long span admitted behind an older one, on a model slower than estimated", () => {
  describe("when its first turn comes and the time left no longer fits it", () => {
    /** @scenario "A waiting span is shed at its first turn when the spans before it took longer than estimated" */
    it("sheds the waiting span before any call, and the running one ends on the model", async () => {
      // 3.2 ms a character where the estimate says 2.5: the first span takes 630 s, not 492.
      const process = processOverModel({ msPerCharacter: 3.2 });
      const running = process.span(filler(1_500_000));
      const waitingText = filler(800_000, 2_000_000);
      const waiting = process.span(waitingText);

      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      const { outcome, endedMs } = await waiting;
      expect(outcome).toEqual(shed);
      expect(endedMs).toBeGreaterThan(5 * 60_000);
      expect(process.sentOf(waitingText)).toBe(0);
      expect((await running).outcome.kind).toBe("answered");
    });
  });
});

describe("given an older span whose first piece meets a failure while a newer span waits", () => {
  const older = filler(40_000);
  const newer = filler(40_000, 5_000_000);
  /** The model meets the older span's first piece with `turn` once, then answers everything. */
  const meetFirstPieceWith = (turn: ModelTurn, msPerCharacter = 2.5) => {
    let met = false;
    return processOverModel({
      msPerCharacter,
      turnOf: (piece) => {
        if (met || !older.startsWith(piece)) return "answer";
        met = true;
        return turn;
      },
    });
  };

  describe("when the model refuses it", () => {
    /** @scenario "A failed piece's retry keeps its span's place ahead of newer spans" */
    it("sends the retry, and every other piece of the older span, before the newer span's", async () => {
      const process = meetFirstPieceWith("fail");
      const first = process.span(older);
      const second = process.span(newer, "org-b");
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect((await first).outcome.kind).toBe("answered");
      expect((await second).outcome.kind).toBe("answered");
      expect(Math.max(...process.sentAt(older))).toBeLessThan(Math.min(...process.sentAt(newer)));
    });
  });

  describe("when the model never answers it, and its slot is held after the time cap", () => {
    /** @scenario "A failed piece's retry keeps its span's place ahead of newer spans" */
    it("sends the retry at the first turn that frees, ahead of the newer span's waiting calls", async () => {
      // 2.6 ms a character: no other call ends as the first is cut at 50 s.
      const process = meetFirstPieceWith("hang", 2.6);
      const busyNewer = filler(400_000, 5_000_000);
      const startedAt = Date.now();
      const first = process.span(older);
      const second = process.span(busyNewer, "org-b");
      // No turn is given while its slot is still held, so no call ever queues for a slot.
      let queuedForSlot = 0;
      for (let tick = 0; tick < 15 * 60; tick++) {
        await vi.advanceTimersByTimeAsync(1_000);
        queuedForSlot = Math.max(queuedForSlot, process.slots.stats().queued);
      }
      expect(queuedForSlot).toBe(0);

      const { outcome, endedMs } = await first;
      expect(outcome.kind).toBe("answered");
      // Cut at 50 s, its slot held to 60 s: the retry takes the first turn that frees by then.
      expect(Math.max(...process.sentTimesOf(older)) - startedAt).toBeLessThanOrEqual(60_000);
      expect(endedMs).toBeLessThan((await second).endedMs);
    });
  });

  describe("when the model throttles it", () => {
    /** @scenario "A failed piece's retry keeps its span's place ahead of newer spans" */
    it("lets one newer call go during the wait, then sends the retry first", async () => {
      const process = meetFirstPieceWith("throttle");
      const first = process.span(older);
      const second = process.span(newer, "org-b");
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      expect((await first).outcome.kind).toBe("answered");
      expect((await second).outcome.kind).toBe("answered");
      const retryAt = Math.max(...process.sentAt(older));
      expect(process.sentAt(newer).filter((at) => at < retryAt)).toHaveLength(1);
    });
  });
});

describe("given a span whose calls never answer until it ends", () => {
  describe("when a span arrives after it ended and every slot it held came free", () => {
    /** @scenario "Every turn of a span comes back when it ends at its deadline or for an open breaker" */
    it("runs eight calls of the new span at once and answers it", async () => {
      const stuck = filler(100_000);
      const process = processOverModel({
        turnOf: (piece) => (stuck.includes(piece) ? "hang" : "answer"),
      });
      const first = process.span(stuck);
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS + 2 * 60_000);
      // Eight cut calls open the split breaker; its probes are cut too, until a piece runs out.
      expect((await first).outcome).toMatchObject({ kind: "failed", reason: "timeout" });

      process.peak.reset();
      const second = process.span(filler(100_000, 5_000_000), "org-b");
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      expect((await second).outcome.kind).toBe("answered");
      expect(process.peak.read()).toBe(MODEL_CALL_RULES.split.slots);
    });
  });
});

describe("given one organization flooding the split slots while another has a span on them", () => {
  describe("when the other organization's next span arrives", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("sheds the flood that would eat into the other organization's reserve, and answers its span", async () => {
      const process = processOverModel();
      const running = process.span(filler(200_000, 9_000_000), "org-b");

      // Eight spans of 315,000 characters a call set. Org B holds about 210,000 and keeps a
      // reserve of 100,000, so org A has room for six of them in the 2,448,000 backlog.
      const flood = Array.from({ length: 8 }, (_, at) =>
        process.span(filler(300_000, (at + 1) * 1_000_000), "org-a"),
      );
      const other = process.span(filler(100_000, 12_000_000), "org-b");
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      expect((await running).outcome.kind).toBe("answered");
      const outcomes = (await Promise.all(flood)).map(({ outcome }) => outcome);
      expect(outcomes.filter((outcome) => outcome.kind === "answered")).toHaveLength(6);
      expect(outcomes.filter((outcome) => outcome.kind === "failed")).toEqual([shed, shed]);
      const { outcome, endedMs } = await other;
      expect(outcome.kind).toBe("answered");
      expect(endedMs).toBeLessThan(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
    });
  });

  describe("when the flood arrives while two other organizations have a span on the slots", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("keeps a reserve for each of them and answers both their next spans", async () => {
      const process = processOverModel();
      const running = [
        process.span(filler(50_000, 9_000_000), "org-b"),
        process.span(filler(50_000, 10_000_000), "org-c"),
      ];

      // Org B and C hold about 52,500 each and keep 100,000 each: org A has room for six.
      const flood = Array.from({ length: 8 }, (_, at) =>
        process.span(filler(300_000, (at + 1) * 1_000_000), "org-a"),
      );
      const next = [
        process.span(filler(100_000, 11_000_000), "org-b"),
        process.span(filler(100_000, 12_000_000), "org-c"),
      ];
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      await Promise.all(running);
      const outcomes = (await Promise.all(flood)).map(({ outcome }) => outcome.kind);
      expect(outcomes).toEqual([...Array(6).fill("answered"), "failed", "failed"]);
      const answers = await Promise.all(next);
      expect(answers.map(({ outcome }) => outcome.kind)).toEqual(["answered", "answered"]);
    });
  });

  describe("when another organization holds one small span and everything fits", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("answers every span of the flood, and the other organization's next span", async () => {
      const process = processOverModel();
      const small = process.span(filler(20_000, 9_000_000), "org-b");

      // Five spans of 315,000 characters a call set: with org B's span and reserve, all fit.
      const flood = Array.from({ length: 5 }, (_, at) =>
        process.span(filler(300_000, (at + 1) * 1_000_000), "org-a"),
      );
      const next = process.span(filler(100_000, 12_000_000), "org-b");
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      expect((await small).outcome.kind).toBe("answered");
      const outcomes = (await Promise.all(flood)).map(({ outcome }) => outcome.kind);
      expect(outcomes).toEqual(Array(5).fill("answered"));
      expect((await next).outcome.kind).toBe("answered");
    });
  });

  describe("when an organization with no span on the slots sends one past its room", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("admits that one span, and sheds the organization's next one that would eat a reserve", async () => {
      const process = processOverModel();
      const running = ["org-b", "org-c", "org-d"].map((organizationId, at) =>
        process.span(filler(50_000, (at + 9) * 1_000_000), organizationId),
      );

      // About 2,050,000 characters a call set: past org A's room (the backlog less about
      // 157,000 held and 300,000 kept for the other three), yet it fits the backlog.
      const lone = process.span(filler(1_950_000, 1_000_000), "org-a");
      // The next one fits the backlog, but not org A's room.
      const second = process.span(filler(100_000, 4_000_000), "org-a");
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      await Promise.all(running);
      const { outcome, endedMs } = await lone;
      expect(outcome.kind).toBe("answered");
      expect(endedMs).toBeLessThan(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
      expect((await second).outcome).toEqual(shed);
    });
  });

  describe("when twenty other organizations each have one small span on the slots", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("keeps at most half the backlog in reserves and answers the organization's second span", async () => {
      const process = processOverModel();
      const others = Array.from({ length: 20 }, (_, at) =>
        process.span(filler(10_000, (at + 20) * 1_000_000), `org-${at}`),
      );
      const running = process.span(filler(300_000, 1_000_000), "org-a");

      // Twenty reserves of 100,000 would leave org A about 238,000; capped at half the backlog,
      // they leave it about 1,014,000, and the queue uses about a third of the backlog.
      const second = process.span(filler(300_000, 3_000_000), "org-a");
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      await Promise.all(others);
      expect((await running).outcome.kind).toBe("answered");
      expect((await second).outcome.kind).toBe("answered");
    });
  });

  describe("when the flood's spans are small and leave nothing but the room kept", () => {
    for (const length of [10_000, 95_000, 100_000]) {
      /** @scenario "The room kept for an organization can be used by it while another one floods" */
      it(`answers the other organization's next span of ${length} characters`, async () => {
        const process = processOverModel();
        const running = process.span(filler(50_000, 1_000_000), "org-b");
        // Spans of about 10,500 characters a call set: org A fills its room to within one span.
        const flood = Array.from({ length: 260 }, (_, at) =>
          process.span(filler(10_000, 2_000_000 + at * 100_000), "org-a"),
        );
        const next = process.span(filler(length, 60_000_000), "org-b");
        await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

        expect((await running).outcome.kind).toBe("answered");
        const { outcome, endedMs } = await next;
        expect(outcome.kind).toBe("answered");
        expect(endedMs).toBeLessThan(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
        const outcomes = (await Promise.all(flood)).map((one) => one.outcome);
        const shedOutcomes = outcomes.filter((one) => one.kind === "failed");
        expect(shedOutcomes.length).toBeGreaterThan(0);
        expect(shedOutcomes).toEqual(shedOutcomes.map(() => shed));
      });
    }
  });

  describe("when twenty other organizations with a small span each send their next one", () => {
    /** Org A floods beside spans of `heldBy(at)` characters; the twenty's next spans' outcomes. */
    const nextBeside = async ({
      heldBy,
      next,
    }: {
      heldBy: (at: number) => number;
      next: number;
    }) => {
      const process = processOverModel();
      const others = Array.from({ length: 20 }, (_, at) =>
        process.span(filler(heldBy(at), (at + 1) * 1_000_000), `org-${at}`),
      );
      const flood = Array.from({ length: 150 }, (_, at) =>
        process.span(filler(10_000, 40_000_000 + at * 100_000), "org-a"),
      );
      const nexts = Array.from({ length: 20 }, (_, at) =>
        process.span(filler(next, 80_000_000 + at * 1_000_000), `org-${at}`),
      );
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);
      await Promise.all(others);
      const flooded = (await Promise.all(flood)).filter(({ outcome }) => outcome.kind === "failed");
      expect(flooded.length).toBeGreaterThan(0);
      return (await Promise.all(nexts)).map(({ outcome }) => outcome.kind);
    };

    /** @scenario "The room kept for an organization can be used by it while another one floods" */
    it("answers each one's next span of 10,000 characters", async () => {
      const outcomes = await nextBeside({ heldBy: () => 10_000, next: 10_000 });
      expect(outcomes).toEqual(Array(20).fill("answered"));
    });

    /** @scenario "The room kept for an organization can be used by it while another one floods" */
    it("answers each one's next span when they hold different amounts", async () => {
      const outcomes = await nextBeside({ heldBy: (at) => 10_000 + at * 500, next: 20_000 });
      expect(outcomes).toEqual(Array(20).fill("answered"));
    });

    /** @scenario "The room kept for an organization can be used by it while another one floods" */
    it("answers the first ones' next long spans, not none of them", async () => {
      const outcomes = await nextBeside({ heldBy: () => 10_000, next: 95_000 });
      expect(outcomes.slice(0, 8)).toEqual(Array(8).fill("answered"));
    });
  });

  describe("when other organizations sent spans lately that already ended", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("does not cap the organization on idle slots", async () => {
      const process = processOverModel();
      const lately = ["org-b", "org-c", "org-d"].map((organizationId, at) =>
        process.span(filler(10_000, (at + 9) * 1_000_000), organizationId),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.all(lately);
      await vi.advanceTimersByTimeAsync(10 * 60_000);

      // Together about 735,000 characters a call set: over a quarter of the backlog, on idle slots.
      const first = process.span(filler(300_000, 1_000_000), "org-a");
      const second = process.span(filler(400_000, 3_000_000), "org-a");
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      expect((await first).outcome.kind).toBe("answered");
      expect((await second).outcome.kind).toBe("answered");
    });
  });

  describe("when no other organization has a span on the slots", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("lets the one organization use the whole backlog", async () => {
      const process = processOverModel();
      const flood = Array.from({ length: 6 }, (_, at) =>
        process.span(filler(300_000, (at + 1) * 1_000_000), "org-a"),
      );
      await vi.advanceTimersByTimeAsync(PII_REDACTION_MODEL_SPAN_DEADLINE_MS);

      const outcomes = (await Promise.all(flood)).map(({ outcome }) => outcome);
      expect(outcomes.filter((outcome) => outcome.kind === "answered")).toHaveLength(6);
    });
  });
});
