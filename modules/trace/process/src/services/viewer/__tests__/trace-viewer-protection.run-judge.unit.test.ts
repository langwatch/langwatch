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
import type { Span } from "@langwatch/trace-contract";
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

  describe("given system turns restricted to no one and tool calls to a group only", () => {
    /** @scenario "Restricted turns inside the run's conversation stay hidden from the judge" */
    it("strips those turns from the span's conversation and keeps the permitted ones", async () => {
      const protections = await resolveAsAdmins({
        ...PLATFORM_DEFAULT_DATA_PRIVACY,
        categories: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
          input: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE, admins: true } },
          system: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE } },
          tools: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE, groupIds: ["g-1"] } },
        },
      });
      const conversation = [
        { role: "system", content: "secret instructions" },
        { role: "user", content: "What is the weather?" },
        {
          role: "assistant",
          content: "Checking",
          tool_calls: [
            { id: "c-1", type: "function", function: { name: "weather", arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: "c-1", content: "secret tool result" },
      ];
      const permitted = [
        { role: "user", content: "What is the weather?" },
        { role: "assistant", content: "Checking" },
      ];
      const span = {
        span_id: "s-1",
        trace_id: "4bf92f3577b34da6a3ce929d0e0e4736",
        parent_id: null,
        type: "llm",
        timestamps: { started_at: Date.now(), finished_at: Date.now() },
        input: { type: "chat_messages", value: conversation },
        params: { gen_ai: { input: { messages: JSON.stringify(conversation) } } },
      } as Span;

      const read = applySpanProtections(span, protections, new Set());

      expect(protections.canSeeCapturedInput).toBe(true);
      expect(read.input).toEqual({ type: "chat_messages", value: permitted });
      expect(read.params).toEqual({ gen_ai: { input: { messages: JSON.stringify(permitted) } } });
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
