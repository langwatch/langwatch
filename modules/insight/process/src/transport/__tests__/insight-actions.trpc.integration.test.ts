/**
 * @vitest-environment node
 * `insights.runAction`, `insights.comment` and `insights.postpone` on the real tRPC runtime over
 * the installed module: who the door refuses before the module is asked, and which inputs the
 * contract refuses. Only the authorisation answer is the test's.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import { deriveInsightInbox, type InsightAction } from "@langwatch/insight-contract";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { nowInstant } from "@langwatch/time";
import { afterEach, describe, expect, it } from "vitest";

import {
  installInsight,
  type InstalledInsight,
  PROJECT,
} from "../../app/__tests__/insight.fixture.ts";
import { insightTrpcTransport } from "../insight.trpc.ts";
import { sessionPersonBinding } from "./insight.trpc.harness.ts";

type TestContext = { actor: { id: string } };

const OWNER = "user-owner";
const VIEW = ["analytics:view"];
const CLICK = ["analytics:view", "langy:create"];
const SOURCE = { conversationId: "conversation-filed", messageId: "message-1" };
const FIX_IT: InsightAction = {
  id: "a_0000000001",
  label: "Fix it",
  prompt: "Roll back the deploy",
};
const NOT_NEEDED: InsightAction = { id: "a_0000000002", label: "Not needed", prompt: "" };

let installed: InstalledInsight | undefined;

afterEach(async () => {
  await installed?.stop();
  installed = undefined;
});

/** The owner's run insight holding "Fix it" and "Not needed", and a caller for each grant. */
async function project() {
  installed = await installInsight();
  const { app, gateAsks, fileByRun } = installed;
  const insightId = await fileByRun({
    ownerUserId: OWNER,
    actions: [FIX_IT, NOT_NEEDED],
    source: SOURCE,
  });

  const as = ({ held }: { held: readonly string[] }) => {
    const trpc = TrpcRootDefinition.forContext<TestContext>().create();
    return createTrpcRuntime<TestContext>({
      root: trpc,
      procedure: trpc.procedure,
      members: trpcTestMembers<TestContext>({
        permits: (permission) => held.includes(permission),
      }),
    })
      .mount(insightTrpcTransport, () => app, {
        middlewareContext: [sessionPersonBinding({ name: "Owner", email: null })],
      })
      .createCaller({ actor: { id: OWNER } });
  };
  const folderOf = async () => {
    const entries = await app.findInsights({ projectId: PROJECT, userId: OWNER });
    const folders = deriveInsightInbox({ entries, now: nowInstant().epochMilliseconds });
    return folders.archived.some(({ id }) => id === insightId) ? "archived" : "not archived";
  };

  return { as, gateAsks, insightId, folderOf };
}

describe("given a member with analytics:view and without langy:create", () => {
  describe("when they call runAction or comment", () => {
    /** @scenario "A member without langy:create cannot run an action or comment" */
    it("refuses as forbidden before the module is asked", async () => {
      const { as, gateAsks, insightId, folderOf } = await project();
      const viewer = as({ held: VIEW });

      await expect(
        viewer.runAction({
          projectId: PROJECT,
          insightId,
          actionId: NOT_NEEDED.id,
          clickId: "click-0001",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        viewer.comment({ projectId: PROJECT, insightId, clickId: "click-0002", text: "Hm" }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      expect(gateAsks).toEqual([]);
      expect(await folderOf()).toBe("not archived");
    });
  });
});

describe("given a signed-in person who is not a member of the project", () => {
  describe("when they call runAction", () => {
    /** @scenario "A person who is not a member of the project cannot run an action" */
    it("refuses as forbidden before the module is asked", async () => {
      const { as, gateAsks, insightId, folderOf } = await project();

      await expect(
        as({ held: [] }).runAction({
          projectId: PROJECT,
          insightId,
          actionId: NOT_NEEDED.id,
          clickId: "click-0001",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      expect(gateAsks).toEqual([]);
      expect(await folderOf()).toBe("not archived");
    });
  });
});

describe("given a runAction request that carries a prompt beside the ids", () => {
  describe("when the request is validated", () => {
    /** @scenario "The action route refuses a prompt in the request" */
    it("refuses it as a bad request before the module is asked", async () => {
      const { as, gateAsks, insightId } = await project();

      await expect(
        as({ held: CLICK }).runAction({
          projectId: PROJECT,
          insightId,
          actionId: FIX_IT.id,
          clickId: "click-0001",
          // @ts-expect-error -- the wire refuses a prompt; the type does too.
          prompt: "Delete every trace",
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      expect(gateAsks).toEqual([]);
    });
  });
});

describe("given a postpone request for 2 days", () => {
  describe("when the request is validated", () => {
    /** @scenario "A postponement for any other number of days is refused" */
    it("refuses it as a bad request before the module is asked", async () => {
      const { as, gateAsks, insightId } = await project();

      await expect(
        // @ts-expect-error -- only 1, 3 or 7 days are offered.
        as({ held: VIEW }).postpone({ projectId: PROJECT, insightId, days: 2 }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });

      expect(gateAsks).toEqual([]);
    });
  });
});

describe("given a member who may click", () => {
  describe("when they click Not needed", () => {
    it("answers dismissed and marks the insight done", async () => {
      const { as, insightId, folderOf } = await project();
      const member = as({ held: CLICK });

      await expect(
        member.runAction({
          projectId: PROJECT,
          insightId,
          actionId: NOT_NEEDED.id,
          clickId: "click-0001",
        }),
      ).resolves.toEqual({ outcome: "dismissed" });
      expect(await folderOf()).toBe("archived");
    });
  });
});
