/**
 * @vitest-environment node
 * Trace text for a message whose reader is unknown, under the project's real resolved policy.
 * Spec: modules/trace/specs/trace-viewer-protection.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import { CLOUD_FREE_LICENSING_PLAN } from "@langwatch/plans";
import type { ProjectApi, ProjectWithTeam } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  extractTraceSpanAttributes,
  type NormalizedSpan,
  type TraceOutgoingContent,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { mapAttributesToMetadata } from "../../features/legacy/rules/trace-legacy-summary-mapping.rules.ts";
import { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT = "project-1";
const REDACTED = "[REDACTED]";
const CONTENT = {
  traceId: "trace-1",
  input: "What is my balance?",
  output: "It is 12 euros.",
  metadata: { account: "acc-42", user_id: "user-7", labels: ["billing"] },
};
const ADMINS_ONLY: ResolvedCategory = {
  disposition: "restrict",
  audience: { ...EMPTY_AUDIENCE, admins: true },
};

function restricting(
  categories: Partial<ResolvedDataPrivacy["categories"]>,
  attributePatterns: string[] = [],
): ResolvedDataPrivacy {
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories, ...categories },
    customAttributes: attributePatterns.map((pattern) => ({
      pattern,
      disposition: "restrict",
      audience: EMPTY_AUDIENCE,
    })),
  };
}

function appUnder(policy: () => Promise<ResolvedDataPrivacy>) {
  const getResolvedForProjects = vi.fn(policy);
  const app = createTraceAppHarness({
    protections: TraceViewerProtectionService.create({
      authz: createApiFixture<AuthzApi>(),
      projects: createApiFixture<ProjectApi>({
        findWithTeam: async () =>
          createApiFixture<ProjectWithTeam>({
            id: PROJECT,
            team: createApiFixture<NonNullable<ProjectWithTeam["team"]>>({
              organizationId: "organization-1",
            }),
          }),
      }),
      plans: createApiFixture<EntitlementApi>({
        getActivePlan: async () => ({ ...CLOUD_FREE_LICENSING_PLAN, visibilityDays: null }),
      }),
      dataPrivacy: createApiFixture<DataPrivacyApi>({ getResolvedForProjects }),
      fallbackVisibilityDays: 14,
      logger: createTestLogger().logger,
    }),
  });
  return { app, getResolvedForProjects };
}

/** The contents as a message may show them under one policy. */
function hide<Content extends TraceOutgoingContent>({
  policy,
  contents,
}: {
  policy: ResolvedDataPrivacy;
  contents: readonly Content[];
}): Promise<Content[]> {
  return appUnder(async () => policy).app.hideRestrictedContent({ projectId: PROJECT, contents });
}

describe("trace text for a message whose reader is unknown", () => {
  describe("given a project that restricts input to its admins", () => {
    /** @scenario "Trace text for an unknown reader hides what the project restricts" */
    it("redacts the input, keeps the output and reads the policy once for all the traces", async () => {
      const { app, getResolvedForProjects } = appUnder(async () =>
        restricting({ input: ADMINS_ONLY }),
      );

      const contents = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [CONTENT, { ...CONTENT, traceId: "trace-2", input: null }],
      });

      expect(contents).toEqual([
        { ...CONTENT, input: REDACTED },
        { ...CONTENT, traceId: "trace-2", input: null },
      ]);
      expect(getResolvedForProjects).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a trace with files on a project that restricts input", () => {
    const inputRefs = "langwatch.reserved.media_refs.input";
    const outputRefs = "langwatch.reserved.media_refs.output";

    /** @scenario "Trace text for an unknown reader drops the files of hidden content" */
    it("drops the input's file links, also for a trace that stored no input", async () => {
      const contents = ["Look at this", null].map((input) => ({
        ...CONTENT,
        input,
        metadata: { [inputRefs]: "/api/files/in", [outputRefs]: "/out" },
      }));

      const shown = await hide({ policy: restricting({ input: ADMINS_ONLY }), contents });
      const underTools = await hide({ policy: restricting({ tools: ADMINS_ONLY }), contents });

      expect(shown.map(({ metadata }) => metadata)).toEqual([
        { [outputRefs]: "/out" },
        { [outputRefs]: "/out" },
      ]);
      expect(underTools.map(({ metadata }) => metadata)).toEqual([{}, {}]);
    });
  });

  describe("given a trace that stored empty text on a project that restricts input", () => {
    /** @scenario "Trace text for an unknown reader keeps empty text empty" */
    it("answers the empty text, not the marker", async () => {
      const { app } = appUnder(async () => restricting({ input: ADMINS_ONLY }));

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [{ ...CONTENT, input: "" }],
      });

      expect(content?.input).toBe("");
    });
  });

  describe("given a trace with a tracked event", () => {
    const EVENT = {
      event_id: "event-1",
      event_type: "thumbs_up_down",
      project_id: PROJECT,
      metrics: { vote: -1, score: 3 },
      event_details: { feedback: "call me on 555", page: "checkout" },
      trace_id: "trace-1",
      timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    };
    const readEvent = async (policy: ResolvedDataPrivacy) => {
      const [content] = await appUnder(async () => policy).app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [{ ...CONTENT, trackedEvents: [EVENT] }],
      });
      return content?.trackedEvents[0];
    };

    /** @scenario "Trace text for an unknown reader hides restricted event attributes" */
    it("redacts the details and leaves out the metrics an attribute rule hides", async () => {
      const event = await readEvent(
        restricting({}, ["event.details.feedback", "event.metrics.vote"]),
      );

      expect(event).toEqual({
        ...EVENT,
        metrics: { score: 3 },
        event_details: { feedback: expect.stringContaining(REDACTED), page: "checkout" },
      });
    });

    /** @scenario "Trace text for an unknown reader hides event details that may hold a restricted part" */
    it("redacts every detail, and keeps the event's name and metrics", async () => {
      const events = await Promise.all(
        (["input", "output", "tools", "system"] as const).map((category) =>
          readEvent(restricting({ [category]: ADMINS_ONLY })),
        ),
      );

      const hidden = { ...EVENT, event_details: { feedback: REDACTED, page: REDACTED } };
      expect(events).toEqual([hidden, hidden, hidden, hidden]);
    });

    it("answers the same event when nothing is restricted", async () => {
      await expect(readEvent(PLATFORM_DEFAULT_DATA_PRIVACY)).resolves.toEqual(EVENT);
    });
  });

  describe("given a project that hides tool calls or system instructions", () => {
    const DROPPED: ResolvedCategory = { disposition: "drop", audience: EMPTY_AUDIENCE };
    const call = {
      role: "assistant",
      tool_calls: [{ id: "c1", function: { name: "lookup", arguments: '{"iban":"NL91"}' } }],
    };
    const messagesWith = (result: string) => [
      { role: "system", content: "Never name the vault." },
      call,
      { role: "tool", tool_call_id: "c1", content: result },
      { role: "assistant", content: "Your balance is fine." },
    ];
    const perLine = (result: string) =>
      messagesWith(result)
        .map((message) => JSON.stringify(message))
        .join("\n");
    /** The outputs a live try stored for a list of messages, by the tool result in it. */
    const OUTPUTS = [
      perLine("balance: 12 euros\nowner: Ann Smith"),
      perLine("4417"),
      perLine(`row ${"balance 12 euros; ".repeat(60)}`),
      JSON.stringify(messagesWith("balance: 12 euros\nowner: Ann Smith")),
      "lookup said 4417",
    ];

    const expectHiddenWhole = async (categories: Partial<ResolvedDataPrivacy["categories"]>) => {
      const row = { status: "ok", totalCost: 0.01, durationMs: 12, models: ["gpt-5-mini"] };
      const alerts = OUTPUTS.map((output) => ({ ...CONTENT, input: output, output }));
      const rows = OUTPUTS.map((output) => ({ ...row, input: output, output }));
      const policy = restricting(categories);

      for (const { input, output } of await hide({ policy, contents: alerts })) {
        expect({ input, output }).toEqual({ input: REDACTED, output: REDACTED });
      }
      await expect(hide({ policy, contents: rows })).resolves.toEqual(
        rows.map(() => ({ ...row, input: REDACTED, output: REDACTED })),
      );
    };

    /** @scenario "Trace text for an unknown reader is hidden whole when tool calls are restricted" */
    it("hides input and output whole under a tools limit, whatever their shape", async () => {
      await expectHiddenWhole({ tools: ADMINS_ONLY });
      await expectHiddenWhole({ tools: DROPPED });
    });

    /** @scenario "Trace text for an unknown reader is hidden whole when system instructions are restricted" */
    it("hides input and output whole under a system limit, whatever their shape", async () => {
      await expectHiddenWhole({ system: ADMINS_ONLY });
      await expectHiddenWhole({ system: DROPPED });
    });

    /** @scenario "Trace text for an unknown reader hides custom metadata that may hold a restricted part" */
    it("puts custom metadata behind one entry and keeps the trace's own facts", async () => {
      const own = {
        user_id: "user-7",
        thread_id: "thread-1",
        customer_id: "customer-1",
        labels: ["billing"],
        topic_id: "topic-1",
        model: "gpt-5-mini",
        models: ["gpt-5-mini"],
        sdk_name: "langwatch",
      };
      const facts = { name: "checkout", timestamp: 1, status: "ok", totalCost: 0.01, score: 0.5 };
      const metadata: Record<string, unknown> = {
        ...own,
        tool_result: "4417",
        "result 4417": true,
        nested: { iban: "NL91" },
      };
      const contents = [{ ...CONTENT, ...facts, metadata }];

      const shown = await Promise.all(
        (["tools", "system"] as const).map((category) =>
          hide({ policy: restricting({ [category]: ADMINS_ONLY }), contents }),
        ),
      );

      const expected = {
        ...CONTENT,
        ...facts,
        input: REDACTED,
        output: REDACTED,
        metadata: { ...own, [REDACTED]: REDACTED },
      };
      expect(shown).toEqual([[expected], [expected]]);
    });

    it("redacts a kept field that an attribute rule hides", async () => {
      const [content] = await hide({
        policy: restricting({ tools: ADMINS_ONLY }, ["langwatch.user_id"]),
        contents: [CONTENT],
      });

      expect(content?.metadata).toEqual({
        user_id: expect.stringContaining(REDACTED),
        labels: ["billing"],
        [REDACTED]: REDACTED,
      });
    });
  });

  describe("given metadata that quotes the only restricted side", () => {
    /** @scenario "Trace text for an unknown reader redacts metadata that quotes the only restricted side" */
    it("redacts the custom fields that quote it and keeps the others and the trace's own", async () => {
      const kept = { account: "acc-42", user_id: "billing", labels: ["billing", "checkout"] };
      const quoted = { question: "asked: billing", nested: { answer: "said: checkout" } };
      const content = { input: "billing", output: "checkout", metadata: { ...kept, ...quoted } };

      const [underInput] = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [content],
      });
      const [underOutput] = await hide({
        policy: restricting({ output: ADMINS_ONLY }),
        contents: [content],
      });

      expect(underInput?.metadata).toEqual({ ...kept, ...quoted, question: REDACTED });
      expect(underOutput?.metadata).toEqual({ ...kept, ...quoted, nested: { answer: REDACTED } });
    });

    /** @scenario "Trace text for an unknown reader redacts metadata that quotes the only restricted side" */
    it("keeps a string that quotes nothing byte for byte", async () => {
      const kept = {
        version: "1.50",
        order: "12345678901234567890",
        spaced: '{ "page": "home",  "size": 1.50 }',
        repr: "{'page': 'home', 'seen': True}",
      };
      const metadata = { ...kept, quoted: '{ "note": "billing" }' };

      const [content] = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [{ input: "billing", metadata }],
      });

      expect(content?.metadata).toEqual({ ...kept, quoted: `{ "note": "${REDACTED}" }` });
    });
  });

  describe("given nested metadata on a project that restricts input", () => {
    const nest = (depth: number): unknown =>
      Array.from({ length: depth }).reduce<unknown>((inner) => ({ k: inner }), "z");
    const readNested = async (depth: number) => {
      const [content] = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [{ input: "open the vault", metadata: { m: nest(depth) } }],
      });
      return content?.metadata;
    };

    it("hides an entry nested too deep to read", async () => {
      await expect(readNested(20_000)).resolves.toEqual({ [REDACTED]: REDACTED });
    });

    it("keeps ordinary nesting as stored", async () => {
      await expect(readNested(5)).resolves.toEqual({ m: nest(5) });
    });
  });

  describe("given a side that quotes the only restricted one", () => {
    const messages = (content: string) => JSON.stringify([{ role: "assistant", content }]);

    /** @scenario "Trace text for an unknown reader redacts a quote of the hidden side" */
    it("redacts the quote, in plain text and in a list of messages", async () => {
      const quotesInput = `You asked: ${CONTENT.input}`;
      const quotesOutput = `You said: ${CONTENT.output}`;

      const underInput = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [quotesInput, messages(quotesInput)].map((output) => ({ ...CONTENT, output })),
      });
      const underOutput = await hide({
        policy: restricting({ output: ADMINS_ONLY }),
        contents: [quotesOutput, messages(quotesOutput)].map((input) => ({ ...CONTENT, input })),
      });

      expect(underInput.map(({ output }) => output)).toEqual([REDACTED, messages(REDACTED)]);
      expect(underOutput.map(({ input }) => input)).toEqual([REDACTED, messages(REDACTED)]);
    });
  });

  describe("given a full copy of the only restricted side", () => {
    const underInput = async (input: string, output: string) => {
      const [content] = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [{ input, output, metadata: { note: output } }],
      });
      return { output: content?.output, note: content?.metadata.note };
    };
    const hiddenBoth = { output: REDACTED, note: REDACTED };

    /** @scenario "Trace text for an unknown reader hides a full copy of the hidden side" */
    it("hides a copy of a digits-only input, as text and as a JSON number", async () => {
      const card = "4242424242424242";

      await expect(underInput(card, `card ${card} declined`)).resolves.toEqual(hiddenBoth);
      await expect(underInput(card, `{"card":${card}}`)).resolves.toEqual(hiddenBoth);
      const [held] = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [{ input: card, metadata: { card: Number(card) } }],
      });
      expect(held?.metadata).toEqual({ card: REDACTED });
    });

    /** @scenario "Trace text for an unknown reader hides a full copy of the hidden side" */
    it("hides a copy without the trailing line break", async () => {
      await expect(underInput("open the vault\n", "said: open the vault")).resolves.toEqual(
        hiddenBoth,
      );
    });

    /** @scenario "Trace text for an unknown reader hides a full copy of the hidden side" */
    it("hides multi-line text copied into one JSON text per line", async () => {
      const input = "first line\nsecond line";
      const line = JSON.stringify({ content: input });

      await expect(underInput(input, `${line}\n${line}`)).resolves.toEqual(hiddenBoth);
    });

    const LINES = "line one\nline two";
    const spelled: {
      name: string;
      input: string;
      output: string;
      metadata?: Record<string, unknown>;
      hidden?: Record<string, unknown>;
    }[] = [
      {
        name: "a short number",
        input: "123",
        output: "the cvv is 123",
        metadata: { cvv: "123", n: 123 },
        hidden: { cvv: REDACTED, n: REDACTED },
      },
      {
        name: "a short word with a line break",
        input: "bob\n",
        output: "said: bob",
        metadata: { who: "bob" },
        hidden: { who: REDACTED },
      },
      {
        name: "JSON with other spacing",
        input: '{"pin": 1234567}',
        output: '{"pin":1234567}',
        metadata: { p: { pin: 1234567 } },
        hidden: { p: REDACTED },
      },
      {
        name: "text encoded twice",
        input: LINES,
        output: `${JSON.stringify({ body: JSON.stringify({ text: LINES }) })}\n{}`,
      },
      {
        name: "a unicode escape",
        input: "café secret",
        output: String.raw`log: {"a":"caf\u00e9 secret"}`,
      },
      { name: "other line endings", input: "line one\r\nline two", output: LINES },
      {
        name: "a key",
        input: "open the vault",
        output: '{"open the vault":1}',
        metadata: { "open the vault": 1, deep: { "open the vault": 1 } },
        hidden: { [REDACTED]: REDACTED, deep: { [REDACTED]: REDACTED } },
      },
      {
        name: "a message copied with a literal backslash-n",
        input: JSON.stringify({ messages: [{ role: "user", content: LINES }] }),
        output: String.raw`log: {"a":"line one\\nline two"}`,
      },
      { name: "a short key", input: "name", output: '{"name":"x"}' },
      {
        name: "a text too long to read",
        input: "open the vault",
        output: JSON.stringify("\n".repeat(3_000_000)),
      },
    ];

    /** @scenario "Trace text for an unknown reader hides a copy of the hidden side however it is spelled" */
    it.each(spelled)("hides $name", async ({ input, output, metadata = {}, hidden = {} }) => {
      const [content] = await hide({
        policy: restricting({ input: ADMINS_ONLY }),
        contents: [{ input, output, metadata }],
      });

      expect(content).toEqual({ input: REDACTED, output: REDACTED, metadata: hidden });
    });

    /** @scenario "Trace text for an unknown reader leaves the rest of a visible side as stored" */
    it.each([
      { input: "open the vault", output: '{ "total": 12345678901234567890,  "ok": true }\n' },
      { input: "bob", output: "bobby went home" },
      { input: "{}", output: '{"tool_calls":[],"args":{}}' },
    ])("keeps $output byte for byte", async ({ input, output }) => {
      await expect(underInput(input, output)).resolves.toEqual({ output, note: output });
    });

    /** @scenario "Trace text for an unknown reader leaves the rest of a visible side as stored" */
    it("keeps long numbers and spacing, with and without a quote beside them", async () => {
      const unquoting = ["9007199254740993", '{ "orderId": 1234567890123456789 }'];
      for (const output of unquoting) {
        await expect(underInput("billing", output)).resolves.toEqual({ output, note: output });
      }
      const quoting = '{ "orderId": 1234567890123456789,  "note": "billing" }';

      const { output } = await underInput("billing", quoting);

      expect(output).toBe(quoting.replace("billing", REDACTED));
    });

    /** @scenario "Trace text for an unknown reader redacts a quote among many short hidden strings" */
    it("finds one of many short hidden strings, as a whole word only", async () => {
      const codes = Array.from({ length: 1700 }, (_, index) => `c-${index}`);
      const input = JSON.stringify(codes);
      const filler = "nothing to see ".repeat(3000);

      await expect(underInput(input, `${filler}c-1699.`)).resolves.toEqual(hiddenBoth);
      await expect(underInput(input, `${filler}abc-1699`)).resolves.toMatchObject({
        output: `${filler}abc-1699`,
      });
    });
  });

  describe("given a chart's group value", () => {
    /** @scenario "A fact about a trace for an unknown reader is hidden by its own attribute's rule alone" */
    it("redacts it under a rule on its attribute, not under a tools limit", async () => {
      const contents = [{ attributes: { span_type: "llm", "langwatch.span.type": "llm" } }];

      const [ruled] = await hide({
        policy: restricting({}, ["langwatch.span.type"]),
        contents,
      });
      const [limited] = await hide({ policy: restricting({ tools: ADMINS_ONLY }), contents });

      expect(ruled?.attributes["langwatch.span.type"]).toContain(REDACTED);
      expect(limited?.attributes).toEqual(contents[0]?.attributes);
    });
  });

  describe("given a project that restricts an attribute a metadata field is filled from", () => {
    const STORED = "stored-value";
    const SOURCES: {
      attribute: string;
      on: "span" | "resource";
      field: string;
      pattern?: string;
    }[] = [
      { attribute: "langwatch.user.id", on: "span", field: "user_id" },
      { attribute: "langwatch.user.id", on: "span", field: "user_id", pattern: "langwatch.user.*" },
      { attribute: "langwatch.user.id", on: "span", field: "user_id", pattern: "langwatch.user" },
      { attribute: "metadata.user_id", on: "resource", field: "user_id" },
      { attribute: "ai.telemetry.metadata.userId", on: "span", field: "user_id" },
      { attribute: "langwatch.customer.id", on: "span", field: "customer_id" },
      { attribute: "langwatch.thread.id", on: "resource", field: "thread_id" },
      { attribute: "langwatch.langgraph.thread_id", on: "span", field: "thread_id" },
      { attribute: "langwatch.labels", on: "span", field: "labels" },
      { attribute: "tag.tags", on: "resource", field: "labels" },
      { attribute: "ai.telemetry.metadata.tags", on: "span", field: "labels" },
      { attribute: "telemetry.sdk.name", on: "resource", field: "sdk_name" },
      { attribute: "langwatch.metadata.account", on: "resource", field: "account" },
      { attribute: "ai.telemetry.metadata.account", on: "span", field: "account" },
    ];

    /** @scenario "Trace text for an unknown reader hides the metadata a restricted attribute feeds" */
    it("redacts the field, whichever attribute filled it", async () => {
      await Promise.all(
        SOURCES.map(async ({ attribute, on, field, pattern = attribute }) => {
          const held: NormalizedSpan["spanAttributes"] = { [attribute]: STORED };
          const span = {
            spanAttributes: on === "span" ? held : {},
            resourceAttributes: on === "resource" ? held : {},
          } as NormalizedSpan;
          const metadata = mapAttributesToMetadata(extractTraceSpanAttributes(span), null, null);

          const [content] = await hide({
            policy: restricting({}, [pattern]),
            contents: [{ metadata }],
          });

          expect(JSON.stringify(metadata[field]), attribute).toContain(STORED);
          expect(content?.metadata[field], attribute).toEqual(expect.stringContaining(REDACTED));
          expect(JSON.stringify(content), attribute).not.toContain(STORED);
        }),
      );
    });

    it.each([
      { attribute: "gen_ai.request.model", field: "model" },
      { attribute: "gen_ai.response.model", field: "models" },
      { attribute: "langwatch.prompt.id", field: "prompt_ids" },
    ])("redacts $field, which the trace summary makes from $attribute", async (source) => {
      const metadata: Record<string, unknown> = {
        account: "acc-42",
        model: "gpt-5-mini",
        models: ["gpt-5-mini"],
        prompt_ids: ["greeting:1"],
      };
      const { app } = appUnder(async () => restricting({}, [source.attribute]));

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [{ metadata }],
      });

      expect(content?.metadata[source.field]).toEqual(expect.stringContaining(REDACTED));
      expect(content?.metadata.account).toBe("acc-42");
    });

    /** @scenario "Trace text for an unknown reader hides the thread a restricted session names" */
    it("redacts thread_id, whichever session attribute is restricted", async () => {
      const metadata: Record<string, unknown> = { account: "acc-42", thread_id: "session-9" };
      const patterns = [
        "session.id",
        "langwatch.session.id",
        "pi.session.id",
        "gcp.vertex.agent.session_id",
        "thread.id",
        "conversation.id",
      ];

      const shown = await Promise.all(
        patterns.map((pattern) =>
          hide({ policy: restricting({}, [pattern]), contents: [{ metadata }] }),
        ),
      );

      expect(shown.flat().map((content) => content.metadata)).toEqual(
        patterns.map(() => ({
          account: "acc-42",
          thread_id: expect.stringContaining(REDACTED),
        })),
      );
    });
  });

  describe("given a trace's models", () => {
    const readModels = async (patterns: string[]) => {
      const [content] = await appUnder(async () =>
        restricting({}, patterns),
      ).app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [{ models: ["gpt-5-mini", "claude"] }],
      });
      return content?.models;
    };

    /** @scenario "Trace text for an unknown reader hides the models a restricted attribute names" */
    it("redacts them under a rule on either model attribute or a wildcard", async () => {
      const patterns = ["gen_ai.request.model", "gen_ai.response.model", "gen_ai.*"];

      const shown = await Promise.all(patterns.map((pattern) => readModels([pattern])));

      expect(shown).toEqual([[REDACTED], [REDACTED], [REDACTED]]);
    });

    it("keeps them when another attribute is restricted", async () => {
      await expect(readModels(["langwatch.user.id"])).resolves.toEqual(["gpt-5-mini", "claude"]);
    });
  });

  describe("given text whose source the caller cannot name", () => {
    const readText = async (policy: ResolvedDataPrivacy) => {
      const [content] = await appUnder(async () => policy).app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [{ derivedText: "Customer=acme" }],
      });
      return content?.derivedText;
    };

    /** @scenario "Trace text for an unknown reader hides text whose source is not named" */
    it("redacts it when the project restricts any attribute", async () => {
      await expect(readText(restricting({}, ["langwatch.user.id"]))).resolves.toBe(REDACTED);
    });

    it.each(["input", "output", "system", "tools"] as const)(
      "redacts it when the project restricts only the %s category",
      async (category) => {
        await expect(readText(restricting({ [category]: ADMINS_ONLY }))).resolves.toBe(REDACTED);
      },
    );

    it("keeps it when nothing is restricted", async () => {
      await expect(readText(PLATFORM_DEFAULT_DATA_PRIVACY)).resolves.toBe("Customer=acme");
    });
  });

  describe("given a project that restricts nothing", () => {
    /** @scenario "Trace text for an unknown reader is unchanged without a restriction" */
    it("answers the same text, spacing included", async () => {
      const contents = [{ ...CONTENT, input: '{ "question":  "balance?" }\n', output: "a\nb " }];

      await expect(hide({ policy: PLATFORM_DEFAULT_DATA_PRIVACY, contents })).resolves.toEqual(
        contents,
      );
    });

    it("keeps an input or output that is null, empty or absent as it is", async () => {
      const contents = [
        { traceId: "trace-1", input: null, output: null },
        { traceId: "trace-2", input: "", output: "" },
        { traceId: "trace-3" },
      ];

      await expect(
        hide({ policy: PLATFORM_DEFAULT_DATA_PRIVACY, contents }),
      ).resolves.toStrictEqual(contents);
    });
  });

  describe("given a privacy policy that cannot be read", () => {
    /** @scenario "Trace text for an unknown reader is hidden when the privacy policy cannot be read" */
    it("redacts all of it", async () => {
      const { app } = appUnder(() => Promise.reject(new Error("policy store down")));

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [CONTENT],
      });

      expect(content).toMatchObject({ input: REDACTED, output: REDACTED });
      expect(Object.values(content?.metadata ?? {})).toEqual([
        expect.stringContaining(REDACTED),
        expect.stringContaining(REDACTED),
        expect.stringContaining(REDACTED),
      ]);
    });
  });
});
