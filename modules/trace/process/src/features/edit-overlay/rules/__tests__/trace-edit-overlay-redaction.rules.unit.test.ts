import type { Protections, Span, Trace, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { applyOverlayToTrace } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

/**
 * @vitest-environment node
 * Redacts corrections by viewer permissions: hides on read, restores on save.
 * Guards viewer access to corrected content.
 */
import { withPlaceholdersResolved } from "../trace-edit-overlay-placeholder.rules.ts";
import { redactPatchForViewer } from "../trace-edit-overlay-redaction.rules.ts";
import { restoreWithheldEdits } from "../trace-edit-overlay-restore.rules.ts";

const openProtections: Protections = {
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

const span = (overrides: Partial<Span> & Pick<Span, "span_id">): Span =>
  ({
    trace_id: "trace-1",
    parent_id: null,
    type: "span",
    name: "captured",
    timestamps: { started_at: 1_000, finished_at: 2_000 },
    ...overrides,
  }) as Span;

const trace = (spans: Span[]): Trace =>
  ({
    trace_id: "trace-1",
    project_id: "project-1",
    metadata: {},
    timestamps: { started_at: 1_000, inserted_at: 1_000, updated_at: 1_000 },
    input: { value: "captured input" },
    output: { value: "captured output" },
    spans,
  }) as Trace;

const UNCLEAR = "trace_edit_hidden_value_unclear";

function refusalOf(save: () => unknown): unknown {
  try {
    save();
    return null;
  } catch (error) {
    return error;
  }
}

const patchOf = (overrides: Partial<TraceEditOverlayPatch>): TraceEditOverlayPatch => ({
  version: 1,
  spans: [],
  deletedSpanIds: [],
  ...overrides,
});
type GuessCase = [string, Protections, string, (guess: string) => TraceEditOverlayPatch];

const contentAndStructurePatch = patchOf({
  trace: {
    input: { value: "corrected trace input" },
    output: { value: "corrected trace output" },
  },
  spans: [
    {
      spanId: "span-1",
      name: "renamed",
      input: { type: "text", value: "corrected input" },
      output: { type: "text", value: "corrected output" },
      params: { temperature: 0.9 },
    },
  ],
  deletedSpanIds: ["span-2"],
});

describe("redacting a correction for its reader", () => {
  describe("given a viewer the policy allows to read everything", () => {
    it("hands back the very same correction", () => {
      expect(
        redactPatchForViewer({
          patch: contentAndStructurePatch,
          protections: openProtections,
        }),
      ).toBe(contentAndStructurePatch);
    });
  });

  describe("given a viewer who may not read captured content", () => {
    /** @scenario "A viewer who may not read captured content sees the original" */
    it("keeps the captured content and still applies the structural edits", () => {
      const corrected = applyOverlayToTrace({
        trace: trace([
          span({
            span_id: "span-1",
            input: { type: "text", value: "captured input" },
            output: { type: "text", value: "captured output" },
            params: { temperature: 0.1 },
          }),
          span({ span_id: "span-2" }),
        ]),
        patch: redactPatchForViewer({
          patch: contentAndStructurePatch,
          protections: {
            ...openProtections,
            canSeeCapturedInput: false,
            canSeeCapturedOutput: false,
          },
        }),
      });

      expect(corrected.spans).toHaveLength(1);
      expect(corrected.spans[0]?.name).toBe("renamed");
      expect(corrected.spans[0]?.input).toEqual({
        type: "text",
        value: "captured input",
      });
      expect(corrected.spans[0]?.output).toEqual({
        type: "text",
        value: "captured output",
      });
      expect(corrected.spans[0]?.params).toEqual({ temperature: 0.1 });
      expect(corrected.input).toEqual({ value: "captured input" });
      expect(corrected.output).toEqual({ value: "captured output" });
    });

    it("drops a span whose only edits were content", () => {
      const redacted = redactPatchForViewer({
        patch: patchOf({
          spans: [
            {
              spanId: "span-1",
              output: { type: "text", value: "corrected output" },
            },
          ],
          deletedSpanIds: ["span-2"],
        }),
        protections: { ...openProtections, canSeeCapturedOutput: false },
      });

      expect(redacted.spans).toEqual([]);
      expect(redacted.deletedSpanIds).toEqual(["span-2"]);
    });

    it("drops the trace edits entirely when neither category survives", () => {
      const redacted = redactPatchForViewer({
        patch: patchOf({
          trace: {
            input: { value: "corrected trace input" },
            output: { value: "corrected trace output" },
          },
          deletedSpanIds: ["span-2"],
        }),
        protections: {
          ...openProtections,
          canSeeCapturedInput: false,
          canSeeCapturedOutput: false,
        },
      });

      expect(redacted.trace).toBeUndefined();
    });

    /** @scenario "A viewer who may not read captured content is handed only the structural edits" */
    it("hands over the structural edits and none of the corrected content", () => {
      const redacted = redactPatchForViewer({
        patch: contentAndStructurePatch,
        protections: {
          ...openProtections,
          canSeeCapturedInput: false,
          canSeeCapturedOutput: false,
        },
      });

      expect(redacted.trace).toBeUndefined();
      expect(redacted.spans).toEqual([{ spanId: "span-1", name: "renamed" }]);
      expect(redacted.deletedSpanIds).toEqual(["span-2"]);
    });

    it("keeps the category the viewer may still read", () => {
      const redacted = redactPatchForViewer({
        patch: patchOf({
          trace: {
            input: { value: "corrected trace input" },
            output: { value: "corrected trace output" },
          },
        }),
        protections: { ...openProtections, canSeeCapturedInput: false },
      });

      expect(redacted.trace).toEqual({
        output: { value: "corrected trace output" },
      });
    });
  });

  describe("given an attribute rule that hides one corrected attribute", () => {
    /** @scenario "A restricted attribute stays hidden inside a corrected attribute set" */
    it("replaces the hidden attribute and keeps the rest of the correction", () => {
      const corrected = applyOverlayToTrace({
        trace: trace([span({ span_id: "span-1", params: { model: "gpt-5" } })]),
        patch: redactPatchForViewer({
          patch: patchOf({
            spans: [
              {
                spanId: "span-1",
                params: {
                  model: "gpt-5-mini",
                  gen_ai: { prompt: { id: "secret-prompt" } },
                },
              },
            ],
          }),
          protections: {
            ...openProtections,
            hiddenAttributes: [{ pattern: "gen_ai.prompt.id", visibleTo: "Admins" }],
          },
        }),
      });

      expect(corrected.spans[0]?.params).toEqual({
        model: "gpt-5-mini",
        gen_ai: { prompt: { id: "[REDACTED] (visible to Admins)" } },
      });
    });

    it("drops the corrected attributes with the input category", () => {
      const redacted = redactPatchForViewer({
        patch: patchOf({
          spans: [
            {
              spanId: "span-1",
              name: "renamed",
              params: { gen_ai: { prompt: { id: "secret-prompt" } } },
            },
          ],
        }),
        protections: {
          ...openProtections,
          canSeeCapturedInput: false,
          hiddenAttributes: [{ pattern: "gen_ai.prompt.id", visibleTo: "Admins" }],
        },
      });

      expect(redacted.spans).toEqual([{ spanId: "span-1", name: "renamed" }]);
    });
  });

  describe("given a trace beyond the plan's visibility window", () => {
    /** @scenario "Corrected content is withheld beyond the plan's visibility window" */
    it("withholds every corrected content field and keeps the structure", () => {
      const redacted = redactPatchForViewer({
        patch: contentAndStructurePatch,
        protections: openProtections,
        isWindowRedacted: true,
      });

      expect(redacted.trace).toBeUndefined();
      expect(redacted.spans).toEqual([{ spanId: "span-1", name: "renamed" }]);
      expect(redacted.deletedSpanIds).toEqual(["span-2"]);
    });
  });
});

describe("redacting corrected trace metadata", () => {
  const metadataPatch = patchOf({
    trace: {
      metadata: { environment: "production", ticket: "SUP-42" },
    },
    spans: [{ spanId: "span-1", name: "renamed" }],
    deletedSpanIds: ["span-2"],
  });

  describe("given a viewer who may not read captured input", () => {
    /** @scenario "Corrected metadata is withheld from a viewer who may not read captured input" */
    it("drops the corrected metadata and keeps the structural edits", () => {
      const readable = redactPatchForViewer({
        patch: metadataPatch,
        protections: { ...openProtections, canSeeCapturedInput: false },
      });

      expect(readable.trace).toBeUndefined();
      expect(readable.spans[0]?.name).toBe("renamed");
      expect(readable.deletedSpanIds).toEqual(["span-2"]);
    });
  });

  describe("given an attribute rule that hides one metadata key", () => {
    /** @scenario "A hidden attribute rule applies to corrected metadata" */
    it("replaces that key with the placeholder and keeps the others", () => {
      const readable = redactPatchForViewer({
        patch: metadataPatch,
        protections: {
          ...openProtections,
          hiddenAttributes: [{ pattern: "metadata.ticket", visibleTo: "Admins" }],
        },
      });

      expect(readable.trace?.metadata).toEqual({
        environment: "production",
        ticket: "[REDACTED] (visible to Admins)",
      });
    });

    /** @scenario "A hidden attribute rule applies to corrected metadata" */
    it("hands back the very same correction when no rule matches", () => {
      expect(
        redactPatchForViewer({
          patch: metadataPatch,
          protections: {
            ...openProtections,
            hiddenAttributes: [{ pattern: "gen_ai.prompt.id", visibleTo: "Admins" }],
          },
        }),
      ).toBe(metadataPatch);
    });
  });
});

describe("saving over a correction whose metadata was read redacted", () => {
  const hiddenTicket: Protections = {
    ...openProtections,
    hiddenAttributes: [{ pattern: "metadata.ticket", visibleTo: "Admins" }],
  };

  const inputBarred: Protections = { ...openProtections, canSeeCapturedInput: false };

  const storedMetadataPatch = patchOf({
    trace: {
      metadata: { environment: "production", ticket: "SUP-42" },
    },
  });

  describe("given a reviewer who was never shown one of the keys", () => {
    /** @scenario "A saved correction keeps the metadata edits the saver was never shown" */
    it("keeps their keys and puts the withheld one back as stored", () => {
      const readable = redactPatchForViewer({
        patch: storedMetadataPatch,
        protections: hiddenTicket,
      });

      const merged = restoreWithheldEdits({
        incoming: patchOf({
          trace: {
            metadata: { ...readable.trace?.metadata, environment: "staging" },
          },
        }),
        stored: storedMetadataPatch,
        protections: hiddenTicket,
      });

      expect(merged.trace?.metadata).toEqual({
        environment: "staging",
        ticket: "SUP-42",
      });
    });

    /** @scenario "A saved correction keeps the metadata edits the saver was never shown" */
    it("puts the whole map back when the category was withheld", () => {
      const merged = restoreWithheldEdits({
        incoming: patchOf({ spans: [{ spanId: "span-1", name: "mine" }] }),
        stored: storedMetadataPatch,
        protections: { ...openProtections, canSeeCapturedInput: false },
      });

      expect(merged.trace?.metadata).toEqual({
        environment: "production",
        ticket: "SUP-42",
      });
      expect(merged.spans[0]?.name).toBe("mine");
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it("stores the value they typed over the withheld key", () => {
      const merged = restoreWithheldEdits({
        incoming: patchOf({
          trace: { metadata: { environment: "production", ticket: "SUP-99" } },
        }),
        stored: storedMetadataPatch,
        protections: hiddenTicket,
      });

      expect(merged.trace?.metadata).toEqual({ environment: "production", ticket: "SUP-99" });
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it.each([
      ["edited while the whole map was withheld", { environment: "staging" }, inputBarred],
      ["sent as null while the whole map was withheld", null, inputBarred],
      ["sent as null while one key was withheld", null, hiddenTicket],
    ])("refuses metadata %s, naming only the field", (_case, metadata, protections) => {
      const refusal = refusalOf(() =>
        restoreWithheldEdits({
          incoming: patchOf({ trace: { metadata } }),
          stored: storedMetadataPatch,
          protections,
        }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "metadata" } });
      expect(JSON.stringify(refusal)).not.toContain("SUP-42");
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it("refuses the withheld map sent as stored exactly as a wrong guess", () => {
      const refusalFor = (metadata: Record<string, string>) =>
        refusalOf(() =>
          restoreWithheldEdits({
            incoming: patchOf({ trace: { metadata } }),
            stored: storedMetadataPatch,
            protections: inputBarred,
          }),
        );

      const right = refusalFor({ ticket: "SUP-42", environment: "production" });
      const wrong = refusalFor({ ticket: "SUP-41", environment: "production" });

      expect(right).toMatchObject({ code: UNCLEAR, meta: { field: "metadata" } });
      expect(JSON.stringify(right)).toBe(JSON.stringify(wrong));
      expect((right as Error).message).toBe((wrong as Error).message);
    });
  });

  describe("given a reviewer who may read the metadata but not the output", () => {
    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it("lets them clear the metadata and keeps the withheld output", () => {
      const output = { value: "corrected trace output" };

      const merged = restoreWithheldEdits({
        incoming: patchOf({ trace: { metadata: null } }),
        stored: patchOf({ trace: { ...storedMetadataPatch.trace, output } }),
        protections: { ...openProtections, canSeeCapturedOutput: false },
      });

      expect(merged.trace).toEqual({ metadata: null, output });
    });
  });

  describe("given a reviewer who may read all of it", () => {
    it("lets them remove a metadata key they could see", () => {
      const incoming = patchOf({
        trace: { metadata: { environment: null } },
      });

      expect(
        restoreWithheldEdits({
          incoming,
          stored: storedMetadataPatch,
          protections: openProtections,
        }),
      ).toBe(incoming);
    });
  });
});

describe("saving over a correction that was read redacted", () => {
  const restrictedProtections: Protections = {
    ...openProtections,
    canSeeCapturedOutput: false,
    hiddenAttributes: [{ pattern: "gen_ai.prompt.id", visibleTo: "Admins" }],
  };

  const storedPatch = patchOf({
    trace: {
      input: { value: "corrected trace input" },
      output: { value: "corrected trace output" },
    },
    spans: [
      {
        spanId: "span-1",
        name: "named by someone else",
        output: { type: "text", value: "corrected span output" },
        params: { model: "gpt-5-mini", gen_ai: { prompt: { id: "secret" } } },
      },
      {
        spanId: "span-2",
        output: { type: "text", value: "another corrected output" },
      },
    ],
  });

  describe("given a reviewer who may read all of it", () => {
    it("stores exactly what they saved", () => {
      const incoming = patchOf({ spans: [{ spanId: "span-1", name: "mine" }] });

      expect(
        restoreWithheldEdits({
          incoming,
          stored: storedPatch,
          protections: openProtections,
        }),
      ).toBe(incoming);
    });
  });

  describe("given a reviewer who was never shown part of it", () => {
    /** @scenario "A saved correction keeps the edits the saver was never shown" */
    /** @scenario "A reviewer who cannot read a field cannot remove its correction" */
    it("keeps their edits and puts back everything that was withheld", () => {
      const readable = redactPatchForViewer({
        patch: storedPatch,
        protections: restrictedProtections,
      });

      // What the drawer composes: the correction as they received it, with
      // their own rename on top and the attribute placeholder untouched.
      const incoming = patchOf({
        trace: readable.trace,
        spans: [{ ...readable.spans[0]!, name: "renamed by me" }],
      });

      // As the save does: withheld edits carried over, then placeholders put back.
      const merged = withPlaceholdersResolved({
        patch: restoreWithheldEdits({
          incoming,
          stored: storedPatch,
          protections: restrictedProtections,
        }),
        stored: storedPatch,
        original: null,
        hiddenAttributes: restrictedProtections.hiddenAttributes,
      });

      expect(merged.spans[0]).toEqual({
        spanId: "span-1",
        name: "renamed by me",
        output: { type: "text", value: "corrected span output" },
        params: { model: "gpt-5-mini", gen_ai: { prompt: { id: "secret" } } },
      });
      expect(merged.spans).toContainEqual({
        spanId: "span-2",
        output: { type: "text", value: "another corrected output" },
      });
      expect(merged.trace).toEqual({
        input: { value: "corrected trace input" },
        output: { value: "corrected trace output" },
      });
    });

    it("still lets them remove an edit they could read", () => {
      const merged = restoreWithheldEdits({
        incoming: patchOf({
          spans: [{ spanId: "span-1", name: "renamed by me" }],
        }),
        stored: storedPatch,
        protections: restrictedProtections,
      });

      expect(merged.trace?.input).toBeUndefined();
      expect(merged.spans[0]?.name).toBe("renamed by me");
      expect(merged.trace?.output).toEqual({ value: "corrected trace output" });
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it.each<[string, TraceEditOverlayPatch]>([
      [
        "span output",
        patchOf({ spans: [{ spanId: "span-1", output: { type: "text", value: "mine" } }] }),
      ],
      ["cleared span output", patchOf({ spans: [{ spanId: "span-1", output: null }] })],
      ["trace output", patchOf({ trace: { output: { value: "mine" } } })],
    ])("refuses a %s sent over one withheld, naming only the field", (_case, incoming) => {
      const refusal = refusalOf(() =>
        restoreWithheldEdits({ incoming, stored: storedPatch, protections: restrictedProtections }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "output" } });
      expect(JSON.stringify(refusal)).not.toContain("corrected");
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it("refuses params sent as null over params withheld whole", () => {
      const refusal = refusalOf(() =>
        restoreWithheldEdits({
          incoming: patchOf({ spans: [{ spanId: "span-1", params: null }] }),
          stored: storedPatch,
          protections: { ...openProtections, canSeeCapturedInput: false },
        }),
      );

      expect(refusal).toMatchObject({ code: UNCLEAR, meta: { field: "params" } });
      expect(JSON.stringify(refusal)).not.toContain("secret");
    });

    /** @scenario "A second save keeps every edit sent beside a hidden stored value" */
    it.each<GuessCase>([
      [
        "span output",
        restrictedProtections,
        "corrected span output",
        (value) => patchOf({ spans: [{ spanId: "span-1", output: { type: "text", value } }] }),
      ],
      [
        "trace input",
        { ...openProtections, canSeeCapturedInput: false },
        "corrected trace input",
        (value) => patchOf({ trace: { input: { value } } }),
      ],
    ])(
      "refuses a withheld %s guessed right exactly as one guessed wrong",
      (_case, protections, stored, guess) => {
        const refusalFor = (value: string) =>
          refusalOf(() =>
            restoreWithheldEdits({ incoming: guess(value), stored: storedPatch, protections }),
          );
        const right = refusalFor(stored);
        const wrong = refusalFor("a wrong guess");

        expect(right).toMatchObject({ code: UNCLEAR });
        expect(JSON.stringify(right)).toBe(JSON.stringify(wrong));
        expect((right as Error).message).toBe((wrong as Error).message);
      },
    );

    it("takes the structural side of the save as given", () => {
      const merged = restoreWithheldEdits({
        incoming: patchOf({
          spans: [{ spanId: "span-1", name: "renamed by me" }],
          deletedSpanIds: ["span-9"],
        }),
        stored: storedPatch,
        protections: restrictedProtections,
      });

      expect(merged.deletedSpanIds).toEqual(["span-9"]);
    });
  });

  describe("given a trace with no correction yet", () => {
    it("stores the save as it arrived", () => {
      const incoming = patchOf({ spans: [{ spanId: "span-1", name: "mine" }] });

      expect(
        restoreWithheldEdits({
          incoming,
          stored: null,
          protections: restrictedProtections,
        }),
      ).toBe(incoming);
    });
  });
});

describe("given a corrected input or output holding a system message", () => {
  const visible = { canSee: true, restrictVisibleTo: null };
  const systemHidden: Protections = {
    ...openProtections,
    contentCategories: {
      input: visible,
      output: visible,
      system: { canSee: false, restrictVisibleTo: "Admins" },
      tools: visible,
    },
  };
  const conversation = [
    { role: "system" as const, content: "Corrected system prompt" },
    { role: "user" as const, content: "Which plan suits me?" },
  ];
  const patch: TraceEditOverlayPatch = {
    version: 1,
    trace: { input: { value: "Which plan?" }, output: { value: JSON.stringify(conversation) } },
    spans: [
      {
        spanId: "span-1",
        name: "renamed",
        input: { type: "chat_messages", value: conversation },
        output: { type: "text", value: "The basic plan" },
      },
    ],
    deletedSpanIds: [],
  };

  /** @scenario "A corrected input or output holding a system message is withheld" */
  it("withholds that value alone from a viewer who may not read the system prompt", () => {
    expect(redactPatchForViewer({ patch, protections: systemHidden })).toEqual({
      ...patch,
      trace: { input: { value: "Which plan?" } },
      spans: [
        {
          spanId: "span-1",
          name: "renamed",
          output: { type: "text", value: "The basic plan" },
        },
      ],
    });
  });

  /** @scenario "A corrected input or output holding a system message is withheld" */
  it("hands the very same correction to a viewer who may read everything", () => {
    expect(redactPatchForViewer({ patch, protections: openProtections })).toBe(patch);
  });
});
