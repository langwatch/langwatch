/**
 * @see modules/instant-eval-judge/specs/instant-eval-judge-eu-residency.feature
 */
import { describe, expect, it } from "vitest";

import {
  INSTANT_EVAL_OPENAI_EU_ORIGIN,
  instantEvalDirectRouteOf,
  instantEvalOpenAiOriginOf,
} from "../instant-eval-eu-endpoint.rules.ts";

describe("instantEvalOpenAiOriginOf", () => {
  /** @scenario "The OpenAI legs call OpenAI's EU host by default" */
  it("is OpenAI's EU host when nothing is set", () => {
    expect(instantEvalOpenAiOriginOf(undefined)).toEqual({ origin: "https://eu.api.openai.com" });
  });

  /** @scenario "An operator may name the OpenAI origin the direct legs use" */
  it("keeps an https origin, without a trailing slash", () => {
    expect(instantEvalOpenAiOriginOf("https://openai.example.eu/")).toEqual({
      origin: "https://openai.example.eu",
    });
  });

  /** @scenario "An operator may name the OpenAI origin the direct legs use" */
  it.each([
    ["https://openai.example.eu/#region", "https://openai.example.eu"],
    ["https://openai.example.eu?x=1", "https://openai.example.eu"],
    ["https://proxy.example.eu/openai/", "https://proxy.example.eu/openai"],
  ])("drops the query and fragment of %s so API paths append", (configured, origin) => {
    expect(instantEvalOpenAiOriginOf(configured)).toEqual({ origin });
    expect(instantEvalDirectRouteOf({ wire: "openai_responses", openAiOrigin: origin })).toEqual({
      outcome: "send",
      url: `${origin}/v1/responses`,
    });
  });

  /** @scenario "An unusable OpenAI origin falls back to the EU host" */
  it.each(["http://openai.example.eu", "not a url"])(
    "falls back to the EU host and names why for %s",
    (configured) => {
      expect(instantEvalOpenAiOriginOf(configured)).toEqual({
        origin: INSTANT_EVAL_OPENAI_EU_ORIGIN,
        refused: "not_an_https_url",
      });
    },
  );
});

describe("instantEvalDirectRouteOf", () => {
  /** @scenario "The Anthropic and Gemini legs never call their vendors directly" */
  it("names only the OpenAI Responses endpoint off the gateway", () => {
    const openAiOrigin = INSTANT_EVAL_OPENAI_EU_ORIGIN;

    expect(instantEvalDirectRouteOf({ wire: "openai_responses", openAiOrigin })).toEqual({
      outcome: "send",
      url: "https://eu.api.openai.com/v1/responses",
    });
    expect(instantEvalDirectRouteOf({ wire: "anthropic_messages", openAiOrigin })).toEqual({
      outcome: "no_eu_endpoint",
    });
    expect(instantEvalDirectRouteOf({ wire: "gemini_generate_content", openAiOrigin })).toEqual({
      outcome: "no_eu_endpoint",
    });
  });
});
