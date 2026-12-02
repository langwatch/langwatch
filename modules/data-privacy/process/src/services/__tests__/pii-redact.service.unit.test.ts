import {
  PII_MAPPING_ID_PATTERN,
  PiiRedactInvalidTextError,
  PiiRedactRequestTooLargeError,
  PiiRedactUnplaceableAnswerError,
  PiiRedactionModelNotAvailableError,
  PiiRedactionModelUnavailableError,
  PiiRedactionPaidPlanRequiredError,
  piiRedactInputSchema,
} from "@langwatch/data-privacy-contract";
import { PII_REDACTION_NANO_USD_PER_CHARACTER } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { PiiDetectionRequest } from "@langwatch/evaluation-contract";
import { describe, expect, it } from "vitest";

import { redactWorld, type RedactWorldOptions } from "./pii-redact-world.fixture.ts";
import { modelAnswerTo } from "./pii-redact.fixture.ts";

/**
 * The service with the module's own routing and spend; only the model and the outside APIs are
 * doubled. `fail` makes every model call time out.
 */
function setup({
  fail = false,
  answer,
  ...options
}: Omit<RedactWorldOptions, "answer"> & {
  fail?: boolean;
  /** The model's answer in place of the fixture's. */
  answer?: (input: PiiDetectionRequest) => ReturnType<typeof modelAnswerTo>;
} = {}) {
  const calls = { inFlight: 0, most: 0 };
  const world = redactWorld({
    ...options,
    answer: async (input) => {
      calls.inFlight++;
      calls.most = Math.max(calls.most, calls.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      calls.inFlight--;
      if (fail) {
        const error = new Error("aborted");
        error.name = "AbortError";
        throw error;
      }
      return answer ? answer(input) : modelAnswerTo(input);
    },
  });
  const redact = (body: unknown) =>
    world.service.redact({ ...piiRedactInputSchema.parse(body), projectId: world.projectId });
  return { redact, batches: world.batches, recorded: world.facts, calls };
}

describe("piiRedactInputSchema", () => {
  /** @scenario "A placeholder number past 9 digits is refused" */
  it("refuses a placeholder number past 9 digits, which would not stay an exact integer", () => {
    expect(
      piiRedactInputSchema.validate({
        texts: ["a"],
        mapping: { "[NAME_9007199254740992]": "Alice" },
      }),
    ).toBe(false);
    expect(
      piiRedactInputSchema.validate({ texts: ["a"], mapping: { "[NAME_999999999]": "Alice" } }),
    ).toBe(true);
  });
});

describe("PiiRedactService", () => {
  describe("given texts", () => {
    /** @scenario "Two names and an email are numbered by type in reading order" */
    it("answers the redacted texts, the mapping and the entities", async () => {
      const { redact } = setup();

      const result = await redact({ texts: ["Alice met Bob, write to alice@acme.com"] });

      expect(result).toEqual({
        texts: ["[NAME_1] met [NAME_2], write to [EMAIL_1]"],
        mapping: { "[NAME_1]": "Alice", "[NAME_2]": "Bob", "[EMAIL_1]": "alice@acme.com" },
        mappingId: expect.stringMatching(PII_MAPPING_ID_PATTERN),
        entities: [
          { placeholder: "[NAME_1]", type: "NAME", index: 0, start: 0, end: 5 },
          { placeholder: "[NAME_2]", type: "NAME", index: 0, start: 10, end: 13 },
          { placeholder: "[EMAIL_1]", type: "EMAIL", index: 0, start: 24, end: 38 },
        ],
      });
    });

    it("asks only for identifiers at essential, so names stay", async () => {
      const { redact, batches } = setup();

      const result = await redact({ texts: ["Alice, alice@acme.com"], level: "essential" });

      expect(result.texts).toEqual(["Alice, [EMAIL_1]"]);
      expect(batches[0]?.entities).not.toContain("PERSON");
    });

    /** @scenario "A long text is cut into pieces and its findings keep their place" */
    it("places a name in a long text at its place in the whole text", async () => {
      const { redact, batches } = setup();
      const text = `${"lorem ipsum ".repeat(1_000)}Dave`;

      const result = await redact({ texts: [text] });

      expect(batches.length).toBeGreaterThan(1);
      expect(result.entities).toEqual([
        { placeholder: "[NAME_1]", type: "NAME", index: 0, start: 12_000, end: 12_004 },
      ]);
      expect(result.texts?.[0]?.endsWith("[NAME_1]")).toBe(true);
    });

    it("sends the pieces in parallel and numbers a value in two pieces once", async () => {
      const { redact, batches, calls } = setup();
      const filler = "lorem ipsum ".repeat(1_000);
      const text = `Dave ${filler}Dave ${filler}Dave`;

      const result = await redact({ texts: [text] });

      expect(batches.length).toBeGreaterThan(2);
      expect(calls.most).toBeGreaterThan(1);
      expect(result.entities.map((entity) => entity.placeholder)).toEqual([
        "[NAME_1]",
        "[NAME_1]",
        "[NAME_1]",
      ]);
      expect(result.mapping).toEqual({ "[NAME_1]": "Dave" });
    });
  });

  describe("given chat messages", () => {
    /** @scenario "Chat messages keep their shape and only their strings change" */
    it("redacts message text and tool calls and names each entity's message and path", async () => {
      const { redact } = setup();

      const result = await redact({
        messages: [
          { role: "user", content: "I am Alice" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "email", arguments: '{"to":"alice@acme.com"}' },
              },
            ],
          },
          { role: "tool", tool_call_id: "call_1", content: '{"sent":"Alice"}' },
        ],
      });

      expect(result.messages).toEqual([
        { role: "user", content: "I am [NAME_1]" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "email", arguments: '{"to":"[EMAIL_1]"}' },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: '{"sent":"[NAME_1]"}' },
      ]);
      expect(
        result.entities.map(({ index, path, placeholder }) => [index, path, placeholder]),
      ).toEqual([
        [0, "content", "[NAME_1]"],
        [1, "tool_calls.0.function.arguments.to", "[EMAIL_1]"],
        [2, "content", "[NAME_1]"],
      ]);
      expect(result.texts).toBeUndefined();
    });
  });

  describe("given a request the API refuses", () => {
    /** @scenario "Sending both texts and messages is refused" */
    it("refuses texts and messages together as invalid input", () => {
      expect(
        piiRedactInputSchema.validate({ texts: ["a"], messages: [{ role: "user", content: "b" }] }),
      ).toBe(false);
      expect(piiRedactInputSchema.validate({})).toBe(false);
    });

    /** @scenario "A request over 100,000 characters is refused before anything is sent" */
    it("refuses more than 100,000 characters before calling or billing", async () => {
      const { redact, batches, recorded } = setup();

      await expect(redact({ texts: ["x".repeat(60_000), "y".repeat(40_001)] })).rejects.toThrow(
        PiiRedactRequestTooLargeError,
      );
      expect([batches.length, recorded.length]).toEqual([0, 0]);
    });

    it("refuses more than 1,000 texts", async () => {
      const { redact } = setup();

      await expect(redact({ texts: Array.from({ length: 1_001 }, () => "a") })).rejects.toThrow(
        PiiRedactRequestTooLargeError,
      );
    });

    it("refuses a text holding a lone surrogate", async () => {
      const { redact } = setup();

      await expect(redact({ texts: ["broken \uD83D here"] })).rejects.toThrow(
        PiiRedactInvalidTextError,
      );
    });
  });

  describe("given where the project's batches go", () => {
    /** @scenario "A project without the model is refused, never sent to Presidio" */
    it.each([
      [{ flag: false }, "not_enabled"],
      [{ accepted: false }, "not_accepted"],
      [{ selfHosted: true, enterprise: false }, "not_licensed"],
    ] as const)(
      "refuses %o with reason %s, calling and billing nothing",
      async (options, reason) => {
        const { redact, batches, recorded } = setup(options);

        const failure = await redact({ texts: ["Alice"] }).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(PiiRedactionModelNotAvailableError);
        expect((failure as PiiRedactionModelNotAvailableError).reason).toBe(reason);
        expect([batches.length, recorded.length]).toEqual([0, 0]);
      },
    );

    /** @scenario "An organization on the Free plan is asked to upgrade" */
    it("refuses an organization without a paid plan with an upgrade error", async () => {
      const { redact, batches, recorded } = setup({ freePlan: true });

      await expect(redact({ texts: ["Alice"] })).rejects.toThrow(PiiRedactionPaidPlanRequiredError);
      expect([batches.length, recorded.length]).toEqual([0, 0]);
    });

    /** @scenario "A routing that cannot be read is a retryable error, never Presidio" */
    it("fails as unavailable when the routing cannot be read, calling nothing", async () => {
      const { redact, batches, recorded } = setup({ outsideFails: true });

      await expect(redact({ texts: ["Alice"] })).rejects.toThrow(PiiRedactionModelUnavailableError);
      expect([batches.length, recorded.length]).toEqual([0, 0]);
    });

    /** @scenario "A redacted request is billed once on the PII meter" */
    it("bills one priced call for the characters sent, under a fresh request key", async () => {
      const { redact, recorded } = setup();

      await redact({ texts: ["Alice", "", "Bob"] });
      await redact({ texts: ["Alice", "", "Bob"] });

      expect(
        recorded.map(({ characters, texts, priceNanoUsd }) => ({
          characters,
          texts,
          priceNanoUsd,
        })),
      ).toEqual([
        { characters: 8, texts: 2, priceNanoUsd: 8 * PII_REDACTION_NANO_USD_PER_CHARACTER },
        { characters: 8, texts: 2, priceNanoUsd: 8 * PII_REDACTION_NANO_USD_PER_CHARACTER },
      ]);
      expect(recorded[0]?.requestId).not.toBe(recorded[1]?.requestId);
    });

    it("records a self-hosted licensed call unpriced", async () => {
      const { redact, recorded } = setup({ selfHosted: true });

      await redact({ texts: ["Alice"] });

      expect(recorded.map(({ priceNanoUsd }) => priceNanoUsd)).toEqual([0]);
    });

    /** @scenario "An answer that does not read the whole text is refused, never passed through" */
    it.each([
      [
        "a skipped answer",
        () => ({ status: "skipped" as const, details: "Input and output are both empty" }),
        PiiRedactionModelUnavailableError,
      ],
      [
        "an answer without its masked text",
        () => ({ status: "processed" as const, raw_response: { results: [] } }),
        PiiRedactionModelUnavailableError,
      ],
      [
        "no findings with a masked text of another text",
        () => ({
          status: "processed" as const,
          raw_response: { results: [], anonymized: "something else" },
        }),
        PiiRedactUnplaceableAnswerError,
      ],
    ])("refuses %s for a text with a name, billing nothing", async (_, reply, error) => {
      const { redact, recorded } = setup({
        answer: (input) =>
          ({ kind: "detected", results: input.texts.map(() => reply()) }) as ReturnType<
            typeof modelAnswerTo
          >,
      });

      await expect(redact({ texts: ["Alice"] })).rejects.toThrow(error);
      expect(recorded).toEqual([]);
    });

    /** @scenario "A model failure is a retryable error and nothing is billed" */
    it("fails as unavailable when the model times out, billing nothing", async () => {
      const { redact, recorded } = setup({ fail: true });

      await expect(redact({ texts: ["Alice"] })).rejects.toThrow(PiiRedactionModelUnavailableError);
      expect(recorded).toEqual([]);
    });
  });
});
