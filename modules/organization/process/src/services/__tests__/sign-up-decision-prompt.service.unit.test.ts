/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The screening's question words, read from the tagged versioned prompt in our project, cached a
 * minute, and kept as the last good copy when a later read fails (ADR-223 decision 6).
 */
import { Temporal, type Instant } from "@langwatch/time";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS,
  SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS,
  SIGN_UP_DECISION_PROMPT_TTL_MS,
  SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS,
  type SignUpDecisionPromptState,
} from "../sign-up-decision-prompt.service.ts";
import { PROMPT_SOURCE, PROMPT_WORDS, screeningPrompt } from "./support/sign-up-decision-prompt.ts";

const START = Temporal.Instant.from("2026-12-05T12:00:00Z");
const PART = "sign-up-decision-prompt";

function versionOf(state: SignUpDecisionPromptState | undefined): number | null {
  return state?.kind === "ready" ? state.version : null;
}

describe("SignUpDecisionPromptService", () => {
  let clock: Instant;
  let reported: unknown[];
  let reportedTags: unknown[];
  const prompt = () => screeningPrompt({ reported, reportedTags, now: () => clock });

  beforeEach(() => {
    clock = START;
    reported = [];
    reportedTags = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when the tagged prompt is the question's shape", () => {
    /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
    it("answers its words and its handle and version, asked by project, handle and tag", async () => {
      const { channel, service } = prompt();

      await expect(service.current()).resolves.toEqual({
        kind: "ready",
        question: { id: "sign_up_identity", kind: "category", ...PROMPT_WORDS },
        handle: "screening/account-question",
        version: 2,
      });
      expect(channel.asked).toEqual([PROMPT_SOURCE]);
    });

    /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
    it("reads it once a minute, and picks up a newly tagged version once that read lands", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      await service.current();

      channel.publish({ ...PROMPT_SOURCE, text: JSON.stringify(PROMPT_WORDS), version: 3 });
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS - 1 });
      const cached = await service.current();
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });
      const stale = await service.current();
      await vi.advanceTimersByTimeAsync(0);
      const fresh = await service.current();

      expect([cached, stale, fresh].map(versionOf)).toEqual([2, 2, 3]);
      expect(channel.asked).toHaveLength(2);
    });

    /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
    it("shares a first read still on its way with every sign-up that asks meanwhile", async () => {
      const { channel, service } = prompt();
      const release = channel.stall();

      const asks = [service.current(), service.current()];
      release();

      expect((await Promise.all(asks)).map((state) => state.kind)).toEqual(["ready", "ready"]);
      expect(channel.asked).toHaveLength(1);
    });

    /** @scenario "A missing prompt leaves the score's bands to decide" */
    /** @scenario "A slow read of the prompt never holds a sign-up that has a good copy" */
    it("keeps the last good copy when a later read fails, and reports the failure", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      await service.current();

      channel.failWith(new Error("prompt store unavailable"));
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });

      await expect(service.current()).resolves.toMatchObject({ kind: "ready", version: 2 });
      await vi.advanceTimersByTimeAsync(0);
      await expect(service.current()).resolves.toMatchObject({ kind: "ready", version: 2 });
      expect(reportedTags).toEqual([{ part: PART, reason: "read_failed" }]);
    });
  });

  describe("when a good copy is cached, its minute has passed and the next read is slow", () => {
    let channel: ReturnType<typeof prompt>["channel"];
    let service: ReturnType<typeof prompt>["service"];

    beforeEach(async () => {
      vi.useFakeTimers();
      ({ channel, service } = prompt());
      await service.current();
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });
    });

    /** @scenario "A slow read of the prompt never holds a sign-up that has a good copy" */
    it("answers the cached copy at once, with one read shared by every sign-up that asks", async () => {
      channel.publish({ ...PROMPT_SOURCE, text: JSON.stringify(PROMPT_WORDS), version: 3 });
      const release = channel.stall();

      const during: SignUpDecisionPromptState[] = [];
      for (const ask of [service.current(), service.current(), service.current()]) {
        void ask.then((state) => during.push(state));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(during.map(versionOf)).toEqual([2, 2, 2]);
      expect(channel.asked).toHaveLength(2);

      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(versionOf(await service.current())).toBe(3);
      expect(channel.asked).toHaveLength(2);
      expect(reported).toHaveLength(0);
    });

    /** @scenario "A slow read of the prompt never holds a sign-up that has a good copy" */
    it("gives up a read past 5 seconds, keeps the cached copy, reports it, and reads again once it settles", async () => {
      const release = channel.stall();

      await expect(service.current()).resolves.toMatchObject({ kind: "ready", version: 2 });
      await vi.advanceTimersByTimeAsync(SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS - 1);
      expect(reported).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);

      expect(SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS).toBe(5_000);
      expect(reportedTags).toEqual([{ part: PART, reason: "read_timed_out" }]);
      await expect(service.current()).resolves.toMatchObject({ kind: "ready", version: 2 });
      clock = START.add({ milliseconds: 2 * SIGN_UP_DECISION_PROMPT_TTL_MS });
      await expect(service.current()).resolves.toMatchObject({ kind: "ready", version: 2 });
      expect(channel.asked).toHaveLength(2);

      channel.publish({ ...PROMPT_SOURCE, text: JSON.stringify(PROMPT_WORDS), version: 3 });
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(versionOf(await service.current())).toBe(2);
      await vi.advanceTimersByTimeAsync(0);
      expect(versionOf(await service.current())).toBe(3);
      expect(channel.asked).toHaveLength(3);
    });
  });

  describe("when no copy has been read yet and the first read is slow", () => {
    /** @scenario "A sign-up with no copy of the prompt waits at most 300 milliseconds for it" */
    it("waits 300 ms, answers unavailable, reports the wait once, and caches the read when it lands", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      const release = channel.stall();

      const settled: SignUpDecisionPromptState[] = [];
      for (const ask of [service.current(), service.current()]) {
        void ask.then((state) => settled.push(state));
      }
      await vi.advanceTimersByTimeAsync(SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS - 1);
      expect(settled).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);

      expect(SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS).toBe(300);
      expect(settled).toEqual([{ kind: "unavailable" }, { kind: "unavailable" }]);
      expect(reportedTags).toEqual([{ part: PART, reason: "first_read_slow" }]);

      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(versionOf(await service.current())).toBe(2);
      expect(channel.asked).toHaveLength(1);
    });
  });

  describe("when no good copy can be read", () => {
    /** @scenario "A missing prompt leaves the score's bands to decide" */
    it("answers unavailable for a prompt the tag does not name, and reports it", async () => {
      const { channel, service } = prompt();
      channel.unpublish(PROMPT_SOURCE);

      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A missing prompt leaves the score's bands to decide" */
    it("answers unavailable when the prompt module fails", async () => {
      const { channel, service } = prompt();
      channel.failWith(new Error("prompt store unavailable"));

      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A prompt that is not the question's shape gives the decision model no answer" */
    it("answers unavailable for a prompt that is not the question's shape, reporting why but not its text", async () => {
      const { channel, service } = prompt();
      const options = [...PROMPT_WORDS.options, { name: "maybe", description: "Opened in bulk?" }];
      channel.publish({
        ...PROMPT_SOURCE,
        text: JSON.stringify({ ...PROMPT_WORDS, options }),
        version: 4,
      });

      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      expect(reported).toHaveLength(1);
      expect(String(reported[0])).not.toContain("real person");
    });
  });

  describe("when a read never settles", () => {
    const after = (milliseconds: number) => START.add({ milliseconds });

    /** @scenario "A read of the prompt that never settles holds off the next read for 2 minutes at most" */
    it("holds off the next read for 2 minutes after it started, then reads again and reports it", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      await service.current();
      channel.publish({ ...PROMPT_SOURCE, text: JSON.stringify(PROMPT_WORDS), version: 3 });
      clock = after(SIGN_UP_DECISION_PROMPT_TTL_MS);
      channel.hangNext();
      await service.current();
      await vi.advanceTimersByTimeAsync(SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS);

      clock = after(SIGN_UP_DECISION_PROMPT_TTL_MS + SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS - 1);
      expect(versionOf(await service.current())).toBe(2);
      expect(channel.asked).toHaveLength(2);

      clock = after(SIGN_UP_DECISION_PROMPT_TTL_MS + SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS);
      expect(versionOf(await service.current())).toBe(2);
      await vi.advanceTimersByTimeAsync(0);

      expect(SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS).toBe(120_000);
      expect(versionOf(await service.current())).toBe(3);
      expect(channel.asked).toHaveLength(3);
      expect(reportedTags).toEqual([
        { part: PART, reason: "read_timed_out" },
        { part: PART, reason: "read_unsettled" },
      ]);
    });

    /** @scenario "A read of the prompt that never settles holds off the next read for 2 minutes at most" */
    it("never leaves a process with no copy for good when its first read never settles", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      channel.hangNext();
      const first = service.current();
      await vi.advanceTimersByTimeAsync(SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS);
      await expect(first).resolves.toEqual({ kind: "unavailable" });

      clock = after(SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS - 1);
      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      clock = after(SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS);

      expect(versionOf(await service.current())).toBe(2);
      expect(channel.asked).toHaveLength(2);
      expect(reportedTags).toEqual([
        { part: PART, reason: "first_read_slow" },
        { part: PART, reason: "read_timed_out" },
        { part: PART, reason: "read_unsettled" },
      ]);
    });
  });

  describe("when warmed as the process starts", () => {
    /** @scenario "Each api process reads the prompt once as it starts, without waiting on it" */
    it("starts one read without waiting on it, and the first sign-up after it lands uses that copy", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      const release = channel.stall();

      expect(service.warm()).toBeUndefined();
      expect(channel.asked).toHaveLength(1);
      release();
      await vi.advanceTimersByTimeAsync(0);

      expect(versionOf(await service.current())).toBe(2);
      expect(channel.asked).toHaveLength(1);
    });

    /** @scenario "Each api process reads the prompt once as it starts, without waiting on it" */
    it("reports a failed read at start, throws nothing, and reads again a minute later", async () => {
      vi.useFakeTimers();
      const { channel, service } = prompt();
      channel.failWith(new Error("prompt store unavailable"));

      expect(() => service.warm()).not.toThrow();
      await vi.advanceTimersByTimeAsync(SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS);
      expect(reportedTags).toEqual([{ part: PART, reason: "read_failed" }]);

      channel.failWith(null);
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS - 1 });
      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });
      expect(versionOf(await service.current())).toBe(2);
      expect(channel.asked).toHaveLength(2);
    });
  });
});
