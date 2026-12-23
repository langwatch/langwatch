/** Spec: specs/data-privacy/redaction-json-escapes.feature, the Strict scenarios. */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { PiiAnalysisService } from "../pii-analysis.service.ts";
import { PiiRedactionPolicyService } from "../pii-redaction-policy.service.ts";

/** The policy service over an analysis service that answers with `mask` of each text. */
function setup({ mask }: { mask: (text: string) => string | null }) {
  const received: string[] = [];
  const transport = createApiFixture<
    Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close">
  >({
    clearPresidio: async ({ texts }) => {
      received.push(...texts);
      return texts.map(mask);
    },
  });
  const policy = PiiRedactionPolicyService.create({
    transport,
    isLangevalsConfigured: async () => true,
    isProduction: false,
    nativePolicyEnforced: true,
    piiRedactionMaxAttributeLength: 400_000,
    dataPrivacy: createApiFixture<Pick<DataPrivacyApi, "getResolvedForProject">>(),
  });
  const clear = async (text: string) => {
    const [cleared] = await policy.clearBatch([{ text, isNameExempt: false }], {
      piiRedactionLevel: "STRICT",
      effectivePiiLevel: "strict",
      mainMethod: "presidio",
    });
    return cleared;
  };
  return { clear, received };
}

describe("Strict redaction of JSON text", () => {
  /** @scenario "Strict redaction reads escaped punctuation in JSON as its character" */
  it("sends a name after an escaped bracket as the name after a bracket", async () => {
    const { clear, received } = setup({ mask: (text) => text.replace("Mathilde", "[PERSON]") });

    const cleared = await clear(String.raw`{"content":"from \u003cMathilde\u003e \u0022hi\u0022"}`);

    expect(received).toEqual([String.raw`{"content":"from <Mathilde> \u0022hi\u0022"}`]);
    expect(JSON.parse(cleared!)).toEqual({ content: 'from <[PERSON]> "hi"' });
  });

  it("leaves an escaped backslash before the same letters alone", async () => {
    const { clear, received } = setup({ mask: () => null });
    const sent = String.raw`{"content":"the text \\u003c and \u003d"}`;

    await clear(sent);

    expect(received).toEqual([String.raw`{"content":"the text \\u003c and ="}`]);
  });

  it("sends text that is not JSON as it is", async () => {
    const { clear, received } = setup({ mask: () => null });

    await clear(String.raw`a pattern \u003c in prose`);

    expect(received).toEqual([String.raw`a pattern \u003c in prose`]);
  });

  /** @scenario "Strict redaction leaves the escapes in a labelled password" */
  it.each([
    String.raw`password: 536\u002022\u00201234`,
    String.raw`secret: 536\u002022\u00201234`,
    String.raw`password: abc\u0026defgh`,
    String.raw`\npwd=a\u003cbcdefgh`,
  ])("masks the whole value the service reads after the label: %s", async (content) => {
    // The service's own password rule: a value ends at a space, a quote, an "&" or a bracket.
    const mask = (text: string) =>
      text.replace(
        /((?:password|pwd|secret)\s*[=:]\s*(?:\\?")?)[^\s"',;&<>]{6,}(?=")/g,
        "$1[PASSWORD]",
      );
    const { clear, received } = setup({ mask });

    const cleared = await clear(`{"content":"from \\u003cAda\\u003e ${content}"}`);

    expect(received).toEqual([`{"content":"from <Ada> ${content}"}`]);

    expect(JSON.parse(cleared!).content).toMatch(
      /^from <Ada> \n?(?:password: |secret: |pwd=)\[PASSWORD\]$/,
    );
  });

  it("keeps an escaped space, dash or digit as sent", async () => {
    const { clear, received } = setup({ mask: () => null });
    const sent = String.raw`{"content":"call 020 555 0134\u002d5\u00206\u0037"}`;

    await clear(sent);

    expect(received).toEqual([sent]);
  });

  /** @scenario "Text with nothing to redact is stored as sent" */
  it("changes nothing when the service finds nothing", async () => {
    const { clear } = setup({ mask: () => null });

    await expect(clear(String.raw`{"content":"a \u003c b"}`)).resolves.toBeNull();
  });

  it("changes nothing when the service answers with the text it was sent", async () => {
    const { clear } = setup({ mask: (text) => text });

    await expect(clear(String.raw`{"content":"a \u003c b"}`)).resolves.toBeNull();
  });

  /** @scenario "A mask that splits an escape does not break the JSON" */
  it("drops the backslash the mask left alone", async () => {
    const { clear } = setup({ mask: (text) => text.replace("nMathilde", "[PERSON]") });

    const cleared = await clear(String.raw`{"content":"C:\\ hello\nMathilde"}`);

    expect(JSON.parse(cleared!)).toEqual({ content: String.raw`C:\ hello[PERSON]` });
  });

  /** @scenario "A mask that splits an escape does not break the JSON" */
  it("drops it in the tool arguments of a message too", async () => {
    const { clear } = setup({ mask: (text) => text.replace("nMathilde", "[PERSON]") });
    const inner = JSON.stringify({ c: "hi\nMathilde" });
    const deeper = JSON.stringify({ body: inner, path: "C:\\[x]" });

    for (const text of [inner, deeper]) {
      const cleared = await clear(JSON.stringify({ arguments: text }));
      const args = JSON.parse(JSON.parse(cleared!).arguments);

      expect(JSON.parse(args.body ?? JSON.stringify(args))).toEqual({ c: "hi[PERSON]" });
      expect(args.path ?? "C:\\[x]").toBe("C:\\[x]");
    }
  });

  /** @scenario "A mask that splits an escape does not break the JSON" */
  it("leaves tool arguments that were no JSON when sent", async () => {
    const { clear } = setup({ mask: (text) => text.replace("Mathilde", "[PERSON]") });
    const path = String.raw`{"path":"C:\[PERSON]"}`;

    const cleared = await clear(JSON.stringify({ arguments: path, from: "Mathilde" }));

    expect(JSON.parse(cleared!)).toEqual({ arguments: path, from: "[PERSON]" });
  });
});
