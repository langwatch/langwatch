/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * One suite over both decision-model channels: the memory twin the service tests use, and the
 * HTTP channel, which asks Claude on Bedrock EU through our gateway's `/v1/messages`.
 */
import type { InstantEvalJudgement } from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_GATEWAY_MODEL,
  signUpDecisionMessagesBodyOf,
  signUpDecisionQuestionOf,
  signUpDecisionToolAnswerOf,
} from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

import {
  HttpSignUpDecisionModelChannel,
  type SignUpScreeningGateway,
} from "../http/http.sign-up-decision-model.channel.ts";
import { MemorySignUpDecisionModelChannel } from "../memory/memory.sign-up-decision-model.channel.ts";
import type {
  SignUpDecisionModelChannel,
  SignUpDecisionModelRequest,
} from "../sign-up-decision-model.channel.ts";

/** The question in a test prompt's words: placeholders, never the published wording. */
const PROMPT = {
  instructions: "Decide whether this sign-up is a real person or company.",
  options: [
    { name: "allow", description: "An ordinary person or company." },
    { name: "refuse", description: "Opened in bulk." },
  ],
} as const;
const QUESTION = signUpDecisionQuestionOf({ prompt: PROMPT });

const JUDGEMENT: InstantEvalJudgement = {
  verdicts: [
    {
      questionId: QUESTION.id,
      label: "refuse",
      probabilities: { allow: 0.25, refuse: 0.75 },
    },
  ],
  inputTokens: 825,
  outputTokens: 60,
  isTextTruncated: false,
};

const GATEWAY: SignUpScreeningGateway = {
  baseUrl: "http://gateway.internal:5563",
  signUpKey: "vk-lw-signups-test",
  companyKey: "vk-lw-companies-test",
};

/** The screening's trace on the gateway, as the decision model service builds it. */
const GATEWAY_TRACE = {
  traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
  metadata: { screening_door: "email" },
};

const TEXT = "A new LangWatch sign-up, as typed:\ndoor: email";

function request(door: SignUpDecisionModelRequest["door"] = "email"): SignUpDecisionModelRequest {
  return {
    door,
    text: TEXT,
    question: QUESTION,
    signal: new AbortController().signal,
    gatewayTrace: GATEWAY_TRACE,
  };
}

/** A Messages answer whose forced `answer` tool call holds this probability and label. */
function toolAnswer(refuseProbability: unknown, label: unknown = "refuse"): Response {
  return Response.json({
    type: "message",
    role: "assistant",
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
}

type Sent = Readonly<{
  url: string;
  method: string | undefined;
  headers: Headers;
  body: Record<string, unknown>;
  signal: AbortSignal | undefined;
  redirect: RequestInit["redirect"];
}>;

function httpLane({
  gateway = GATEWAY,
  answer = async () => toolAnswer(75),
}: {
  gateway?: SignUpScreeningGateway;
  answer?: () => Promise<Response>;
} = {}) {
  const sent: Sent[] = [];
  const channel = HttpSignUpDecisionModelChannel.create({
    gateway,
    fetch: async (url, init) => {
      sent.push({
        url,
        method: init?.method,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : {},
        signal: init?.signal ?? undefined,
        redirect: init?.redirect,
      });
      return answer();
    },
  });
  return { channel, sent };
}

type Lane = Readonly<{
  channel: SignUpDecisionModelChannel;
  /** The text and stop signal that reached the model. */
  received: () => Readonly<{ text: unknown; signal?: AbortSignal }> | undefined;
}>;

function memoryLane(): Lane {
  const channel = MemorySignUpDecisionModelChannel.create();
  channel.reply = async () => JUDGEMENT;
  return { channel, received: () => channel.asked[0] };
}

function httpSharedLane(): Lane {
  const { channel, sent } = httpLane();
  return {
    channel,
    received: () => {
      const first = sent[0];
      if (!first) return undefined;
      const messages = first.body.messages as { content: unknown }[];
      return { text: messages[0]?.content, signal: first.signal };
    },
  };
}

describe.each([
  ["memory", memoryLane],
  ["http", httpSharedLane],
] as const)("the %s sign-up decision model channel", (_name, lane) => {
  /** @scenario "The decision model asks Claude on Bedrock EU through the AI gateway on the sign-up screening key" */
  it("answers with the model's judgement and passes the text and stop signal through", async () => {
    const { channel, received } = lane();
    const sent = request();

    await expect(channel.ask(sent)).resolves.toEqual(JUDGEMENT);
    expect(received()?.text).toBe(sent.text);
    expect(received()?.signal).toBe(sent.signal);
  });
});

describe("the http sign-up decision model channel", () => {
  describe("when both gateway keys are set", () => {
    /** @scenario "The decision model asks Claude on Bedrock EU through the AI gateway on the sign-up screening key" */
    /** @scenario "The gateway call joins the screening's own trace and names only the door and the prompt version" */
    it("sends one Messages call with the forced answer tool to the gateway on the sign-up key", async () => {
      const { channel, sent } = httpLane();

      await channel.ask(request());

      expect(sent).toHaveLength(1);
      expect(sent[0]?.url).toBe("http://gateway.internal:5563/v1/messages");
      expect(sent[0]?.method).toBe("POST");
      expect(sent[0]?.redirect).toBe("error");
      expect(sent[0]?.headers.get("authorization")).toBe("Bearer vk-lw-signups-test");
      expect(sent[0]?.headers.get("anthropic-version")).toBe("2023-06-01");
      expect(sent[0]?.headers.get("traceparent")).toBe(GATEWAY_TRACE.traceparent);
      expect(JSON.parse(sent[0]?.headers.get("x-langwatch-metadata") ?? "{}")).toEqual(
        GATEWAY_TRACE.metadata,
      );
      expect(sent[0]?.body).toEqual(
        signUpDecisionMessagesBodyOf({
          model: SIGN_UP_DECISION_GATEWAY_MODEL,
          prompt: PROMPT,
          text: TEXT,
        }),
      );
      expect(sent[0]?.body).toMatchObject({
        model: "sign-up-screening",
        tool_choice: { type: "tool", name: "answer" },
      });
    });

    /** @scenario "The decision model asks Claude on Bedrock EU through the AI gateway on the sign-up screening key" */
    it("asks about a company on the company key, so renames cannot spend the sign-ups' limits", async () => {
      const { channel, sent } = httpLane();

      await channel.ask(request("company"));
      await channel.ask(request("existing"));

      expect(sent.map((call) => call.headers.get("authorization"))).toEqual([
        "Bearer vk-lw-companies-test",
        "Bearer vk-lw-signups-test",
      ]);
    });

    it("says it can ask about sign-ups and companies", () => {
      const { channel } = httpLane();

      expect(channel.hasKeyFor("sign_ups")).toBe(true);
      expect(channel.hasKeyFor("companies")).toBe(true);
    });
  });

  describe("when the gateway's base URL ends in a slash or /v1", () => {
    it("still sends to one /v1/messages", async () => {
      for (const baseUrl of ["http://gateway.internal:5563/", "http://gateway.internal:5563/v1"]) {
        const { channel, sent } = httpLane({ gateway: { ...GATEWAY, baseUrl } });

        await channel.ask(request());

        expect(sent[0]?.url).toBe("http://gateway.internal:5563/v1/messages");
      }
    });
  });

  describe("when the company key is not set", () => {
    /** @scenario "A company with no company screening gateway key gets no model answer" */
    it("does not call the gateway and answers not configured", async () => {
      const { channel, sent } = httpLane({ gateway: { ...GATEWAY, companyKey: undefined } });

      const judgement = await channel.ask(request("company"));

      expect(sent).toHaveLength(0);
      expect(judgement.skippedReason).toBe("classifier_not_configured");
      expect(channel.hasKeyFor("companies")).toBe(false);
      expect(channel.hasKeyFor("sign_ups")).toBe(true);
    });
  });

  describe("when the gateway gives no answer", () => {
    /** @scenario "The decision model never falls back to another key or model" */
    it("asks once, on the sign-up key, and nothing else", async () => {
      const { channel, sent } = httpLane({
        answer: async () => new Response("{}", { status: 503 }),
      });

      const judgement = await channel.ask(request());

      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
      expect(sent).toHaveLength(1);
      expect(sent[0]?.headers.get("authorization")).toBe("Bearer vk-lw-signups-test");
    });
  });

  describe("when the gateway refuses or cannot answer", () => {
    /** @scenario "A gateway that refuses or cannot answer gives no model answer" */
    it.each([
      [
        "is unreachable",
        async () => Promise.reject(new TypeError("fetch failed")),
        "classifier_provider_unavailable",
      ],
      [
        "answers 503",
        async () => new Response("{}", { status: 503 }),
        "classifier_provider_unavailable",
      ],
      ["answers 429", async () => new Response("{}", { status: 429 }), "classifier_rate_limited"],
      [
        "answers 402 budget_exceeded",
        async () => Response.json({ error: { type: "budget_exceeded" } }, { status: 402 }),
        "classifier_rate_limited",
      ],
      [
        "relays a provider 402",
        async () => Response.json({ error: { type: "payment_required" } }, { status: 402 }),
        "classifier_key_invalid",
      ],
      ["answers 401", async () => new Response("{}", { status: 401 }), "classifier_key_invalid"],
      ["answers 404", async () => new Response("{}", { status: 404 }), "classifier_failed"],
      [
        "answers without the tool call",
        async () => Response.json({ content: [] }),
        "classifier_failed",
      ],
      ["answers a probability out of range", async () => toolAnswer(140), "classifier_failed"],
      [
        "answers refuse with a share in place of a percentage",
        async () => toolAnswer(0.92),
        "classifier_failed",
      ],
    ] as const)("reads a gateway that %s as %s", async (_case, answer, skip) => {
      const { channel } = httpLane({ answer });

      const judgement = await channel.ask(request());

      expect(judgement.skippedReason).toBe(skip);
      expect(judgement.verdicts).toEqual([]);
    });

    it("rethrows when the screening's own stop signal ended the call", async () => {
      const controller = new AbortController();
      controller.abort();
      const { channel } = httpLane({
        answer: async () => Promise.reject(new DOMException("aborted", "AbortError")),
      });

      await expect(channel.ask({ ...request(), signal: controller.signal })).rejects.toThrow(
        "aborted",
      );
    });
  });
});

describe("checking a screening gateway key", () => {
  type Seen = { url: string; authorization: string | null; method: string | undefined };

  function probing(answer: () => Promise<Response>, gateway: SignUpScreeningGateway = GATEWAY) {
    const seen: Seen[] = [];
    const channel = HttpSignUpDecisionModelChannel.create({
      gateway,
      fetch: async (url, init) => {
        seen.push({
          url: String(url),
          authorization: new Headers(init?.headers).get("authorization"),
          method: init?.method,
        });
        return answer();
      },
    });
    return { channel, seen };
  }

  const models = (ids: string[]) =>
    new Response(JSON.stringify({ object: "list", data: ids.map((id) => ({ id })) }), {
      status: 200,
    });

  /** @scenario "The sign-up screening reports whether both gateway keys are set and valid" */
  it("reads a key the gateway accepts and that lists the screening model as valid", async () => {
    const { channel, seen } = probing(async () => models(["sign-up-screening"]));

    await expect(channel.checkKey("sign_ups")).resolves.toBe("valid");
    expect(seen).toEqual([
      {
        url: "http://gateway.internal:5563/v1/models",
        authorization: "Bearer vk-lw-signups-test",
        method: "GET",
      },
    ]);
  });

  /** @scenario "The sign-up screening reports whether both gateway keys are set and valid" */
  it("reads each other answer as its own state", async () => {
    await expect(
      probing(async () => models(["claude-haiku"])).channel.checkKey("companies"),
    ).resolves.toBe("no_model");
    await expect(
      probing(async () => new Response("{}", { status: 401 })).channel.checkKey("companies"),
    ).resolves.toBe("invalid");
    await expect(
      probing(async () => new Response("{}", { status: 403 })).channel.checkKey("companies"),
    ).resolves.toBe("invalid");
    await expect(
      probing(async () => new Response("{}", { status: 503 })).channel.checkKey("companies"),
    ).resolves.toBe("unreachable");
    await expect(
      probing(async () => {
        throw new TypeError("fetch failed");
      }).channel.checkKey("companies"),
    ).resolves.toBe("unreachable");
  });

  /** @scenario "The sign-up screening reports whether both gateway keys are set and valid" */
  it("reads a key that is not set as not_set without calling the gateway", async () => {
    const { channel, seen } = probing(async () => models([]), {
      ...GATEWAY,
      companyKey: undefined,
    });

    await expect(channel.checkKey("companies")).resolves.toBe("not_set");
    expect(seen).toEqual([]);
  });
});

describe("the sign-up question as a Messages body", () => {
  /** @scenario "The sign-up question goes to the gateway as a forced answer tool call and its refuse probability is read back" */
  it("puts the prompt's words in the system text and forces the answer tool", () => {
    const body = signUpDecisionMessagesBodyOf({
      model: "sign-up-screening",
      prompt: PROMPT,
      text: TEXT,
    });

    expect(body.system).toBe(
      "Decide whether this sign-up is a real person or company.\n\nOptions:\n" +
        "- allow: An ordinary person or company.\n- refuse: Opened in bulk.\n\n" +
        "Answer with the answer tool.",
    );
    expect(body.messages).toEqual([{ role: "user", content: TEXT }]);
    expect(body.tool_choice).toEqual({ type: "tool", name: "answer" });
    expect(body.tools).toEqual([
      expect.objectContaining({
        name: "answer",
        input_schema: expect.objectContaining({
          properties: {
            label: { type: "string", enum: ["allow", "refuse"] },
            refuse_probability: expect.objectContaining({
              type: "number",
              minimum: 0,
              maximum: 100,
            }),
          },
          required: ["label", "refuse_probability"],
        }),
      }),
    ]);
  });

  /** @scenario "The sign-up question goes to the gateway as a forced answer tool call and its refuse probability is read back" */
  it("reads the answer tool's refuse probability back as a share, and none without it", async () => {
    const read = async (response: Response) =>
      signUpDecisionToolAnswerOf({ body: await response.json() });
    const answered = (refuseProbability: number) => ({ kind: "answered", refuseProbability });
    const noAnswer = { kind: "no_answer" };

    await expect(read(toolAnswer(82))).resolves.toEqual(answered(0.82));
    await expect(read(toolAnswer(1, "allow"))).resolves.toEqual(answered(0.01));
    await expect(read(toolAnswer(0, "allow"))).resolves.toEqual(answered(0));
    await expect(read(toolAnswer(100))).resolves.toEqual(answered(1));
    await expect(read(toolAnswer("82"))).resolves.toEqual(noAnswer);
    await expect(read(toolAnswer(-1))).resolves.toEqual(noAnswer);
    await expect(read(toolAnswer(101))).resolves.toEqual(noAnswer);
    await expect(read(Response.json({ content: [{ type: "text", text: "82" }] }))).resolves.toEqual(
      noAnswer,
    );
  });

  /** @scenario "An answer whose label its refuse probability contradicts gives no model answer" */
  it.each([
    ["refuse", 0.92, { kind: "no_answer" }],
    ["refuse", 39, { kind: "no_answer" }],
    ["allow", 75, { kind: "no_answer" }],
    ["maybe", 50, { kind: "no_answer" }],
    [undefined, 90, { kind: "no_answer" }],
    ["refuse", 40, { kind: "answered", refuseProbability: 0.4 }],
    ["allow", 74, { kind: "answered", refuseProbability: 0.74 }],
  ])("reads the label %s at %s as %o", async (label, probability, expected) => {
    const answer = toolAnswer(probability, label === undefined ? null : label);

    expect(signUpDecisionToolAnswerOf({ body: await answer.json() })).toEqual(expected);
  });
});
