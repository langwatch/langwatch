/**
 * @vitest-environment node
 * Ask AI on the trace module: the project's `traces.ai_search` model answers,
 * and a process composed without a model refuses by name.
 * @see modules/trace/specs/trace-ai-search.feature
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import type { TraceAppDependencies } from "../trace.app.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT_ID = "project-1";
const ASK = {
  projectId: PROJECT_ID,
  authorization: ownProof({ projectId: PROJECT_ID }),
  protections: { canSeeCapturedInput: true, canSeeCapturedOutput: true },
  prompt: "traces with errors",
  timeRange: { from: 1_000, to: 2_000 },
};

function facetList() {
  return createApiFixture<TraceAppDependencies["traces"]["list"]>({
    getFacetValues: async () => ({ values: [{ value: "error", count: 4 }], totalDistinct: 1 }),
  });
}

describe("given a trace module with the project's AI search model", () => {
  /** @scenario "Ask AI answers a query the explorer applies" */
  it("answers the model's query to apply, asked on the traces.ai_search feature", async () => {
    const generateStructured = vi.fn<ModelProviderApi["generateStructured"]>(async () => ({
      kind: "apply_query",
      query: "status:error",
    }));
    const app = createTraceAppHarness({
      models: createApiFixture<ModelProviderApi>({ generateStructured }),
      traces: { list: facetList() },
    });

    await expect(app.aiAction(ASK)).resolves.toEqual({
      ok: true,
      kind: "apply_query",
      query: "status:error",
    });
    expect(generateStructured).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: PROJECT_ID,
        featureKey: "traces.ai_search",
        prompt: "traces with errors",
      }),
    );
  });
});

describe("given a stored error message that quotes a failed tool call", () => {
  const TOOL_ERROR_TEXT = "acct 4471 missing";
  const protectionsFor = (canSeeTools: boolean): Protections => {
    const visible = { canSee: true, restrictVisibleTo: null };
    return {
      ...ASK.protections,
      contentCategories: {
        input: visible,
        output: visible,
        system: visible,
        tools: canSeeTools ? visible : { canSee: false, restrictVisibleTo: "Admins" },
      },
    };
  };

  /** The system prompt the model is sent when this viewer asks AI for a query. */
  async function promptSentFor(protections: Protections) {
    const generateText = vi.fn<ModelProviderApi["generateText"]>(async () => ({
      text: "status:error",
    }));
    const app = createTraceAppHarness({
      models: createApiFixture<ModelProviderApi>({ generateText }),
      traces: {
        list: createApiFixture<TraceAppDependencies["traces"]["list"]>({
          getFacetValues: async ({ facetKey }) =>
            facetKey === "errorMessage"
              ? { values: [{ value: TOOL_ERROR_TEXT, count: 1 }], totalDistinct: 1 }
              : { values: [], totalDistinct: 0 },
        }),
      },
    });
    await app.aiQuery({ ...ASK, protections });
    return generateText.mock.calls[0]?.[0].system;
  }

  describe("when a viewer who cannot see tool calls asks for a query", () => {
    /** @scenario "AI search never shows the model a facet value the viewer may not list" */
    it("sends the model a prompt without the error text", async () => {
      expect(await promptSentFor(protectionsFor(false))).not.toContain(TOOL_ERROR_TEXT);
    });
  });

  describe("when a viewer who can see tool calls asks for a query", () => {
    /** @scenario "AI search never shows the model a facet value the viewer may not list" */
    it("sends the model a prompt sampling the error text", async () => {
      expect(await promptSentFor(protectionsFor(true))).toContain(TOOL_ERROR_TEXT);
    });
  });
});

describe("given a trace module composed with no model seam", () => {
  /** @scenario "A process composed without a model refuses AI search by name" */
  it("refuses Ask AI with service_unavailable", () => {
    const app = createTraceAppHarness({ traces: { list: facetList() } });

    expect(() => app.aiAction(ASK)).toThrow(
      expect.objectContaining({ code: "service_unavailable" }),
    );
  });
});
