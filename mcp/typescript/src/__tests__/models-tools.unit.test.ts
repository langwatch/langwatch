import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { initConfig, runWithConfig } from "../config.ts";
import { handleGetCredits } from "../tools/get-credits.ts";
import { handleListLangWatchModels } from "../tools/list-langwatch-models.ts";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const MODELS = [
  {
    id: "langwatch/instant-preview",
    object: "model",
    owned_by: "langwatch",
    pricing: { is_average: false, input_per_1m_tokens_usd: 0.0546, output_per_1m_tokens_usd: 0 },
  },
  {
    id: "langwatch/pii-redaction-1",
    object: "model",
    owned_by: "langwatch",
    pricing: { is_average: false, per_1m_characters_usd: 0.5 },
  },
];

const CREDITS = {
  available: true,
  balanceUsd: 18.4,
  runningLow: false,
  payer: "credits",
  spentFromCreditsThisMonthUsd: 6.6,
  autoTopUp: {
    status: "on",
    amountUsd: 25,
    thresholdUsd: 5,
    monthlyLimitUsd: 100,
    chargedThisMonthUsd: 25,
    limitReached: false,
  },
};

const headersOf = (call: unknown[]): Headers =>
  new Headers((call[1] as RequestInit | undefined)?.headers);

describe("LangWatch models MCP tools", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubEnv("LANGWATCH_GATEWAY_URL", "");
    initConfig({ apiKey: "sk-lw-test", endpoint: "https://app.langwatch.ai" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("when an agent lists LangWatch models", () => {
    /** @scenario "platform_list_models lists each LangWatch model with what it does and its price" */
    it("names each model with what it does, its routes and its price", async () => {
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: MODELS }));

      const result = await handleListLangWatchModels();

      expect(result).toContain("## langwatch/instant-preview");
      expect(result).toContain("Answers yes or no, choice and score questions");
      expect(result).toContain("/v1/decisions");
      expect(result).toContain("$0.0546 per 1M input tokens, output free");
      expect(result).toContain("## langwatch/pii-redaction-1");
      expect(result).toContain(
        "Finds and redacts personal data. Routes: /v1/pii/detect, /v1/pii/redact",
      );
      expect(result).toContain("$0.5 per 1M characters");
    });

    /** @scenario "platform_list_models calls the gateway that matches the endpoint" */
    it("calls the Cloud gateway for the Cloud endpoint, with the key as a bearer token", async () => {
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: MODELS }));

      await handleListLangWatchModels();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(String(mockFetch.mock.calls[0]![0])).toBe("https://gateway.langwatch.ai/v1/models");
      expect(headersOf(mockFetch.mock.calls[0]!).get("authorization")).toBe("Bearer sk-lw-test");
    });

    it("calls LANGWATCH_GATEWAY_URL when it is set", async () => {
      vi.stubEnv("LANGWATCH_GATEWAY_URL", "https://gateway.example.com/");
      initConfig({ apiKey: "sk-lw-test", endpoint: "https://langwatch.example.com" });
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: MODELS }));

      await handleListLangWatchModels();

      expect(String(mockFetch.mock.calls[0]![0])).toBe("https://gateway.example.com/v1/models");
    });

    it("calls the local gateway for a localhost endpoint", async () => {
      initConfig({ apiKey: "sk-lw-test", endpoint: "http://localhost:5560" });
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: MODELS }));

      await handleListLangWatchModels();

      expect(String(mockFetch.mock.calls[0]![0])).toBe("http://localhost:5563/v1/models");
    });

    it("refuses an endpoint with no scheme, by code, before any request", async () => {
      initConfig({ apiKey: "sk-lw-test", endpoint: "app.example.com" });

      await expect(handleListLangWatchModels()).rejects.toMatchObject({
        code: "gateway_url_required",
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("lists only LangWatch models", async () => {
      mockFetch.mockResolvedValueOnce(
        json({ object: "list", data: [...MODELS, { id: "openai/gpt-5", object: "model" }] }),
      );

      const result = await handleListLangWatchModels();

      expect(result).toContain("# LangWatch models (2)");
      expect(result).not.toContain("openai/gpt-5");
    });

    /** @scenario "platform_list_models refuses to guess the gateway of a self-hosted install" */
    it("refuses a self-hosted endpoint with no gateway URL before any request", async () => {
      initConfig({ apiKey: "sk-lw-test", endpoint: "https://langwatch.example.com" });

      await expect(handleListLangWatchModels()).rejects.toMatchObject({
        code: "gateway_url_required",
        message: expect.stringContaining("LANGWATCH_GATEWAY_URL"),
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    /** @scenario "platform_list_models shows every price tier with where it applies and when it starts" */
    it("shows each tier's input price, token boundary and charge date", async () => {
      mockFetch.mockResolvedValueOnce(
        json({
          object: "list",
          data: [
            {
              id: "langwatch/evals-preview",
              object: "model",
              pricing: {
                is_average: false,
                input_per_1m_tokens_usd: 0.1,
                output_per_1m_tokens_usd: 0,
                tiers: [
                  { input_per_1m_tokens_usd: 0.1, below_input_tokens: 8000 },
                  { input_per_1m_tokens_usd: 0.3, charged_from: "2027-01-01" },
                ],
              },
            },
          ],
        }),
      );

      const result = await handleListLangWatchModels();

      expect(result).toContain("$0.1 per 1M input tokens below 8,000 input tokens");
      expect(result).toContain(
        "$0.3 per 1M input tokens from 8,000 input tokens, charged from 2027-01-01",
      );
      expect(result).toContain("output free");
      expect(result).not.toContain("lowest tier");
    });

    /** @scenario "platform_list_models refuses a gateway answer with no model list" */
    it("refuses a 200 answer without a data array, naming the gateway", async () => {
      mockFetch.mockResolvedValueOnce(json({ object: "list" }));

      await expect(handleListLangWatchModels()).rejects.toMatchObject({
        code: "gateway_unexpected_response",
        message: expect.stringMatching(
          /https:\/\/gateway\.langwatch\.ai[\s\S]*Code: gateway_unexpected_response/,
        ),
      });
    });

    /** @scenario "platform_list_models reports a gateway refusal by its code" */
    it("throws the gateway's status and code on a refusal", async () => {
      mockFetch.mockResolvedValueOnce(
        json(
          {
            error: {
              type: "project_required",
              code: "project_required",
              message: "Use a key bound to exactly one project.",
            },
          },
          400,
        ),
      );

      await expect(handleListLangWatchModels()).rejects.toMatchObject({
        status: 400,
        code: "project_required",
      });
    });
  });

  describe("when a hosted API key session lists LangWatch models", () => {
    /** @scenario "platform_list_models asks the platform in a hosted session's project" */
    it("asks the platform's models route with the key and the session's project", async () => {
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: MODELS }));
      const hosted = {
        apiKey: "sk-lw-several",
        endpoint: "https://app.langwatch.ai",
        projectId: "project_support",
        hosted: true,
      };

      const result = await runWithConfig(hosted, () => handleListLangWatchModels());

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(String(mockFetch.mock.calls[0]![0])).toBe(
        "https://app.langwatch.ai/api/gateway/v1/langwatch-models",
      );
      expect(headersOf(mockFetch.mock.calls[0]!).get("x-auth-token")).toBe("sk-lw-several");
      expect(headersOf(mockFetch.mock.calls[0]!).get("x-project-id")).toBe("project_support");
      expect(result).toContain("## langwatch/instant-preview");
      expect(result).toContain("with an API key bound to one project that holds models:call");
      expect(result).not.toContain("same API key");
    });
  });

  describe("when a signed-in person's agent lists LangWatch models", () => {
    beforeEach(() => {
      initConfig({ apiKey: "lw_at_person", endpoint: "https://app.langwatch.ai" });
    });

    /** @scenario "platform_list_models lists the models to a signed-in person through the platform" */
    it("asks the platform's models route with the token, never the gateway", async () => {
      mockFetch.mockResolvedValueOnce(json({ object: "list", data: MODELS }));

      const result = await handleListLangWatchModels();

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(String(mockFetch.mock.calls[0]![0])).toBe(
        "https://app.langwatch.ai/api/gateway/v1/langwatch-models",
      );
      expect(headersOf(mockFetch.mock.calls[0]!).get("x-auth-token")).toBe("lw_at_person");
      expect(result).toContain("## langwatch/instant-preview");
      expect(result).toContain("$0.5 per 1M characters");
      expect(result).toContain("Calling a model needs a LangWatch API key with models:call");
      expect(result).not.toContain("same API key");
    });

    it("needs no gateway URL on a self-hosted endpoint", async () => {
      initConfig({ apiKey: "lw_at_person", endpoint: "https://langwatch.example.com" });
      mockFetch.mockResolvedValueOnce(json({ data: MODELS }));

      await handleListLangWatchModels();

      expect(String(mockFetch.mock.calls[0]![0])).toBe(
        "https://langwatch.example.com/api/gateway/v1/langwatch-models",
      );
    });

    /** @scenario "platform_list_models explains a caller without models:call" */
    it("says models:call is needed when the platform refuses the person", async () => {
      mockFetch.mockResolvedValueOnce(
        json(
          {
            type: "permission_denied",
            code: "permission_denied",
            message: "You do not have permission to access this project",
            meta: { permission: "models:call", scopeType: "project" },
          },
          403,
        ),
      );

      const result = await handleListLangWatchModels();

      expect(result).toContain("needs the models:call permission there");
      expect(result).toContain("A signed-in person needs a project role that grants it");
    });

    it("refuses a platform answer without a model list, by code", async () => {
      mockFetch.mockResolvedValueOnce(json({ models: [] }));

      await expect(handleListLangWatchModels()).rejects.toMatchObject({
        code: "unexpected_response",
      });
    });

    it("still throws a refusal that is not about the permission", async () => {
      mockFetch.mockResolvedValueOnce(
        json({ type: "invalid_credentials", code: "invalid_credentials", message: "no" }, 401),
      );

      await expect(handleListLangWatchModels()).rejects.toMatchObject({
        status: 401,
        code: "invalid_credentials",
      });
    });
  });

  describe("when the gateway refuses an API key without models:call", () => {
    it("says models:call is needed instead of throwing", async () => {
      mockFetch.mockResolvedValueOnce(
        json(
          { error: { type: "permission_denied", code: "permission_denied", message: "x" } },
          403,
        ),
      );

      const result = await handleListLangWatchModels();

      expect(result).toContain("an API key needs it among its own permissions");
    });
  });

  describe("when an agent reads the credits", () => {
    /** @scenario "platform_get_credits shows the balance, auto top-up and monthly limit" */
    it("shows the balance, payer, auto top-up and the monthly limit", async () => {
      mockFetch.mockResolvedValueOnce(json(CREDITS));

      const result = await handleGetCredits();

      expect(String(mockFetch.mock.calls[0]![0])).toBe("https://app.langwatch.ai/api/v1/credits");
      expect(result).toContain("**Balance**: $18.4");
      expect(result).toContain("**Paid by**: credits, $6.6 spent from credits this month");
      expect(result).toContain("**Auto top-up**: on, adds $25 when the balance falls below $5");
      expect(result).toContain("**Monthly limit**: $100, $25 charged this month");
    });

    /** @scenario "platform_get_credits explains a key without organization:view" */
    it("explains a 403 naming organization:view", async () => {
      mockFetch.mockResolvedValueOnce(
        json(
          {
            type: "permission_denied",
            code: "permission_denied",
            message: "You do not have permission to access this organization",
            meta: { permission: "organization:view", scopeType: "organization" },
          },
          403,
        ),
      );

      const result = await handleGetCredits();

      expect(result).toContain("needs the organization:view permission at the organization");
    });
  });
});
