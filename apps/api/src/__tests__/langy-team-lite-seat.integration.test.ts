/**
 * A person on a Lite seat neither reads, writes in nor starts a team conversation, whatever role
 * they hold, over the api and worker booted live (§7).
 * @vitest-environment node
 * @see specs/langy/team-conversation.feature
 */
import { LANGY_TEAM_KEY_PERMISSIONS } from "@langwatch/langy-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  callTrpc,
  type LiveSession,
  liveStoresConfigured,
  openLivePrisma,
} from "./api-live.fixture.ts";
import {
  hexId,
  openTeamAccessWorld,
  type TeamAccessWorld,
} from "./langy-team-conversation-access.fixture.ts";

vi.setConfig({ testTimeout: 90_000 });

const TITLE = "Release checklist";

const database = liveStoresConfigured ? openLivePrisma({ label: "langy-team-lite-seat" }) : null;
const prisma = database?.prisma as NonNullable<typeof database>["prisma"];

let world: TeamAccessWorld | undefined;

function live(): TeamAccessWorld {
  if (!world) throw new Error("the live api did not boot");
  return world;
}

beforeAll(async () => {
  if (!liveStoresConfigured) return;
  world = await openTeamAccessWorld({ prisma });
}, 280_000);

afterAll(async () => {
  await world?.close();
  await database?.close();
}, 60_000);

describe.skipIf(!liveStoresConfigured)("given team conversations and people on a Lite seat", () => {
  let projectId: string;
  let member: LiveSession;
  let lite: LiveSession;
  let wideLite: LiveSession;

  const idOf = (writer: LiveSession) => `conv-${hexId(writer.userId).slice(0, 12)}`;

  const ask = ({
    session,
    path,
    input = {},
  }: {
    session: LiveSession;
    path:
      | "list"
      | "detail"
      | "messages"
      | "teamAccess"
      | "createConversation"
      | "continueConversation";
    input?: object;
  }) =>
    callTrpc({
      api: live().api,
      path: `langy.${path}`,
      kind: path.endsWith("Conversation") ? "mutation" : "query",
      input: { projectId, ...input },
      session,
    });

  const sent = { messages: [{ role: "user", parts: [{ type: "text", text: "Hello" }] }] };

  beforeAll(async () => {
    ({ id: projectId } = await live().project("team-seats"));
    const wideRole = await live().customRole([
      ...LANGY_TEAM_KEY_PERMISSIONS,
      "langy:view",
      "langy:create",
    ]);
    member = await live().person({ name: "member", seat: "MEMBER", roleKey: wideRole });
    lite = await live().person({ name: "lite", seat: "EXTERNAL", roleKey: "viewer" });
    wideLite = await live().person({ name: "wide-lite", seat: "EXTERNAL", roleKey: wideRole });
    const now = Date.now();
    await prisma.langyConversationProjection.createMany({
      data: [member, lite, wideLite].map((writer) => ({
        projectId,
        ConversationId: idOf(writer),
        UserId: writer.userId,
        Title: TITLE,
        TitleSource: "derived",
        Status: "idle",
        Visibility: "team",
        MessageCount: 2,
        LastActivityAt: now,
        CreatedAt: now,
        UpdatedAt: now,
        OccurredAt: now,
        AcceptedAt: now,
        LastEventId: `event-${idOf(writer)}`,
        ProjectionVersion: "1",
      })),
    });
  }, 60_000);

  describe("when a Member with the same custom role asks", () => {
    /** @scenario "A wider custom role does not put a Lite member on the team" */
    it("is on the team and reads a teammate's conversation", async () => {
      const [team, messages] = await Promise.all([
        ask({ session: member, path: "teamAccess" }),
        ask({ session: member, path: "messages", input: { conversationId: idOf(lite) } }),
      ]);

      expect(team.data, team.body).toMatchObject({ canTeam: true });
      expect(messages.status, messages.body).toBe(200);
    });
  });

  describe.each([
    ["the Lite role alone", () => lite],
    ["a custom role listing every permission of the team", () => wideLite],
  ])("when a person on a Lite seat with %s asks", (_role, person) => {
    /** @scenario "A lite member cannot read or start team conversations" */
    /** @scenario "A wider custom role does not put a Lite member on the team" */
    it("is refused a teammate's conversation, its messages, and writing in or starting one", async () => {
      const conversationId = idOf(member);
      const answers = await Promise.all([
        ask({ session: person(), path: "teamAccess" }),
        ask({ session: person(), path: "detail", input: { conversationId } }),
        ask({ session: person(), path: "messages", input: { conversationId } }),
        ask({
          session: person(),
          path: "continueConversation",
          input: { conversationId, ...sent },
        }),
        ask({
          session: person(),
          path: "createConversation",
          input: { visibility: "team", ...sent },
        }),
      ]);

      for (const { status, body } of answers) {
        expect(status, body).toBe(401);
        expect(body).toContain(`"lite_member_restricted"`);
      }
    });

    /** @scenario "A person moved to a Lite seat no longer opens the team conversations they wrote in" */
    it("is refused the list and the messages of the conversation they wrote in", async () => {
      const answers = await Promise.all([
        ask({ session: person(), path: "list" }),
        ask({ session: person(), path: "messages", input: { conversationId: idOf(person()) } }),
      ]);

      for (const { status, body } of answers) {
        expect(status, body).toBe(401);
        expect(body).toContain(`"lite_member_restricted"`);
        expect(body).not.toContain(TITLE);
      }
    });
  });
});
