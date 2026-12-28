/**
 * The panel's message read names who wrote each message of a team conversation, from one profile
 * lookup; a message stored without its sender names the conversation's owner, and a private
 * conversation names nobody (ADR-232 d9).
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { LangyConversationVisibility, LangyMessageRow } from "@langwatch/langy-contract";
import type { PresenceApi } from "@langwatch/presence-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { UserApi, UserFullProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { conversationDetail } from "../../../../__tests__/support/langy-turn-deps.ts";
import { LangyPanelAccessService } from "../langy-panel-access.service.ts";
import {
  LangyPanelConversationService,
  type LangyPanelConversationMembers,
} from "../langy-panel-conversation.service.ts";

const PROJECT_ID = "project_1";
const READER = { userId: "member_1", name: "Ada", email: null };
const AT = Temporal.Instant.fromEpochMilliseconds(1_000);

function profile(id: string, name: string | null): UserFullProfile {
  return {
    id,
    name,
    email: `${id}@shop.test`,
    emailVerified: true,
    image: `https://faces.test/${id}.png`,
    pendingSsoSetup: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastLoginAt: null,
    // A former member keeps their account, so they keep their name (ADR-232 d9).
    deactivatedAt: id === "former_1" ? new Date(0) : null,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
  };
}

/** Who still has an account; anyone else was deleted. */
const ACCOUNTS = [
  profile("member_1", "Ada"),
  profile("member_2", "Ben"),
  profile("former_1", "Cy"),
  profile("nameless_1", null),
];

const ROWS: LangyMessageRow[] = [
  {
    id: "m1",
    role: "user",
    parts: [{ type: "text", text: "Why?" }],
    userId: "member_2",
    createdAt: AT,
  },
  {
    id: "m2",
    role: "assistant",
    parts: [{ type: "text", text: "Because." }],
    userId: null,
    createdAt: AT,
  },
  { id: "m3", role: "user", parts: [], userId: "member_1", createdAt: AT },
  { id: "m4", role: "user", parts: [], userId: "deleted_1", createdAt: AT },
  { id: "m5", role: "user", parts: [], userId: "former_1", createdAt: AT },
  { id: "m6", role: "user", parts: [], userId: null, createdAt: AT },
  { id: "m7", role: "system", parts: [], userId: "member_2", createdAt: AT },
  { id: "m8", role: "assistant", parts: [], userId: "member_2", createdAt: AT },
];

/** The panel over one conversation, owned by Ada unless named, counting its profile lookups. */
function panelOver({
  visibility,
  ownerUserId = "member_1",
}: {
  visibility: LangyConversationVisibility;
  ownerUserId?: string;
}) {
  const lookups: string[][] = [];
  const users = createApiFixture<Pick<UserApi, "getProfiles">>({
    getProfiles: async ({ userIds }) => {
      lookups.push(userIds);
      return ACCOUNTS.filter(({ id }) => userIds.includes(id));
    },
  });
  const members: LangyPanelConversationMembers = {
    access: LangyPanelAccessService.create({
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => true }),
      projects: createApiFixture<ProjectApi>({ getOrganizationId: async () => "org_1" }),
      authz: createApiFixture<AuthzApi>({ isDemoProject: () => false }),
    }),
    langy: createApiFixture<LangyPanelConversationMembers["langy"]>({
      getById: async () => conversationDetail({ visibility, ownerUserId }),
      getAllByConversation: async () => ROWS,
      shouldAskFeedback: async () => false,
    }),
    turnBounds: { assertTurnWithinBounds: async () => undefined },
    rateLimits: { check: async () => ({ allowed: true }) },
    presence: createApiFixture<PresenceApi>(),
    uiActions: createApiFixture<LangyPanelConversationMembers["uiActions"]>(),
    users,
  };
  return { service: LangyPanelConversationService.create(members), lookups };
}

const read = (service: LangyPanelConversationService, caller = READER) =>
  service.getConversationMessages({
    caller,
    projectId: PROJECT_ID,
    conversationId: "conversation-1",
  });

const face = (userId: string, name: string) => ({
  userId,
  name,
  image: `https://faces.test/${userId}.png`,
});

describe("LangyPanelConversationService.getConversationMessages", () => {
  describe("given a team conversation", () => {
    /** @scenario "Every message shows who wrote it" */
    it("names the owner's message by the owner, and Langy's answer by no one", async () => {
      const { service } = panelOver({ visibility: "team" });

      const { messages } = await read(service, { userId: "member_2", name: "Ben", email: null });

      expect(messages.slice(1, 3).map(({ id, author }) => ({ id, author }))).toEqual([
        { id: "m2", author: null },
        { id: "m3", author: face("member_1", "Ada") },
      ]);
    });

    // Guards for teammate posting (ADR-232 d9, Assumed interim): no scenario binding until then.
    it("names each person's message by its sender, and Langy's answer by no one", async () => {
      const { service } = panelOver({ visibility: "team" });

      const { messages } = await read(service);

      expect(messages.slice(0, 3).map(({ id, author }) => ({ id, author }))).toEqual([
        { id: "m1", author: face("member_2", "Ben") },
        { id: "m2", author: null },
        { id: "m3", author: face("member_1", "Ada") },
      ]);
    });

    it("names a message that recorded its sender by that sender, never the owner", async () => {
      const { service } = panelOver({ visibility: "team", ownerUserId: "member_2" });

      const { messages } = await read(service);

      expect(messages.find(({ id }) => id === "m3")?.author).toEqual(face("member_1", "Ada"));
    });

    it("names no one for a system notice or an answer that carries a user id", async () => {
      const { service } = panelOver({ visibility: "team" });

      const { messages } = await read(service);

      expect(messages.slice(6).map(({ id, author }) => ({ id, author }))).toEqual([
        { id: "m7", author: null },
        { id: "m8", author: null },
      ]);
    });

    it("looks every author up once for the whole read", async () => {
      const { service, lookups } = panelOver({ visibility: "team" });

      await read(service);

      expect(lookups).toEqual([["member_2", "member_1", "deleted_1", "former_1"]]);
    });

    /** @scenario "A message whose sender has no name or no account" */
    it("names no author for a sender whose account is gone", async () => {
      const { service } = panelOver({ visibility: "team", ownerUserId: "deleted_1" });

      const { messages } = await read(service);

      expect(messages.find(({ id }) => id === "m4")?.author).toBeNull();
    });

    /** @scenario "A message whose sender has no name or no account" */
    it("keeps the face of a living account that has no name", async () => {
      const { service } = panelOver({ visibility: "team", ownerUserId: "nameless_1" });

      const { messages } = await read(service);

      expect(messages.find(({ id }) => id === "m6")?.author).toEqual({
        userId: "nameless_1",
        name: null,
        image: "https://faces.test/nameless_1.png",
      });
    });

    /** @scenario "A message whose sender has no name or no account" */
    it("names a former member who still has an account", async () => {
      const { service } = panelOver({ visibility: "team", ownerUserId: "former_1" });

      const { messages } = await read(service);

      expect(messages.find(({ id }) => id === "m5")?.author).toEqual(face("former_1", "Cy"));
    });

    /** @scenario "An old message without its sender shows the conversation's starter" */
    it("names the owner for a message stored without its sender", async () => {
      const { service } = panelOver({ visibility: "team" });

      const { messages } = await read(service);

      expect(messages.find(({ id }) => id === "m6")?.author).toEqual(face("member_1", "Ada"));
    });

    /** @scenario "An old message without its sender shows the conversation's starter" */
    it("shows an unknown author when that owner's account is gone, in the one lookup", async () => {
      const { service, lookups } = panelOver({ visibility: "team", ownerUserId: "deleted_owner" });

      const { messages } = await read(service);

      expect(messages.find(({ id }) => id === "m6")?.author).toBeNull();
      expect(lookups).toEqual([["member_2", "member_1", "deleted_1", "former_1", "deleted_owner"]]);
    });
  });

  describe("given a private conversation", () => {
    it("names no one and looks no one up", async () => {
      const { service, lookups } = panelOver({ visibility: "private" });

      const { messages } = await read(service);

      expect(messages.map(({ author }) => author)).toEqual(ROWS.map(() => null));
      expect(lookups).toEqual([]);
    });
  });
});
