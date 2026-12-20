/**
 * @vitest-environment node
 * The PII redaction procedures the online evaluation editor calls, over the real runtime: the
 * permission each one is answered behind.
 * @see modules/data-privacy/specs/pii-redaction-for-evaluators.feature
 */
import { createTrpcRuntime } from "@langwatch/api/trpc";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import { dataPrivacyTrpcTransport } from "../data-privacy.trpc.ts";

type TestContext = { actor: { id: string } | null };

const PROJECT = { projectId: "project-1" };

function mount({
  app,
  permits,
}: {
  app: Partial<DataPrivacyApi>;
  permits: (permission: string) => boolean;
}) {
  const trpc = initTRPC.context<TestContext>().create();
  const router = createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits }),
  }).mount(dataPrivacyTrpcTransport, () => createApiFixture<DataPrivacyApi>(app));
  return router.createCaller({ actor: { id: "user-1" } });
}

async function refusal(promise: Promise<unknown>): Promise<{ code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string };
  }
  throw new Error("the call was not refused");
}

const viewer = (permission: string) => permission === "project:view";
const admin = (permission: string) =>
  permission === "project:view" || permission === "project:manage";

describe("the PII redaction procedures for the evaluator", () => {
  describe("given a project member who may only view the project", () => {
    /** @scenario "The read asks only to view the project" */
    it("is answered the level", async () => {
      const caller = mount({
        permits: viewer,
        app: { getPiiRedactionLevel: async () => "STRICT" },
      });

      expect(await caller.getPiiRedactionLevel(PROJECT)).toEqual({ level: "STRICT" });
    });

    /** @scenario "A member who may not manage the project is refused before anything is written" */
    it("is refused turning redaction on, and nothing is written", async () => {
      const written: string[] = [];
      const caller = mount({
        permits: viewer,
        app: {
          turnOnPiiRedaction: async ({ projectId }) => {
            written.push(projectId);
            return "ESSENTIAL";
          },
        },
      });

      const error = await refusal(caller.turnOnPiiRedaction(PROJECT));

      expect(error.code).toBe("FORBIDDEN");
      expect(written).toEqual([]);
    });
  });

  describe("given a project admin", () => {
    /** @scenario "Turning redaction on asks to manage the project" */
    it("turns redaction on and is answered the level after", async () => {
      const caller = mount({
        permits: admin,
        app: { turnOnPiiRedaction: async () => "ESSENTIAL" },
      });

      expect(await caller.turnOnPiiRedaction(PROJECT)).toEqual({ level: "ESSENTIAL" });
    });
  });

  describe("given a member with no access to the project", () => {
    /** @scenario "The read asks only to view the project" */
    it("is refused the read", async () => {
      const caller = mount({ permits: () => false, app: {} });

      const error = await refusal(caller.getPiiRedactionLevel(PROJECT));

      expect(error.code).toBe("FORBIDDEN");
    });
  });
});
