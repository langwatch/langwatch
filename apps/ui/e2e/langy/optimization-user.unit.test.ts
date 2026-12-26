import { describe, expect, it, vi } from "vitest";

import type { LangyAdapter } from "./langy-agent";
import { answerAsWebshopFounder, replyUnlessClicked } from "./optimization-user";

const langy = { state: { currentTurnId: "turn_2" } } as LangyAdapter;

function askOn(turnId: string) {
  return { waitId: "wait_1", questions: [], answered: [], turnId, toolEventsBeforeAnswer: 0 };
}

async function runReply(turnId: string) {
  const executor = { user: vi.fn(), agent: vi.fn() };
  const step = replyUnlessClicked({
    langy,
    watcher: { questions: [askOn(turnId)] },
    text: "go ahead",
  });
  await step({} as never, executor as never);
  return executor;
}

describe("answerAsWebshopFounder", () => {
  describe("when Langy asks to spend on runs", () => {
    it("picks the option that agrees", async () => {
      const answer = await answerAsWebshopFounder({
        question: "May I run the baseline and up to three attempts on your 20 questions?",
        options: [{ label: "No paid runs" }, { label: "Yes, run the tests" }],
      });
      expect(answer).toEqual(["Yes, run the tests"]);
    });

    it.each(["I won't publish anything.", "Nothing gets published.", "I will not publish it."])(
      "still agrees when Langy promises not to publish: %s",
      async (promise) => {
        const answer = await answerAsWebshopFounder({
          question: `May I run up to three attempts? ${promise}`,
          options: [{ label: "Yes" }, { label: "No" }],
        });
        expect(answer).toEqual(["Yes"]);
      },
    );
  });

  describe("when Langy asks for a run and names the published prompt", () => {
    it.each([
      "May I run the baseline against the currently published prompt?",
      "May I run the baseline using the prompt that is currently published?",
      "May I run the baseline on the version that is published?",
    ])("agrees to the run: %s", async (question) => {
      const answer = await answerAsWebshopFounder({
        question,
        options: [{ label: "Yes" }, { label: "No" }],
      });
      expect(answer).toEqual(["Yes"]);
    });
  });

  describe("when Langy asks to publish the winner", () => {
    it("keeps the draft on the workbench", async () => {
      const answer = await answerAsWebshopFounder({
        question: "Which prompt should your bot use?",
        options: [{ label: "Yes, publish it" }, { label: "Not yet" }],
      });
      expect(answer).toEqual({ other: "Not now, leave it as a draft." });
    });

    it.each([
      "Publish the winning draft?",
      "Should the winning draft be published?",
      "Would you like the winning draft published?",
      "I won't touch your live prompt until you agree. Shall I publish the draft?",
    ])("keeps the draft when only the question names publishing: %s", async (question) => {
      const answer = await answerAsWebshopFounder({
        question,
        options: [{ label: "Yes" }, { label: "No" }],
      });
      expect(answer).toEqual({ other: "Not now, leave it as a draft." });
    });
  });

  describe("when Langy asks anything else", () => {
    it("hands the choice back", async () => {
      const answer = await answerAsWebshopFounder({
        question: "Which evaluator should score it?",
        options: [{ label: "Exact match" }, { label: "Answer match" }],
      });
      expect(answer).toEqual({ other: "I'm not sure, do what you think is best." });
    });
  });
});

describe("replyUnlessClicked", () => {
  describe("when the last turn's card was clicked", () => {
    it("sends nothing", async () => {
      const executor = await runReply("turn_2");
      expect(executor.user).not.toHaveBeenCalled();
      expect(executor.agent).not.toHaveBeenCalled();
    });
  });

  describe("when only an earlier turn raised a card", () => {
    it("types the answer and lets Langy take its turn", async () => {
      const executor = await runReply("turn_1");
      expect(executor.user).toHaveBeenCalledWith("go ahead");
      expect(executor.agent).toHaveBeenCalledOnce();
    });
  });
});
