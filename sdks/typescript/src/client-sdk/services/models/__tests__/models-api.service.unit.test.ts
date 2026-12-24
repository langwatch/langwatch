import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModelsApiError, ModelsApiService } from "../models-api.service";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const CLOUD = "https://app.langwatch.ai";

const sentCall = (index = 0) => {
  const [url, init] = mockFetch.mock.calls[index] as [string, RequestInit];
  const headers = new Headers(init.headers);
  return {
    url,
    method: init.method ?? "GET",
    authorization: headers.get("authorization"),
    body: init.body === undefined ? undefined : JSON.parse(init.body as string),
  };
};

describe("ModelsApiService", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubEnv("LANGWATCH_GATEWAY_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const service = (endpoint = CLOUD) => new ModelsApiService({ endpoint, apiKey: "sk-lw-test" });

  describe("list()", () => {
    /** @scenario "Listing the models returns each LangWatch model with its price" */
    it("GETs /v1/models on the gateway with the key and returns the priced models", async () => {
      const data = [
        {
          id: "langwatch/evals-preview",
          object: "model",
          created: 0,
          owned_by: "langwatch",
          pricing: {
            is_average: false,
            input_per_1m_tokens_usd: 0.37,
            output_per_1m_tokens_usd: 0,
          },
        },
        {
          id: "langwatch/pii-redaction-1",
          object: "model",
          created: 0,
          owned_by: "langwatch",
          pricing: { is_average: false, per_1m_characters_usd: 0.5 },
        },
      ];
      mockFetch.mockResolvedValueOnce(jsonResponse({ object: "list", data }));

      const models = await service().list();

      const call = sentCall();
      expect(call.url).toBe("https://gateway.langwatch.ai/v1/models");
      expect(call.method).toBe("GET");
      expect(call.authorization).toBe("Bearer sk-lw-test");
      expect(models).toEqual(data);
    });
  });

  describe("decide()", () => {
    /** @scenario "Deciding sends the model, the state and the questions to Decisions" */
    it("POSTs the model, the state as input and the questions, and returns the answers", async () => {
      const answer = {
        object: "decision",
        model: "langwatch/instant-preview",
        answers: [{ type: "predicate", name: "is_urgent", probability: 0.91 }],
      };
      mockFetch.mockResolvedValueOnce(jsonResponse(answer));
      const questions = [
        { type: "predicate" as const, name: "is_urgent", instructions: "The customer waits." },
      ];

      const result = await service().decide({
        model: "langwatch/instant-preview",
        state: "Where is my order?",
        questions,
      });

      const call = sentCall();
      expect(call.url).toBe("https://gateway.langwatch.ai/v1/decisions");
      expect(call.method).toBe("POST");
      expect(call.authorization).toBe("Bearer sk-lw-test");
      expect(call.body).toEqual({
        model: "langwatch/instant-preview",
        input: "Where is my order?",
        questions,
      });
      expect(result).toEqual(answer);
    });

    /** @scenario "A gateway refusal reaches the caller with its code and message" */
    it("throws a ModelsApiError carrying the status, the code and the message", async () => {
      mockFetch.mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              type: "credits_exhausted",
              code: "credits_exhausted",
              message: "Your LangWatch organisation is out of model credits.",
            },
          },
          402,
        ),
      );

      const error = await service()
        .decide({ model: "langwatch/evals-preview", state: "x", questions: [] })
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ModelsApiError);
      expect((error as ModelsApiError).status).toBe(402);
      expect((error as ModelsApiError).code).toBe("credits_exhausted");
      expect((error as ModelsApiError).message).toContain(
        "Your LangWatch organisation is out of model credits.",
      );
    });

    /** @scenario "A charged call is sent once and never retried" */
    it("sends a failed charged call exactly once", async () => {
      mockFetch.mockResolvedValue(jsonResponse({ error: { type: "internal_error" } }, 500));

      await expect(
        service().decide({ model: "langwatch/evals-preview", state: "x", questions: [] }),
      ).rejects.toBeInstanceOf(ModelsApiError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("when detecting or redacting personal data", () => {
    /** @scenario "Detecting personal data sends the text to the PII detect route" */
    it("POSTs the text to /v1/pii/detect and returns the entities", async () => {
      const answer = { entities: [{ type: "EMAIL_ADDRESS", start: 9, end: 26 }] };
      mockFetch.mockResolvedValueOnce(jsonResponse(answer));

      const result = await service().pii.detect({ text: "Write to ada@example.com" });

      const call = sentCall();
      expect(call.url).toBe("https://gateway.langwatch.ai/v1/pii/detect");
      expect(call.method).toBe("POST");
      expect(call.authorization).toBe("Bearer sk-lw-test");
      expect(call.body).toEqual({ text: "Write to ada@example.com" });
      expect(result).toEqual(answer);
    });

    /** @scenario "Redacting personal data sends the text to the PII redact route" */
    it("POSTs the text to /v1/pii/redact and returns the redacted text", async () => {
      const answer = { text: "Write to <EMAIL_ADDRESS>" };
      mockFetch.mockResolvedValueOnce(jsonResponse(answer));

      const result = await service().pii.redact({ text: "Write to ada@example.com" });

      const call = sentCall();
      expect(call.url).toBe("https://gateway.langwatch.ai/v1/pii/redact");
      expect(call.method).toBe("POST");
      expect(call.authorization).toBe("Bearer sk-lw-test");
      expect(call.body).toEqual({ text: "Write to ada@example.com" });
      expect(result).toEqual(answer);
    });
  });

  describe("when resolving the gateway address", () => {
    /** @scenario "LANGWATCH_GATEWAY_URL names the gateway" */
    it("uses LANGWATCH_GATEWAY_URL without its trailing slash", async () => {
      vi.stubEnv("LANGWATCH_GATEWAY_URL", "https://gateway.example.com/");
      mockFetch.mockResolvedValueOnce(jsonResponse({ object: "list", data: [] }));

      await service("https://langwatch.internal.example.com").list();

      expect(sentCall().url).toBe("https://gateway.example.com/v1/models");
      expect(sentCall().method).toBe("GET");
    });

    /** @scenario "The Cloud endpoint uses the Cloud gateway and a local endpoint the local gateway" */
    it.each([
      [CLOUD, "https://gateway.langwatch.ai/v1/models"],
      ["http://localhost:5560", "http://localhost:5563/v1/models"],
    ])("from endpoint %s calls %s", async (endpoint, expected) => {
      mockFetch.mockResolvedValueOnce(jsonResponse({ object: "list", data: [] }));

      await service(endpoint).list();

      expect(sentCall().url).toBe(expected);
      expect(sentCall().method).toBe("GET");
    });

    /** @scenario "A self-hosted endpoint with no gateway address is refused before any call" */
    it("refuses a self-hosted endpoint with no gateway address and sends nothing", async () => {
      const error = await service("https://langwatch.internal.example.com")
        .list()
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ModelsApiError);
      expect((error as ModelsApiError).code).toBe("gateway_url_required");
      expect((error as ModelsApiError).message).toContain("LANGWATCH_GATEWAY_URL");
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });
});
