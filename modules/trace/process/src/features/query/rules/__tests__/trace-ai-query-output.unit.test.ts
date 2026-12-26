import { isInstantEvalField } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  sanitizeLlmOutput,
  summarizeProviderError,
  validateQuery,
} from "../trace-ai-query-output.rules.ts";
import { buildFieldsBlock } from "../trace-query-field-catalogue.rules.ts";

describe("sanitizeLlmOutput", () => {
  it("strips fences, labels and surrounding quotes", () => {
    expect(sanitizeLlmOutput('```lwql\nquery: "status:error"\n```')).toBe("status:error");
  });
});

describe("validateQuery", () => {
  it("refuses an empty query and accepts a parsing one", () => {
    expect(validateQuery("")).toEqual({ ok: false, error: "Empty query." });
    expect(validateQuery("status:error")).toEqual({ ok: true });
  });
});

describe("summarizeProviderError", () => {
  it("keeps status, vendor and model, and none of the provider's sentence", () => {
    const details = summarizeProviderError(
      new Error(
        "litellm.AuthenticationError: OpenAIException - Incorrect API key provided: sk-proj-x\n    at call (sdk.js:1:1)",
      ),
      { model: "openai/gpt-5" },
    );
    expect(details).toEqual({ provider: "openai", model: "openai/gpt-5" });
  });

  it("prefers the structured status code", () => {
    const failure = Object.assign(new Error("boom"), { statusCode: 429 });
    expect(summarizeProviderError(failure)).toEqual({ httpStatus: 429 });
  });
});

describe("summarizeProviderError key refusal", () => {
  it.each([401, 403])("marks a %i as a refused key", (statusCode) => {
    const failure = Object.assign(new Error("denied"), { statusCode });
    expect(summarizeProviderError(failure)).toEqual({ httpStatus: statusCode, keyRefused: true });
  });

  it("marks Google's real wrong-key answer as a refused key, and keeps the body out", () => {
    const responseBody = JSON.stringify({
      error: {
        code: 400,
        message: "API key not valid. Please pass a valid API key.",
        status: "INVALID_ARGUMENT",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "API_KEY_INVALID",
            domain: "googleapis.com",
          },
        ],
      },
    });
    const refused = Object.assign(new Error("API key not valid. Please pass a valid API key."), {
      statusCode: 400,
      responseBody,
    });
    const details = summarizeProviderError(refused);
    expect(details).toEqual({ httpStatus: 400, keyRefused: true });
    expect(JSON.stringify(details)).not.toContain("googleapis");
  });

  it("does not mark a bare 400, a Google 400 about something else, or a 500", () => {
    const bad = Object.assign(new Error("bad request"), { statusCode: 400 });
    expect(summarizeProviderError(bad)).toEqual({ httpStatus: 400 });
    const other = Object.assign(new Error("bad"), {
      statusCode: 400,
      responseBody: JSON.stringify({
        error: { status: "INVALID_ARGUMENT", details: [{ reason: "SERVICE_DISABLED" }] },
      }),
    });
    expect(summarizeProviderError(other)).toEqual({ httpStatus: 400 });
    const down = Object.assign(new Error("boom"), { statusCode: 500 });
    expect(summarizeProviderError(down)).toEqual({ httpStatus: 500 });
  });
});

describe("buildFieldsBlock", () => {
  it("puts live facet values first and leaves out instant-eval fields", () => {
    const block = buildFieldsBlock({ dynamicValues: new Map([["status", ["live-status"]]]) });
    const lines = block.split("\n");
    expect(lines.find((line) => line.startsWith("- status "))).toContain("e.g. live-status");
    const names = lines.map((line) => line.slice(2).split(" ")[0] ?? "");
    expect(names.some((name) => isInstantEvalField(name))).toBe(false);
  });
});
