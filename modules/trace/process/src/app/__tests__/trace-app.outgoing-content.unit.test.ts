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
import { describe, expect, it, vi } from "vitest";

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

    it("redacts every detail when the input is hidden", async () => {
      const event = await readEvent(restricting({ input: ADMINS_ONLY }));

      expect(event?.event_details).toEqual({ feedback: REDACTED, page: REDACTED });
    });

    it("answers the same event when nothing is restricted", async () => {
      await expect(readEvent(PLATFORM_DEFAULT_DATA_PRIVACY)).resolves.toEqual(EVENT);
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
