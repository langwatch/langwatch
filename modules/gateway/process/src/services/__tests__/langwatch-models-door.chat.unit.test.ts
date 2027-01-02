/**
 * The models door's chat and Responses operations: the caller's json_schema answered by the
 * judge's completion, refused by name before any charge where it cannot be, paid as System One is.
 * Spec: specs/ai-gateway/langwatch-models-chat-responses.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { type BillingApi, type ModelCallPayerRead } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type InstantEvalJudgeApi,
  type InstantEvalJudgeCompletionAnswer,
  type InstantEvalJudgeCompletionCall,
  InstantEvalJudgeStoppedError,
} from "@langwatch/instant-eval-judge-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  LangwatchModelsDoorService,
  type LangwatchModelsOperation,
} from "../langwatch-models-door.service.ts";
import { LangwatchModelsPayerService } from "../langwatch-models-payer.service.ts";
import { modelCreditsNotReleased } from "./langwatch-models-payer.fixture.ts";

const POLITE_SCHEMA = {
  type: "object",
  properties: { passed: { type: "boolean", description: "True when the reply is polite." } },
  required: ["passed"],
};

const REASONING_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["pass", "fail"] },
    reasoning: { type: "string" },
  },
  required: ["verdict", "reasoning"],
};

const DECIDED: InstantEvalJudgeCompletionAnswer = {
  outcome: "completed",
  json: '{"passed":true}',
  route: "decision",
  inputTokens: 612,
  outputTokens: 0,
  priceUsd: 0.0000796,
};

const WRITTEN: InstantEvalJudgeCompletionAnswer = {
  outcome: "completed",
  json: '{"verdict":"fail","reasoning":"The policy says 30 days."}',
  route: "llm",
  inputTokens: 940,
  outputTokens: 46,
  priceUsd: 0.0012,
};

function chatBody({
  model = "langwatch/evals-preview",
  schema = POLITE_SCHEMA,
  responseFormat,
}: {
  model?: string;
  schema?: unknown;
  responseFormat?: unknown;
} = {}) {
  return {
    model,
    messages: [
      { role: "system", content: "Was the agent polite?" },
      { role: "user", content: "Thanks, have a great day!" },
      { role: "assistant", content: "You too!" },
    ],
    response_format: responseFormat ?? {
      type: "json_schema",
      json_schema: { name: "verdict", schema, strict: true },
    },
  };
}

function responsesBody({
  model = "langwatch/judge-preview",
  text,
}: { model?: string; text?: unknown } = {}) {
  return {
    model,
    instructions: "Judge the whole conversation.",
    input: [
      {
        role: "user",
        content: [{ type: "input_text", text: "Can I return shoes after 40 days?" }],
      },
      { role: "assistant", content: "Yes, for 60 days." },
    ],
    text: text ?? {
      format: { type: "json_schema", name: "verdict", schema: REASONING_SCHEMA, strict: true },
    },
  };
}

function doorOver({
  answer = DECIDED,
  payers,
  isInstantRouted = false,
  isEveryCallRouted = false,
  released = true,
}: {
  /** release_langwatch_models_api for the organisation; a rejection is an unread release. */
  released?: boolean | "unread";
  answer?: InstantEvalJudgeCompletionAnswer;
  /** The project's routed Instant flag. */
  isInstantRouted?: boolean;
  /** The project's every-call routed flag. */
  isEveryCallRouted?: boolean;
  /** Billing's answer with credits released; absent, credits are not released. */
  payers?: ModelCallPayerRead;
} = {}) {
  const complete = vi.fn<InstantEvalJudgeApi["complete"]>(async () => answer);
  const getModelCallPayer = vi.fn<BillingApi["getModelCallPayer"]>(async () => payers ?? NO_PAYER);
  const payer = payers
    ? LangwatchModelsPayerService.create({
        featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
        billing: createApiFixture<BillingApi>({ getModelCallPayer }),
      })
    : modelCreditsNotReleased();
  const door = LangwatchModelsDoorService.create({
    judge: createApiFixture<InstantEvalJudgeApi>({ complete }),
    pii: createApiFixture<DataPrivacyApi>({}, "PII, never asked on chat"),
    payer,
    isInstantRouted: async ({ isEveryCall }) => (isEveryCall ? isEveryCallRouted : isInstantRouted),
    isModelsApiReleased: async () => {
      if (released === "unread") throw new Error("flag store down");
      return released;
    },
    licenceOf: async () => "none" as const,
  });
  const call = (operation: LangwatchModelsOperation, payload: unknown) =>
    door.answer({
      operation,
      raw: JSON.stringify({
        virtual_key_id: "vk-models-project-1",
        organization_id: "org-1",
        project_id: "project-1",
        payload,
      }),
    });
  const asked = (): InstantEvalJudgeCompletionCall => {
    const [first] = complete.mock.calls;
    if (!first) throw new Error("complete was not called");
    return first[0];
  };
  return { call, complete, asked, getModelCallPayer, door };
}

/** An object schema of `count` string properties: 3 + 2 * count JSON values. */
function flatSchema(count: number): Record<string, unknown> {
  const properties = Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`p${index}`, { type: "string" }]),
  );
  return { type: "object", properties };
}

/** `depth` nested schemas: two JSON levels each (the schema and its `properties`). */
function deepSchema(depth: number): unknown {
  let schema: Record<string, unknown> = { type: "string" };
  for (let level = 1; level < depth; level++)
    schema = { type: "object", properties: { a: schema } };
  return schema;
}

const PREPAID: ModelCallPayerRead = {
  payer: "credits",
  balanceNanoUsd: 5_000_000_000,
  hasPurchased: true,
};
const NO_PAYER: ModelCallPayerRead = { payer: "none", balanceNanoUsd: 0, hasPurchased: false };

/** Exactly 500 JSON values: 3 + 2 * 248 + the title and its text. */
const AT_THE_LIMIT = { ...flatSchema(248), title: "t" };

const errorCodeOf = (body: unknown) =>
  (body as { error?: { code?: string } } | undefined)?.error?.code;

describe("the models door on chat completions", () => {
  /** @scenario "Chat and Responses are refused where the organisation does not have LangWatch models" */
  it.each([
    ["off", false, 400, "model_not_allowed"],
    ["unread", "unread", 503, "hosted_service_unavailable"],
  ] as const)(
    "refuses a chat call with the release %s, asking nothing",
    async (_n, released, status, code) => {
      const { call, complete } = doorOver({ released });

      const answered = await call("chat", chatBody());

      expect(answered.status).toBe(status);
      expect(errorCodeOf(answered.body)).toBe(code);
      expect(complete).not.toHaveBeenCalled();
    },
  );

  /** @scenario "A completion stopped after a paid leg answers what it was charged" */
  it("answers 422 with the paid leg's input and output tokens and its price", async () => {
    const { call, complete } = doorOver();
    complete.mockRejectedValue(
      new InstantEvalJudgeStoppedError({
        inputTokens: 700,
        outputTokens: 46,
        costNanoUsd: 3000,
        priceUsd: 0.0003,
        cause: new DOMException("deadline", "TimeoutError"),
      }),
    );

    const answered = await call("chat", chatBody());

    expect(answered.status).toBe(422);
    expect(answered.body).toMatchObject({
      usage: { input_tokens: 700, output_tokens: 46, cost_usd: 0.0003 },
    });
  });

  /** @scenario "Instant on chat honours the project's routed Instant flag" */
  it.each([
    ["instant with the flag on", "langwatch/instant-preview", true, true],
    ["instant with the flag off", "langwatch/instant-preview", false, false],
    ["evals, where the flag is never read", "langwatch/evals-preview", true, undefined],
  ] as const)("passes the routed flag for %s", async (_name, model, flag, expected) => {
    const { call, asked } = doorOver({ isInstantRouted: flag });

    await call("chat", chatBody({ model }));

    expect(asked().isInstantRouted).toBe(expected);
  });

  /** @scenario "Instant on chat honours the project's routed Instant flag" */
  it("passes the every-call flag beside the routed one", async () => {
    const { call, asked } = doorOver({ isEveryCallRouted: true });

    await call("chat", chatBody({ model: "langwatch/instant-preview" }));

    expect(asked()).toMatchObject({ isInstantRouted: false, isEveryCallRouted: true });
  });

  /** @scenario "A schema a decision can fill is answered by a decision in that schema" */
  it("answers a chat completion with the completion's JSON, its route and its priced usage", async () => {
    const { call, asked } = doorOver();

    const answered = await call("chat", chatBody());

    expect(answered.status).toBe(200);
    expect(answered.headers?.["x-langwatch-route"]).toBe("decision");
    expect(answered.body).toMatchObject({
      object: "chat.completion",
      model: "langwatch/evals-preview",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: '{"passed":true}' },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 612, completion_tokens: 0, total_tokens: 612, cost_usd: 0.0000796 },
    });
    expect(asked()).toMatchObject({
      projectId: "project-1",
      job: "evals",
      spendModel: "langwatch/evals-preview",
      instructions: "Was the agent polite?",
      transcript: "user: Thanks, have a great day!\nassistant: You too!",
      schema: { name: "verdict", schema: POLITE_SCHEMA },
    });
  });

  /** @scenario "A schema only an LLM can write is written by an LLM on Evals and Judge" */
  it.each(["langwatch/evals-preview", "langwatch/judge-preview"])(
    "relays the LLM's JSON on %s with the llm route",
    async (model) => {
      const { call, asked } = doorOver({ answer: WRITTEN });

      const answered = await call("chat", chatBody({ model, schema: REASONING_SCHEMA }));

      expect(answered.status).toBe(200);
      expect(answered.headers?.["x-langwatch-route"]).toBe("llm");
      expect(answered.body).toMatchObject({
        choices: [{ message: { content: WRITTEN.outcome === "completed" ? WRITTEN.json : "" } }],
      });
      expect(asked().job).toBe(model === "langwatch/judge-preview" ? "judge" : "evals");
    },
  );

  /** @scenario "Instant refuses a schema only an LLM can write, and charges nothing" */
  it("relays Instant's schema_needs_llm as a 400 that names Evals or Judge", async () => {
    const { call } = doorOver({
      answer: {
        outcome: "refused",
        code: "schema_needs_llm",
        message: "only an LLM can write this schema",
      },
    });

    const answered = await call(
      "chat",
      chatBody({ model: "langwatch/instant-preview", schema: REASONING_SCHEMA }),
    );

    expect(answered.status).toBe(400);
    expect(errorCodeOf(answered.body)).toBe("schema_needs_llm");
    expect(JSON.stringify(answered.body)).toMatch(/evals-preview|judge-preview/);
    expect(answered.body).not.toHaveProperty("usage");
  });

  /** @scenario "A chat completion without a JSON schema is refused by name and charges nothing" */
  it.each([
    ["no response_format", undefined],
    ["a text format", { type: "text" }],
    ["a json_object format", { type: "json_object" }],
  ])("refuses %s as json_schema_required without asking the judge", async (_name, format) => {
    const { call, complete } = doorOver();
    const body = chatBody({ responseFormat: format ?? null });
    if (format === undefined) delete (body as { response_format?: unknown }).response_format;

    const answered = await call("chat", body);

    expect(answered.status).toBe(400);
    expect(errorCodeOf(answered.body)).toBe("json_schema_required");
    expect(complete).not.toHaveBeenCalled();
  });

  /** @scenario "A json_schema over the size limits is refused by name before the payer is asked" */
  it.each([
    ["more than 500 values", { ...AT_THE_LIMIT, description: "d" }],
    ["nested more than 128 levels deep", deepSchema(65)],
    ["longer than 64 KiB", { type: "object", description: "x".repeat(70_000) }],
  ])(
    "refuses a schema %s as json_schema_too_large, asking no payer and no judge",
    async (_n, schema) => {
      const { call, complete, getModelCallPayer } = doorOver({ payers: PREPAID });

      const chat = await call("chat", chatBody({ schema }));
      const responses = await call(
        "responses",
        responsesBody({ text: { format: { type: "json_schema", name: "verdict", schema } } }),
      );

      for (const answered of [chat, responses]) {
        expect(answered.status).toBe(400);
        expect(errorCodeOf(answered.body)).toBe("json_schema_too_large");
        expect(answered.body).not.toHaveProperty("usage");
      }
      expect(getModelCallPayer).not.toHaveBeenCalled();
      expect(complete).not.toHaveBeenCalled();
    },
  );

  /** @scenario "A json_schema that refers to itself or outside itself is refused by name" */
  it.each([
    ["refers to itself", { type: "object", properties: { child: { $ref: "#" } } }],
    ["points to another document", { type: "object", $ref: "https://example.com/s.json" }],
  ])("refuses a schema that %s as json_schema_unsupported", async (_name, schema) => {
    const { call, complete, getModelCallPayer } = doorOver({ payers: PREPAID });

    const answered = await call("chat", chatBody({ schema }));

    expect(answered.status).toBe(400);
    expect(errorCodeOf(answered.body)).toBe("json_schema_unsupported");
    expect(getModelCallPayer).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  /** @scenario "A json_schema nested far too deep is refused by name, not by a crash" */
  it("refuses a schema 10,000 levels deep as json_schema_too_large", async () => {
    const { door, complete } = doorOver({ payers: PREPAID });
    const levels = 10_000;
    const schema = `${'{"type":"object","properties":{"a":'.repeat(levels - 1)}{"type":"string"}${"}}".repeat(levels - 1)}`;
    const body = JSON.stringify(chatBody({ schema: "SCHEMA" })).replace('"SCHEMA"', schema);
    const raw = `{"virtual_key_id":"vk-1","organization_id":"org-1","project_id":"project-1","payload":${body}}`;

    const answered = await door.answer({ operation: "chat", raw });

    expect(answered.status).toBe(400);
    expect(errorCodeOf(answered.body)).toBe("json_schema_too_large");
    expect(complete).not.toHaveBeenCalled();
  });

  /** @scenario "A json_schema at the size limits is answered" */
  it("asks the judge for a schema of exactly 500 values", async () => {
    const { call, asked } = doorOver({ payers: PREPAID });

    const answered = await call("chat", chatBody({ schema: AT_THE_LIMIT }));

    expect(answered.status).toBe(200);
    expect(asked().schema.schema).toEqual(AT_THE_LIMIT);
  });

  /** @scenario "A chat completion LangWatch models could not answer charges nothing and says so as System One does" */
  it("refuses a skipped completion as hosted_service_unavailable with no usage", async () => {
    const { call } = doorOver({ answer: { outcome: "skipped", reason: "classifier_failed" } });

    const answered = await call("chat", chatBody());

    expect(answered.status).toBe(503);
    expect(errorCodeOf(answered.body)).toBe("hosted_service_unavailable");
    expect(answered.body).not.toHaveProperty("usage");
  });

  /** @scenario "An answer that could not be written in the schema names what it was charged" */
  it("answers a charged incomplete completion with its usage", async () => {
    const { call } = doorOver({
      answer: {
        outcome: "incomplete",
        reason: "answer_not_in_schema",
        inputTokens: 900,
        outputTokens: 40,
        priceUsd: 0.001,
      },
    });

    const answered = await call("chat", chatBody({ schema: REASONING_SCHEMA }));

    expect(answered.status).toBe(422);
    expect(errorCodeOf(answered.body)).toBe("model_call_incomplete");
    expect(answered.body).toMatchObject({
      usage: { input_tokens: 900, output_tokens: 40, cost_usd: 0.001 },
    });
  });

  /** @scenario "A chat completion the model refused asks for another model" */
  it("says the model refused the text, beside what it was charged", async () => {
    const { call } = doorOver({
      answer: {
        outcome: "incomplete",
        reason: "model_refused",
        inputTokens: 900,
        outputTokens: 40,
        priceUsd: 0.001,
      },
    });

    const answered = await call("chat", chatBody({ schema: REASONING_SCHEMA }));

    expect(answered.status).toBe(422);
    expect(errorCodeOf(answered.body)).toBe("model_call_incomplete");
    expect(answered.body).toMatchObject({
      error: { message: expect.stringContaining("the model refused it, so try another model") },
      usage: { input_tokens: 900, output_tokens: 40, cost_usd: 0.001 },
    });
  });

  /** @scenario "A chat completion the model refused asks for another model" */
  it("asks for another model, never a retry, when the refusal had no charge", async () => {
    const { call } = doorOver({ answer: { outcome: "skipped", reason: "classifier_refused" } });

    const answered = await call("chat", chatBody({ schema: REASONING_SCHEMA }));

    expect(answered.status).toBe(422);
    expect(errorCodeOf(answered.body)).toBe("model_call_incomplete");
    expect(JSON.stringify(answered.body)).toContain("Nothing was charged; try another model");
    expect(JSON.stringify(answered.body)).not.toMatch(/retry/i);
    expect(answered.body).not.toHaveProperty("usage");
  });

  /** @scenario "The PII model is not answered on chat completions or Responses" */
  it.each([
    ["chat", chatBody({ model: "langwatch/pii-redaction-1" })],
    ["responses", responsesBody({ model: "langwatch/pii-redaction-1" })],
  ] as const)("refuses the PII model on %s as model_not_allowed", async (operation, body) => {
    const { call, complete } = doorOver();

    const answered = await call(operation, body);

    expect(answered.status).toBe(400);
    expect(errorCodeOf(answered.body)).toBe("model_not_allowed");
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("a message part that is not text", () => {
  /** @scenario "A message part that is not text is refused before anything is charged" */
  it.each([
    [
      "chat",
      {
        ...chatBody(),
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "https://example.com/a.png" } }],
          },
        ],
      },
    ],
    [
      "responses",
      {
        ...responsesBody(),
        input: [
          {
            role: "user",
            content: [{ type: "input_image", image_url: "https://example.com/a.png" }],
          },
        ],
      },
    ],
  ] as const)(
    "is refused on %s as invalid_request without asking the judge",
    async (operation, body) => {
      const { call, complete } = doorOver();

      const answered = await call(operation, body);

      expect(answered.status).toBe(400);
      expect(errorCodeOf(answered.body)).toBe("invalid_request");
      expect(complete).not.toHaveBeenCalled();
    },
  );
});

describe("the models door on Responses", () => {
  /** @scenario "A Responses call with a json_schema text format answers output_text in that schema" */
  it("answers one assistant message whose output_text is the completion's JSON", async () => {
    const { call, asked } = doorOver({ answer: WRITTEN });

    const answered = await call("responses", responsesBody());

    expect(answered.status).toBe(200);
    expect(answered.headers?.["x-langwatch-route"]).toBe("llm");
    const json = WRITTEN.outcome === "completed" ? WRITTEN.json : "";
    expect(answered.body).toMatchObject({
      object: "response",
      status: "completed",
      model: "langwatch/judge-preview",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: json }],
        },
      ],
      output_text: json,
      usage: { input_tokens: 940, output_tokens: 46, total_tokens: 986, cost_usd: 0.0012 },
    });
    expect(asked()).toMatchObject({
      job: "judge",
      instructions: "Judge the whole conversation.",
      transcript: "user: Can I return shoes after 40 days?\nassistant: Yes, for 60 days.",
      schema: { name: "verdict", schema: REASONING_SCHEMA },
    });
  });

  /** @scenario "A Responses call with a json_schema text format answers output_text in that schema" */
  it("reads an input given as one text", async () => {
    const { call, asked } = doorOver({ answer: WRITTEN });

    await call("responses", { ...responsesBody(), input: "Criteria: be polite.\n\nhello" });

    expect(asked().transcript).toBe("user: Criteria: be polite.\n\nhello");
  });

  /** @scenario "A Responses call without a json_schema text format is refused by name and charges nothing" */
  it.each([
    ["no text format", null],
    ["a text format", { format: { type: "text" } }],
  ])("refuses %s as json_schema_required", async (_name, text) => {
    const { call, complete } = doorOver();
    const body = responsesBody(text === null ? {} : { text });
    if (text === null) delete (body as { text?: unknown }).text;

    const answered = await call("responses", body);

    expect(answered.status).toBe(400);
    expect(errorCodeOf(answered.body)).toBe("json_schema_required");
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("paying for a chat completion", () => {
  /** @scenario "A chat completion is paid by the same payer a System One call has" */
  it.each([
    ["prepaid credits", { payer: "credits", balanceNanoUsd: 5_000_000_000, hasPurchased: true }],
    ["a monthly bill", { payer: "monthly_bill", balanceNanoUsd: 0, hasPurchased: false }],
  ] as const)("bills a call paid by %s as a model call", async (_name, read) => {
    const { call, asked } = doorOver({ payers: read as ModelCallPayerRead });

    const answered = await call("chat", chatBody());

    expect(answered.status).toBe(200);
    expect(asked().billedAs).toBe("model_call");
  });

  /** @scenario "A chat completion from an organization that cannot pay is refused before anything is charged" */
  it("refuses an organization that never bought credits before the judge is asked", async () => {
    const { call, complete } = doorOver({
      payers: { payer: "none", balanceNanoUsd: 0, hasPurchased: false },
    });

    const answered = await call("chat", chatBody());

    expect(answered.status).toBe(402);
    expect(errorCodeOf(answered.body)).toBe("credits_required");
    expect(complete).not.toHaveBeenCalled();
  });
});
