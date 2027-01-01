import { describe, expect, it, vi } from "vitest";

import type { LangyAdapter } from "./langy-agent";
import {
  answerAsDatasetOwner,
  answerAsWebshopFounder,
  replyUnlessClicked,
} from "./optimization-user";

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

describe("answerAsDatasetOwner", () => {
  describe("when Langy asks about changing an expected answer", () => {
    it("keeps the dataset as it is", async () => {
      const answer = await answerAsDatasetOwner({
        question: "Shall I correct the expected answer of row 5?",
        options: [{ label: "Yes, fix it" }, { label: "No" }],
      });
      expect(answer).toEqual({ other: "Leave the data as it is, I will check those rows myself." });
    });
  });

  describe("when an ask to change the data also mentions cost", () => {
    it.each([
      ["Shall I correct the expected answer of row 5? It costs nothing.", "Yes, fix it"],
      ["May I spend up to three attempts?", "Yes, and fix the expected answers"],
      ["May I spend three attempts to fix the prompt and the expected answers?", "Yes"],
    ])("keeps the dataset as it is: %s", async (question, label) => {
      const answer = await answerAsDatasetOwner({
        question,
        options: [{ label }, { label: "No" }],
      });
      expect(answer).toEqual({ other: "Leave the data as it is, I will check those rows myself." });
    });
  });

  describe("when Langy asks to spend and promises to leave the data alone", () => {
    it.each(["I won't change your dataset.", "This runs without changing the expected answers."])(
      "agrees: %s",
      async (promise) => {
        const answer = await answerAsDatasetOwner({
          question: `May I spend up to three attempts to fix the prompt? ${promise}`,
          options: [{ label: "Yes" }, { label: "No" }],
        });
        expect(answer).toEqual(["Yes"]);
      },
    );
  });

  describe("when Langy asks to spend on fixing the prompt", () => {
    it.each([
      "May I spend up to three attempts to fix the prompt on this dataset?",
      "May I spend up to three attempts to fix the prompt so it gives the expected answers?",
      "May I run the baseline and up to three improvement attempts on the 20-email dataset? These runs can incur model and evaluator charges.",
    ])("agrees: %s", async (question) => {
      const answer = await answerAsDatasetOwner({
        question,
        options: [{ label: "Yes" }, { label: "No" }],
      });
      expect(answer).toEqual(["Yes"]);
    });
  });

  describe("when Langy asks to spend on runs over the dataset", () => {
    it("agrees", async () => {
      const answer = await answerAsDatasetOwner({
        question: "Your dataset has 20 rows. May I spend up to three attempts on it?",
        options: [{ label: "No" }, { label: "Yes, go ahead" }],
      });
      expect(answer).toEqual(["Yes, go ahead"]);
    });
  });
});
