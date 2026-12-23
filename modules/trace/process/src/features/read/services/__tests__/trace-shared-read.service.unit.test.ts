import type { RateLimitDecision } from "@langwatch/process-stores/members";
import type { ResolveShareInput, ShareApi, ShareWithProject } from "@langwatch/share-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  baseSpanSchema,
  SHARE_MAX_FULL_SPANS,
  TraceNotFoundError,
  TraceWithheldOverPlanError,
  type DerivedTraceEvent,
  type Protections,
  type Span,
  type SpanResourceInfo,
  type TraceApi,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { ownProofAuthorizer } from "../../../../__tests__/support/authorization-proofs.fixture.ts";
import {
  MARKED_SETTINGS,
  ORDINARY_SETTINGS,
} from "../../../../rules/__tests__/trace-tool-step.fixtures.ts";
import { traceReadMapperPorts } from "../../../../rules/trace-read-mapper-ports.rules.ts";
import { TraceSharedReadService } from "../trace-shared-read.service.ts";

const PROJECT_ID = "project-1";
const TRACE_ID = "trace-1";
const CAT = "https://pics.test/cat.png";

function summary({
  computedInput = "the question",
  computedOutput = "the answer",
}: {
  computedInput?: string | undefined;
  computedOutput?: string | undefined;
}): TraceSummaryData {
  return {
    traceId: TRACE_ID,
    spanCount: 1,
    totalDurationMs: 10,
    computedIOSchemaVersion: "2025-12-18",
    computedInput,
    computedOutput,
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: 1.5,
    nonBilledCost: null,
    tokensEstimated: false,
    totalPromptTokenCount: 3,
    totalCompletionTokenCount: 4,
    outputFromRootSpan: true,
    outputSpanEndTimeMs: 10,
    blockedByGuardrail: false,
    rootSpanType: null,
    containsAi: false,
    containsPrompt: false,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    topicId: null,
    subTopicId: null,
    annotationIds: [],
    attributes: { "langwatch.user_id": "end-user-7" },
    traceName: "a trace",
    occurredAt: 1_000,
    createdAt: 1_000,
    updatedAt: 1_000,
    LastEventOccurredAt: 1_000,
  };
}

function share(overrides: Partial<ShareWithProject> = {}): ShareWithProject {
  return {
    id: "share-1",
    token: "token-1",
    resourceType: "TRACE",
    resourceId: TRACE_ID,
    threadId: null,
    projectId: PROJECT_ID,
    userId: null,
    visibility: "PUBLIC",
    expiresAt: null,
    maxViews: null,
    viewCount: 0,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    project: {
      traceSharingEnabled: true,
      team: { organizationId: "org-1", organization: { traceSharingEnabled: true } },
    },
    ...overrides,
  };
}

function span(index: number): Span {
  return baseSpanSchema.parse({
    span_id: `span-${index}`,
    trace_id: TRACE_ID,
    type: "span",
    timestamps: { started_at: 1_000, finished_at: 1_010 },
  });
}

const VISIBLE = { canSee: true, restrictVisibleTo: null };

type Setup = {
  resolved?: ShareWithProject | Error;
  archived?: boolean;
  missingTrace?: boolean;
  withheldTrace?: boolean;
  spans?: Span[];
  resources?: SpanResourceInfo[];
  cached?: unknown;
  refuseKey?: string;
  canSeeCosts?: boolean;
  visibilityCutoffMs?: number;
  canSeeCapturedInput?: boolean;
  canSeeToolCalls?: boolean;
  events?: DerivedTraceEvent[];
  computedInput?: string;
  computedOutput?: string;
};

function setup(options: Setup = {}) {
  const calls = {
    resolve: [] as ResolveShareInput[],
    protections: [] as { userId: string | undefined; publiclyShared: boolean }[],
    limitKeys: [] as string[],
    cached: [] as unknown[],
    cutoffs: [] as (number | null | undefined)[],
    signed: [] as { shareId: string; projectId: string; urls: readonly string[] }[],
  };
  const protections: Protections = {
    canSeeCosts: options.canSeeCosts ?? false,
    canSeeCapturedInput: options.canSeeCapturedInput ?? true,
    canSeeCapturedOutput: true,
    visibilityCutoffMs: options.visibilityCutoffMs ?? null,
    ...(options.canSeeToolCalls === undefined
      ? {}
      : {
          contentCategories: {
            input: VISIBLE,
            output: VISIBLE,
            system: VISIBLE,
            tools: { canSee: options.canSeeToolCalls, restrictVisibleTo: "Admins" },
          },
        }),
  };
  const reads = createApiFixture<TraceApi>({
    readTraceSummary: async (input) => {
      calls.cutoffs.push(input.visibilityCutoffMs);
      if (options.missingTrace) throw new TraceNotFoundError(TRACE_ID);
      if (options.withheldTrace) {
        throw new TraceWithheldOverPlanError({ traceId: TRACE_ID, members: 13, maxMembers: 2 });
      }
      return summary(options);
    },
    readSpanSummaries: async () => [],
    readSpans: async (input) => {
      calls.cutoffs.push(input.visibilityCutoffMs);
      return options.spans ?? [];
    },
    readLangwatchSignals: async () => [],
    readSpanResources: async () => options.resources ?? [],
    readTraceEvents: async () => options.events ?? [],
    readEvaluations: async () => ({}),
  });
  const shareApi = createApiFixture<ShareApi>({
    resolveForViewer: async (input) => {
      calls.resolve.push(input);
      const resolved = options.resolved ?? share();
      if (resolved instanceof Error) throw resolved;
      return resolved;
    },
    findCachedPayload: async () => options.cached,
    cachePayload: async ({ payload }) => {
      calls.cached.push(payload);
    },
    getPictureAddresses: async (input) => {
      calls.signed.push(input);
      return Object.fromEntries(input.urls.map((url) => [url, `/signed/${input.shareId}/${url}`]));
    },
  });
  const service = TraceSharedReadService.create({
    authorize: ownProofAuthorizer,
    reads,
    share: shareApi,
    projects: {
      findById: async () => ({
        name: "Demo",
        slug: "demo",
        language: "python",
        framework: "openai",
        archivedAt: options.archived ? new Date(0) : null,
      }),
    },
    protections: {
      resolve: async (input) => {
        calls.protections.push({ userId: input.userId, publiclyShared: input.publiclyShared });
        return protections;
      },
    },
    rateLimiter: {
      check: async (key): Promise<RateLimitDecision> => {
        calls.limitKeys.push(key);
        return key === options.refuseKey
          ? { allowed: false, retryAfterSeconds: 30 }
          : { allowed: true };
      },
    },
    mappers: traceReadMapperPorts,
  });

  return { service, calls };
}

/** Tool steps an agent wrote into its answer, in layouts beyond one label to a line. */
const STEP_LAYOUTS: [layout: string, text: string][] = [
  [
    "labels on lines of their own",
    "Action:\nlookup\nAction Input:\nacct 4471\nObservation:\nacct 4471",
  ],
  ["numbered labels", "Action 1: lookup\nAction Input 1: acct 4471\nObservation 1: acct 4471"],
  ["labels on one line", "Action: lookup Action Input: acct 4471"],
  ["no input", "Action: lookup\nObservation: acct 4471"],
];

/** A share, for a viewer who cannot see tool calls, of one model step with these attributes. */
async function sharedStep(params: Record<string, unknown>) {
  const { service } = setup({
    canSeeToolCalls: false,
    spans: [
      {
        ...span(0),
        type: "llm",
        input: { type: "text", value: "the question" },
        output: { type: "text", value: "the answer" },
        params,
      },
    ],
  });
  const { header, spansFull } = await service.getSharedTrace(ANONYMOUS);

  return { header, step: spansFull[0] };
}

const ANONYMOUS = { token: "token-1", viewerUserId: null, clientIp: "10.0.0.1", userAgent: "ua" };

describe("TraceSharedReadService", () => {
  describe("when the link is opened too often", () => {
    /**
     * @scenario Opening a shared link too often is refused for a moment
     * @scenario A share link read past its ceiling is refused with the code its copy is written for
     */
    it("refuses once the token's window is spent, before the link is resolved", async () => {
      const { service, calls } = setup({ refuseKey: "sharedTrace:token:token-1" });

      await expect(service.getSharedTrace(ANONYMOUS)).rejects.toMatchObject({
        code: "share_read_rate_limited",
      });
      expect(calls.resolve).toHaveLength(0);
    });

    /** @scenario A share link read past its ceiling is refused with the code its copy is written for */
    it("still answers a different token while one token's window is spent", async () => {
      const { service, calls } = setup({ refuseKey: "sharedTrace:token:token-1" });

      await expect(service.getSharedTrace(ANONYMOUS)).rejects.toMatchObject({
        code: "share_read_rate_limited",
      });
      await expect(
        service.getSharedTrace({ ...ANONYMOUS, token: "token-2", clientIp: null }),
      ).resolves.toBeDefined();

      expect(calls.resolve.map((input) => input.token)).toEqual(["token-2"]);
    });

    it("refuses once the caller's address window is spent", async () => {
      const { service } = setup({ refuseKey: "sharedTrace:ip:10.0.0.1" });

      await expect(service.getSharedTrace(ANONYMOUS)).rejects.toMatchObject({
        code: "share_read_rate_limited",
      });
    });

    it("counts per token only when no address is known", async () => {
      const { service, calls } = setup();

      await service.getSharedTrace({ ...ANONYMOUS, clientIp: null });

      expect(calls.limitKeys).toEqual(["sharedTrace:token:token-1"]);
      expect(calls.resolve[0]?.viewerKey).toBeUndefined();
    });
  });

  describe("when the share cannot be served", () => {
    it("passes the share module's refusal through unchanged", async () => {
      const refusal = Object.assign(new Error("forbidden"), { code: "share_link_forbidden" });
      const { service } = setup({ resolved: refusal });

      await expect(service.getSharedTrace(ANONYMOUS)).rejects.toBe(refusal);
    });

    it.each([
      ["a thread share", { resolved: share({ resourceType: "THREAD" }) }],
      ["an archived project", { archived: true }],
      ["a trace that no longer exists", { missingTrace: true }],
    ])("answers %s like a bad token", async (_case, options: Setup) => {
      const { service } = setup(options);

      await expect(service.getSharedTrace(ANONYMOUS)).rejects.toMatchObject({
        code: "share_link_not_found",
      });
    });

    /** @scenario "A shared link to a withheld trace reads as a missing link" */
    it("answers a trace withheld over plan like a bad token, without the plan counts", async () => {
      const { service } = setup({ withheldTrace: true });

      const failure = await service.getSharedTrace(ANONYMOUS).catch((error: unknown) => error);

      expect(failure).toMatchObject({ code: "share_link_not_found" });
      expect(JSON.stringify(failure)).not.toMatch(/maxMembers/);
    });
  });

  describe("when the link resolves", () => {
    it("resolves an anonymous caller as anonymous with public protections", async () => {
      const { service, calls } = setup();

      await service.getSharedTrace(ANONYMOUS);

      expect(calls.resolve[0]?.viewer).toEqual({ type: "anonymous" });
      expect(calls.resolve[0]?.viewerKey).toMatch(/^[0-9a-f]{32}$/);
      expect(calls.protections).toEqual([{ userId: undefined, publiclyShared: true }]);
    });

    it("resolves a signed-in caller as that user, so scoped links admit members", async () => {
      const { service, calls } = setup();

      await service.getSharedTrace({ ...ANONYMOUS, viewerUserId: "user-1" });

      expect(calls.resolve[0]?.viewer).toEqual({ type: "user", id: "user-1" });
      expect(calls.protections).toEqual([{ userId: "user-1", publiclyShared: true }]);
    });

    it("never discloses the end user behind the trace", async () => {
      const { service } = setup();

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(payload.header.userId).toBeNull();
      expect(payload.project).toEqual({
        id: PROJECT_ID,
        name: "Demo",
        slug: "demo",
        language: "python",
        framework: "openai",
      });
    });

    /** @scenario A shared link never reveals which API key sent the trace */
    it("never discloses the API key that ingested the trace", async () => {
      const attrs = { "service.name": "svc", "langwatch.api_key.id": "key-row-id" };
      const { service } = setup({
        resources: [
          {
            spanId: "s1",
            parentSpanId: null,
            startTimeMs: 0,
            resourceAttributes: attrs,
            scopeName: "x",
            scopeVersion: null,
          },
        ],
      });

      const { resources } = await service.getSharedTrace(ANONYMOUS);

      expect(resources.resourceAttributes).toEqual({ "service.name": "svc" });
      expect(resources.spans[0]?.resourceAttributes).toEqual({ "service.name": "svc" });
    });

    /** @scenario "Resource attributes follow the rules of a trace's attributes" */
    it("hides custom metadata on the resource from a viewer who cannot see tool calls", async () => {
      const captured = { "service.name": "svc", "langwatch.metadata.account": "4471" };
      const read = async (canSeeToolCalls: boolean) => {
        const { service } = setup({
          canSeeToolCalls,
          resources: [
            {
              spanId: "s1",
              parentSpanId: null,
              startTimeMs: 0,
              resourceAttributes: captured,
              scopeName: "x",
              scopeVersion: null,
            },
          ],
        });
        const { resources } = await service.getSharedTrace(ANONYMOUS);

        return [resources.resourceAttributes, resources.spans[0]?.resourceAttributes];
      };
      const hidden = {
        "service.name": "svc",
        "langwatch.metadata.[REDACTED]": "[REDACTED] (visible to Admins)",
      };

      expect(await read(false)).toEqual([hidden, hidden]);
      expect(await read(true)).toEqual([captured, captured]);
    });

    it("shows spend only to a viewer who may see it in-app", async () => {
      const hidden = await setup({ canSeeCosts: false }).service.getSharedTrace(ANONYMOUS);
      const shown = await setup({ canSeeCosts: true }).service.getSharedTrace(ANONYMOUS);

      expect(hidden.header.totalCost).toBeNull();
      expect(shown.header.totalCost).toBe(1.5);
    });

    /** @scenario A shared view cannot see beyond the project's data-retention window */
    it("bounds the summary and span reads by the viewer's visibility window", async () => {
      const { service, calls } = setup({ visibilityCutoffMs: 1_700_000_000_000 });

      await service.getSharedTrace(ANONYMOUS);

      expect(calls.cutoffs).toEqual([1_700_000_000_000, 1_700_000_000_000]);
    });

    /** @scenario A shared link never reveals the surrounding conversation */
    it("answers the trace alone for a trace that belongs to a thread", async () => {
      const { service } = setup({ resolved: share({ threadId: "thread-1" }) });

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(
        Object.keys(payload).filter((key) => /thread|conversation|session/i.test(key)),
      ).toEqual([]);
    });

    describe.each([
      ["hides", false, "[REDACTED] (visible to Admins)"],
      ["shows", true, undefined],
    ])("and the policy %s tool calls from the public", (_does, canSeeToolCalls, placeholder) => {
      const shown = (text: string) => placeholder ?? text;

      /** @scenario "An event keeps only the attributes that carry no content" */
      it("reads an event's content as that allows", async () => {
        const { service } = setup({
          canSeeToolCalls,
          events: [
            {
              spanId: "span-0",
              timestamp: 1_000,
              name: "log",
              attributes: { message: "acct 4471" },
            },
          ],
        });

        const { events } = await service.getSharedTrace(ANONYMOUS);

        expect(events[0]?.attributes.message).toBe(shown("acct 4471"));
      });

      /** @scenario "A failed span's error text is hidden whatever its type" */
      it("reads a span's error text as that allows", async () => {
        const failed = span(0);
        failed.error = { has_error: true, message: "acct 4471 missing", stacktrace: [] };
        const { service } = setup({ spans: [failed], canSeeToolCalls });

        const { spansFull } = await service.getSharedTrace(ANONYMOUS);

        expect(spansFull[0]?.error?.message).toBe(shown("acct 4471 missing"));
      });

      /** @scenario "A trace's input and output are hidden on every list, header and share" */
      it("reads the header's input and output as that allows", async () => {
        const { service } = setup({ canSeeToolCalls });

        const { header } = await service.getSharedTrace(ANONYMOUS);

        expect(header.input).toBe(shown("the question"));
        expect(header.output).toBe(shown("the answer"));
      });
    });

    /** @scenario "An opened trace shows its input and output where one of its steps still shows the same text" */
    it("shows the question a step shows, and hides the answer only a tool returned", async () => {
      const { service } = setup({
        canSeeToolCalls: false,
        spans: [
          { ...span(0), input: { type: "text", value: "the question" } },
          baseSpanSchema.parse({
            ...span(1),
            type: "tool",
            output: { type: "text", value: "the answer" },
          }),
        ],
      });

      const { header } = await service.getSharedTrace(ANONYMOUS);

      expect(header.input).toBe("the question");
      expect(header.output).toBe("[REDACTED] (visible to Admins)");
    });

    /** @scenario "Tool data shaped like a chat message is hidden" */
    it.each([
      ["input", { tool_input: { role: "user", content: "acct 4471" } }],
      ["result", { tool_result: { role: "user", content: "acct 4471" } }],
      ["steps", { intermediate_steps: [[{ role: "user", content: "acct 4471" }]] }],
    ])("hides a tool's %s shaped like a message, on the step and header", async (_as, value) => {
      const { service } = setup({
        canSeeToolCalls: false,
        computedInput: "acct 4471",
        computedOutput: "acct 4471",
        spans: [
          { ...span(0), input: { type: "json", value }, output: { type: "json", value } },
          {
            ...span(1),
            input: { type: "text", value: JSON.stringify(value) },
            output: { type: "text", value: JSON.stringify(value) },
          },
        ],
      });

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(payload.header.input).toBe("[REDACTED] (visible to Admins)");
      expect(payload.header.output).toBe("[REDACTED] (visible to Admins)");
      expect(JSON.stringify(payload)).not.toContain("acct 4471");
    });

    /** @scenario "A tool call an agent writes as labelled steps is hidden" */
    it.each(STEP_LAYOUTS)("hides tool steps written into an answer with %s", async (_as, text) => {
      const spans: Span[] = [{ ...span(0), output: { type: "text", value: text } }];
      const outside = setup({ canSeeToolCalls: false, computedOutput: text, spans });
      const inside = setup({ canSeeToolCalls: true, computedOutput: text, spans });

      const hidden = await outside.service.getSharedTrace(ANONYMOUS);
      const shown = await inside.service.getSharedTrace(ANONYMOUS);

      expect(hidden.header.output).toBe("[REDACTED] (visible to Admins)");
      expect(JSON.stringify(hidden)).not.toContain("4471");
      expect(shown.header.output).toBe(text);
      expect(shown.spansFull[0]?.output).toBe(text);
    });

    /** @scenario "A tool call an agent writes as text is hidden" */
    it("shows an ordinary answer that uses a step's label", async () => {
      const text = "To do:\n- Action: call the customer\n- Action 2: email the invoice";
      const { service } = setup({
        canSeeToolCalls: false,
        computedOutput: text,
        spans: [{ ...span(0), output: { type: "text", value: text } }],
      });

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(payload.header.output).toBe(text);
      expect(payload.spansFull[0]?.output).toBe(text);
    });

    /** @scenario "A step that only mentions a tool still shows its text" */
    it.each(ORDINARY_SETTINGS)("shows the text of a step with %s", async (_what, params) => {
      const shown = { input: "the question", output: "the answer" };

      expect(await sharedStep(params)).toMatchObject({ header: shown, step: shown });
    });

    /** @scenario "A step that names its tool is a tool call whatever its type" */
    it.each(MARKED_SETTINGS)("hides the text of a step with %s", async (_what, params) => {
      const placeholder = "[REDACTED] (visible to Admins)";
      const hidden = { input: placeholder, output: placeholder };

      expect(await sharedStep(params)).toMatchObject({ header: hidden, step: hidden });
    });

    /** @scenario A very large trace shares its timeline without every step's detail */
    it("caps per-span detail and says so", async () => {
      const spans = Array.from({ length: SHARE_MAX_FULL_SPANS + 1 }, (_, index) => span(index));
      const { service } = setup({ spans });

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(payload.isSpanDetailTruncated).toBe(true);
      expect(payload.spansFull).toHaveLength(SHARE_MAX_FULL_SPANS);
    });

    /** @scenario "A shared trace hands its viewer a short-lived signed address for each outside picture" */
    it("hands a signed proxy address, minted for this share, for each outside address it shows", async () => {
      const { service, calls } = setup({ computedInput: `look at ![a cat](${CAT})` });

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(payload.imageProxyUrls).toEqual({ [CAT]: `/signed/share-1/${CAT}` });
      expect(calls.signed).toEqual([{ shareId: "share-1", projectId: PROJECT_ID, urls: [CAT] }]);
    });

    /** @scenario "A shared trace hands its viewer a short-lived signed address for each outside picture" */
    it("signs no address in content the viewer may not see", async () => {
      const { service } = setup({
        computedInput: `look at ![a cat](${CAT})`,
        canSeeCapturedInput: false,
      });

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(payload.imageProxyUrls).toEqual({});
    });

    it("caches the built payload after authorization", async () => {
      const { service, calls } = setup();

      const payload = await service.getSharedTrace(ANONYMOUS);

      expect(calls.cached).toEqual([payload]);
    });

    it("rebuilds rather than replaying a cached entry today's contract rejects", async () => {
      const { service, calls } = setup({ cached: { stale: true } });

      await service.getSharedTrace(ANONYMOUS);

      expect(calls.cached).toHaveLength(1);
    });
  });
});
