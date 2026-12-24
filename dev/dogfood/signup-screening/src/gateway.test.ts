import { describe, expect, it } from "vitest";

import {
  askThroughGateway,
  gatewayConfigOf,
  gatewayRequestBodyOf,
  gatewayVerdictOf,
  type GatewayFetch,
} from "./gateway.ts";
import {
  signUpDecisionMessagesBodyOf,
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

/** A Messages answer whose forced `answer` tool call holds this probability and label. */
const answerOf = (refuseProbability: unknown, label = "refuse") => ({
  content: [
    {
      type: "tool_use",
      id: "toolu_test",
      name: "answer",
      input: { label, refuse_probability: refuseProbability },
    },
  ],
  usage: { input_tokens: 825, output_tokens: 60 },
});

const noAnswer = {
  kind: "no_answer",
  reason: "unknown_label",
  details: "no answer to the sign-up question",
};

describe("the gateway's settings", () => {
  it("are read only when a candidate asks through the gateway", () => {
    expect(gatewayConfigOf({ env: {}, needed: false })).toBeNull();
  });

  it("refuse to start without the eval key, naming the variables and never a value", () => {
    expect(() => gatewayConfigOf({ env: {}, needed: true })).toThrow(
      "SIGNUP_SCREENING_GATEWAY_URL, SIGNUP_SCREENING_GATEWAY_KEY must be set",
    );
  });

  it("join the gateway's address to the Messages route, written with /v1 or not", () => {
    for (const url of ["https://gateway.example.test/", "https://gateway.example.test/v1"]) {
      const config = gatewayConfigOf({
        env: { SIGNUP_SCREENING_GATEWAY_URL: url, SIGNUP_SCREENING_GATEWAY_KEY: "vk-eval" },
        needed: true,
      });
      expect(config).toEqual({
        endpoint: "https://gateway.example.test/v1/messages",
        apiKey: "vk-eval",
      });
    }
  });
});

describe("what the gateway is asked", () => {
  it("is production's Messages body: the prompt's words, the row's text, a forced answer tool", () => {
    const text = signUpDecisionTextOf({
      door: "email",
      email: "person1@example.com",
      name: "Person One",
      companyName: undefined,
    });
    const body = gatewayRequestBodyOf({ model: "sign-up-screening", row, prompt: words });

    expect(body).toEqual(
      signUpDecisionMessagesBodyOf({ model: "sign-up-screening", prompt: words, text }),
    );
    expect(body).toMatchObject({
      model: "sign-up-screening",
      messages: [{ role: "user", content: text }],
      tool_choice: { type: "tool", name: "answer" },
    });
  });
});

describe("what the gateway's answer says", () => {
  it("is the answer tool's refuse probability, read as a percentage", () => {
    expect(gatewayVerdictOf({ status: 200, body: answerOf(82) })).toEqual({
      kind: "answered",
      label: "refuse",
      refuseProbability: 0.82,
      exact: true,
    });
    expect(gatewayVerdictOf({ status: 200, body: answerOf(1, "allow") })).toMatchObject({
      label: "allow",
      refuseProbability: 0.01,
    });
  });

  it("is no answer when the probability is out of range or not a number", () => {
    for (const value of [101, -1, "82", null]) {
      expect(gatewayVerdictOf({ status: 200, body: answerOf(value) })).toEqual(noAnswer);
    }
  });

  it("is no answer when the label contradicts the probability, as production reads it", () => {
    expect(gatewayVerdictOf({ status: 200, body: answerOf(0.92) })).toEqual(noAnswer);
  });

  it("is no answer when the model did not call the answer tool", () => {
    const text = { content: [{ type: "text", text: "refuse" }] };
    expect(gatewayVerdictOf({ status: 200, body: text })).toEqual(noAnswer);
  });

  it("is no answer on a refusal, naming the status and never the body", () => {
    for (const status of [401, 402, 429, 503]) {
      expect(
        gatewayVerdictOf({ status, body: { error: { message: "person1@example.com" } } }),
      ).toEqual({ kind: "no_answer", reason: "error", details: `gateway answered ${status}` });
    }
  });
});

describe("asking through the gateway", () => {
  const config = { endpoint: "https://gateway.example.test/v1/messages", apiKey: "vk-eval" };

  it("posts the body on the eval key and reads the answer", async () => {
    const sent: { url: string; init: RequestInit | undefined }[] = [];
    const fetch: GatewayFetch = async (url, init) => {
      sent.push({ url, init });
      return new Response(JSON.stringify(answerOf(5, "allow")), { status: 200 });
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
    const headers = new Headers(sent[0]!.init?.headers);
    expect(headers.get("authorization")).toBe("Bearer vk-eval");
    expect(headers.get("anthropic-version")).toBe("2023-06-01");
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
