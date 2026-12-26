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
  type TraceOutgoingMarker,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { mapAttributesToMetadata } from "../../features/legacy/rules/trace-legacy-summary-mapping.rules.ts";
import { TraceViewerProtectionService } from "../../services/trace-viewer-protection.service.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT = "project-1";
const REDACTED = "[REDACTED]";
const HIDDEN_SENTENCE = "[Hidden by this project's privacy setting]";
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
  marker = REDACTED,
}: {
  policy: ResolvedDataPrivacy;
  contents: readonly Content[];
  marker?: TraceOutgoingMarker;
}): Promise<Content[]> {
  return appUnder(async () => policy).app.hideRestrictedContent({
    projectId: PROJECT,
    contents,
    marker,
  });
}

describe("trace text for a message whose reader is unknown", () => {
  describe("given a project that restricts input to its admins", () => {
    /** @scenario "Trace text for an unknown reader hides what the project restricts" */
    it("hides all the captured text and reads the policy once for all the traces", async () => {
      const { app, getResolvedForProjects } = appUnder(async () =>
        restricting({ input: ADMINS_ONLY }),
      );

      const contents = await app.hideRestrictedContent({
        projectId: PROJECT,
        marker: REDACTED,
        contents: [CONTENT, { ...CONTENT, traceId: "trace-2", input: null }],
      });

      const metadata = { user_id: "user-7", labels: ["billing"], [REDACTED]: REDACTED };
      const hidden = { ...CONTENT, input: REDACTED, output: REDACTED, metadata };
      expect(contents).toEqual([hidden, { ...hidden, traceId: "trace-2", input: null }]);
      expect(getResolvedForProjects).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a project that restricts output to its admins", () => {
    /** @scenario "Trace text for an unknown reader hides the input when only the output is restricted" */
    it("hides the input too", async () => {
      const [content] = await hide({
        policy: restricting({ output: ADMINS_ONLY }),
        contents: [CONTENT],
      });

      expect(content).toMatchObject({ input: REDACTED, output: REDACTED });
    });
  });

  describe("given a caller that chooses the marker", () => {
    const MARKERS = [REDACTED, HIDDEN_SENTENCE] as const;

    /** @scenario "Trace text for an unknown reader reads as the marker its caller chose" */
    it.each(MARKERS)("writes %s for every hidden value", async (marker) => {
      const [content] = await hide({
        policy: restricting({ input: ADMINS_ONLY }, ["langwatch.user_id"]),
        contents: [{ ...CONTENT, derivedText: "Customer=acme" }],
        marker,
      });

      expect(content).toEqual({
        ...CONTENT,
        input: marker,
        output: marker,
        metadata: { user_id: marker, labels: ["billing"], [marker]: marker },
        derivedText: marker,
      });
    });
  });

  describe("given a trace with files on a project that restricts input", () => {
    const inputRefs = "langwatch.reserved.media_refs.input";
    const outputRefs = "langwatch.reserved.media_refs.output";

    /** @scenario "Trace text for an unknown reader drops the files of hidden content" */
    it("drops both sides' file links, also for a trace that stored no input", async () => {
      const contents = ["Look at this", null].map((input) => ({
        ...CONTENT,
        input,
        metadata: { [inputRefs]: "/api/files/in", [outputRefs]: "/out" },
      }));

      const shown = await hide({ policy: restricting({ input: ADMINS_ONLY }), contents });
      const underTools = await hide({ policy: restricting({ tools: ADMINS_ONLY }), contents });

      expect(shown.map(({ metadata }) => metadata)).toEqual([{}, {}]);
      expect(underTools.map(({ metadata }) => metadata)).toEqual([{}, {}]);
    });
  });

  describe("given a trace that stored empty text on a project that restricts input", () => {
    /** @scenario "Trace text for an unknown reader keeps empty text empty" */
    it("answers the empty text, not the marker", async () => {
      const { app } = appUnder(async () => restricting({ input: ADMINS_ONLY }));

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        marker: REDACTED,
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
        marker: REDACTED,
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
        (["input", "output", "tools", "system"] as const).map((category) =>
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
      expect(shown).toEqual([[expected], [expected], [expected], [expected]]);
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

  describe("given a value of the only restricted side repeated elsewhere in the trace", () => {
    const CARD = "4242424242424242";
    const LINES = [
      { role: "assistant", content: "open the vault" },
      { role: "assistant", content: "done" },
    ].map((message) => JSON.stringify(message));
    const repeated: {
      name: string;
      restricted: "input" | "output";
      content: { input: string; output: string; metadata: Record<string, unknown> };
      value: string;
    }[] = [
      {
        name: "a number inside a JSON input",
        restricted: "input",
        content: {
          input: '{"account_id":99887766,"limit":5}',
          output: "Account 99887766 is closed",
          metadata: { account_id: 99887766 },
        },
        value: "99887766",
      },
      {
        name: "a digits-only message of a JSON input",
        restricted: "input",
        content: {
          input: JSON.stringify([{ role: "user", content: CARD }]),
          output: `card ${CARD} declined`,
          metadata: { card: CARD },
        },
        value: CARD,
      },
      {
        name: "a message of an output with one JSON text per line",
        restricted: "output",
        content: {
          input: "you said: open the vault",
          output: LINES.join("\n"),
          metadata: { note: "open the vault" },
        },
        value: "open the vault",
      },
      {
        name: "a string inside a Python dict output",
        restricted: "output",
        content: {
          input: "you said: open the vault",
          output: "{'content': 'open the vault'}",
          metadata: { note: "open the vault" },
        },
        value: "open the vault",
      },
      {
        name: "a digits-only output",
        restricted: "output",
        content: { input: `is ${CARD} valid?`, output: CARD, metadata: {} },
        value: CARD,
      },
      {
        name: "a JSON input written as a Python dict",
        restricted: "input",
        content: { input: '{"pin": 1234567}', output: "{'pin': 1234567}", metadata: {} },
        value: "1234567",
      },
      {
        name: "a boolean input",
        restricted: "input",
        content: { input: "true", output: "done", metadata: { flag: true } },
        value: "true",
      },
    ];

    /** @scenario "Trace text for an unknown reader shows a value of the hidden side nowhere" */
    it.each(repeated)("shows $name nowhere", async ({ restricted, content, value }) => {
      const shown = await hide({
        policy: restricting({ [restricted]: ADMINS_ONLY }),
        contents: [content],
      });

      expect(shown).toHaveLength(1);
      expect(JSON.stringify(shown)).not.toContain(value);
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
        marker: REDACTED,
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
        marker: REDACTED,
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
        marker: REDACTED,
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
        marker: REDACTED,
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
