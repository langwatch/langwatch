import { describe, expect, it } from "vitest";

import {
  askThroughGateway,
  gatewayConfigOf,
  gatewayRequestBodyOf,
  gatewayVerdictOf,
  type GatewayFetch,
} from "./gateway.ts";
import {
  SIGN_UP_DECISION_QUESTION_ID,
  signUpDecisionTextOf,
  type SignUpDecisionPrompt,
} from "./question.ts";
import { parseRow } from "./rows.ts";

/** Placeholder words in the prompt's shape; the run reads the real ones from the platform. */
const words: SignUpDecisionPrompt = {
  instructions: "Placeholder instructions: decide whether the sign-up is a real person.",
  options: [
    { name: "allow", description: "Placeholder: a real person." },
    { name: "refuse", description: "Placeholder: not a real person." },
  ],
};

const row = parseRow({
  value: {
    rowId: "row-1",
    expect: "refuse",
    source: "source-1",
    door: "email",
    email: "person1@example.com",
    name: "Person One",
  },
  where: "test",
});

const answerOf = (probabilities: Record<string, number>) => ({
  answers: [
    {
      type: "choice",
      name: SIGN_UP_DECISION_QUESTION_ID,
      choice: "refuse",
      probabilities: Object.entries(probabilities).map(([value, probability]) => ({
        value,
        probability,
      })),
    },
  ],
  usage: { input_tokens: 90, output_tokens: 1 },
});

describe("the gateway's settings", () => {
  it("are read only when a candidate asks through the gateway", () => {
    expect(gatewayConfigOf({ env: {}, needed: false })).toBeNull();
  });

  it("refuse to start without the eval key, naming the variables and never a value", () => {
    expect(() => gatewayConfigOf({ env: {}, needed: true })).toThrow(
      "SIGNUP_SCREENING_GATEWAY_URL, SIGNUP_SCREENING_GATEWAY_KEY must be set",
    );
  });

  it("join the gateway's address to the Decisions route, written with /v1 or not", () => {
    for (const url of ["https://gateway.example.test/", "https://gateway.example.test/v1"]) {
      const config = gatewayConfigOf({
        env: { SIGNUP_SCREENING_GATEWAY_URL: url, SIGNUP_SCREENING_GATEWAY_KEY: "vk-eval" },
        needed: true,
      });
      expect(config).toEqual({
        endpoint: "https://gateway.example.test/v1/decisions",
        apiKey: "vk-eval",
      });
    }
  });
});

describe("what the gateway is asked", () => {
  it("is production's Decisions body: the model, the row's text as the input, one named choice", () => {
    expect(gatewayRequestBodyOf({ model: "sign-up-screening", row, prompt: words })).toEqual({
      model: "sign-up-screening",
      input: signUpDecisionTextOf({
        door: "email",
        email: "person1@example.com",
        name: "Person One",
        companyName: undefined,
      }),
      questions: [
        {
          type: "choice",
          name: SIGN_UP_DECISION_QUESTION_ID,
          instructions: words.instructions,
          choices: [
            { value: "allow", description: "Placeholder: a real person." },
            { value: "refuse", description: "Placeholder: not a real person." },
          ],
        },
      ],
    });
  });
});

describe("what the gateway's answer says", () => {
  it("is the probability of refuse at full precision, so no row is lost to rounding", () => {
    expect(
      gatewayVerdictOf({ status: 200, body: answerOf({ allow: 0.2, refuse: 0.7512 }) }),
    ).toEqual({ kind: "answered", label: "refuse", refuseProbability: 0.7512, exact: true });
  });

  it("reads one minus allow when the answer names only allow", () => {
    const verdict = gatewayVerdictOf({ status: 200, body: answerOf({ allow: 0.9 }) });
    expect(verdict).toMatchObject({ kind: "answered", label: "allow", exact: true });
    expect(verdict.kind === "answered" && verdict.refuseProbability).toBeCloseTo(0.1);
  });

  it("is no answer when any probability is out of range, as production refuses the whole answer", () => {
    expect(gatewayVerdictOf({ status: 200, body: answerOf({ allow: 0.9, refuse: 1.2 }) })).toEqual({
      kind: "no_answer",
      reason: "unknown_label",
      details: "no answer to the sign-up question",
    });
  });

  it("reads a choice with no probabilities as production does: refuse at 1, allow at 0", () => {
    const choiceOnly = (choice: string) => ({
      answers: [{ type: "choice", name: SIGN_UP_DECISION_QUESTION_ID, choice }],
    });
    expect(gatewayVerdictOf({ status: 200, body: choiceOnly("refuse") })).toEqual({
      kind: "answered",
      label: "refuse",
      refuseProbability: 1,
      exact: true,
    });
    expect(gatewayVerdictOf({ status: 200, body: choiceOnly("allow") })).toMatchObject({
      label: "allow",
      refuseProbability: 0,
    });
  });

  it("is no answer on a refusal, naming the status and never the body", () => {
    for (const status of [401, 402, 429, 503]) {
      expect(
        gatewayVerdictOf({ status, body: { error: { message: "person1@example.com" } } }),
      ).toEqual({ kind: "no_answer", reason: "error", details: `gateway answered ${status}` });
    }
  });

  it("is no answer when the answer is not the question's shape", () => {
    expect(gatewayVerdictOf({ status: 200, body: { answers: [] } })).toEqual({
      kind: "no_answer",
      reason: "unknown_label",
      details: "no answer to the sign-up question",
    });
  });

  it("is no answer when an entry's field has the wrong type, as production refuses it", () => {
    const answer = { type: "choice", name: SIGN_UP_DECISION_QUESTION_ID, choice: "refuse" };
    for (const field of [{ probability: "0.9" }, { score: "1" }, { confidence: "0.8" }]) {
      expect(
        gatewayVerdictOf({ status: 200, body: { answers: [{ ...answer, ...field }] } }),
      ).toEqual({
        kind: "no_answer",
        reason: "unknown_label",
        details: "no answer to the sign-up question",
      });
    }
  });

  it("is no answer when an entry has no type, as production refuses the whole answer", () => {
    const untyped = { answers: [{ name: SIGN_UP_DECISION_QUESTION_ID, choice: "allow" }] };
    expect(gatewayVerdictOf({ status: 200, body: untyped })).toEqual({
      kind: "no_answer",
      reason: "unknown_label",
      details: "no answer to the sign-up question",
    });
  });
});

describe("asking through the gateway", () => {
  const config = { endpoint: "https://gateway.example.test/v1/decisions", apiKey: "vk-eval" };

  it("posts the body on the eval key and reads the answer", async () => {
    const sent: { url: string; init: RequestInit | undefined }[] = [];
    const fetch: GatewayFetch = async (url, init) => {
      sent.push({ url, init });
      return new Response(JSON.stringify(answerOf({ allow: 0.95, refuse: 0.05 })), { status: 200 });
    };

    const verdict = await askThroughGateway({
      fetch,
      config,
      row,
      model: "sign-up-screening",
      prompt: words,
    });

    expect(verdict).toMatchObject({ kind: "answered", label: "allow", refuseProbability: 0.05 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(config.endpoint);
    expect(new Headers(sent[0]!.init?.headers).get("authorization")).toBe("Bearer vk-eval");
    const body = sent[0]!.init?.body;
    expect(typeof body === "string" && JSON.parse(body).model).toBe("sign-up-screening");
  });

  it("turns a thrown call into a no-answer, never a crash of the run", async () => {
    const fetch: GatewayFetch = async () => {
      throw new TypeError("fetch failed");
    };

    await expect(
      askThroughGateway({ fetch, config, row, model: "sign-up-screening", prompt: words }),
    ).resolves.toEqual({ kind: "no_answer", reason: "error", details: "TypeError: fetch failed" });
  });
});
