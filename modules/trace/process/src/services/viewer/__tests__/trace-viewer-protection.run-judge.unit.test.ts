/**
 * A scenario run's judge reads its own run's trace as the project's Admins see it (ADR-229).
 * @see specs/scenarios/judge-reads-own-run-trace.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type DataPrivacyApi,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { PlanProvider } from "@langwatch/entitlement-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Protections, Span } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applySpanProtections } from "../../../features/read/rules/trace-read-redaction.rules.ts";
import { TraceViewerProtectionService } from "../../trace-viewer-protection.service.ts";

function resolveAsAdmins(policy: ResolvedDataPrivacy | Error) {
  return TraceViewerProtectionService.create({
    authz: createApiFixture<AuthzApi>({}),
    projects: createApiFixture<ProjectApi>({ findWithTeam: async () => null }),
    plans: createApiFixture<PlanProvider>({}),
    dataPrivacy: createApiFixture<DataPrivacyApi>({
      getResolvedForProjects: async () => {
        if (policy instanceof Error) throw policy;
        return policy;
      },
    }),
    fallbackVisibilityDays: 30,
    logger: createTestLogger().logger,
  }).resolveAsAdmins({ projectId: "project-1" });
}

describe("TraceViewerProtectionService.resolveAsAdmins", () => {
  describe("given input restricted to no one and output restricted to Admins", () => {
    /** @scenario "Content restricted to no one stays hidden from the judge" */
    it("hides the input and shows the output", async () => {
      const protections = await resolveAsAdmins({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        categories: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
          input: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE } },
          output: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE, admins: true } },
        },
      });

      expect(protections.canSeeCapturedInput).toBe(false);
      expect(protections.capturedInputVisibleTo).toBe("no one");
      expect(protections.canSeeCapturedOutput).toBe(true);
    });
  });

  describe("given tool calls dropped by a rule newer than the trace", () => {
    /** @scenario "The placeholder of a dropped category names no audience" */
    it("reads a tool call stored before the rule as visible to no one", async () => {
      const protections = await resolveAsAdmins({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        categories: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
          tools: { disposition: "drop", audience: { ...EMPTY_AUDIENCE } },
        },
      });
      const span = {
        span_id: "s-1",
        trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
        parent_id: null,
        type: "tool",
        timestamps: { started_at: Date.now(), finished_at: Date.now() },
        input: { type: "text", value: "account 4471" },
      } as Span;

      const read = applySpanProtections({ span, protections, redactions: new Set() });

      expect(protections.contentCategories?.tools).toEqual({
        canSee: false,
        restrictVisibleTo: "no one",
      });
      expect(protections.contentCategories?.input.restrictVisibleTo).toBeNull();
      expect(read.input).toEqual({ type: "text", value: "[REDACTED] (visible to no one)" });
    });
  });

  describe("given content restricted to the Members role or a group only", () => {
    it("keeps it hidden, as it is from an Admin", async () => {
      const protections = await resolveAsAdmins({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        categories: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
          input: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE, members: true } },
          output: {
            disposition: "restrict",
            audience: { ...EMPTY_AUDIENCE, groupIds: ["group-1"] },
          },
        },
      });

      expect(protections.canSeeCapturedInput).toBe(false);
      expect(protections.canSeeCapturedOutput).toBe(false);
    });
  });

  describe("given the judge's view, which hides a conversation carrying hidden turns", () => {
    /** @scenario "Hidden system or tool turns hide the judge's whole conversation" */
    it("replaces a stringified Anthropic payload with the placeholder, wherever it rides", () => {
      const hidden = { canSee: false, restrictVisibleTo: "no one" };
      const judgeView: Protections = {
        canSeeCapturedInput: false,
        canSeeCapturedOutput: false,
        contentCategories: { input: hidden, output: hidden, system: hidden, tools: hidden },
      };
      const anthropic = JSON.stringify({
        system: "secret instructions",
        messages: [
          { role: "user", content: [{ type: "text", text: "What is the weather?" }] },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "c-1", name: "weather", input: {} }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "c-1", content: "secret result" }],
          },
        ],
      });
      const span = {
        span_id: "s-1",
        trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
        parent_id: null,
        type: "llm",
        timestamps: { started_at: Date.now(), finished_at: Date.now() },
        input: { type: "text", value: anthropic },
        output: { type: "text", value: anthropic },
        params: {
          gen_ai: {
            input: { messages: anthropic },
            output: { messages: anthropic },
            request: { model: "claude" },
          },
        },
      } as Span;

      const read = applySpanProtections({
        span,
        protections: judgeView,
        redactions: new Set(),
      });

      expect(read.input).toEqual({ type: "text", value: "[REDACTED]" });
      expect(read.output).toEqual({ type: "text", value: "[REDACTED]" });
      expect(read.params).toEqual({
        gen_ai: {
          input: { messages: "[REDACTED] (visible to no one)" },
          output: { messages: "[REDACTED] (visible to no one)" },
          request: { model: "claude" },
        },
      });
    });
  });

  describe("when the privacy policy cannot be resolved", () => {
    it("hides every captured category", async () => {
      const protections = await resolveAsAdmins(new Error("policy store down"));

      expect(protections.canSeeCapturedInput).toBe(false);
      expect(protections.canSeeCapturedOutput).toBe(false);
      expect(protections.hiddenAttributes).toEqual([
        { pattern: "*", visibleTo: "members of this project" },
      ]);
    });
  });
});
