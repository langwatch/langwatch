/**
 * The sign-up question's fixed parts: the bands that read the model's probability of refuse, and
 * the versioned prompt's words parsed at the edge (ADR-223 decision 6).
 * @see specs/auth/sign-up-screening.feature
 */
import { describe, expect, it } from "vitest";

import {
  parseSignUpDecisionPrompt,
  signUpDecisionAnswerOf,
  signUpDecisionQuestionOf,
  signUpDecisionWordsFor,
} from "../sign-up-decision-question.ts";

const WORDS = {
  instructions: "Decide whether this sign-up is a real person or company.",
  options: [
    { name: "allow", description: "An ordinary person or company." },
    { name: "refuse", description: "Opened in bulk." },
  ],
};

describe("signUpDecisionAnswerOf", () => {
  /** @scenario "The decision model reads its probability of refuse through two bands" */
  it("allows below 0.40, refuses at 0.75 or above, and is unsure between", () => {
    expect(
      [0, 0.39, 0.4, 0.74, 0.75, 1].map((refuseProbability) =>
        signUpDecisionAnswerOf({ refuseProbability }),
      ),
    ).toEqual(["allow", "allow", "unsure", "unsure", "refuse", "refuse"]);
  });
});

describe("parseSignUpDecisionPrompt", () => {
  /** @scenario "The decision model asks in the words of the tagged versioned prompt" */
  it("reads the instructions and the allow and refuse options as the question's words", () => {
    const parsed = parseSignUpDecisionPrompt({ text: JSON.stringify(WORDS, null, 2) });

    expect(parsed).toEqual({ kind: "prompt", prompt: WORDS });
    if (parsed.kind !== "prompt") return;
    expect(signUpDecisionQuestionOf({ prompt: parsed.prompt })).toEqual({
      id: "sign_up_identity",
      kind: "category",
      ...WORDS,
    });
  });

  /** @scenario "The decision model is told when the person signed in with Google" */
  it("keeps the optional Google part, and asks it only for a Google account", () => {
    const text = JSON.stringify({ ...WORDS, googleSignIn: " Weigh the Google sign-in. " });
    const parsed = parseSignUpDecisionPrompt({ text });
    if (parsed.kind !== "prompt") throw new Error(parsed.reason);
    const words = parsed.prompt;

    expect(signUpDecisionWordsFor({ words, googleAccount: null })).toEqual(WORDS);
    expect(signUpDecisionWordsFor({ words, googleAccount: { hostedDomain: null } })).toEqual({
      ...WORDS,
      instructions: `${WORDS.instructions} Weigh the Google sign-in.`,
    });
    expect(signUpDecisionWordsFor({ words: WORDS, googleAccount: { hostedDomain: null } })).toEqual(
      WORDS,
    );
  });

  /** @scenario "A prompt that is not the question's shape gives the decision model no answer" */
  it.each([
    ["text that is not JSON", "Decide whether this sign-up is real."],
    [
      "a third option",
      JSON.stringify({
        ...WORDS,
        options: [...WORDS.options, { name: "maybe", description: "Unsure." }],
      }),
    ],
    ["a missing refuse", JSON.stringify({ ...WORDS, options: [WORDS.options[0]] })],
    ["allow twice", JSON.stringify({ ...WORDS, options: [WORDS.options[0], WORDS.options[0]] })],
    ["a blank Google part", JSON.stringify({ ...WORDS, googleSignIn: " " })],
    ["no instructions", JSON.stringify({ options: WORDS.options })],
  ])("refuses %s, naming why and never quoting it", (_, text) => {
    const parsed = parseSignUpDecisionPrompt({ text });

    expect(parsed.kind).toBe("invalid");
    expect(JSON.stringify(parsed)).not.toContain("real person");
    expect(JSON.stringify(parsed)).not.toContain("Opened in bulk");
  });
});
