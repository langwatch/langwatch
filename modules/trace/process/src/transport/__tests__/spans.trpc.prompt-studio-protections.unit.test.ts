/**
 * @vitest-environment node
 * The playground's span read applies the viewer's protections, from a link naming the trace
 * and from one naming only the span.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import { createTrpcRuntime } from "@langwatch/api/trpc";
import type { Authorization } from "@langwatch/authorization";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import type { CategoryVisibility, Protections } from "@langwatch/trace-contract";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { createTraceAppHarness } from "../../app/__tests__/support/trace-app.harness.ts";
import type { TraceAppDependencies } from "../../app/trace.app.ts";
import { createInitState } from "../../eventing/__tests__/trace-summary-test.fixtures.ts";
import {
  derivePromptStudioSpan,
  promptStudioRowFromStoredSpan,
} from "../../features/legacy/rules/trace-legacy-prompt-studio-span.rules.ts";
import { TraceSummaryService } from "../../features/read/services/trace-summary-read.service.ts";
import { MemoryTraceSummaryRepository } from "../../repositories/memory/memory.trace-summary.repository.ts";
import type { StoredTraceSpan } from "../../repositories/span-storage.repository.ts";
import { spansTrpcTransport } from "../spans.trpc.ts";

type TestContext = { actor: { id: string } };

const PROJECT = "project-plain";
const TRACE_ID = "trace-1";
const SPAN_ID = "llm-1";
const OCCURRED_AT = 1_000;
const TOOL_RESULT = "balance 9120 on account 4471";
const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

/** A failed model call whose conversation carries a tool result. */
const llmSpan: StoredTraceSpan = {
  spanId: SPAN_ID,
  traceId: TRACE_ID,
  parentSpanId: null,
  name: "llm",
  spanAttributes: {
    "langwatch.span.type": "llm",
    "gen_ai.request.model": "gpt-5",
    "langwatch.prompt.variables": JSON.stringify({ question: "what is my balance?" }),
    "langwatch.input": JSON.stringify([
      { role: "system", content: "you are a bank assistant" },
      { role: "user", content: "what is my balance?" },
      { role: "tool", tool_call_id: "call-1", content: TOOL_RESULT },
    ]),
    "langwatch.output": JSON.stringify([{ role: "assistant", content: "you have funds" }]),
  },
  startTimeUnixMs: OCCURRED_AT,
  endTimeUnixMs: OCCURRED_AT + 50,
  durationMs: 50,
  statusCode: 2,
  statusMessage: `could not format '${TOOL_RESULT}'`,
};

function protectionsWith({
  input = visible,
  tools,
}: {
  input?: CategoryVisibility;
  tools: CategoryVisibility;
}): Protections {
  return {
    canSeeCapturedInput: input.canSee,
    canSeeCapturedOutput: true,
    contentCategories: { input, output: visible, system: visible, tools },
  };
}

async function callerWith({ protections }: { protections: Protections }) {
  const repository = MemoryTraceSummaryRepository.create();
  await repository.upsert({ ...createInitState(), traceId: TRACE_ID }, PROJECT);
  const app = createTraceAppHarness({
    traces: {
      summary: TraceSummaryService.create({ repository }),
      spans: createApiFixture<TraceAppDependencies["traces"]["spans"]>({
        findStoredSpansByTraceId: async ({ traceId }) => (traceId === TRACE_ID ? [llmSpan] : []),
      }),
      // As the legacy ClickHouse read: the trace's stored rows, derived under the protections.
      read: createApiFixture<TraceAppDependencies["traces"]["read"]>({
        findSpanForPromptStudio: async ({ spanId, protections: viewer }) =>
          derivePromptStudioSpan({
            rows: [promptStudioRowFromStoredSpan(llmSpan)],
            spanId,
            protections: viewer as Protections,
          }) ?? null,
      }),
    },
    protections: createApiFixture<NonNullable<TraceAppDependencies["protections"]>>({
      resolve: async () => protections,
    }),
  });

  const trpc = initTRPC.context<TestContext>().create();
  const base = trpcTestMembers<TestContext>();
  const authorization: Authorization = ownProof({ projectId: PROJECT });
  const members = trpcTestMembers<TestContext>({
    overrides: {
      authorization: {
        forRequest: (request) => ({
          ...base.authorization.forRequest(request),
          authorization: async () => authorization,
        }),
      },
    },
  });
  return createTrpcRuntime<TestContext>({ root: trpc, procedure: trpc.procedure, members })
    .mount(spansTrpcTransport, () => app)
    .createCaller({ actor: { id: "dave" } });
}

/** The span from a link naming its trace, and from one naming only the span. */
async function openBothWays({ protections }: { protections: Protections }) {
  const caller = await callerWith({ protections });
  const named = await caller.getForPromptStudio({
    projectId: PROJECT,
    spanId: SPAN_ID,
    traceId: TRACE_ID,
    occurredAtMs: OCCURRED_AT,
  });
  const spanOnly = await caller.getForPromptStudio({ projectId: PROJECT, spanId: SPAN_ID });
  return [named, spanOnly] as const;
}

describe("given dave may read input and output but cannot see tool calls", () => {
  describe("when dave opens the model call in the prompt studio", () => {
    /** @scenario "The prompt-studio span read hides tool calls from a viewer who cannot see them" */
    it("reads each tool result as the placeholder, from either link", async () => {
      const spans = await openBothWays({ protections: protectionsWith({ tools: hidden }) });

      for (const span of spans) {
        expect(JSON.stringify(span)).not.toContain(TOOL_RESULT);
        expect(span.messages.find((message) => message.role === "tool")?.content).toBe(PLACEHOLDER);
      }
    });

    /** @scenario "The prompt-studio span read hides tool calls from a viewer who cannot see them" */
    it("reads the error text as the placeholder and keeps the rest", async () => {
      const spans = await openBothWays({ protections: protectionsWith({ tools: hidden }) });

      for (const span of spans) {
        expect(span.error).toEqual({ has_error: true, message: PLACEHOLDER, stacktrace: [] });
        expect(span.messages.map((message) => message.content)).toContain("what is my balance?");
        expect(span.llmConfig.model).toBe("gpt-5");
      }
    });
  });
});

describe("given a viewer who may read input, output and tool calls", () => {
  describe("when the viewer opens the model call in the prompt studio", () => {
    /** @scenario "The prompt-studio span read hides tool calls from a viewer who cannot see them" */
    it("reads the conversation and error text as captured, from either link", async () => {
      const spans = await openBothWays({ protections: protectionsWith({ tools: visible }) });

      for (const span of spans) {
        expect(span.messages.find((message) => message.role === "tool")?.content).toBe(TOOL_RESULT);
        expect(span.error?.message).toBe(`could not format '${TOOL_RESULT}'`);
      }
    });
  });
});

describe("given dave cannot read captured input", () => {
  describe("when dave opens the model call in the prompt studio", () => {
    /** @scenario "The prompt-studio span read withholds the conversation from a viewer who cannot read it" */
    it("withholds the messages, system prompt, prompt variables and error text", async () => {
      const spans = await openBothWays({
        protections: protectionsWith({ input: hidden, tools: visible }),
      });

      for (const span of spans) {
        expect(span.messages).toEqual([]);
        expect(span.llmConfig).not.toHaveProperty("systemPrompt");
        expect(span.promptVariables).toBeNull();
        expect(span.error?.message).not.toContain(TOOL_RESULT);
        expect(span.llmConfig.model).toBe("gpt-5");
      }
    });
  });
});
