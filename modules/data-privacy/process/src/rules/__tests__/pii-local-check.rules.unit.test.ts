/**
 * The check a deployment without an analysis service makes of one text in its own process.
 * Spec: modules/data-privacy/specs/span-pii-redaction.feature
 */
import { compilePiiExceptPatterns } from "@langwatch/redaction/pii";
import { describe, expect, it } from "vitest";

import { type LocalCheckScope, locallyMaskedText } from "../pii-local-check.rules.ts";

const masked = (text: string, scope: Partial<LocalCheckScope> = {}): Promise<string> =>
  locallyMaskedText({
    item: { text, isNameExempt: false },
    scope: { level: "STRICT", ...scope },
    hasNativeFloor: true,
    segmenter: new Intl.Segmenter("zh", { granularity: "word" }),
  });

describe("given a text checked in this process", () => {
  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it.each(["CHAIN", "LLM", "POST"])(
    "keeps %s, a fixed word that is the whole text",
    async (text) => {
      expect(await masked(text)).toBe(text);
    },
  );

  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it("keeps an identifier the rule's exception matches whole, and masks another one", async () => {
    const exceptions = compilePiiExceptPatterns(["004 085 616"]);
    const scope = { entities: ["AU_ACN"], exceptions };

    expect(await masked("acn 004 085 616", scope)).toBe("acn 004 085 616");
    expect(await masked("acn 010 499 966", scope)).toBe("acn [AU_ACN]");
    expect(await masked("acn \\u003004 085 616", scope)).toBe("acn \\u003004 085 616");
    expect(await masked("acn \\u003010 499 966", scope)).toBe("acn [AU_ACN]");
  });

  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it("keeps JSON valid where a mask starts inside a long escape", async () => {
    const text = `{"content":"my name is ${"\\".repeat(9)}u004daria Lopez"}`;

    const cleared = await masked(text);

    expect(cleared).toContain("[PERSON]");
    expect(() => void JSON.parse(cleared)).not.toThrow();
  });

  /** @scenario "The check in the process keeps what is not a name or must not be hidden" */
  it("keeps people under a custom rule with only places", async () => {
    const text = "my name is Julia Brandt and I live in Rotterdam";

    const cleared = await masked(text, { entities: ["LOCATION"] });

    expect(cleared).toBe("my name is Julia Brandt and I live in [LOCATION]");
  });
});
