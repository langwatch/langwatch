/** @see modules/monitor/specs/monitor-missing-key-notice.feature */
import { describe, expect, it } from "vitest";

import { missingKeyWordsOf, serviceNeededWhenOff } from "../missing-key-words.ts";

const check = (overrides: Partial<Parameters<typeof serviceNeededWhenOff>[0]> = {}) => ({
  checkType: "openai/moderation",
  enabled: false,
  executionMode: "ON_MESSAGE",
  ...overrides,
});

describe("serviceNeededWhenOff", () => {
  it.each([
    ["azure/content_safety", "azure_safety"],
    ["azure/prompt_injection", "azure_safety"],
    ["azure/jailbreak", "azure_safety"],
    ["openai/moderation", "openai_moderation"],
    ["langevals/llm_boolean", undefined],
  ])("reads %s as needing %s", (checkType, service) => {
    expect(serviceNeededWhenOff(check({ checkType }))).toBe(service);
  });

  it("reads the saved evaluator before the type the check was created with", () => {
    const evaluator = { type: "evaluator", config: { evaluatorType: "langevals/llm_boolean" } };
    expect(serviceNeededWhenOff(check({ evaluator }))).toBeUndefined();
    expect(
      serviceNeededWhenOff(check({ evaluator: { type: "workflow", config: null } })),
    ).toBeUndefined();
  });
});

describe("missingKeyWordsOf", () => {
  /** @scenario "A check on OpenAI Moderation that is off says what it needs where it runs" */
  it("says OpenAI Moderation was never set up on Cloud, and names the server's key elsewhere", () => {
    const service = serviceNeededWhenOff(check());
    if (!service) throw new Error("OpenAI Moderation names no service");
    const words = { service, executionMode: "ON_MESSAGE" };

    expect(missingKeyWordsOf({ ...words, isSaaS: true })).toEqual({
      why: "This check never checked anything: OpenAI Moderation was never set up on LangWatch Cloud.",
      fix: "To keep checking for this, edit it to judge with a model instead.",
    });
    expect(missingKeyWordsOf({ ...words, isSaaS: false })).toEqual({
      why: "This check only works when your LangWatch server has an OpenAI key (OPENAI_API_KEY).",
      fix: "Make sure the key is set and turn the check on, or edit it to judge with a model instead.",
    });
  });
});
