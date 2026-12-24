import { PayloadTooLargeError } from "@langwatch/api";
/** /api/langy/conversations: public turn surface for CLI/HTTP agents. Published literally
 * with /api/v1 twin. Refusal order: credential (401), API-key langy:create ceiling (403),
 * per-project rollout flag, identity bridge, then application. */
import {
  defineRestRouter,
  MANAGEMENT_API_VERSION,
  type RestAnswer,
  type RestProtocolProducer,
} from "@langwatch/api/rest";
import {
  LangyApi,
  langyRestConversationParamsSchema,
  langyRestTurnBodySchema,
  type LangyKeyCaller,
  type LangyTurnSettlement,
} from "@langwatch/langy-contract";
import type { z } from "zod";

import { langySilentTurnReplyFromParts } from "../rules/langy-empty-turn.rules.ts";

/**
 * A turn is text plus small structured parts, never an upload.
 */
const MAX_TURN_BODY_BYTES = 1024 * 1024;

/**
 * `Prefer: wait=<seconds>` (RFC 7240) opts a caller into synchronous delivery:
 * the request is held until the turn settles and the assistant's reply comes
 * back in the body.
 */
const MAX_WAIT_SECONDS = 120;

/** Hono's own 404, byte-for-byte what an unmounted path returns. */
const HONO_NOT_FOUND = {
  status: 404,
  mediaType: "text/plain; charset=UTF-8",
  body: "404 Not Found",
} as const;

/** What a turn route publishes: its JSON answers, and the dark surface's bare 404. */
const TURN_PRODUCES = ["application/json", "text/plain; charset=UTF-8"] as const;

/**
 * A completed turn with no reply text answers with its said lines or the card it waits on. Stays
 * here, not in the settlement, so the canary still reads a silent model as `empty_reply`.
 */
function replyText(settlement: Extract<LangyTurnSettlement, { succeeded: true }>): string {
  return settlement.outcome === "completed" && settlement.text.trim() === ""
    ? langySilentTurnReplyFromParts(settlement.parts)
    : settlement.text;
}

function parseRequestedWaitSeconds(request: Request): number | null {
  const prefer = request.headers.get("prefer");
  if (!prefer) return null;
  // RFC 7240 §2: the value may be a token or a quoted-string (`wait="30"`).
  const match = /(?:^|[,;\s])wait="?(\d{1,4})"?/i.exec(prefer);
  if (!match?.[1]) return null;

  return Math.min(Number(match[1]), MAX_WAIT_SECONDS);
}

/** A fresh turn has no path id to adopt, so it refuses the flag in its own schema. */
const startTurnBodySchema = langyRestTurnBodySchema.refine((body) => !body.adoptConversationId, {
  path: ["adoptConversationId"],
  message:
    "adoptConversationId requires the conversation id in the path: POST /conversations/:conversationId/messages",
});

/**
 * Start or continue a turn. Nothing is caught: every refusal is a
 * `HandledError` the REST boundary renders, and the dark surface is the one
 * answer that is not.
 */
async function startTurn(input: {
  app: LangyApi;
  key: LangyKeyCaller & { apiKeyId: string | null };
  request: Request;
  response: RestProtocolProducer<typeof TURN_PRODUCES>;
  body: z.output<typeof langyRestTurnBodySchema>;
  conversationId: string | null;
}): Promise<RestAnswer<"protocol">> {
  const { app, request, response, body, conversationId } = input;
  // The door already resolved this key and enforced `langy:create` as its
  // ceiling; reading its answer back here asks the key store nothing twice.
  const { apiKeyId, ...key } = input.key;
  const caller = await app.getRestCaller({ ...key, surface: "turns" });
  if (caller.dark) return response.write(HONO_NOT_FOUND);

  const session = await app.getRestActor({ userId: caller.userId });

  const result = await app.startConversationTurn({
    projectId: caller.projectId,
    idempotencyKey: body.idempotencyKey,
    session,
    requestedConversationId: conversationId,
    ...(body.adoptConversationId ? { adoptConversationId: true } : {}),
    messages: body.messages,
    ...(body.modelOverride ? { modelOverride: body.modelOverride } : {}),
    isRetry: false,
    turnContext: {},
    ...(apiKeyId ? { startedByApiKeyId: apiKeyId } : {}),
  });

  // `Prefer: wait=<seconds>` holds the connection until the turn settles and
  // returns the assistant's reply in the body - the synchronous mode a plain
  // HTTP client (or a scenario HTTP agent) needs, since this surface has no
  // public poll or stream endpoint yet. On timeout the response degrades to
  // the 202 below, indistinguishable from never having asked.
  const waitSeconds = parseRequestedWaitSeconds(request);

  if (waitSeconds && waitSeconds > 0) {
    // Client disconnect and the wait deadline are one signal: an abandoned
    // hold stops consuming fold reads (and its blocking Redis read) at once.
    const wait = await app.awaitTurnSettlement({
      projectId: caller.projectId,
      conversationId: result.conversationId,
      turnId: result.turnId,
      userId: session.user.id,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(waitSeconds * 1000)]),
    });

    if (wait.kind === "settled") {
      const { settlement } = wait;
      // 200 even when the turn itself failed: the REQUEST succeeded - it was
      // authorized, accepted and settled - and `status`/`error` carry the
      // turn's own outcome. Failure here is a domain result, not a transport
      // refusal.
      return response.write({
        status: 200,
        mediaType: "application/json",
        body: JSON.stringify({
          ...result,
          status: settlement.outcome,
          error: settlement.error,
          reply: settlement.succeeded
            ? { role: "assistant" as const, text: replyText(settlement) }
            : null,
        }),
        // RFC 7240 §3: echo the applied value - it is how a caller asking
        // for more than MAX_WAIT_SECONDS learns what they actually got.
        headers: { "Preference-Applied": `wait=${waitSeconds}` },
      });
    }
  }

  // 202, not 200: the turn is accepted and dispatched, and the assistant's
  // answer does not exist yet. The caller polls or streams for it.
  return response.write({
    status: 202,
    mediaType: "application/json",
    body: JSON.stringify(result),
  });
}

/** A turn answers 202, or 200 with the settled reply, or a dark 404. */
const TURN_ANSWER =
  "The turn surface answers 202 with the accepted turn, 200 with the settled reply under " +
  "Prefer: wait, and a plain 404 when the rollout is dark for the project.";

export const langyTurnsRest = defineRestRouter(LangyApi)
  .withNamespace("langy")
  .withVersion(MANAGEMENT_API_VERSION)
  .withCredential("project")
  .withAddressing("literal", { v1Twin: true })

  .post("/api/langy/conversations", "startLangyConversationTurn")
  .spends()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withCredential("project", { key: true })
  .withPermission("langy:create")
  .withInput(startTurnBodySchema)
  .withResponse("protocol", { produces: TURN_PRODUCES, because: TURN_ANSWER })
  .withBodyLimit({ maxBytes: MAX_TURN_BODY_BYTES, onExceeded: () => new PayloadTooLargeError() })
  .withDocs({ description: `Start a Langy conversation with one turn. ${TURN_ANSWER}` })
  .handle(async ({ app, input, request, response, actor, scope, key }) =>
    startTurn({
      app,
      key: { actor, projectId: scope.id, apiKeyId: key.apiKeyId },
      request,
      response,
      body: input,
      conversationId: null,
    }),
  )

  .post("/api/langy/conversations/:conversationId/messages", "continueLangyConversationTurn")
  .spends()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withCredential("project", { key: true })
  .withPermission("langy:create")
  .withParams(langyRestConversationParamsSchema)
  .withInput(langyRestTurnBodySchema)
  .withResponse("protocol", { produces: TURN_PRODUCES, because: TURN_ANSWER })
  .withBodyLimit({ maxBytes: MAX_TURN_BODY_BYTES, onExceeded: () => new PayloadTooLargeError() })
  .withDocs({ description: `Continue one Langy conversation with a turn. ${TURN_ANSWER}` })
  .handle(async ({ app, input, request, response, actor, scope, key }) =>
    startTurn({
      app,
      key: { actor, projectId: scope.id, apiKeyId: key.apiKeyId },
      request,
      response,
      body: input,
      conversationId: input.conversationId,
    }),
  )

  .build();
