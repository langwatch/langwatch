/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * The screening's question words, read from the tagged versioned prompt in our project, cached a
 * minute, and kept as the last good copy when a later read fails (ADR-223 decision 6).
 */
import { Temporal, type Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { SIGN_UP_DECISION_PROMPT_TTL_MS } from "../sign-up-decision-prompt.service.ts";
import { PROMPT_SOURCE, PROMPT_WORDS, screeningPrompt } from "./support/sign-up-decision-prompt.ts";

const START = Temporal.Instant.from("2026-12-05T12:00:00Z");

describe("SignUpDecisionPromptService", () => {
  let clock: Instant;
  let reported: unknown[];
  const prompt = () => screeningPrompt({ reported, now: () => clock });

  beforeEach(() => {
    clock = START;
    reported = [];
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
    it("reads it once a minute, and picks up a newly tagged version after that", async () => {
      const { channel, service } = prompt();
      await service.current();

      channel.publish({ ...PROMPT_SOURCE, text: JSON.stringify(PROMPT_WORDS), version: 3 });
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS - 1 });
      const cached = await service.current();
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });
      const fresh = await service.current();

      expect(
        [cached, fresh].map((state) => (state.kind === "ready" ? state.version : null)),
      ).toEqual([2, 3]);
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

    /** @scenario "A missing prompt leaves the sign-up unsure" */
    it("keeps the last good copy when a later read fails, and reports the failure", async () => {
      const { channel, service } = prompt();
      await service.current();

      channel.failWith(new Error("prompt store unavailable"));
      clock = START.add({ milliseconds: SIGN_UP_DECISION_PROMPT_TTL_MS });

      await expect(service.current()).resolves.toMatchObject({ kind: "ready", version: 2 });
      expect(reported).toHaveLength(1);
    });
  });

  describe("when no good copy can be read", () => {
    /** @scenario "A missing prompt leaves the sign-up unsure" */
    it("answers unavailable for a prompt the tag does not name, and reports it", async () => {
      const { channel, service } = prompt();
      channel.unpublish(PROMPT_SOURCE);

      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A missing prompt leaves the sign-up unsure" */
    it("answers unavailable when the prompt module fails", async () => {
      const { channel, service } = prompt();
      channel.failWith(new Error("prompt store unavailable"));

      await expect(service.current()).resolves.toEqual({ kind: "unavailable" });
      expect(reported).toHaveLength(1);
    });

    /** @scenario "A prompt that is not the question's shape leaves the sign-up unsure" */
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
});
