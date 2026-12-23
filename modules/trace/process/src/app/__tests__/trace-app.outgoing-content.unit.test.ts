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
    it.each(["Look at this", null])("drops the input's file links, input %j", async (input) => {
      const { app } = appUnder(async () => restricting({ input: ADMINS_ONLY }));

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [
          { ...CONTENT, input, metadata: { [inputRefs]: "/api/files/in", [outputRefs]: "/out" } },
        ],
      });

      expect(content?.metadata).toEqual({ [outputRefs]: "/out" });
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

    /** @scenario "Trace text for an unknown reader hides an event that quotes a step's hidden output" */
    it("redacts a detail that quotes the output of a step when only the output is hidden", async () => {
      const quoting = {
        ...CONTENT,
        trackedEvents: [
          {
            ...EVENT,
            event_details: { feedback: "it said: refund Ann in full", page: "checkout" },
          },
        ],
        spans: [
          {
            span_id: "span-1",
            trace_id: "trace-1",
            type: "tool",
            timestamps: { started_at: 1, finished_at: 2 },
            input: { type: "text", value: "look up the order" },
            output: { type: "text", value: "refund Ann in full" },
          },
        ],
      };
      const read = async (policy: ResolvedDataPrivacy) =>
        appUnder(async () => policy).app.hideRestrictedContent({
          projectId: PROJECT,
          contents: [quoting],
        });

      const [hidden] = await read(restricting({ output: ADMINS_ONLY }));

      expect(hidden?.trackedEvents[0]?.event_details).toEqual({
        feedback: REDACTED,
        page: "checkout",
      });
      await expect(read(PLATFORM_DEFAULT_DATA_PRIVACY)).resolves.toEqual([quoting]);
    });

    it("redacts every detail when the input is hidden", async () => {
      const event = await readEvent(restricting({ input: ADMINS_ONLY }));

      expect(event?.event_details).toEqual({ feedback: REDACTED, page: REDACTED });
    });

    it("answers the same event when nothing is restricted", async () => {
      await expect(readEvent(PLATFORM_DEFAULT_DATA_PRIVACY)).resolves.toEqual(EVENT);
    });
  });

  describe("given a trace whose input and output quote each other", () => {
    const SECRET = "refund Ann in full";
    const QUOTE = `it said: ${SECRET}`;
    const stepWith = (text: { input: string; output: string }) => ({
      span_id: "span-1",
      trace_id: "trace-1",
      type: "tool" as const,
      timestamps: { started_at: 1, finished_at: 2 },
      input: { type: "text" as const, value: text.input },
      output: { type: "text" as const, value: text.output },
    });
    const read = async (policy: ResolvedDataPrivacy, content: TraceOutgoingContent) => {
      const [shown] = await appUnder(async () => policy).app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [content],
      });
      return shown;
    };
    const SIDES = [
      { hidden: "output", visible: "input" },
      { hidden: "input", visible: "output" },
    ] as const;

    /** @scenario "Trace text for an unknown reader hides visible text that quotes hidden text" */
    it.each(SIDES)(
      "redacts the $visible that quotes the trace's own hidden $hidden",
      async ({ hidden, visible }) => {
        const content = { ...CONTENT, [hidden]: SECRET, [visible]: QUOTE };

        const shown = await read(restricting({ [hidden]: ADMINS_ONLY }), content);

        expect(shown?.[visible]).toBe(REDACTED);
      },
    );

    it.each(SIDES)(
      "redacts the $visible that quotes a step's hidden $hidden",
      async ({ hidden, visible }) => {
        const step = stepWith({ input: "look up", output: "found it", [hidden]: SECRET });
        const content = { ...CONTENT, [visible]: QUOTE, spans: [step] };

        const shown = await read(restricting({ [hidden]: ADMINS_ONLY }), content);

        expect(shown?.[visible]).toBe(REDACTED);
      },
    );

    it("answers the same text, spacing included, when nothing is restricted", async () => {
      const content = {
        ...CONTENT,
        input: `{ "question":  "${SECRET}" }`,
        output: SECRET,
        spans: [stepWith({ input: SECRET, output: SECRET })],
      };

      await expect(read(PLATFORM_DEFAULT_DATA_PRIVACY, content)).resolves.toEqual(content);
    });
  });

  describe("given a project that restricts an attribute and tool calls", () => {
    /** @scenario "Trace text for an unknown reader hides restricted attributes and tool turns" */
    it("redacts the metadata those attributes became and drops the tool turns", async () => {
      const { app } = appUnder(async () =>
        restricting({ tools: ADMINS_ONLY }, ["metadata.account", "langwatch.user_id"]),
      );
      const question = { role: "user", content: "What is my balance?" };

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [
          {
            ...CONTENT,
            input: JSON.stringify([question, { role: "tool", content: "balance: 12" }]),
          },
        ],
      });

      expect(content?.metadata).toEqual({
        account: expect.stringContaining(REDACTED),
        user_id: expect.stringContaining(REDACTED),
        labels: ["billing"],
      });
      expect(JSON.stringify(content)).not.toContain("balance: 12");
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
    it.each(SOURCES)(
      "redacts $field, filled from $attribute on the $on",
      async ({ attribute, on, field, pattern = attribute }) => {
        const held: NormalizedSpan["spanAttributes"] = { [attribute]: STORED };
        const span = {
          spanAttributes: on === "span" ? held : {},
          resourceAttributes: on === "resource" ? held : {},
        } as NormalizedSpan;
        const metadata = mapAttributesToMetadata(extractTraceSpanAttributes(span), null, null);
        const { app } = appUnder(async () => restricting({}, [pattern]));

        const [content] = await app.hideRestrictedContent({
          projectId: PROJECT,
          contents: [{ metadata }],
        });

        expect(JSON.stringify(metadata[field])).toContain(STORED);
        expect(content?.metadata[field]).toEqual(expect.stringContaining(REDACTED));
        expect(JSON.stringify(content)).not.toContain(STORED);
      },
    );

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
    it.each([
      "session.id",
      "langwatch.session.id",
      "pi.session.id",
      "gcp.vertex.agent.session_id",
      "thread.id",
      "conversation.id",
    ])("redacts thread_id when %s is restricted", async (pattern) => {
      const metadata: Record<string, unknown> = { account: "acc-42", thread_id: "session-9" };
      const { app } = appUnder(async () => restricting({}, [pattern]));

      const [content] = await app.hideRestrictedContent({
        projectId: PROJECT,
        contents: [{ metadata }],
      });

      expect(content?.metadata).toEqual({
        account: "acc-42",
        thread_id: expect.stringContaining(REDACTED),
      });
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
    it.each(["gen_ai.request.model", "gen_ai.response.model", "gen_ai.*"])(
      "redacts them when %s is restricted",
      async (pattern) => {
        await expect(readModels([pattern])).resolves.toEqual([REDACTED]);
      },
    );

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
    it("answers the same text", async () => {
      const { app } = appUnder(async () => PLATFORM_DEFAULT_DATA_PRIVACY);

      await expect(
        app.hideRestrictedContent({ projectId: PROJECT, contents: [CONTENT] }),
      ).resolves.toEqual([CONTENT]);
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
