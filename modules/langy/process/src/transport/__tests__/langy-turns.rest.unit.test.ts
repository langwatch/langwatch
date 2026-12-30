import { ApiKeyPermissionDeniedError } from "@langwatch/api-key-contract";
import {
  canonicalErrorResponse,
  createRestRuntime,
  recordProjectCredential,
} from "@langwatch/api/rest";
import type {
  LangyApi,
  LangyStartConversationTurnInput,
  LangyTurnSettlementWait,
  LangyTurnSettlementWaitInput,
} from "@langwatch/langy-contract";
/** @see specs/langy/langy-api-key-turns.feature */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import { langyTurnsRest } from "../langy-turns.rest.ts";

const PROJECT_ID = "project-1";
const USER_ID = "user-1";
const PROJECT = {
  id: PROJECT_ID,
  name: "Demo",
  slug: "demo",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};
const ACCEPTED = { conversationId: "conv-1", turnId: "turn-1" };

function buildApi(options: {
  dark?: boolean;
  /** The key lacks `langy:create`, so the door refuses before the app is asked anything. */
  lacksPermission?: boolean;
  /** The caller holds a person's access token, which is no API key. */
  isAccessToken?: boolean;
  settle?: (input: LangyTurnSettlementWaitInput) => Promise<LangyTurnSettlementWait>;
}) {
  const started: LangyStartConversationTurnInput[] = [];
  const authenticate = (input: { request: Request; permission: string }) => {
    if (options.lacksPermission) throw new ApiKeyPermissionDeniedError(input.permission);
    recordProjectCredential(
      input.request,
      options.isAccessToken
        ? {
            type: "cliAccessToken",
            userId: USER_ID,
            organizationId: PROJECT.organizationId,
            project: PROJECT,
          }
        : {
            type: "apiKey",
            apiKeyId: "starting-key",
            userId: USER_ID,
            organizationId: PROJECT.organizationId,
            ingestSourceType: null,
            ingestionTemplateId: null,
            project: PROJECT,
          },
    );

    return {
      actor: { type: "user" as const, id: USER_ID },
      scope: { tier: "project" as const, id: PROJECT_ID },
      permission: input.permission,
    };
  };
  let callerAsked = 0;
  const app = createApiFixture<LangyApi>({
    getRestCaller: async () => {
      callerAsked += 1;
      return options.dark
        ? { dark: true }
        : { dark: false, projectId: PROJECT_ID, userId: USER_ID };
    },
    getRestActor: async ({ userId }) => ({ user: { id: userId } }),
    startConversationTurn: async (input) => {
      started.push(input);
      return ACCEPTED;
    },
    awaitTurnSettlement: async (input) =>
      options.settle ? options.settle(input) : { kind: "stopped" },
  });

  const hono = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: { authenticate },
  }).mount(langyTurnsRest.router(), {
    app: () => app,
    onError: (error, context) => canonicalErrorResponse(error, context),
  });
  const postRaw = (raw: string, headers: Record<string, string> = {}) =>
    hono.request("http://api.test/api/langy/conversations", {
      method: "POST",
      body: raw,
      headers: { "content-type": "application/json", ...headers },
    });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    postRaw(JSON.stringify(body), headers);

  const postMessage = (body: unknown) =>
    hono.request("http://api.test/api/langy/conversations/conv-1/messages", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    });

  const postUnmounted = () =>
    hono.request("http://api.test/api/langy/not-a-real-route", { method: "POST" });

  return { post, postRaw, postMessage, postUnmounted, started, callerAsked: () => callerAsked };
}

const TURN = {
  idempotencyKey: "idem-1",
  messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
};

describe("given a caller starting or continuing a Langy conversation", () => {
  /** @scenario "A turn's session key names the API key that started the turn" */
  it("starts each turn under the API key it came in on", async () => {
    const api = buildApi({});

    await api.post(TURN);
    await api.postMessage(TURN);

    expect(api.started.map((turn) => turn.startedByApiKeyId)).toEqual([
      "starting-key",
      "starting-key",
    ]);
  });

  it("names no API key for a person's access token", async () => {
    const api = buildApi({ isAccessToken: true });

    await api.post(TURN);

    expect(api.started).toHaveLength(1);
    expect(api.started[0]).not.toHaveProperty("startedByApiKeyId");
  });
});

describe("given a project key starting a Langy turn", () => {
  describe("when the caller prefers to wait and the turn completes", () => {
    /** @scenario "A caller preferring to wait receives the assistant's output synchronously" */
    it("answers 200 with the reply for that turn and declares the applied preference", async () => {
      const api = buildApi({
        settle: async () => ({
          kind: "settled",
          settlement: {
            succeeded: true,
            outcome: "completed",
            text: "hi there",
            messageId: "message-1",
            parts: [{ type: "text", text: "hi there" }],
            error: null,
          },
        }),
      });

      const response = await api.post(TURN, { prefer: "wait=30" });

      expect(response.status).toBe(200);
      expect(response.headers.get("preference-applied")).toBe("wait=30");
      expect(await response.json()).toEqual({
        ...ACCEPTED,
        status: "completed",
        error: null,
        reply: { role: "assistant", text: "hi there" },
      });
    });
  });

  describe("when the waited turn completes on a card with no prose", () => {
    /** @scenario "A turn that ends on a card says what the card is waiting for" */
    it("answers the reply with the line naming the card", async () => {
      const api = buildApi({
        settle: async () => ({
          kind: "settled",
          settlement: {
            succeeded: true,
            outcome: "completed",
            text: "",
            messageId: "message-1",
            parts: [{ type: "tool-code_access" }],
            error: null,
          },
        }),
      });

      const response = await api.post(TURN, { prefer: "wait=30" });

      expect(await response.json()).toMatchObject({
        status: "completed",
        reply: {
          role: "assistant",
          text: "I'm waiting for you to say how I should reach your code, on the card above.",
        },
      });
    });
  });

  describe("when the waited turn completes having spoken only through the say tool", () => {
    /** @scenario "A turn whose lines were all said with the say tool is not an empty turn" */
    it("answers the reply with the said line, not a fallback", async () => {
      const api = buildApi({
        settle: async () => ({
          kind: "settled",
          settlement: {
            succeeded: true,
            outcome: "completed",
            text: "",
            messageId: "message-1",
            parts: [{ type: "tool-say", input: { text: "Two spans failed." } }],
            error: null,
          },
        }),
      });

      const response = await api.post(TURN, { prefer: "wait=30" });

      expect(await response.json()).toMatchObject({
        status: "completed",
        reply: { role: "assistant", text: "Two spans failed." },
      });
    });
  });

  describe("when the waited turn ends without finishing on a card", () => {
    /** @scenario "A stream that ends without the turn finishing says nothing" */
    it("says nothing when the stream stopped before the turn completed", async () => {
      const api = buildApi({
        settle: async () => ({
          kind: "settled",
          settlement: {
            succeeded: true,
            outcome: "stopped",
            text: "",
            messageId: "message-1",
            parts: [{ type: "tool-code_access" }],
            error: null,
          },
        }),
      });

      const response = await api.post(TURN, { prefer: "wait=30" });

      expect(await response.json()).toMatchObject({
        reply: { text: "" },
      });
    });
  });

  describe("when the waited turn fails", () => {
    /** @scenario "A failed turn settles the wait as a domain outcome, not a transport refusal" */
    it("answers 200 carrying the failed status and error with no reply", async () => {
      const api = buildApi({
        settle: async () => ({
          kind: "settled",
          settlement: { succeeded: false, outcome: "failed", text: null, error: "model down" },
        }),
      });

      const response = await api.post(TURN, { prefer: "wait=30" });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        status: "failed",
        error: "model down",
        reply: null,
      });
    });
  });

  describe("when the wait window expires first", () => {
    /** @scenario "An expired wait degrades to the asynchronous acceptance" */
    it("answers the plain 202 acceptance without declaring a preference", async () => {
      const api = buildApi({
        settle: (input) =>
          new Promise((resolve) =>
            input.signal.addEventListener("abort", () => resolve({ kind: "stopped" })),
          ),
      });

      const response = await api.post(TURN, { prefer: "wait=1" });

      expect(response.status).toBe(202);
      expect(response.headers.get("preference-applied")).toBeNull();
      expect(await response.json()).toEqual(ACCEPTED);
    });
  });

  describe("when the message is plain role-and-text", () => {
    /** @scenario "A plain-text message is accepted without the parts structure" */
    it("accepts it as one text part and keeps structured parts when both are sent", async () => {
      const api = buildApi({});

      await api.post({ idempotencyKey: "a", messages: [{ role: "user", content: "plain" }] });
      await api.post({
        idempotencyKey: "b",
        messages: [{ role: "user", content: "ignored", parts: [{ type: "text", text: "kept" }] }],
      });

      expect(api.started.map((turn) => turn.messages)).toEqual([
        [{ role: "user", parts: [{ type: "text", text: "plain" }] }],
        [{ role: "user", parts: [{ type: "text", text: "kept" }] }],
      ]);
    });
  });
});

describe("given a project key sending a turn the framework refuses", () => {
  describe("when the body is not JSON", () => {
    it("answers 400 malformed_request before any turn starts", async () => {
      const api = buildApi({});

      const response = await api.postRaw("{not json");

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "malformed_request" });
      expect(api.started).toEqual([]);
    });
  });

  describe("when the body misses the schema", () => {
    it("answers 422 validation_error before any turn starts", async () => {
      const api = buildApi({});

      const response = await api.post({ messages: [] });

      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ code: "validation_error" });
      expect(api.started).toEqual([]);
    });
  });

  describe("when a fresh turn asks to adopt a conversation id it has no path for", () => {
    it("answers 422 validation_error naming adoptConversationId", async () => {
      const api = buildApi({});

      const response = await api.post({ ...TURN, adoptConversationId: true });

      expect(response.status).toBe(422);
      const body = await response.text();
      expect(body).toContain("validation_error");
      expect(body).toContain("adoptConversationId");
      expect(api.started).toEqual([]);
    });
  });
});

describe("given the key-authed surface is switched off for the project", () => {
  describe("when a valid key starts a turn", () => {
    /** @scenario "A switched-off surface answers exactly as a route that does not exist" */
    it("answers exactly what an unrouted path answers, with no envelope", async () => {
      const api = buildApi({ dark: true });

      const dark = await api.post(TURN);
      const unrouted = await api.postUnmounted();

      expect(dark.status).toBe(404);
      expect(dark.status).toBe(unrouted.status);
      expect(dark.headers.get("content-type")).toBe(unrouted.headers.get("content-type"));
      const body = await dark.text();
      expect(body).toBe(await unrouted.text());
      expect(body).not.toContain("trace_id");
      expect(api.started).toEqual([]);
    });
  });
});

describe("given the key-authed surface is switched off and the key lacks langy:create", () => {
  describe("when the key starts a turn", () => {
    /** @scenario "The key's permission is checked before the rollback switch" */
    it("answers the permission denial and never asks whether the surface is dark", async () => {
      const api = buildApi({ dark: true, lacksPermission: true });

      const refused = await api.post(TURN);

      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "api_key_permission_denied" });
      expect(api.callerAsked()).toBe(0);
      expect(api.started).toEqual([]);
    });
  });
});
