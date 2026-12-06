/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * One suite over both decision-model channels: the memory twin the service tests use, and the
 * HTTP channel bound to `InstantEvalJudgeApi` as instant-eval-judge's contract declares it.
 */
import {
  classifierResponseSchema,
  readClassifierVerdicts,
  toClassifierQuestions,
  type InstantEvalClassification,
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import { signUpDecisionQuestionOf } from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  HttpSignUpDecisionModelChannel,
  SIGN_UP_COMPANY_SCREENING_RATE_KEY,
  SIGN_UP_SCREENING_RATE_KEY,
} from "../http/http.sign-up-decision-model.channel.ts";
import { MemorySignUpDecisionModelChannel } from "../memory/memory.sign-up-decision-model.channel.ts";
import type {
  SignUpDecisionModelChannel,
  SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** The question in a test prompt's words: placeholders, never the published wording. */
const QUESTION = signUpDecisionQuestionOf({
  prompt: {
    instructions: "Decide whether this sign-up is a real person or company.",
    options: [
      { name: "allow", description: "An ordinary person or company." },
      { name: "refuse", description: "Opened in bulk." },
    ],
  },
});

const JUDGEMENT: InstantEvalJudgement = {
  verdicts: [
    {
      questionId: QUESTION.id,
      label: "refuse",
      probabilities: { allow: 0.1, refuse: 0.9 },
    },
  ],
  inputTokens: 120,
  isTextTruncated: false,
};

function request(door: SignUpDecisionModelRequest["door"] = "email"): SignUpDecisionModelRequest {
  return {
    door,
    text: "A new LangWatch sign-up, as typed:\ndoor: email",
    question: QUESTION,
    signal: new AbortController().signal,
  };
}

type Lane = Readonly<{
  channel: SignUpDecisionModelChannel;
  /** The text and stop signal that reached the classifier. */
  received: () => Readonly<{ text: string; signal?: AbortSignal }> | undefined;
}>;

function memoryLane(): Lane {
  const channel = MemorySignUpDecisionModelChannel.create();
  channel.reply = async () => JUDGEMENT;
  return { channel, received: () => channel.asked[0] };
}

function httpLane(): Lane & { asked: InstantEvalClassification[] } {
  const asked: InstantEvalClassification[] = [];
  const judge = createApiFixture<InstantEvalJudgeApi>(
    {
      classify: async (input) => {
        asked.push(input);
        return JUDGEMENT;
      },
    },
    "InstantEvalJudgeApi",
  );
  const channel = HttpSignUpDecisionModelChannel.create({ judge });
  return { channel, asked, received: () => asked[0] };
}

describe.each([
  ["memory", memoryLane],
  ["http", httpLane],
] as const)("the %s sign-up decision model channel", (_name, lane) => {
  /** @scenario "The decision model asks the hosted classifier on its own rate share, outside the customers' breaker" */
  it("answers with the classifier's judgement and passes the text and stop signal through", async () => {
    const { channel, received } = lane();
    const sent = request();

    await expect(channel.ask(sent)).resolves.toEqual(JUDGEMENT);
    expect(received()?.text).toBe(sent.text);
    expect(received()?.signal).toBe(sent.signal);
  });
});

describe("the http sign-up decision model channel", () => {
  /** @scenario "The decision model asks the hosted classifier on its own rate share, outside the customers' breaker" */
  it("asks the one sign-up question, in the prompt's words, on its own rate key, outside the breaker", async () => {
    const { channel, asked } = httpLane();

    await channel.ask(request());

    expect(asked[0]).toMatchObject({
      projectId: SIGN_UP_SCREENING_RATE_KEY,
      questions: [QUESTION],
      countsTowardBreaker: false,
    });
    expect(SIGN_UP_SCREENING_RATE_KEY).toBe("platform:signup.screening");
    expect(asked[0]).not.toHaveProperty("decisionModel");
    expect(asked[0]).not.toHaveProperty("route");
  });

  /** @scenario "The decision model asks the hosted classifier on its own rate share, outside the customers' breaker" */
  it("asks about a company on a rate key of its own, so renames cannot spend the sign-ups' share", async () => {
    const { channel, asked } = httpLane();

    await channel.ask(request("company"));
    await channel.ask(request("existing"));

    expect(asked.map((call) => call.projectId)).toEqual([
      SIGN_UP_COMPANY_SCREENING_RATE_KEY,
      SIGN_UP_SCREENING_RATE_KEY,
    ]);
    expect(SIGN_UP_COMPANY_SCREENING_RATE_KEY).toBe("platform:signup.company_screening");
    expect(asked[0]).toMatchObject({ countsTowardBreaker: false });
  });
});

describe("the sign-up question on the hosted classifier's wire", () => {
  /** @scenario "The sign-up question goes to the hosted classifier in its own wire shape and its answer is read back" */
  it("is one choice question with allow and refuse as its criteria", () => {
    const wire = toClassifierQuestions([QUESTION]);

    expect(Object.keys(wire)).toEqual(["sign_up_identity"]);
    expect(wire.sign_up_identity).toEqual({
      type: "choice",
      instructions: QUESTION.instructions,
      criteria: {
        allow: "An ordinary person or company.",
        refuse: "Opened in bulk.",
      },
    });
  });

  /** @scenario "The sign-up question goes to the hosted classifier in its own wire shape and its answer is read back" */
  it("reads the classifier's answer back as a label and both probabilities", () => {
    const response = classifierResponseSchema.parse({
      model: "jev-1.14.0",
      answers: {
        sign_up_identity: {
          type: "choice",
          choice: "refuse",
          probabilities: { allow: 0.18, refuse: 0.82 },
        },
      },
      usage: { input_tokens: 96, output_tokens: 2 },
    });

    expect(readClassifierVerdicts({ questions: [QUESTION], response })).toEqual([
      {
        questionId: "sign_up_identity",
        label: "refuse",
        probabilities: { allow: 0.18, refuse: 0.82 },
      },
    ]);
  });
});
