/**
 * @vitest-environment node
 * `insights.getTeam` and `insights.getReactions` on the real tRPC runtime over the installed
 * module: the team feed for the caller, and the team's reactions as the in-process read.
 * @see modules/insight/specs/insight-team-feed.feature
 */
import { createTrpcRuntime, TrpcRootDefinition } from "@langwatch/api/trpc";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { afterEach, describe, expect, it } from "vitest";

import {
  installInsight,
  type InstalledInsight,
  PROJECT,
} from "../../app/__tests__/insight.fixture.ts";
import { insightTrpcTransport } from "../insight.trpc.ts";
import { sessionPersonBinding } from "./insight.trpc.harness.ts";

type TestContext = { actor: { id: string } };

const MEMBER_A = "user-member-a";
const MEMBER_B = "user-member-b";

let installed: InstalledInsight | undefined;

afterEach(async () => {
  await installed?.stop();
  installed = undefined;
});

/** A caller on the installed module for one member, holding the permissions a test names. */
function callerFor({
  app,
  userId,
  held = ["analytics:view"],
}: {
  app: InstalledInsight["app"];
  userId: string;
  held?: readonly string[];
}) {
  const trpc = TrpcRootDefinition.forContext<TestContext>().create();
  return createTrpcRuntime<TestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<TestContext>({ permits: (permission) => held.includes(permission) }),
  })
    .mount(insightTrpcTransport, () => app, { middlewareContext: [sessionPersonBinding()] })
    .createCaller({ actor: { id: userId } });
}

describe("given a team insight that member A opened", () => {
  describe("when member B calls insights.getReactions with the project and that insight's id", () => {
    /** @scenario "getReactions over tRPC answers as the in-process read" */
    it("returns what InsightApi.getReactions returns for it", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({ ownerUserId: null, audience: "team" });
      await app.markInsightsSeen({ projectId: PROJECT, insightIds: [insightId], userId: MEMBER_A });

      const answered = await callerFor({ app, userId: MEMBER_B }).getReactions({
        projectId: PROJECT,
        insightIds: [insightId],
      });

      const inProcess = await app.getReactions({ projectId: PROJECT, insightIds: [insightId] });
      expect(answered).toEqual(inProcess);
      expect(answered).toEqual([
        {
          insightId,
          members: [expect.objectContaining({ userId: MEMBER_A, openedAt: expect.any(Number) })],
        },
      ]);
    });
  });

  describe("when member B reads insights.getTeam and insights.getAll", () => {
    it("answers the team insight with B's own state in getTeam, and nothing in getAll", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({ ownerUserId: null, audience: "team" });
      await app.markInsightsSeen({ projectId: PROJECT, insightIds: [insightId], userId: MEMBER_A });
      const asB = callerFor({ app, userId: MEMBER_B });

      expect(await asB.getTeam({ projectId: PROJECT })).toEqual([
        expect.objectContaining({ id: insightId, audience: "team", seenAt: null }),
      ]);
      expect(await asB.getAll({ projectId: PROJECT })).toEqual([]);
    });
  });
});

describe("given a member without analytics:view", () => {
  describe("when they call insights.getReactions or insights.getTeam", () => {
    it("refuses both before the handler runs", async () => {
      installed = await installInsight();
      const { app, gateAsks } = installed;
      const caller = callerFor({ app, userId: MEMBER_B, held: [] });

      await expect(caller.getReactions({ projectId: PROJECT })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(caller.getTeam({ projectId: PROJECT })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(gateAsks).toEqual([]);
    });
  });
});
