/**
 * @vitest-environment node
 * A card's postpone, and the `release_insight_actions` gate on every new operation, over the
 * installed module on the memory tier.
 * @see modules/insight/specs/insight-feed-card-actions.feature
 */
import { deriveInsightInbox, type InsightAction } from "@langwatch/insight-contract";
import { nowInstant } from "@langwatch/time";
import { afterEach, describe, expect, it } from "vitest";

import { installInsight, type InstalledInsight, PROJECT } from "./insight.fixture.ts";

const OWNER = "user-owner";
const DAY_MS = 86_400_000;
const SOURCE = { conversationId: "conversation-filed", messageId: "message-1" };
const CLICKER = { userId: OWNER, name: null, email: null };
const NOT_NEEDED: InsightAction = { id: "a_0000000002", label: "Not needed", prompt: "" };

let installed: InstalledInsight | undefined;

afterEach(async () => {
  await installed?.stop();
  installed = undefined;
});

async function ownerInbox({ app, now }: { app: InstalledInsight["app"]; now: number }) {
  const entries = await app.findInsights({ projectId: PROJECT, userId: OWNER });
  return deriveInsightInbox({ entries, now });
}

describe("given an insight in the owner's Inbox", () => {
  describe("when they postpone it for 3 days", () => {
    /** @scenario "Postponing hides the insight until its date" */
    it("is in their Postponed folder and not counted until the date, then back in their Inbox", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({ ownerUserId: OWNER });
      const now = nowInstant().epochMilliseconds;

      await app.postponeInsight({ projectId: PROJECT, insightId, userId: OWNER, days: 3 });

      const postponed = await ownerInbox({ app, now });
      expect(postponed.postponed.map(({ id }) => id)).toEqual([insightId]);
      expect(postponed.count).toBe(0);
      const later = await ownerInbox({ app, now: now + 3 * DAY_MS + 60_000 });
      expect(later.inbox.map(({ id }) => id)).toEqual([insightId]);
    });
  });

  describe("when another person who may view the project postpones it", () => {
    it("is refused as an unknown insight and stays in the owner's Inbox", async () => {
      installed = await installInsight();
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({ ownerUserId: OWNER });

      await expect(
        app.postponeInsight({ projectId: PROJECT, insightId, userId: "user-overseer", days: 3 }),
      ).rejects.toMatchObject({ code: "insight_not_found" });

      const inbox = await ownerInbox({ app, now: nowInstant().epochMilliseconds });
      expect(inbox.inbox.map(({ id }) => id)).toEqual([insightId]);
    });
  });
});

describe("given release_insight_actions is off for the project", () => {
  describe("when the owner runs an action, comments, postpones or reads as an agent", () => {
    /** @scenario "With the flag off every new route refuses and nothing is posted" */
    it("answers each with insight_actions_not_enabled and leaves the insight as it was", async () => {
      installed = await installInsight({ isActionsEnabled: false });
      const { app, fileByRun } = installed;
      const insightId = await fileByRun({
        ownerUserId: OWNER,
        actions: [NOT_NEEDED],
        source: SOURCE,
      });
      const scope = { projectId: PROJECT, insightId, userId: OWNER };

      const calls = [
        () =>
          app.runInsightAction({
            ...scope,
            actionId: NOT_NEEDED.id,
            clickId: "click-0001",
            clicker: CLICKER,
          }),
        () =>
          app.commentOnInsight({ ...scope, clickId: "click-0002", text: "Hm", clicker: CLICKER }),
        () => app.postponeInsight({ ...scope, days: 1 }),
        () => app.listInsightsForAgent({ projectId: PROJECT, userId: OWNER }),
        () => app.getInsightForAgent(scope),
      ];

      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({
          code: "insight_actions_not_enabled",
          httpStatus: 403,
        });
      }
      const inbox = await ownerInbox({ app, now: nowInstant().epochMilliseconds });
      expect(inbox.inbox.map(({ id }) => id)).toEqual([insightId]);
    });
  });
});
