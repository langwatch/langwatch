/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 * One suite over both decision-model channels: the memory twin the service tests use, and the
 * HTTP channel bound to `InstantEvalJudgeApi`, which sends Jev through our own AI gateway.
 */
import {
  classifierResponseSchema,
  readClassifierVerdicts,
  toClassifierQuestions,
  type InstantEvalClassification,
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import {
  SIGN_UP_DECISION_GATEWAY_MODEL,
  signUpDecisionQuestionOf,
} from "@langwatch/organization-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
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
  inputTokens: 0,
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

function request(door: SignUpDecisionModelRequest["door"] = "email"): SignUpDecisionModelRequest {
  return {
    door,
    text: "A new LangWatch sign-up, as typed:\ndoor: email",
    question: QUESTION,
    signal: new AbortController().signal,
    gatewayTrace: GATEWAY_TRACE,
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

function httpLane(
  gateway: SignUpScreeningGateway = GATEWAY,
  reply: () => Promise<InstantEvalJudgement> = async () => JUDGEMENT,
): Lane & { asked: InstantEvalClassification[] } {
  const asked: InstantEvalClassification[] = [];
  const judge = createApiFixture<InstantEvalJudgeApi>(
    {
      classify: async (input) => {
        asked.push(input);
        return reply();
      },
    },
    "InstantEvalJudgeApi",
  );
  const channel = HttpSignUpDecisionModelChannel.create({ judge, gateway });
  return { channel, asked, received: () => asked[0] };
}

describe.each([
  ["memory", memoryLane],
  ["http", () => httpLane()],
] as const)("the %s sign-up decision model channel", (_name, lane) => {
  /** @scenario "The decision model asks Jev through the AI gateway on the sign-up screening key" */
  it("answers with the classifier's judgement and passes the text and stop signal through", async () => {
    const { channel, received } = lane();
    const sent = request();

    await expect(channel.ask(sent)).resolves.toEqual(JUDGEMENT);
    expect(received()?.text).toBe(sent.text);
    expect(received()?.signal).toBe(sent.signal);
  });
});

describe("the http sign-up decision model channel", () => {
  describe("when both gateway keys are set", () => {
    /** @scenario "The decision model asks Jev through the AI gateway on the sign-up screening key" */
    /** @scenario "The gateway call joins the screening's own trace and names only the door and the prompt version" */
    it("sends the one question to the gateway's System One route on the sign-up key, metered by the gateway", async () => {
      const { channel, asked } = httpLane();

      await channel.ask(request());

      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({ questions: [QUESTION] });
      expect(asked[0]?.decisionModel).toEqual({
        model: SIGN_UP_DECISION_GATEWAY_MODEL,
        wire: "jev",
        providerModel: "sign-up-screening",
        endpoint: "http://gateway.internal:5563/v1/systemone",
        apiKey: "vk-lw-signups-test",
        meteredBy: "gateway",
        gatewayTrace: GATEWAY_TRACE,
      });
      expect(asked[0]).not.toHaveProperty("countsTowardBreaker");
      expect(asked[0]).not.toHaveProperty("route");
    });

    /** @scenario "The decision model asks Jev through the AI gateway on the sign-up screening key" */
    it("asks about a company on the company key, so renames cannot spend the sign-ups' limits", async () => {
      const { channel, asked } = httpLane();

      await channel.ask(request("company"));
      await channel.ask(request("existing"));

      expect(asked.map((call) => call.decisionModel?.apiKey)).toEqual([
        "vk-lw-companies-test",
        "vk-lw-signups-test",
      ]);
      expect(asked[0]?.projectId).not.toBe(asked[1]?.projectId);
    });

    it("says it can ask about sign-ups and companies", () => {
      const { channel } = httpLane();

      expect(channel.hasKeyFor("sign_ups")).toBe(true);
      expect(channel.hasKeyFor("companies")).toBe(true);
    });
  });

  describe("when the gateway's base URL ends in a slash or /v1", () => {
    it("still sends to one /v1/systemone", async () => {
      for (const baseUrl of ["http://gateway.internal:5563/", "http://gateway.internal:5563/v1"]) {
        const { channel, asked } = httpLane({ ...GATEWAY, baseUrl });

        await channel.ask(request());

        expect(asked[0]?.decisionModel?.endpoint).toBe("http://gateway.internal:5563/v1/systemone");
      }
    });
  });

  describe("when the company key is not set", () => {
    /** @scenario "A company with no company screening gateway key gets no model answer" */
    it("does not call the judge and answers not configured", async () => {
      const { channel, asked } = httpLane({ ...GATEWAY, companyKey: undefined });

      const judgement = await channel.ask(request("company"));

      expect(asked).toHaveLength(0);
      expect(judgement.skippedReason).toBe("classifier_not_configured");
      expect(channel.hasKeyFor("companies")).toBe(false);
      expect(channel.hasKeyFor("sign_ups")).toBe(true);
    });
  });

  describe("when the gateway gives no answer", () => {
    /** @scenario "The decision model never falls back to the direct classifier key" */
    it("asks once, through the gateway, and never on LangWatch's own classifier key", async () => {
      const { channel, asked } = httpLane(GATEWAY, async () => ({
        verdicts: [],
        inputTokens: 0,
        isTextTruncated: false,
        skippedReason: "classifier_provider_unavailable",
      }));

      const judgement = await channel.ask(request());

      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
      expect(asked).toHaveLength(1);
      expect(asked.every((call) => call.decisionModel?.meteredBy === "gateway")).toBe(true);
    });
  });
});

describe("checking a screening gateway key", () => {
  type Seen = { url: string; authorization: string | null; method: string | undefined };

  function probing(answer: () => Promise<Response>, gateway: SignUpScreeningGateway = GATEWAY) {
    const seen: Seen[] = [];
    const judge = createApiFixture<InstantEvalJudgeApi>({}, "InstantEvalJudgeApi");
    const channel = HttpSignUpDecisionModelChannel.create({
      judge,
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
      probing(async () => models(["gpt-5-mini"])).channel.checkKey("companies"),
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

describe("the sign-up question on the System One wire", () => {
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
