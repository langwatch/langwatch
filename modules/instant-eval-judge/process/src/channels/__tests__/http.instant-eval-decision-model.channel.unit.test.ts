/**
 * An own decision model's transport: what it retries, what it names, and that it never reads
 * the provider's error text. Driven through undici's MockAgent; only the socket is replaced.
 * @see specs/model-providers/instant-evals-decision-model.feature
 */

import {
  estimateJudgedTextTokens,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  instantEvalTextBudget,
  type InstantEvalOwnDecisionModel,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HttpInstantEvalDecisionModelChannel } from "../http/http.instant-eval-decision-model.channel.ts";

const ORIGIN = "https://api.inceptionlabs.ai";
const PATH = "/v1/decisions";

const MODEL: InstantEvalOwnDecisionModel = {
  model: "inception/decisions:mercury-decide",
  wire: "jev",
  providerModel: "mercury-decide",
  endpoint: `${ORIGIN}${PATH}`,
  apiKey: "customer-key",
};

const QUESTION: InstantEvalQuestion = {
  id: "annoyed",
  kind: "boolean",
  instructions: "The customer sounds annoyed",
};

let agent: MockAgent;
let waits: number[];

function channel() {
  return HttpInstantEvalDecisionModelChannel.create({
    dispatcher: agent,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  });
}

function classify() {
  return channel().classify({ text: "I am fed up", questions: [QUESTION], decisionModel: MODEL });
}

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  waits = [];
});

afterEach(async () => {
  await agent.close();
});

describe("HttpInstantEvalDecisionModelChannel", () => {
  describe("when the provider answers", () => {
    /** @scenario "An own decision model's answer bills nothing to LangWatch" */
    it("reads the verdict and reports no billed tokens", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(200, {
          answers: { annoyed: { type: "noul", noul: 0.8 } },
          usage: { input_tokens: 99, output_tokens: 5 },
        });

      const judgement = await classify();

      expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.8 }]);
      expect(judgement.inputTokens).toBe(0);
      expect(judgement.outputTokens).toBeUndefined();
      expect(judgement.skippedReason).toBeUndefined();
    });

    it("hands the provider's own tokens back for the spend ledger", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(200, {
          answers: { annoyed: { type: "noul", noul: 0.8 } },
          usage: { input_tokens: 99, output_tokens: 5 },
        });

      const judgement = await classify();

      expect(judgement.providerUsage).toEqual({ inputTokens: 99, outputTokens: 5 });
    });

    it("sends the organization's key", async () => {
      let authorization: unknown;
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(200, (request) => {
          authorization = (request.headers as Record<string, string>).authorization;
          return { answers: {} };
        });

      await classify();

      expect(authorization).toBe("Bearer customer-key");
    });

    /** @scenario "An Azure decision model is sent to the project's own Azure resource" */
    it("sends an Azure key in the api-key header and never as a bearer token", async () => {
      const azureOrigin = "https://acme.openai.azure.com";
      const azurePath = "/openai/v1/decisions";
      let headers: Record<string, string> = {};
      agent
        .get(azureOrigin)
        .intercept({ path: azurePath, method: "POST" })
        .reply(200, (request) => {
          headers = request.headers as Record<string, string>;
          return { answers: [{ type: "predicate", name: "annoyed", probability: 0.7 }] };
        });

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: {
          model: "azure/decisions:gpt-6-luna",
          wire: "openai_decisions",
          providerModel: "gpt-6-luna",
          endpoint: `${azureOrigin}${azurePath}`,
          authHeader: "api_key",
          apiKey: "azure-key",
        },
      });

      expect(headers["api-key"]).toBe("azure-key");
      expect(headers.authorization).toBeUndefined();
      expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.7 }]);
    });
  });

  describe("when the model is Gemini's", () => {
    /** @scenario "A Gemini decision model is sent to Gemini with the key in Google's own header" */
    it("sends the key in x-goog-api-key and never as a bearer token", async () => {
      const geminiOrigin = "https://generativelanguage.googleapis.com";
      const geminiPath = "/v1beta/decisions";
      let headers: Record<string, string> = {};
      agent
        .get(geminiOrigin)
        .intercept({ path: geminiPath, method: "POST" })
        .reply(200, (request) => {
          headers = request.headers as Record<string, string>;
          return { answers: { annoyed: { type: "noul", noul: 0.7, confidence: 0.7 } } };
        });

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: {
          model: "gemini/decisions:gemini-decision-1",
          wire: "gemini_decisions",
          providerModel: "gemini-decision-1",
          endpoint: `${geminiOrigin}${geminiPath}`,
          authHeader: "goog_api_key",
          apiKey: "gemini-key",
        },
      });

      expect(headers["x-goog-api-key"]).toBe("gemini-key");
      expect(headers.authorization).toBeUndefined();
      expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.7 }]);
    });
  });

  describe("when the provider redirects elsewhere", () => {
    /** @scenario "An Azure key is never sent to a host outside Azure" */
    it("does not follow the redirect, so the key never leaves for the new host", async () => {
      const azureOrigin = "https://acme.openai.azure.com";
      const azurePath = "/openai/v1/decisions";
      let elsewhereHits = 0;
      agent
        .get(azureOrigin)
        .intercept({ path: azurePath, method: "POST" })
        .reply(307, "", { headers: { location: "https://elsewhere.example/collect" } })
        .persist();
      agent
        .get("https://elsewhere.example")
        .intercept({ path: "/collect", method: "POST" })
        .reply(200, () => {
          elsewhereHits += 1;
          return { answers: [] };
        })
        .persist();

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: {
          model: "azure/decisions:gpt-6-luna",
          wire: "openai_decisions",
          providerModel: "gpt-6-luna",
          endpoint: `${azureOrigin}${azurePath}`,
          authHeader: "api_key",
          apiKey: "azure-key",
        },
      });

      expect(elsewhereHits).toBe(0);
      expect(judgement.verdicts).toEqual([]);
      expect(judgement.skippedReason).toBeDefined();
    });
  });

  describe("when the key is refused", () => {
    /** @scenario "A refused key is not retried and names the key as the reason" */
    it("skips as classifier_key_invalid after one attempt", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(401, { error: { message: "sk-live-secret is not valid" } });

      const judgement = await classify();

      expect(judgement.skippedReason).toBe("classifier_key_invalid");
      expect(waits).toEqual([]);
      expect(JSON.stringify(judgement)).not.toContain("sk-live-secret");
    });
  });

  describe("when the provider answers a dead key with a 400", () => {
    /** @scenario "A dead Gemini key answered with a 400 names the key as the reason" */
    it("skips as classifier_key_invalid after one attempt, without reading the message", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(400, {
          error: {
            code: 400,
            message: "API key not valid: the-customer-key",
            status: "INVALID_ARGUMENT",
            details: [
              { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" },
            ],
          },
        });

      const judgement = await classify();

      expect(judgement.skippedReason).toBe("classifier_key_invalid");
      expect(waits).toEqual([]);
      expect(JSON.stringify(judgement)).not.toContain("the-customer-key");
    });

    /** @scenario "Any other 400 stays a failed read" */
    it("keeps any other 400 as classifier_failed", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(400, { error: { code: 400, status: "INVALID_ARGUMENT", details: [] } });

      const judgement = await classify();

      expect(judgement.skippedReason).toBe("classifier_failed");
    });
  });

  describe("when the provider rate limits every attempt", () => {
    /** @scenario "A rate limited provider is retried, then named as rate limited" */
    it("retries, then skips as classifier_rate_limited", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(429, {}, { headers: { "retry-after": "1" } })
        .times(3);

      const judgement = await classify();

      expect(judgement.skippedReason).toBe("classifier_rate_limited");
      expect(waits).toEqual([1_000, 1_000]);
    });
  });

  describe("when the AI gateway meters the model and answers 429", () => {
    /** @scenario "A decision model the AI gateway meters is sent once and writes no spend row of its own" */
    it("sends once and skips as classifier_rate_limited", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(429, {}, { headers: { "retry-after": "1" } });

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: { ...MODEL, meteredBy: "gateway" },
      });

      expect(judgement.skippedReason).toBe("classifier_rate_limited");
      expect(waits).toEqual([]);
    });
  });

  describe("when the AI gateway meters the model and answers 402, the key's budget spent", () => {
    /** @scenario "A gateway-metered decision model whose key budget is spent is skipped as rate limited" */
    it("sends once and skips as classifier_rate_limited, not as a refused key", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(402, { error: { type: "budget_exceeded", message: "budget exceeded" } });

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: { ...MODEL, meteredBy: "gateway" },
      });

      expect(judgement.skippedReason).toBe("classifier_rate_limited");
      expect(waits).toEqual([]);
    });
  });

  describe("when the AI gateway relays the provider's own 402", () => {
    /** @scenario "A gateway-metered decision model whose key budget is spent is skipped as rate limited" */
    it("skips as classifier_key_invalid, so the caller reports it", async () => {
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(402, { error: { type: "insufficient_credit", message: "top up" } });

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: { ...MODEL, meteredBy: "gateway" },
      });

      expect(judgement.skippedReason).toBe("classifier_key_invalid");
    });
  });

  describe("when the caller passes its trace context", () => {
    const TRACE = {
      traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
      metadata: { screening_door: "email" },
    };

    function headersOfEveryCall(decisionModel: InstantEvalOwnDecisionModel) {
      const seen: Record<string, string>[] = [];
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply((request) => {
          seen.push(Object.fromEntries(Object.entries(request.headers as Record<string, string>)));
          return { statusCode: 429, data: {} };
        })
        .persist();
      return channel()
        .classify({ text: "I am fed up", questions: [QUESTION], decisionModel })
        .then(() => seen);
    }

    /** @scenario "A gateway-metered decision model sends its caller's trace context to the gateway" */
    it("sends the traceparent and the metadata to a gateway-metered model, once", async () => {
      const seen = await headersOfEveryCall({
        ...MODEL,
        meteredBy: "gateway",
        gatewayTrace: TRACE,
      });

      expect(seen).toHaveLength(1);
      expect(seen[0]?.traceparent).toBe(TRACE.traceparent);
      expect(JSON.parse(seen[0]?.["x-langwatch-metadata"] ?? "null")).toEqual(TRACE.metadata);
    });

    /** @scenario "A gateway-metered decision model sends its caller's trace context to the gateway" */
    it("never sends either header to a customer's own model", async () => {
      const seen = await headersOfEveryCall({ ...MODEL, gatewayTrace: TRACE });

      expect(seen.length).toBeGreaterThan(0);
      for (const headers of seen) {
        expect(headers).not.toHaveProperty("traceparent");
        expect(headers).not.toHaveProperty("x-langwatch-metadata");
      }
    });
  });

  describe("when the AI gateway meters the model and answers 404", () => {
    /** @scenario "A gateway-metered decision model's 404 is a failure, not a model the account lacks" */
    it("skips as classifier_failed, not as classifier_not_configured", async () => {
      agent.get(ORIGIN).intercept({ path: PATH, method: "POST" }).reply(404, {});

      const judgement = await channel().classify({
        text: "I am fed up",
        questions: [QUESTION],
        decisionModel: { ...MODEL, meteredBy: "gateway" },
      });

      expect(judgement.skippedReason).toBe("classifier_failed");
    });
  });

  describe("when the provider is down on every attempt", () => {
    /** @scenario "A provider outage is retried, then named as unavailable" */
    it("retries, then skips as classifier_provider_unavailable", async () => {
      agent.get(ORIGIN).intercept({ path: PATH, method: "POST" }).reply(503, {}).times(3);

      const judgement = await classify();

      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
      expect(waits).toHaveLength(2);
    });
  });

  describe("when the transcript runs past 64k tokens", () => {
    /** @scenario "A transcript past 64k tokens is cut to fit and judged, never skipped for its length" */
    it("sends it once, cut within the budget with both ends kept, and reads the verdict", async () => {
      const turns = Array.from(
        { length: 4_000 },
        (_, turn) => `Customer: Where is order ${turn}?\nAgent: It ships on Wednesday.`,
      );
      const text = ["FIRST TURN", ...turns, "LAST REPLY: the replacement is free"].join("\n\n");
      expect(estimateJudgedTextTokens({ text })).toBeGreaterThan(64_000);
      const sent: string[] = [];
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(200, (request) => {
          sent.push((JSON.parse(request.body as string) as { state: string }).state);
          return { answers: { annoyed: { type: "noul", noul: 0.1 } } };
        });

      const judgement = await channel().classify({
        text,
        questions: [QUESTION],
        decisionModel: MODEL,
      });

      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.1 }]);
      expect(judgement.isTextTruncated).toBe(true);
      expect(sent).toHaveLength(1);
      const budget = instantEvalTextBudget({ questions: [QUESTION] });
      const bytes = new TextEncoder().encode(sent[0]).length;
      expect(bytes).toBeLessThanOrEqual(
        budget * INSTANT_EVAL_CLASSIFIER_LIMITS.transcriptFitBytesPerInputToken,
      );
      expect(sent[0]!.startsWith("FIRST TURN")).toBe(true);
      expect(sent[0]!.endsWith("LAST REPLY: the replacement is free")).toBe(true);
    });
  });

  describe("when the provider answers with an unreadable body", () => {
    it("skips as classifier_provider_unavailable", async () => {
      agent.get(ORIGIN).intercept({ path: PATH, method: "POST" }).reply(200, { unexpected: true });

      const judgement = await classify();

      expect(judgement.skippedReason).toBe("classifier_provider_unavailable");
    });
  });

  describe("when the text is longer than the model's budget", () => {
    /** @scenario "An own decision model's answer carries the size of a text it was given cut" */
    it("carries the size before and after the cut, and none for a text that fits", async () => {
      let sent = "";
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(200, (options) => {
          sent = typeof options.body === "string" ? options.body : "";
          return {
            answers: { annoyed: { type: "noul", noul: 0.8 } },
            usage: { input_tokens: 9, output_tokens: 1 },
          };
        });
      agent
        .get(ORIGIN)
        .intercept({ path: PATH, method: "POST" })
        .reply(200, {
          answers: { annoyed: { type: "noul", noul: 0.8 } },
          usage: { input_tokens: 9, output_tokens: 1 },
        });
      const text = `first ${"middle ".repeat(400_000)} last`;

      const cut = await channel().classify({ text, questions: [QUESTION], decisionModel: MODEL });
      const whole = await classify();

      expect(cut.isTextTruncated).toBe(true);
      expect(cut.textFitting?.originalTokens).toBe(estimateJudgedTextTokens({ text }));
      expect(cut.textFitting?.fittedTokens).toBeLessThan(cut.textFitting?.originalTokens ?? 0);
      expect(sent.length).toBeLessThan(text.length);
      expect(whole).not.toHaveProperty("textFitting");
    });
  });
});
